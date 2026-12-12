import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type EntityManager, IsNull, QueryFailedError } from 'typeorm';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import type { AuditEvent } from '../audit/audit-event';
import { Account } from '../auth/account.entity';
import { AuthError } from '../auth/auth.error';
import type { SessionIdentity } from '../auth/session-token';
import { Client } from '../clients/client.entity';
import { Party } from '../parties/party.entity';
import { requireActiveClient } from '../clients/client-relations';
import { DatabaseService } from '../database/database.service';
import { literalLike } from '../http/literal-like';
import { RequestValidationError } from '../http/request-validation.error';
import { Job } from './job.entity';
import { JobAssignment } from './job-assignment.entity';
import { requireUnreferencedJob } from './job-relations';
import { JobsAccessService } from './jobs-access.service';
import { jobRequestHash, lockJobReceipt } from './jobs-idempotency';
import { agendaQueryInput, assignableQueryInput, assignmentsInput, createJobInput, jobId, jobKeyInput, jobsQueryInput, patchJobInput, requireInterval } from './jobs-input';
import { JobsError } from './jobs.error';
import { jobDetail } from './jobs-view';

type JobAuditInput<T = Extract<AuditEvent, { module: 'jobs' }>> = T extends AuditEvent ? Pick<T, 'action' | 'details'> : never;

function invalid(field: string): never { throw new RequestValidationError([{ field, code: 'OUT_OF_RANGE' }]); }
const sort = (ids: number[]) => [...ids].sort((a, b) => a - b);
const scoped = (role: string) => role === 'supervisor' || role === 'technician';
function eligible(accounts: Account[], input: { supervisorId: number; technicianIds: number[] }) {
  const check = (id: number, role: string, field: string) => {
    const account = accounts.find(a => a.id === id);
    if (!account?.isActive || account.role !== role) invalid(field);
  };
  check(input.supervisorId, 'supervisor', 'supervisorId');
  input.technicianIds.forEach((id, i) => check(id, 'technician', `technicianIds.${i}`));
}
async function client(manager: EntityManager, id: number) {
  try { await requireActiveClient(manager, id); }
  catch (error) { if (error instanceof AuthError && error.code === 'NOT_FOUND') invalid('clientId'); throw error; }
}
@Injectable()
export class JobsService {
  constructor(private readonly database: DatabaseService, private readonly access: JobsAccessService,
    private readonly outbox: AuditOutboxService) {}

