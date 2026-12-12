import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import type { AuditEvent } from '../audit/audit-event';
import { Account } from '../auth/account.entity';
import { activeSession } from '../auth/active-session';
import { AuthError } from '../auth/auth.error';
import type { SessionIdentity } from '../auth/session-token';
import { DatabaseService } from '../database/database.service';
import { RequestValidationError } from '../http/request-validation.error';
import { Job } from '../jobs/job.entity';
import { jobId } from '../jobs/jobs-input';
import { JobsError } from '../jobs/jobs.error';
import {
  budgetDecisionInput, budgetQuery, budgetVersionInput, createBudgetInput, priceBudget, reviseBudgetInput, updateBudgetInput,
} from './budget-input';
import { BudgetsError } from './budgets.error';

type Action = Extract<AuditEvent, { module: 'budgets' }>['action'];
type Status = 'draft' | 'sent' | 'approved' | 'rejected';
type Price = ReturnType<typeof priceBudget>;
type Decision = { actorId: number; decidedAt: string; outcome: 'approve' | 'reject'; reason: string | null };
type Version = Price & { id: number; budgetId: number; number: number; version: number; status: Status;
  currency: 'CLP'; sentAt: string | null; decision: Decision | null };
type Budget = { id: number; referenceJobId: number; clientId: number; jobId: number | null;
  latestVersionId: number; approvedVersionId: number | null; linkedVersionId: number | null; versionIds: number[] };
type LockedBudget = { id: number; jobId: number; linkedVersionId: number | null };

function routeId(raw: string) {
  const id = jobId(raw);
  if (!id) throw new AuthError('NOT_FOUND');
  return id;
}

const columns = ['lines', 'subtotal', 'discount_rate', 'discount_amount', 'net_subtotal', 'vat_rate', 'vat_amount', 'total'];
const values = (price: Price) => [JSON.stringify(price.lines), price.subtotal, price.discountRate,
  price.discountAmount, price.netSubtotal, price.vatRate, price.vatAmount, price.total];
