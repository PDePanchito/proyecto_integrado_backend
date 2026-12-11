import { Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { AuthError } from '../auth/auth.error';
import { AuthService } from '../auth/auth.service';
import type { SessionIdentity } from '../auth/session-token';
import { DatabaseService } from '../database/database.service';
import { FilesService } from '../files/files.service';
import { File } from '../files/file.entity';
import { RequestValidationError } from '../http/request-validation.error';
import { Item } from '../items/item.entity';
import { Job } from '../jobs/job.entity';
import { JobsAccessService } from '../jobs/jobs-access.service';
import { defaultWorkAccess } from '../jobs/default-work-access';
import type { WorkActor } from '../jobs/work-access.port';
import { JobsError } from '../jobs/jobs.error';
import { jobId, jobKeyInput } from '../jobs/jobs-input';
import { emptyQuery } from '../audit/audit-input';
import { ServiceSheet, ServiceSheetMaterial, ServiceSheetPhoto, ServiceSheetVersion } from './service-sheet.entity';
import { ServiceSheetsError } from './service-sheets.error';
import { ServiceSheetsRepository } from './service-sheets.repository';
import { draftInput, mergeDraft, optionsQuery, patchSheetInput, sheetsPage, submissionInput, submitSheetInput } from './service-sheets-input';
import { serviceSheetCatalog } from './service-sheet-catalog';
import { sheetSummary, sheetView, type ScopedSheet, versionEvidenceView, versionView } from './service-sheets-view';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(k => JSON.stringify(k) + ':' + canonical(Reflect.get(value, k))).join(',') + '}';
  return JSON.stringify(value) ?? 'undefined';
}
function permit(role: string, write: boolean) {
  if (!(write ? ['technician'] : ['management', 'supervisor', 'technician']).includes(role)) throw new AuthError('FORBIDDEN');
}
function id(raw: string) { const value = jobId(raw); if (!value) throw new AuthError('NOT_FOUND'); return value; }
function invalid(field: string): never { throw new RequestValidationError([{ field, code: 'OUT_OF_RANGE' }]); }
@Injectable()
export class ServiceSheetsService {
  private readonly repository = new ServiceSheetsRepository();
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService,
    private readonly access: JobsAccessService, private readonly files: FilesService, private readonly outbox: AuditOutboxService) {}
  private async authorize(identity: SessionIdentity | null, write: boolean) {
    const { user } = await this.auth.session(identity, false);
    permit(user.role, write);
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    return { ...user, identity };
  }
  private async held(manager: EntityManager, identity: SessionIdentity, write: boolean) {
    const actor = await this.access.revalidate(manager, identity, 'read');
    permit(actor.role, write); return actor;
  }
  private async job(manager: EntityManager, actor: WorkActor, jobId: number, write = false) {
    const row = await manager.findOne(Job, { where: { id: jobId }, ...(write && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!row || !await defaultWorkAccess.canAccessWork(actor, jobId, manager)) throw new AuthError('NOT_FOUND');
    return row;
  }
  private async sheet(manager: EntityManager, actor: WorkActor, sheetId: number) {
    const [sheet]: ScopedSheet[] = await manager.query(`SELECT id,job_id,author_id,version FROM public.service_sheets WHERE id=$1
      AND ($2::text<>'technician' OR author_id=$3)`, [sheetId, actor.role, actor.id]);
    if (!sheet) throw new AuthError('NOT_FOUND');
    await this.job(manager, actor, sheet.job_id);
    return sheet;
  }
  private async validateMaterials(manager: EntityManager, materials: ReturnType<typeof draftInput>['materials']) {
    for (const line of [...materials].sort((a, b) => a.itemId - b.itemId)) {
      const item = await manager.findOne(Item, { where: { id: line.itemId }, lock: { mode: 'pessimistic_read' } });
      const index = materials.indexOf(line);
      if (!item?.isActive) invalid(`materials.${index}.itemId`);
      if (item.unit !== line.unit) invalid(`materials.${index}.unit`);
    }
  }
  private async validateDraft(manager: EntityManager, actor: WorkActor & { identity: SessionIdentity }, jobId: number,
    versionId: number, input: ReturnType<typeof draftInput>, submitting = false) {
    await this.validateMaterials(manager, input.materials);
    const fileIds = [...input.photoFileIds, ...(input.signatureFileId === null ? [] : [input.signatureFileId])];
    const files = await this.files.requireUsableFiles(manager, actor, jobId, fileIds).catch(error => {
      if (error instanceof RequestValidationError) throw new RequestValidationError(error.details.map(d => {
        const index = Number(d.field.split('.')[1]);
        return { ...d, field: index < input.photoFileIds.length ? `photoFileIds.${index}` : 'signatureFileId' };
      }));
      throw error;
    });
    await this.held(manager, actor.identity, true);
    await this.job(manager, actor, jobId);
    for (const file of files) {
      const photo = input.photoFileIds.indexOf(file.id), field = photo < 0 ? 'signatureFileId' : `photoFileIds.${photo}`;
      if ((submitting ? file.sheetId !== versionId : file.sheetId !== null && file.sheetId !== versionId)
        || (photo >= 0 && (file.kind !== 'photo' || !['before', 'during', 'after'].includes(file.slot)))) invalid(field);
      if (file.id === input.signatureFileId && (file.kind !== 'signature' || file.slot !== 'signature')) invalid('signatureFileId');
    }
    return files;
  }
  private async saveDraft(manager: EntityManager, actor: WorkActor & { identity: SessionIdentity }, jobId: number,
    versionId: number, input: ReturnType<typeof draftInput>, noOp = false) {
    const files = await this.validateDraft(manager, actor, jobId, versionId, input);
    if (noOp) return;
    for (const file of files.filter(file => file.sheetId === null)) {
      await manager.update(File, file.id, { sheetId: versionId });
      await this.outbox.insert(manager, { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: actor.id },
        module: 'files', entity: 'file', recordId: file.id, outcome: 'success', action: 'file.attach', details: { jobId, sheetId: versionId, slot: file.slot } });
    }
    const { materials, photoFileIds, ...fields } = input;
    await manager.update(ServiceSheetVersion, versionId, fields);
    await manager.delete(ServiceSheetMaterial, { versionId });
    await manager.delete(ServiceSheetPhoto, { versionId });
    if (materials.length) await manager.insert(ServiceSheetMaterial, materials.map(line => ({ ...line, versionId })));
    if (photoFileIds.length) await manager.insert(ServiceSheetPhoto, photoFileIds.map(fileId => ({ versionId, jobId, fileId })));
  }
  async create(identity: SessionIdentity | null, rawId: string, body: unknown, rawKey: unknown, query: unknown) {
    const actor = await this.authorize(identity, true), jobId = id(rawId);
    emptyQuery(query);
    const key = jobKeyInput(rawKey), operation = `POST /api/jobs/${jobId}/service-sheets`;
    const hash = createHash('sha256').update(operation + '\n' + canonical(body)).digest('hex');
    return (await this.database.get()).transaction(async manager => {
      await this.access.lockAccounts(manager, actor.id);
      await this.held(manager, actor.identity, true);
      await manager.query("SELECT pg_advisory_xact_lock(hashtext('service_sheets:' || $1::text),hashtext($2))", [actor.id, key]);
      const [receipt] = await manager.query('SELECT * FROM public.service_sheet_receipts WHERE actor_id=$1 AND key=$2', [actor.id, key]);
      if (receipt) {
        await this.job(manager, actor, receipt.response_body.jobId, true);
        await this.sheet(manager, actor, receipt.sheet_id);
        await this.held(manager, actor.identity, true);
        if (receipt.operation !== operation || receipt.request_hash !== hash) throw new JobsError('IDEMPOTENCY_KEY_REUSED');
        return { status: receipt.http_status, body: receipt.response_body, location: receipt.location };
      }
      const job = await this.job(manager, actor, jobId, true);
      await this.held(manager, actor.identity, true);
      if (job.status === 'finalizada') throw new JobsError('JOB_CLOSED');
      const input = draftInput(body);
      const sheet = await this.repository.createDraft(jobId, actor.id, manager), versionId = sheet.current_version_id;
      await this.saveDraft(manager, actor, jobId, versionId, input);
      const view = await sheetView(manager, sheet.id), location = `/api/service-sheets/${sheet.id}`;
      await this.outbox.insert(manager, { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: actor.id },
        module: 'service_sheets', entity: 'service_sheet', recordId: sheet.id, outcome: 'success', action: 'service_sheet.create', details: { jobId, versionId } });
      await manager.query(`INSERT INTO public.service_sheet_receipts(actor_id,key,sheet_id,operation,request_hash,http_status,response_body,location)
        VALUES($1,$2,$3,$4,$5,201,$6::jsonb,$7)`, [actor.id, key, sheet.id, operation, hash, JSON.stringify(view), location]);
      await this.held(manager, actor.identity, true);
      await this.job(manager, actor, jobId);
      return { status: 201, body: view, location };
    });
  }
  async patch(identity: SessionIdentity | null, rawId: string, body: unknown, query: unknown) {
    const actor = await this.authorize(identity, true), sheetId = id(rawId);
    emptyQuery(query);
    return (await this.database.get()).transaction(async manager => {
      await this.access.lockAccounts(manager, actor.id);
      await this.held(manager, actor.identity, true);
      // Discover only the job first; acquire business locks in job -> sheet -> version order.
      const scoped = await this.sheet(manager, actor, sheetId);
      const job = await this.job(manager, actor, scoped.job_id, true);
      await this.held(manager, actor.identity, true);
      if (job.status === 'finalizada') throw new JobsError('JOB_CLOSED');
      const sheet = await manager.findOneOrFail(ServiceSheet, { where: { id: sheetId }, lock: { mode: 'pessimistic_write' } });
      await manager.findOneOrFail(ServiceSheetVersion, { where: { id: sheet.currentVersionId }, lock: { mode: 'pessimistic_write' } });
      await this.held(manager, actor.identity, true);
      const patch = patchSheetInput(body);
      if (patch.expectedVersion !== sheet.version) throw new JobsError('VERSION_CONFLICT');
      const current = await versionView(manager, sheetId, sheet.currentVersionId);
      if (current.status !== 'draft') throw new ServiceSheetsError('SHEET_IMMUTABLE');
      const input = mergeDraft(patch, current);
      const normalized = (v: typeof input) => canonical({ ...v, materials: [...v.materials].sort((a, b) => a.itemId - b.itemId),
        photoFileIds: [...v.photoFileIds].sort((a, b) => a - b) });
      const stored = Object.fromEntries(Object.keys(input).map(key => [key, current[key]])) as typeof input;
      const noOp = normalized(input) === normalized(stored);
      await this.saveDraft(manager, actor, job.id, sheet.currentVersionId, input, noOp);
      if (!noOp) {
        const [{ at }] = await manager.query("SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS at");
        await manager.query('UPDATE public.service_sheets SET version=version+1,updated_at=$1 WHERE id=$2', [at, sheetId]);
        await manager.query('UPDATE public.service_sheet_versions SET updated_at=$1 WHERE id=$2', [at, sheet.currentVersionId]);
        await this.outbox.insert(manager, { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: actor.id },
          module: 'service_sheets', entity: 'service_sheet', recordId: sheetId, outcome: 'success', action: 'service_sheet.update',
          details: { jobId: job.id, versionId: sheet.currentVersionId, versionBefore: sheet.version, versionAfter: sheet.version + 1 } });
      }
      await this.held(manager, actor.identity, true);
      await this.job(manager, actor, job.id);
      return sheetView(manager, sheetId);
    });
  }
  async submit(identity: SessionIdentity | null, rawId: string, body: unknown, rawKey: unknown, query: unknown) {
    const actor = await this.authorize(identity, true), sheetId = id(rawId);
    emptyQuery(query);
    const key = jobKeyInput(rawKey), operation = `POST /api/service-sheets/${sheetId}/submit`;
    const hash = createHash('sha256').update(operation + '\n' + canonical(body)).digest('hex');
    return (await this.database.get()).transaction(async manager => {
      await this.access.lockAccounts(manager, actor.id);
      await this.held(manager, actor.identity, true);
      await manager.query("SELECT pg_advisory_xact_lock(hashtext('service_sheets:' || $1::text),hashtext($2))", [actor.id, key]);
      const [receipt] = await manager.query('SELECT * FROM public.service_sheet_receipts WHERE actor_id=$1 AND key=$2', [actor.id, key]);
      if (receipt) {
        await this.job(manager, actor, receipt.response_body.jobId, true);
        await this.sheet(manager, actor, receipt.sheet_id);
        await this.held(manager, actor.identity, true);
        if (receipt.operation !== operation || receipt.request_hash !== hash) throw new JobsError('IDEMPOTENCY_KEY_REUSED');
        return receipt.response_body;
      }
      const scoped = await this.sheet(manager, actor, sheetId);
      const job = await this.job(manager, actor, scoped.job_id, true);
      await this.held(manager, actor.identity, true);
      if (job.status === 'finalizada') throw new JobsError('JOB_CLOSED');
      const sheet = await manager.findOneOrFail(ServiceSheet, { where: { id: sheetId }, lock: { mode: 'pessimistic_write' } });
      await manager.findOneOrFail(ServiceSheetVersion, { where: { id: sheet.currentVersionId }, lock: { mode: 'pessimistic_write' } });
      await this.held(manager, actor.identity, true);
      const { expectedVersion } = submitSheetInput(body);
      if (expectedVersion !== sheet.version) throw new JobsError('VERSION_CONFLICT');
      const current = await versionView(manager, sheetId, sheet.currentVersionId);
      if (current.status !== 'draft') throw new ServiceSheetsError('SHEET_IMMUTABLE');
      const input = submissionInput(current), fileIds = [...input.photoFileIds, input.signatureFileId!];
      await this.validateDraft(manager, actor, job.id, sheet.currentVersionId, input, true);
      await manager.query('SELECT pg_advisory_xact_lock(1796083200, 1)');
      await this.held(manager, actor.identity, true);
      await this.job(manager, actor, job.id);
      const [{ at }] = await manager.query("SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS at");
      const [rate] = await manager.query('SELECT id FROM public.labor_rates WHERE effective_from<=$1::timestamptz ORDER BY effective_from DESC LIMIT 1', [at]);
      if (!rate) throw new ServiceSheetsError('LABOR_RATE_NOT_CONFIGURED');
      await this.files.markFilesImmutable(manager, fileIds, at);
      await manager.query(`UPDATE public.service_sheet_versions SET status='approved',submitted_at=$1,approved_at=$1,
        updated_at=$1,approval_origin='automatic' WHERE id=$2`, [at, sheet.currentVersionId]);
      await manager.query('UPDATE public.service_sheets SET version=version+1,updated_at=$1 WHERE id=$2', [at, sheetId]);
      const submissionEventId = randomUUID(), details = { jobId: job.id, versionId: sheet.currentVersionId };
      await this.outbox.insert(manager, { eventId: submissionEventId, occurredAt: new Date(at), actor: { kind: 'user', userId: actor.id },
        module: 'service_sheets', entity: 'service_sheet', recordId: sheetId, outcome: 'success', action: 'service_sheet.submit', details });
      await this.outbox.insert(manager, { eventId: randomUUID(), occurredAt: new Date(at), actor: { kind: 'system' },
        module: 'service_sheets', entity: 'service_sheet', recordId: sheetId, outcome: 'success', action: 'service_sheet.approve',
        details: { ...details, submissionEventId } });
      const view = await sheetView(manager, sheetId);
      await manager.query(`INSERT INTO public.service_sheet_receipts(actor_id,key,sheet_id,operation,request_hash,http_status,response_body)
        VALUES($1,$2,$3,$4,$5,200,$6::jsonb)`, [actor.id, key, sheetId, operation, hash, JSON.stringify(view)]);
      await this.held(manager, actor.identity, true);
      await this.job(manager, actor, job.id);
      return view;
    });
  }
  async correct(identity: SessionIdentity | null, rawId: string, body: unknown, rawKey: unknown, query: unknown) {
    const actor = await this.authorize(identity, true), sheetId = id(rawId);
    emptyQuery(query);
    const key = jobKeyInput(rawKey), operation = `POST /api/service-sheets/${sheetId}/corrections`;
    const hash = createHash('sha256').update(operation + '\n' + canonical(body)).digest('hex');
    return (await this.database.get()).transaction(async manager => {
      await this.access.lockAccounts(manager, actor.id);
      await this.held(manager, actor.identity, true);
      await manager.query("SELECT pg_advisory_xact_lock(hashtext('service_sheets:' || $1::text),hashtext($2))", [actor.id, key]);
      const [receipt] = await manager.query('SELECT * FROM public.service_sheet_receipts WHERE actor_id=$1 AND key=$2', [actor.id, key]);
      if (receipt) {
        await this.job(manager, actor, receipt.response_body.jobId, true);
        await this.sheet(manager, actor, receipt.sheet_id);
        await this.held(manager, actor.identity, true);
        if (receipt.operation !== operation || receipt.request_hash !== hash) throw new JobsError('IDEMPOTENCY_KEY_REUSED');
        return { status: receipt.http_status, body: receipt.response_body, location: receipt.location };
      }
      const scoped = await this.sheet(manager, actor, sheetId);
      const job = await this.job(manager, actor, scoped.job_id, true);
      await this.held(manager, actor.identity, true);
      if (job.status === 'finalizada') throw new JobsError('JOB_CLOSED');
      const sheet = await manager.findOneOrFail(ServiceSheet, { where: { id: sheetId }, lock: { mode: 'pessimistic_write' } });
      const current = await manager.findOneOrFail(ServiceSheetVersion, { where: { id: sheet.currentVersionId }, lock: { mode: 'pessimistic_write' } });
      await this.held(manager, actor.identity, true);
      await this.job(manager, actor, job.id);
      const { expectedVersion } = submitSheetInput(body);
      if (expectedVersion !== sheet.version) throw new JobsError('VERSION_CONFLICT');
      if (current.status !== 'approved') throw new ServiceSheetsError('SHEET_NOT_APPROVED');
      await this.validateMaterials(manager, (await versionView(manager, sheetId, current.id)).materials);
      await this.held(manager, actor.identity, true);
      await this.job(manager, actor, job.id);
      const details = { jobId: job.id, ...await this.repository.createCorrection(sheetId, manager) };
      await this.outbox.insert(manager, { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: actor.id },
        module: 'service_sheets', entity: 'service_sheet', recordId: sheetId, outcome: 'success', action: 'service_sheet.correct', details });
      const view = await sheetView(manager, sheetId), location = `/api/service-sheets/${sheetId}/versions/${details.versionId}`;
      await manager.query(`INSERT INTO public.service_sheet_receipts(actor_id,key,sheet_id,operation,request_hash,http_status,response_body,location)
        VALUES($1,$2,$3,$4,$5,201,$6::jsonb,$7)`, [actor.id, key, sheetId, operation, hash, JSON.stringify(view), location]);
      await this.held(manager, actor.identity, true);
      await this.job(manager, actor, job.id);
      return { status: 201, body: view, location };
    });
  }
  async options(identity: SessionIdentity | null, query: unknown) {
    const actor = await this.authorize(identity, false), { limit, offset, q = '' } = optionsQuery(query);
    return (await this.database.get()).transaction('REPEATABLE READ', async manager => {
      await this.held(manager, actor.identity, false);
      const scope = 'is_active AND (strpos(lower(item_code),lower($1))>0 OR strpos(lower(name),lower($1))>0)';
      const [{ total }] = await manager.query(`SELECT count(*)::int AS total FROM public.items WHERE ${scope}`, [q]);
      const items = await manager.query(`SELECT id,item_code AS "itemCode",name,unit FROM public.items WHERE ${scope}
        ORDER BY name ASC,id ASC LIMIT $2 OFFSET $3`, [q, limit, offset]);
      return { ...serviceSheetCatalog, units: ['UN', 'M'], materials: { items, total, limit, offset } };
    });
  }
  async read(identity: SessionIdentity | null, rawId: string, query: unknown, kind: 'list' | 'detail' | 'version' | 'evidence', rawVersion?: string) {
    const actor = await this.authorize(identity, false), resourceId = id(rawId);
    const page = kind === 'list' ? sheetsPage(query) : (emptyQuery(query), null);
    const versionId = kind === 'version' || kind === 'evidence' ? id(rawVersion!) : null;
    return (await this.database.get()).transaction('REPEATABLE READ', async manager => {
      await this.held(manager, actor.identity, false);
      if (page) {
        await this.job(manager, actor, resourceId);
        const scope = `s.job_id=$1 AND ($2::text<>'technician' OR s.author_id=$3)`, args = [resourceId, actor.role, actor.id];
        const [{ total }] = await manager.query(`SELECT count(*)::int AS total FROM public.service_sheets s WHERE ${scope}`, args);
        const items = await manager.query(`${sheetSummary} WHERE ${scope} ORDER BY s.created_at DESC,s.id DESC LIMIT $4 OFFSET $5`, [...args, page.limit, page.offset]);
        return { items, total, ...page };
      }
      const sheet = await this.sheet(manager, actor, resourceId);
      if (versionId !== null) {
        if (kind === 'evidence') return versionEvidenceView(manager, sheet, versionId);
        const version = await versionView(manager, resourceId, versionId);
        if (!version) throw new AuthError('NOT_FOUND');
        return version;
      }
      return sheetView(manager, resourceId);
    });
  }
}