  private async audit(manager: EntityManager, actorId: number, id: number, event: JobAuditInput) {
    await this.outbox.insert(manager, { ...event, eventId: randomUUID(), occurredAt: new Date(),
      actor: { kind: 'user', userId: actorId }, module: 'jobs', entity: 'job', recordId: id, outcome: 'success' });
  }
  async create(identity: SessionIdentity | null, body: unknown, rawKey: unknown) {
    const actor = await this.access.authorize(identity, 'write');
    const key = jobKeyInput(rawKey), input = createJobInput(body), hash = jobRequestHash(body);
    const db = await this.database.get();
    try {
      return await db.transaction(async manager => {
        const accounts = await this.access.lockAccounts(manager, actor.id, [input.supervisorId, ...input.technicianIds]);
        await this.access.revalidate(manager, actor.identity, 'write');
        const receipt = await lockJobReceipt(manager, actor.id, key, hash);
        await this.access.revalidate(manager, actor.identity, 'write');
        if (receipt) return { status: receipt.httpStatus, body: receipt.responseBody, location: receipt.location };
        requireInterval(input.startDate, input.endDate);
        eligible(accounts, input);
        await client(manager, input.clientId);
        const { supervisorId, technicianIds, ...fields } = input;
        const job = await manager.save(Job, { ...fields, status: 'en_proceso' });
        await this.insertMembers(manager, job.id, actor.id, supervisorId, technicianIds);
        const view = await jobDetail(manager, job, true);
        const location = `/api/jobs/${job.id}`;
        await this.audit(manager, actor.id, job.id, { action: 'job.create', details: { clientId: job.clientId, supervisorId, technicianIds: sort(technicianIds) } });
        await manager.query(`INSERT INTO public.job_create_receipts
          (actor_id,key,job_id,operation,request_hash,http_status,response_body,location)
          VALUES ($1,$2,$3,'POST /api/jobs',$4,201,$5::jsonb,$6)`,
        [actor.id, key, job.id, hash, JSON.stringify(view), location]);
        await this.access.revalidate(manager, actor.identity, 'write');
        return { status: 201, body: view, location };
      });
    } catch (error) {
      if (error instanceof QueryFailedError) {
        const driver = error.driverError as { code?: string; constraint?: string };
        if (driver.code === '23505' && driver.constraint === 'jobs_job_code_key') throw new JobsError('JOB_CODE_TAKEN');
      }
      throw error;
    }
  }
  private async insertMembers(manager: EntityManager, jobId: number, actorId: number, supervisorId: number | null, technicians: number[]) {
    const members = [...(supervisorId === null ? [] : [{ accountId: supervisorId, role: 'supervisor' }]),
      ...sort(technicians).map(accountId => ({ accountId, role: 'technician' }))];
    if (members.length) await manager.insert(JobAssignment, members.map(m => ({ ...m, jobId, assignedBy: actorId })));
  }
  private async lockedJob(manager: EntityManager, rawId: string) {
    const id = jobId(rawId);
    const job = id && await manager.findOne(Job, { where: { id }, lock: { mode: 'pessimistic_write' } });
    return job || null;
  }
  private mutableJob(job: Job | null, version: number): asserts job is Job {
    if (!job) throw new AuthError('NOT_FOUND');
    if (job.status === 'finalizada') throw new JobsError('JOB_CLOSED');
    if (job.version !== version) throw new JobsError('VERSION_CONFLICT');
  }
  async patch(identity: SessionIdentity | null, rawId: string, body: unknown) {
    const actor = await this.access.authorize(identity, 'write');
    const { version, ...fields } = patchJobInput(body);
    return (await this.database.get()).transaction(async manager => {
      await this.access.lockAccounts(manager, actor.id);
      await this.access.revalidate(manager, actor.identity, 'write');
      const job = await this.lockedJob(manager, rawId);
      await this.access.revalidate(manager, actor.identity, 'write');
      this.mutableJob(job, version);
      const next = { ...job, ...fields };
      requireInterval(next.startDate, next.endDate);
      if (next.clientId !== job.clientId) {
        await requireUnreferencedJob(manager, job.id);
        await client(manager, next.clientId);
      }
      if (Object.keys(fields).some(k => Reflect.get(job, k) !== Reflect.get(next, k))) {
        await manager.update(Job, job.id, { ...fields, version: job.version + 1, updatedAt: () => 'clock_timestamp()' });
        await this.audit(manager, actor.id, job.id, { action: 'job.update', details: { clientIdBefore: job.clientId, clientIdAfter: next.clientId } });
      }
      const view = await jobDetail(manager, await manager.findOneByOrFail(Job, { id: job.id }), true);
      await this.access.revalidate(manager, actor.identity, 'write');
      return view;
    });
  }
  async assign(identity: SessionIdentity | null, rawId: string, body: unknown) {
    const actor = await this.access.authorize(identity, 'write');
    const input = assignmentsInput(body);
    return (await this.database.get()).transaction(async manager => {
      const accounts = await this.access.lockAccounts(manager, actor.id, [input.supervisorId, ...input.technicianIds]);
      await this.access.revalidate(manager, actor.identity, 'write');
      const job = await this.lockedJob(manager, rawId);
      await this.access.revalidate(manager, actor.identity, 'write');
      this.mutableJob(job, input.version);
      eligible(accounts, input);
      const active = await manager.findBy(JobAssignment, { jobId: job.id, unassignedAt: IsNull() });
      const beforeSupervisor = active.find(a => a.role === 'supervisor')!.accountId;
      const beforeTechs = active.filter(a => a.role === 'technician').map(a => a.accountId);
      const added = input.technicianIds.filter(id => !beforeTechs.includes(id));
      const removed = beforeTechs.filter(id => !input.technicianIds.includes(id));
      if (beforeSupervisor !== input.supervisorId || added.length || removed.length) {
        const retiring = active.filter(a => a.role === 'supervisor' ? a.accountId !== input.supervisorId : removed.includes(a.accountId));
        if (retiring.length) await manager.query(`UPDATE public.job_assignments SET unassigned_at=clock_timestamp(),unassigned_by=$1
          WHERE id=ANY($2::int[])`, [actor.id, retiring.map(a => a.id)]);
        await this.insertMembers(manager, job.id, actor.id, beforeSupervisor === input.supervisorId ? null : input.supervisorId, added);
        await manager.update(Job, job.id, { version: job.version + 1, updatedAt: () => 'clock_timestamp()' });
        await this.audit(manager, actor.id, job.id, { action: 'job.assign', details: { supervisorIdBefore: beforeSupervisor,
          supervisorIdAfter: input.supervisorId, addedTechnicianIds: sort(added), removedTechnicianIds: sort(removed) } });
      }
      const view = await jobDetail(manager, await manager.findOneByOrFail(Job, { id: job.id }), true);
      await this.access.revalidate(manager, actor.identity, 'write');
      return view;
    });
  }
  async get(identity: SessionIdentity | null, rawId: string) {
    const actor = await this.access.authorize(identity, 'read');
    const id = jobId(rawId);
    if (!id) throw new AuthError('NOT_FOUND');
    return (await this.database.get()).transaction('REPEATABLE READ', async manager => {
      await this.access.revalidate(manager, actor.identity, 'read');
      const qb = manager.createQueryBuilder(Job, 'j').where('j.id=:id', { id });
      if (scoped(actor.role)) qb.andWhere(`EXISTS(SELECT 1 FROM public.job_assignments a WHERE a.job_id=j.id AND a.account_id=:actorId AND a.role=:role AND a.unassigned_at IS NULL)`, { actorId: actor.id, role: actor.role });
      const job = await qb.getOne();
      if (!job) throw new AuthError('NOT_FOUND');
      return jobDetail(manager, job, ['management', 'supervisor', 'technician'].includes(actor.role));
    });
  }
  async list(identity: SessionIdentity | null, query: unknown, agenda = false) {
    const actor = await this.access.authorize(identity, agenda ? 'agenda' : 'read', query);
    const input = agenda ? agendaQueryInput(query) : jobsQueryInput(query);
    requireInterval(input.from, input.to, 'query.to');
    return (await this.database.get()).transaction('REPEATABLE READ', async manager => {
      await this.access.revalidate(manager, actor.identity, agenda ? 'agenda' : 'read', query);
      const qb = manager.createQueryBuilder(Job, 'j')
        .innerJoin(Client, 'cl', 'cl.id=j.client_id').innerJoin(Party, 'p', 'p.id=cl.party_id');
      const assignment = (id: number, role: string | null, suffix: string) => qb.andWhere(`EXISTS(SELECT 1 FROM public.job_assignments a
        WHERE a.job_id=j.id AND a.account_id=:aid${suffix} ${role ? `AND a.role=:arole${suffix}` : ''}
        AND a.unassigned_at IS NULL)`, { [`aid${suffix}`]: id, ...(role ? { [`arole${suffix}`]: role } : {}) });
      if (scoped(actor.role)) assignment(actor.id, actor.role, 'scope');
      if ('accountId' in input && input.accountId) {
        const [account] = await manager.query('SELECT role FROM public.accounts WHERE id=$1 AND is_active AND role IN (\'supervisor\',\'technician\')', [input.accountId]);
        if (!account) invalid('query.accountId');
        // Management selects every retained current assignment, even across an account role change.
        assignment(input.accountId, null, 'selected');
      }
      if ('supervisorId' in input && input.supervisorId) assignment(input.supervisorId, 'supervisor', 'supervisor');
      if ('technicianId' in input && input.technicianId) assignment(input.technicianId, 'technician', 'technician');
      if (input.status) qb.andWhere('j.status=:status', { status: input.status });
      if (input.from) qb.andWhere('j.end_date>=:from', { from: input.from });
      if (input.to) qb.andWhere('j.start_date<=:to', { to: input.to });
      if ('clientId' in input && input.clientId) qb.andWhere('j.client_id=:clientId', { clientId: input.clientId });
      if ('q' in input && input.q) qb.andWhere('(j.job_code ILIKE :q OR j.name ILIKE :q OR p.legal_name ILIKE :q)', { q: literalLike(input.q) });
      const total = await qb.getCount();
      const supervisor = !agenda && ['management', 'supervisor'].includes(actor.role);
      if (supervisor) qb.leftJoin(JobAssignment, 's', "s.job_id=j.id AND s.role='supervisor' AND s.unassigned_at IS NULL").leftJoin(Account, 'sa', 'sa.id=s.account_id');
      if (!agenda) qb.leftJoin('(SELECT id,job_id FROM public.job_budgets WHERE linked_version_id IS NOT NULL)',
        'b', 'b.job_id=j.id');
      const rows = await qb.select(['j.id AS id', 'j.job_code AS "jobCode"', 'j.name AS name', 'j.location AS location',
        'j.client_id AS "clientId"', 'p.legal_name AS "clientName"', 'j.start_date::text AS "startDate"', 'j.end_date::text AS "endDate"', 'j.status AS status',
        ...(!agenda ? ['j.version AS version', 'b.id AS "budgetId"'] : []), ...(supervisor ? ['sa.id AS "supervisorId"', 'sa.display_name AS "supervisorName"'] : [])])
        .orderBy("CASE WHEN j.status='en_proceso' THEN 0 ELSE 1 END", 'ASC').addOrderBy('j.start_date', 'ASC').addOrderBy('j.id', 'ASC')
        .limit(input.limit).offset(input.offset).getRawMany();
      return { items: rows.map(({ clientId, clientName, supervisorId, supervisorName, ...row }) => ({ ...row,
        client: { id: clientId, name: clientName }, ...(!agenda ? { budget: null } : {}),
        ...(supervisor ? { supervisor: { id: supervisorId, displayName: supervisorName } } : {}) })), total, limit: input.limit, offset: input.offset };
    });
  }
  async assignable(identity: SessionIdentity | null, query: unknown) {
    const actor = await this.access.authorize(identity, 'write');
    const input = assignableQueryInput(query);
    return (await this.database.get()).transaction('REPEATABLE READ', async manager => {
      await this.access.revalidate(manager, actor.identity, 'write');
      const qb = manager.createQueryBuilder().from(Account, 'a').where('a.is_active AND a.role=:role', { role: input.role });
      if (input.q) qb.andWhere('a.display_name ILIKE :q', { q: literalLike(input.q) });
      const [{ total }] = await qb.clone().select('count(*)::int', 'total').getRawMany();
      const items = await qb.select(['a.id AS id', 'a.display_name AS "displayName"', 'a.role AS role'])
        .orderBy('a.display_name', 'ASC').addOrderBy('a.id', 'ASC').limit(input.limit).offset(input.offset).getRawMany();
      return { items, total, limit: input.limit, offset: input.offset };
    });
  }
}