const timestamp = (field: 'sent_at' | 'decided_at') => `to_char(${field} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const versionView = `id, budget_id AS "budgetId", number, version, status, 'CLP' AS currency, lines,
  subtotal::text, discount_rate::text AS "discountRate", discount_amount::text AS "discountAmount",
  net_subtotal::text AS "netSubtotal", vat_rate::text AS "vatRate", vat_amount::text AS "vatAmount", total::text,
  ${timestamp('sent_at')} AS "sentAt", CASE WHEN decided_at IS NOT NULL THEN jsonb_build_object(
    'actorId', decided_by, 'decidedAt', ${timestamp('decided_at')}, 'reason', decision_reason,
    'outcome', CASE status WHEN 'approved' THEN 'approve' ELSE 'reject' END) END AS decision`;

async function getVersion(manager: EntityManager, budgetId: number, versionId: number) {
  const [result] = await manager.query<Version[]>(`SELECT ${versionView} FROM public.job_budget_versions
    WHERE budget_id=$1 AND id=$2`, [budgetId, versionId]);
  if (!result) throw new AuthError('NOT_FOUND');
  return result;
}

async function getBudget(manager: EntityManager, field: 'id' | 'job_id', value: number): Promise<Budget> {
  const [row] = await manager.query<Omit<Budget, 'latestVersionId'>[]>(`
    SELECT b.id, b.job_id AS "referenceJobId", b.client_id AS "clientId", b.linked_version_id AS "linkedVersionId",
      CASE WHEN b.linked_version_id IS NOT NULL THEN b.job_id END AS "jobId",
      v.ids AS "versionIds", v.approved AS "approvedVersionId"
    FROM public.job_budgets b CROSS JOIN LATERAL (
      SELECT array_agg(id ORDER BY number) AS ids,
        (array_agg(id ORDER BY number DESC) FILTER (WHERE status='approved'))[1] AS approved
      FROM public.job_budget_versions WHERE budget_id=b.id
    ) v WHERE b.${field}=$1`, [value]);
  if (!row) throw new AuthError('NOT_FOUND');
  return { ...row, latestVersionId: row.versionIds[row.versionIds.length - 1] };
}

async function latestVersion(manager: EntityManager, budgetId: number, approvedOnly = false) {
  const [row] = await manager.query<Pick<Version, 'id' | 'number' | 'status'>[]>(`SELECT id,number,status
    FROM public.job_budget_versions WHERE budget_id=$1 ${approvedOnly ? "AND status='approved'" : ''}
    ORDER BY number DESC LIMIT 1`, [budgetId]);
  return row;
}

function expectState(version: Version, state: Status) {
  if (version.status !== state) throw new BudgetsError('BUDGET_STATE_CONFLICT');
}

@Injectable()
export class BudgetsService {
  constructor(private readonly database: DatabaseService, private readonly outbox: AuditOutboxService) {}

  private async access<T>(identity: SessionIdentity | null, write: boolean,
    run: (manager: EntityManager, actorId: number, confirm: () => Promise<void>) => Promise<T>) {
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    const db = await this.database.get();
    return db.transaction(write ? 'READ COMMITTED' : 'REPEATABLE READ', async manager => {
      const account = await manager.findOne(Account, { where: { id: identity.accountId }, lock: { mode: 'pessimistic_read' } });
      const confirm = async () => {
        const session = await activeSession(manager, identity, account, false);
        if (session.user.role !== 'finance') throw new AuthError('FORBIDDEN');
      };
      await confirm();
      const result = await run(manager, identity.accountId, confirm);
      if (write) await confirm();
      return result;
    });
  }

  private async lockJob(manager: EntityManager, id: number, confirm: () => Promise<void>) {
    const job = await manager.findOne(Job, { where: { id }, lock: { mode: 'pessimistic_write' } });
    await confirm();
    if (!job) throw new AuthError('NOT_FOUND');
    if (job.status === 'finalizada') throw new JobsError('JOB_CLOSED');
    return job;
  }

  private async lockBudget(manager: EntityManager, rawId: string, confirm: () => Promise<void>) {
    const id = routeId(rawId);
    const [ref] = await manager.query<{ jobId: number }[]>('SELECT job_id AS "jobId" FROM public.job_budgets WHERE id=$1', [id]);
    if (!ref) throw new AuthError('NOT_FOUND');
    // D3 and D12 acquire the same job lock before reading or changing its financial references.
    await this.lockJob(manager, ref.jobId, confirm);
    const [budget] = await manager.query<LockedBudget[]>(`SELECT id,job_id AS "jobId",linked_version_id AS "linkedVersionId"
      FROM public.job_budgets WHERE id=$1 FOR UPDATE`, [id]);
    if (!budget) throw new AuthError('NOT_FOUND');
    return budget;
  }

  private async audit(manager: EntityManager, actorId: number, budget: Pick<LockedBudget, 'id' | 'jobId'>, versionId: number, action: Action) {
    await this.outbox.insert(manager, { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: actorId },
      module: 'budgets', entity: 'budget', recordId: budget.id, action, outcome: 'success', details: { jobId: budget.jobId, versionId } });
  }

  private async draft(manager: EntityManager, budgetId: number, number: number, price: Price) {
    const [version] = await manager.query<Version[]>(`INSERT INTO public.job_budget_versions
      (budget_id,number,${columns.join(',')}) VALUES ($1,$2,${columns.map((_, i) => '$' + (i + 3)).join(',')})
      RETURNING ${versionView}`, [budgetId, number, ...values(price)]);
    return version;
  }

  byJob(identity: SessionIdentity | null, query: unknown) {
    return this.access(identity, false, manager => getBudget(manager, 'job_id', budgetQuery(query).jobId));
  }

  get(identity: SessionIdentity | null, rawId: string) {
    return this.access(identity, false, manager => getBudget(manager, 'id', routeId(rawId)));
  }

  version(identity: SessionIdentity | null, rawId: string, rawVersionId: string) {
    return this.access(identity, false, manager => getVersion(manager, routeId(rawId), routeId(rawVersionId)));
  }

  create(identity: SessionIdentity | null, body: unknown) {
    return this.access(identity, true, async (manager, actorId, confirm) => {
      const input = createBudgetInput(body);
      const job = await this.lockJob(manager, input.jobId, confirm);
      if (job.clientId !== input.clientId) throw new RequestValidationError([{ field: 'clientId', code: 'OUT_OF_RANGE' }]);
      const [budget] = await manager.query<Pick<LockedBudget, 'id' | 'jobId'>[]>(`INSERT INTO public.job_budgets (job_id,client_id)
        VALUES ($1,$2) ON CONFLICT (job_id) DO NOTHING RETURNING id,job_id AS "jobId"`, [job.id, input.clientId]);
      if (!budget) throw new BudgetsError('BUDGET_ALREADY_EXISTS');
      const version = await this.draft(manager, budget.id, 1, priceBudget(input));
      await this.audit(manager, actorId, budget, version.id, 'budget.create');
      return { budget: await getBudget(manager, 'id', budget.id), version };
    });
  }

  revise(identity: SessionIdentity | null, rawId: string, body: unknown) {
    return this.access(identity, true, async (manager, actorId, confirm) => {
      const input = reviseBudgetInput(body);
      const budget = await this.lockBudget(manager, rawId, confirm);
      const latest = await latestVersion(manager, budget.id);
      if (latest.id !== input.baseVersionId) throw new JobsError('VERSION_CONFLICT');
      if (latest.status !== 'approved' && latest.status !== 'rejected') throw new BudgetsError('BUDGET_STATE_CONFLICT');
      const version = await this.draft(manager, budget.id, latest.number + 1, priceBudget(input));
      await this.audit(manager, actorId, budget, version.id, 'budget.revise');
      return { budget: await getBudget(manager, 'id', budget.id), version };
    });
  }

  update(identity: SessionIdentity | null, rawId: string, rawVersionId: string, body: unknown) {
    return this.change(identity, rawId, rawVersionId, updateBudgetInput, body, async (manager, version, input) => {
      expectState(version, 'draft');
      const price = priceBudget(input);
      await manager.query(`UPDATE public.job_budget_versions SET version=version+1,
        ${columns.map((column, i) => column + '=$' + (i + 2)).join(',')} WHERE id=$1`, [version.id, ...values(price)]);
      return 'budget.update';
    });
  }

  send(identity: SessionIdentity | null, rawId: string, rawVersionId: string, body: unknown) {
    return this.change(identity, rawId, rawVersionId, budgetVersionInput, body, async (manager, version) => {
      expectState(version, 'draft');
      await manager.query("UPDATE public.job_budget_versions SET version=version+1,status='sent',sent_at=clock_timestamp() WHERE id=$1", [version.id]);
      return 'budget.send';
    });
  }

  decide(identity: SessionIdentity | null, rawId: string, rawVersionId: string, body: unknown) {
    return this.change(identity, rawId, rawVersionId, budgetDecisionInput, body, async (manager, version, input, actorId) => {
      expectState(version, 'sent');
      await manager.query(`UPDATE public.job_budget_versions SET version=version+1,status=$2,decided_by=$3,
        decision_reason=$4,decided_at=clock_timestamp() WHERE id=$1`,
      [version.id, input.decision === 'approve' ? 'approved' : 'rejected', actorId, input.reason ?? null]);
      return input.decision === 'approve' ? 'budget.approve' : 'budget.reject';
    });
  }

  private change<T extends { version: number }>(identity: SessionIdentity | null, rawId: string, rawVersionId: string,
    parse: (body: unknown) => T, body: unknown,
    change: (manager: EntityManager, version: Version, input: T, actorId: number) => Promise<Action>) {
    return this.access(identity, true, async (manager, actorId, confirm) => {
      const input = parse(body);
      const budget = await this.lockBudget(manager, rawId, confirm);
      const version = await getVersion(manager, budget.id, routeId(rawVersionId));
      if (version.version !== input.version || (await latestVersion(manager, budget.id)).id !== version.id) {
        throw new JobsError('VERSION_CONFLICT');
      }
      const action = await change(manager, version, input, actorId);
      await this.audit(manager, actorId, budget, version.id, action);
      return getVersion(manager, budget.id, version.id);
    });
  }

  link(identity: SessionIdentity | null, rawId: string, rawVersionId: string, body: unknown) {
    return this.access(identity, true, async (manager, actorId, confirm) => {
      const input = budgetVersionInput(body);
      const budget = await this.lockBudget(manager, rawId, confirm);
      const version = await getVersion(manager, budget.id, routeId(rawVersionId));
      if (version.version !== input.version) throw new JobsError('VERSION_CONFLICT');
      expectState(version, 'approved');
      if ((await latestVersion(manager, budget.id, true)).id !== version.id) throw new JobsError('VERSION_CONFLICT');
      if (budget.linkedVersionId === version.id) throw new BudgetsError('BUDGET_STATE_CONFLICT');
      await manager.query('UPDATE public.job_budgets SET linked_version_id=$2 WHERE id=$1', [budget.id, version.id]);
      await this.audit(manager, actorId, budget, version.id, 'budget.link');
      return getBudget(manager, 'id', budget.id);
    });
  }
}
