import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { before, after, describe, test } from 'node:test';
import { createRequire } from 'node:module';
import { ServiceSheetsRepository } from '../../dist/service-sheets/service-sheets.repository.js';
import { EntityManager } from 'typeorm';
import { harness, roles } from '../helpers/jobs-http.mjs';
import { AuditOutboxService } from '../../dist/audit/audit-outbox.service.js';
import { auditViews } from '../../dist/audit/audit-history-view.js';
import { auditEventSchema } from '../../dist/audit/audit-event.js';
import { CreateServiceSheetReceipts1796774400000 } from '../../dist/database/migrations/1796774400000-create-service-sheet-receipts.js';
let h;
before(async () => { h = await harness(); });
after(async () => {
  if (!h) return;
  await h.db.transaction(async m => {
    await m.query('ALTER TABLE public.service_sheet_photos DISABLE TRIGGER service_sheet_photos_history');
    await m.query('ALTER TABLE public.service_sheet_versions DISABLE TRIGGER service_sheet_versions_history');
    const ids = [Object.values(h.accounts).map(a => a.id)];
    await m.query("DELETE FROM public.audit_outbox WHERE payload->>'action'='service_sheet.approve' AND payload #>> '{details,jobId}' IN (SELECT job_id::text FROM public.service_sheets WHERE author_id=ANY($1::int[]))", ids);
    await m.query('ALTER TABLE public.labor_rates DISABLE TRIGGER labor_rates_immutable');
    await m.query('DELETE FROM public.labor_rates WHERE created_by=ANY($1::int[])', ids);
    await m.query('ALTER TABLE public.labor_rates ENABLE TRIGGER labor_rates_immutable');
    await m.query(`DELETE FROM public.service_sheet_photos WHERE version_id IN
      (SELECT v.id FROM public.service_sheet_versions v JOIN public.service_sheets s ON s.id=v.sheet_id WHERE s.author_id=ANY($1::int[]))`, ids);
    await m.query(`UPDATE public.service_sheet_versions SET signature_file_id=NULL WHERE signature_file_id IS NOT NULL
      AND sheet_id IN (SELECT id FROM public.service_sheets WHERE author_id=ANY($1::int[]))`, ids);
    await m.query('SET CONSTRAINTS ALL IMMEDIATE');
    await m.query('ALTER TABLE public.service_sheet_photos ENABLE TRIGGER service_sheet_photos_history');
    await m.query('ALTER TABLE public.service_sheet_versions ENABLE TRIGGER service_sheet_versions_history');
  });
  await h.cleanup();
});
const post = (job, body = {}, options = {}) => h.request('POST', `/jobs/${job.id}/service-sheets`, body, { role: 'technician', ...options });
const create = async (job, body, options) => h.success(await post(job, body, options), 201);
const get = (sheet, role = 'technician', path = '') => h.request('GET', `/service-sheets/${sheet.id}${path}`, undefined, { role });
const evidence = (sheet, role = 'technician', version = sheet.currentVersionId) => get(sheet, role, `/versions/${version}/evidence`);
const list = (job, role = 'technician', query = '') => h.request('GET', `/jobs/${job.id}/service-sheets${query}`, undefined, { role });
async function team() { return h.create({ technicianIds: [h.accounts.technician.id, h.accounts.technician2.id] }); }
async function upload(job, slot, role = 'technician') {
  const { image, demoPdf } = await import('../helpers/files.mjs');
  const form = new FormData(), uploadId = randomUUID();
  for (const [key, value] of Object.entries({ uploadId, slot, jobId: job.id })) form.append(key, String(value));
  form.append('file', new Blob([slot === 'document' ? demoPdf() : await image(slot === 'signature' ? 'png' : 'jpeg')]), 'demo');
  const response = await fetch(await h.app.getUrl() + '/api/files', { method: 'POST', headers: {
    cookie: h.cookies[role], origin: process.env.FRONTEND_ORIGIN, 'x-omega-request': '1' }, body: form });
  return { file: await h.success(response, 201), form };
}
const pathVariants = path => [path + '/', path.toUpperCase(), path.replaceAll('jobs', 'Jobs')
  .replaceAll('service-sheets', 'Service-Sheets').replaceAll('versions', 'Versions') + '/'];

test('D2 role/session matrix precedes input/lookup, including expired/revoked/inactive accounts', async () => {
  const job = await team(), sheet = await create(job);
  for (const role of roles) {
    if (role !== 'technician') await h.error(await post({ id: 'bad' }, { unexpected: true }, { role }), 403, 'FORBIDDEN');
    for (const path of [`/service-sheets/${sheet.id}`, `/service-sheets/${sheet.id}/versions/${sheet.currentVersionId}`,
      `/service-sheets/${sheet.id}/versions/${sheet.currentVersionId}/evidence`, `/jobs/${job.id}/service-sheets`]) {
      const response = await h.request('GET', path, undefined, { role });
      if (['management', 'supervisor', 'technician'].includes(role)) await h.success(response);
      else await h.error(response, 403, 'FORBIDDEN');
    }
  }
  await h.error(await post(job, {}, { cookie: '' }), 401, 'SESSION_REQUIRED');
  await h.error(await h.request('GET', '/service-sheets/bad?wrong=1', undefined, { cookie: '' }), 401, 'SESSION_REQUIRED');
  const actor = h.accounts.technician2.id;
  await h.db.query("UPDATE public.auth_sessions SET started_at=clock_timestamp()-interval '32 minutes',last_activity_at=clock_timestamp()-interval '31 minutes' WHERE account_id=$1", [actor]);
  await h.error(await post(job, {}, { role: 'technician2' }), 401, 'SESSION_REQUIRED'); await h.login('technician2');
  await h.db.query('UPDATE public.auth_sessions SET revoked_at=clock_timestamp() WHERE account_id=$1', [actor]);
  await h.error(await list(job, 'technician2'), 401, 'SESSION_REQUIRED'); await h.login('technician2');
  await h.db.query('UPDATE public.accounts SET is_active=false WHERE id=$1', [actor]);
  await h.error(await post(job, {}, { role: 'technician2' }), 401, 'SESSION_REQUIRED');
  await h.db.query('UPDATE public.accounts SET is_active=true WHERE id=$1', [actor]); await h.login('technician2');
});
test('D2 transport enforces exact origin, marker, JSON, size, empty GET and strict queries', async () => {
  const job = await team(), sheet = await create(job);
  for (const headers of [{ origin: 'https://evil.example.test' }, { origin: process.env.FRONTEND_ORIGIN + '/' }, { 'x-omega-request': '' }]) {
    await h.error(await post(job, {}, { headers }), 403, 'REQUEST_ORIGIN_REJECTED');
  }
  await h.error(await post(job, {}, { headers: { 'content-type': 'text/plain' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
  await h.error(await post(job, '{', { raw: true }), 400, 'BAD_REQUEST');
  await h.error(await post(job, { description: 'a'.repeat(102401) }), 413, 'PAYLOAD_TOO_LARGE');
  await h.error(await post(job, [], {}), 400, 'VALIDATION_FAILED', 'body', 'INVALID_TYPE');
  await h.error(await post(job, {}, { headers: { 'idempotency-key': '' } }), 400, 'VALIDATION_FAILED', 'Idempotency-Key', 'INVALID_FORMAT');
  await h.error(await fetch(await h.app.getUrl() + `/api/jobs/${job.id}/service-sheets`, { method: 'POST',
    headers: { origin: process.env.FRONTEND_ORIGIN, 'x-omega-request': '1', 'content-type': 'application/json', cookie: h.cookies.technician }, body: '{}' }),
  400, 'VALIDATION_FAILED', 'Idempotency-Key', 'REQUIRED');
  await h.success(await post(job, {}, { headers: { 'content-type': 'application/json; charset=utf-8' } }), 201);
  for (const query of ['?limit=0', '?limit=101', '?offset=-1', '?offset=2147483648', '?limit=1&limit=2', '?limit[x]=1', '?q=x']) {
    const response = await list(job, 'technician', query); assert.equal(response.status, 400); assert.equal((await response.json()).code, 'VALIDATION_FAILED');
  }
  await h.error(await get(sheet, 'technician', '?limit=1'), 400, 'VALIDATION_FAILED', 'query', 'UNEXPECTED_PARAMETER');
  const req = await import('node:http');
  await new Promise((resolve, reject) => {
    const r = req.request(h.app.getHttpServer().address() && `http://127.0.0.1:${h.app.getHttpServer().address().port}/api/service-sheets/${sheet.id}`,
      { method: 'GET', headers: { cookie: h.cookies.technician, 'content-length': '2' } }, res => {
        assert.equal(res.statusCode, 400); assert.equal(res.headers['cache-control'], 'no-store'); res.resume(); res.on('end', resolve);
      }); r.on('error', reject); r.end('{}');
  });
});
test('D2 POST transport protects case/trailing-slash variants, including no-store on errors/replays', async () => {
  const job = await team();
  for (const path of pathVariants(`/jobs/${job.id}/service-sheets`)) {
    for (const headers of [{ origin: '' }, { 'x-omega-request': '' }, { origin: '', 'x-omega-request': '' }]) {
      await h.error(await h.request('POST', path, {}, { role: 'technician', headers }), 403, 'REQUEST_ORIGIN_REJECTED');
    }
    const headers = { cookie: h.cookies.technician, 'content-type': 'application/json', 'idempotency-key': randomUUID() };
    const missing = await fetch(await h.app.getUrl() + '/api' + path, { method: 'POST', headers, body: '{}' });
    assert.equal(missing.headers.get('cache-control'), 'no-store');
    await h.error(missing, 403, 'REQUEST_ORIGIN_REJECTED');
    await h.error(await h.request('POST', path, {}, { role: 'technician', headers: { 'content-type': 'text/plain' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    await h.error(await h.request('POST', path, '{', { role: 'technician', raw: true }), 400, 'BAD_REQUEST');
    await h.error(await h.request('POST', path, { description: 'a'.repeat(102401) }, { role: 'technician' }), 413, 'PAYLOAD_TOO_LARGE');
    const key = randomUUID(), sheet = await h.success(await h.request('POST', path, {}, { role: 'technician', key }), 201);
    const replay = await h.request('POST', path, {}, { role: 'technician', key });
    assert.equal(replay.headers.get('location'), `/api/service-sheets/${sheet.id}`);
    assert.deepEqual(await h.success(replay, 201), sheet);
  }
});
test('D2 all GET routes protect case/trailing-slash variants, errors and fixed/chunked bodies', async () => {
  const job = await team(), sheet = await create(job), base = await h.app.getUrl();
  for (const route of [`/jobs/${job.id}/service-sheets`, `/service-sheets/${sheet.id}`, `/service-sheets/${sheet.id}/versions/${sheet.currentVersionId}`]) {
    const expected = await h.success(await h.request('GET', route, undefined, { role: 'technician' }));
    for (const path of pathVariants(route)) {
      assert.deepEqual(await h.success(await h.request('GET', path, undefined, { role: 'technician' })), expected);
      await h.error(await h.request('GET', path, undefined, { cookie: '' }), 401, 'SESSION_REQUIRED');
      await h.error(await h.request('GET', path, undefined, { role: 'finance' }), 403, 'FORBIDDEN');
      await h.error(await h.request('GET', path.replace(/\d+/, '2147483647'), undefined, { role: 'technician' }), 404, 'NOT_FOUND');
      for (const bodyHeaders of [{ 'content-length': '2' }, { 'transfer-encoding': 'chunked' }]) {
        const response = await new Promise((resolve, reject) => {
          const req = httpRequest(new URL('/api' + path, base),
            { method: 'GET', headers: { cookie: h.cookies.technician, ...bodyHeaders } }, res => {
              let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk; });
              res.on('error', reject); res.on('end', () => resolve(new Response(body, { status: res.statusCode, headers: res.headers })));
            });
          req.on('error', reject); req.end('{}');
        });
        assert.equal(response.headers.get('cache-control'), 'no-store');
        await h.error(response, 400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');
      }
    }
  }
});
test('D2 creation returns exact default shapes, Location, UTC microseconds and does not extend session', async () => {
  const job = await team();
  const before = await h.db.query('SELECT last_activity_at FROM public.auth_sessions WHERE account_id=$1', [h.accounts.technician.id]);
  const response = await post(job), sheet = await h.success(response, 201), v = sheet.currentVersion;
  assert.equal(response.headers.get('location'), `/api/service-sheets/${sheet.id}`);
  assert.deepEqual(Object.keys(sheet).sort(), ['id', 'jobId', 'author', 'version', 'currentVersionId', 'versionIds', 'createdAt', 'updatedAt', 'currentVersion'].sort());
  assert.deepEqual(v, { id: sheet.currentVersionId, sheetId: sheet.id, number: 1, replacesVersionId: null, status: 'draft', serviceTypeId: null,
    checklistVersion: null, answers: [], description: null, hours: null, materials: [], photoFileIds: [], signatureFileId: null,
    createdAt: v.createdAt, updatedAt: v.updatedAt, submittedAt: null, approvedAt: null, approvalOrigin: null });
  assert.deepEqual(sheet.author, { id: h.accounts.technician.id, displayName: h.accounts.technician.displayName });
  assert.match(sheet.createdAt, /\.\d{6}Z$/); assert.match(v.createdAt, /\.\d{6}Z$/);
  assert.deepEqual(await h.success(await get(sheet)), sheet);
  assert.deepEqual(await h.success(await get(sheet, 'technician', `/versions/${v.id}`)), v);
  assert.deepEqual(await h.db.query('SELECT last_activity_at FROM public.auth_sessions WHERE account_id=$1', [h.accounts.technician.id]), before);
  const populated = await create(job, { hours: '999999999999999.999', description: '  Revisión\nDemo  ' });
  assert.equal(populated.currentVersion.hours, '999999999999999.999'); assert.equal(populated.currentVersion.description, 'Revisión\nDemo');
});
test('D2 assigned peer/non-author, former and foreign technicians/supervisors cannot discover sheets/history', async () => {
  const job = await team(), sheet = await create(job), foreign = await h.create({ technicianIds: [] });
  for (const role of ['technician2', 'supervisor2']) {
    await h.error(await get(sheet, role), 404, 'NOT_FOUND');
    await h.error(await get(sheet, role, `/versions/${sheet.currentVersionId}`), 404, 'NOT_FOUND');
  }
  await h.error(await post(foreign), 404, 'NOT_FOUND'); await h.error(await list(foreign), 404, 'NOT_FOUND');
  for (const value of ['01', '0', '-1', '2147483648', 'bad', '2147483647']) {
    await h.error(await get({ id: value }), 404, 'NOT_FOUND'); await h.error(await post({ id: value }), 404, 'NOT_FOUND');
  }
  const other = await create(job);
  await h.error(await get(sheet, 'technician', `/versions/${other.currentVersionId}`), 404, 'NOT_FOUND');
  await h.success(await h.request('PUT', `/jobs/${job.id}/assignments`, { version: 1, supervisorId: h.accounts.supervisor2.id, technicianIds: [h.accounts.technician2.id] }));
  await h.error(await get(sheet), 404, 'NOT_FOUND'); await h.error(await list(job), 404, 'NOT_FOUND'); await h.error(await get(sheet, 'supervisor'), 404, 'NOT_FOUND');
  await h.success(await get(sheet, 'management')); await h.success(await get(sheet, 'supervisor2'));
});
test('D2 list scopes BEFORE total/pagination with stable order and full totals on empty pages', async () => {
  const job = await team(), own = [await create(job), await create(job)];
  await create(job, {}, { role: 'technician2' });
  const result = await h.success(await list(job, 'technician', '?limit=1&offset=1'));
  assert.equal(result.total, 2); assert.equal(result.limit, 1); assert.equal(result.offset, 1); assert.equal(result.items[0].id, own[0].id);
  assert.deepEqual(Object.keys(result.items[0]).sort(), ['id', 'jobId', 'author', 'version', 'currentVersionId', 'status', 'createdAt', 'updatedAt'].sort());
  for (const role of ['management', 'supervisor']) assert.equal((await h.success(await list(job, role))).total, 3);
  assert.deepEqual(await h.success(await list(job, 'technician', '?offset=100')), { items: [], total: 2, limit: 20, offset: 100 });
  assert.equal((await h.success(await list(job, 'technician2'))).total, 1);
});
test('D2 idempotency canonical replay returns original result after edits/closure and rechecks assignment', async () => {
  const job = await team(), key = randomUUID(), body = { hours: '1', description: 'Demo' };
  const response = await post(job, body, { key: key.toUpperCase() }), sheet = await h.success(response, 201);
  await h.db.query("UPDATE public.service_sheet_versions SET description='Changed' WHERE id=$1", [sheet.currentVersionId]);
  await h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [job.id]);
  const replay = await post(job, { description: 'Demo', hours: '1' }, { key });
  assert.equal(replay.headers.get('location'), response.headers.get('location')); assert.deepEqual(await h.success(replay, 201), sheet);
  await h.error(await post(job, { hours: '1.000', description: 'Demo' }, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
  const other = await team(); await h.error(await post(other, body, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
  await h.error(await post(job), 409, 'JOB_CLOSED'); await h.success(await get(sheet));
  const foreign = await h.create({ technicianIds: [] }); await h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [foreign.id]);
  await h.error(await post(foreign), 404, 'NOT_FOUND');
  await h.db.query('UPDATE public.job_assignments SET unassigned_at=clock_timestamp(),unassigned_by=$1 WHERE job_id=$2 AND account_id=$3',
    [h.accounts.management.id, job.id, h.accounts.technician.id]);
  await h.error(await post(job, body, { key }), 404, 'NOT_FOUND');
});
test('D2 failures do not consume key; concurrent same/different intentions serialize and different keys create independently', async () => {
  const job = await team(), key = randomUUID();
  await h.error(await post(job, { hours: '-1' }, { key }), 400, 'VALIDATION_FAILED', 'hours', 'INVALID_FORMAT');
  const same = await Promise.all([post(job, {}, { key }), post(job, {}, { key })]);
  assert.deepEqual(await h.success(same[0], 201), await h.success(same[1], 201));
  const conflictKey = randomUUID(), responses = await Promise.all([post(job, { hours: '1' }, { key: conflictKey }), post(job, { hours: '2' }, { key: conflictKey })]);
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
  const conflict = responses.find(r => r.status === 409); assert.deepEqual(await conflict.json(), { code: 'IDEMPOTENCY_KEY_REUSED' });
  const different = await Promise.all([create(job), create(job)]); assert.notEqual(different[0].id, different[1].id);
  assert.equal((await h.success(await list(job))).total, 4);
});
test('D2 waits on job row and sees closure/assignment changes committed first', async () => {
  for (const revoke of [false, true]) {
    const job = await team(), runner = h.db.createQueryRunner(); await runner.startTransaction(); let response;
    try {
      const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
      await runner.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [job.id]);
      response = post(job);
      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        const [{ waiting }] = await h.db.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting', [pid]);
        if (waiting) { blocked = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.equal(blocked, true);
      if (revoke) await runner.query('UPDATE public.job_assignments SET unassigned_at=clock_timestamp(),unassigned_by=$1 WHERE job_id=$2 AND account_id=$3',
        [h.accounts.management.id, job.id, h.accounts.technician.id]);
      else await runner.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [job.id]);
      await runner.commitTransaction(); await h.error(await response, revoke ? 404 : 409, revoke ? 'NOT_FOUND' : 'JOB_CLOSED');
      assert.deepEqual(await h.db.query('SELECT id FROM public.service_sheets WHERE job_id=$1', [job.id]), []);
    } finally { if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); if (response) await response; }
  }
});
for (const stage of ['job lock', 'storage']) test(`D2 session expiry during ${stage} rolls back sheets, bindings, receipt and outbox`, async t => {
  const { FilesStorage } = await import('../../dist/files/storage/files-storage.js');
  const job = await team(), key = randomUUID(), photo = await upload(job, 'before'), signature = await upload(job, 'signature');
  const body = { photoFileIds: [photo.file.id], signatureFileId: signature.file.id };
  const snapshot = async () => ({
    sheets: await h.db.query('SELECT id FROM public.service_sheets WHERE job_id=$1', [job.id]),
    versions: await h.db.query('SELECT id FROM public.service_sheet_versions WHERE job_id=$1', [job.id]),
    photos: await h.db.query('SELECT file_id FROM public.service_sheet_photos WHERE job_id=$1', [job.id]),
    files: await h.db.query('SELECT id,sheet_id FROM public.files WHERE id=ANY($1::int[]) ORDER BY id', [[photo.file.id, signature.file.id]]),
    receipts: await h.db.query('SELECT key FROM public.service_sheet_receipts WHERE key=$1', [key]),
    outbox: await h.db.query("SELECT event_id FROM public.audit_outbox WHERE payload #>> '{details,jobId}'=$1 ORDER BY event_id", [String(job.id)]),
  });
  const before = await snapshot(), query = EntityManager.prototype.query;
  const runner = h.db.createQueryRunner(), reached = Promise.withResolvers(), resume = Promise.withResolvers();
  let elapsed = false, response;
  // As in inventory/Files, advance only authorization's database clock after the wait begins.
  const time = t.mock.method(EntityManager.prototype, 'query', async function (sql, ...args) {
    const result = await query.call(this, sql, ...args);
    return elapsed && sql === 'SELECT clock_timestamp() AS now' ? [{ now: new Date(Date.now() + 31 * 60000) }] : result;
  });
  const storage = h.app.get(FilesStorage), originalGet = storage.get;
  const read = stage === 'storage' && t.mock.method(storage, 'get', async function (...args) {
    reached.resolve(); await barrier(resume.promise, 'release barrier'); return originalGet.apply(this, args);
  });
  try {
    if (stage === 'job lock') {
      await runner.startTransaction();
      await runner.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [job.id]);
    }
    response = post(job, body, { key });
    if (stage === 'job lock') {
      const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        const [{ waiting }] = await h.db.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting', [pid]);
        if (waiting) { blocked = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.equal(blocked, true, 'The initially valid session must reach the job lock before expiring');
    } else await barrier(reached.promise, 'reach barrier');
    elapsed = true;
    if (runner.isTransactionActive) await runner.commitTransaction();
    resume.resolve();
    await h.error(await response, 401, 'SESSION_REQUIRED');
  } finally {
    resume.resolve();
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    if (response) await response;
    if (read) read.mock.restore();
    time.mock.restore();
  }
  assert.deepEqual(await snapshot(), before);
  const sheet = await create(job, body, { key });
  assert.deepEqual(sheet.currentVersion.photoFileIds, body.photoFileIds);
  assert.equal(sheet.currentVersion.signatureFileId, body.signatureFileId);
});
test('D2 minimized outbox event/history projection and atomic rollback with reusable key', async () => {
  const job = await team(), key = randomUUID(), outbox = h.app.get(AuditOutboxService), insert = outbox.insert;
  outbox.insert = async (manager, event) => { await insert.call(outbox, manager, event); if (event.module === 'service_sheets') throw Error('synthetic'); };
  try { await h.error(await post(job, {}, { key }), 500, 'INTERNAL_ERROR'); }
  finally { outbox.insert = insert; }
  assert.deepEqual(await h.db.query('SELECT id FROM public.service_sheets WHERE job_id=$1', [job.id]), []);
  assert.deepEqual(await h.db.query('SELECT key FROM public.service_sheet_receipts WHERE key=$1', [key]), []);
  const sheet = await create(job, {}, { key }); await create(job, {}, { key }); await h.success(await get(sheet));
  const rows = await h.db.query("SELECT payload FROM public.audit_outbox WHERE payload->>'module'='service_sheets' AND payload->>'recordId'=$1", [String(sheet.id)]);
  assert.equal(rows.length, 1);
  const event = auditEventSchema.parse({ ...rows[0].payload, occurredAt: new Date(rows[0].payload.occurredAt) });
  assert.equal(event.action, 'service_sheet.create'); assert.deepEqual(event.details, { jobId: job.id, versionId: sheet.currentVersionId });
  const [view] = await auditViews(h.db.manager, [event]);
  assert.deepEqual(view.record, { kind: 'service_sheet', id: sheet.id, label: null }); assert.equal(view.related[0].id, job.id);
  assert.equal(auditEventSchema.safeParse({ ...event, details: { ...event.details, description: 'PII' } }).success, false);
});
test('D2 receipt migration supports populated down/up and actor/sheet FKs', async () => {
  const job = await team(), sheet = await create(job), runner = h.db.createQueryRunner(), migration = new CreateServiceSheetReceipts1796774400000();
  await runner.startTransaction();
  try {
    const [receipt] = await runner.query('SELECT * FROM public.service_sheet_receipts WHERE sheet_id=$1', [sheet.id]); assert.ok(receipt);
    await migration.down(runner); await migration.up(runner);
    assert.deepEqual(await runner.query('SELECT * FROM public.service_sheet_receipts'), []);
    await assert.rejects(() => runner.query(`INSERT INTO public.service_sheet_receipts(actor_id,key,sheet_id,operation,request_hash,http_status,response_body)
      VALUES($1,$2,2147483647,'POST',repeat('a',64),201,'{}')`, [h.accounts.technician.id, randomUUID()]), e => e.driverError?.code === '23503');
  } finally { await runner.rollbackTransaction(); await runner.release(); }
});
test('D2 materials validate active items/current units and retain exact positive quantities without stock writes', async () => {
  const { Item } = await import('../../dist/items/item.entity.js');
  const item = await h.db.manager.save(Item, { itemCode: randomUUID().toUpperCase(), name: 'Material demo', unit: 'M', currentListPrice: '1.00' });
  try {
    const job = await team(), key = randomUUID();
    await h.error(await post(job, { materials: [{ itemId: item.id, unit: 'UN', quantity: '2' }] }, { key }), 400, 'VALIDATION_FAILED', 'materials.0.unit');
    await h.db.manager.update(Item, item.id, { isActive: false });
    await h.error(await post(job, { materials: [{ itemId: item.id, unit: 'M', quantity: '2' }] }, { key }), 400, 'VALIDATION_FAILED', 'materials.0.itemId');
    await h.db.manager.update(Item, item.id, { isActive: true });
    const sheet = await create(job, { materials: [{ itemId: item.id, unit: 'M', quantity: '2.125' }] }, { key });
    assert.deepEqual(sheet.currentVersion.materials, [{ itemId: item.id, unit: 'M', quantity: '2.125' }]);
    assert.deepEqual(await h.db.query('SELECT id FROM public.inventory_movements WHERE job_id=$1', [job.id]), []);
  } finally {
    await h.db.query('DELETE FROM public.service_sheet_materials WHERE item_id=$1', [item.id]); await h.db.manager.delete(Item, item.id);
  }
});
test('D2 evidence binds atomically and Files enforces author privacy before detail/content/list/replay', async () => {
  const { FilesStorage } = await import('../../dist/files/storage/files-storage.js');
  const job = await team();
  const photo = await upload(job, 'before'), signature = await upload(job, 'signature'), foreign = await upload(job, 'before', 'technician2');
  const key = randomUUID();
  await h.error(await post(job, { photoFileIds: [foreign.file.id] }, { key }), 400, 'VALIDATION_FAILED', 'photoFileIds.0');
  await h.error(await post(job, { signatureFileId: photo.file.id }, { key }), 400, 'VALIDATION_FAILED', 'signatureFileId');
  await h.error(await post(job, { photoFileIds: [signature.file.id] }, { key }), 400, 'VALIDATION_FAILED', 'photoFileIds.0');
  const storage = h.app.get(FilesStorage), originalGet = storage.get;
  storage.get = async () => null;
  try { await h.error(await post(job, { photoFileIds: [photo.file.id] }, { key }), 503, 'STORAGE_UNAVAILABLE'); }
  finally { storage.get = originalGet; }
  const outbox = h.app.get(AuditOutboxService), insert = outbox.insert;
  outbox.insert = async (manager, event) => { await insert.call(outbox, manager, event); if (event.module === 'service_sheets') throw Error('synthetic binding rollback'); };
  try { await h.error(await post(job, { photoFileIds: [photo.file.id], signatureFileId: signature.file.id }, { key }), 500, 'INTERNAL_ERROR'); }
  finally { outbox.insert = insert; }
  assert.deepEqual(await h.db.query('SELECT sheet_id FROM public.files WHERE id=ANY($1::int[]) ORDER BY id', [[photo.file.id, signature.file.id]]), [{ sheet_id: null }, { sheet_id: null }]);
  const sheet = await create(job, { photoFileIds: [photo.file.id], signatureFileId: signature.file.id }, { key });
  assert.deepEqual(sheet.currentVersion.photoFileIds, [photo.file.id]); assert.equal(sheet.currentVersion.signatureFileId, signature.file.id);
  assert.equal(JSON.stringify(sheet).includes('storageKey'), false);
  await h.error(await post(job, { photoFileIds: [photo.file.id] }), 400, 'VALIDATION_FAILED', 'photoFileIds.0');
  for (const suffix of ['', '/content']) await h.error(await h.request('GET', `/files/${photo.file.id}${suffix}`, undefined, { role: 'technician2' }), 404, 'NOT_FOUND');
  for (const role of ['technician', 'management', 'supervisor']) await h.success(await h.request('GET', `/files/${photo.file.id}`, undefined, { role }));
  const peer = await h.success(await h.request('GET', `/files?jobId=${job.id}&limit=1&offset=1`, undefined, { role: 'technician2' }));
  assert.deepEqual(peer, { items: [], total: 1, limit: 1, offset: 1 });
  const reupload = () => fetch(h.app.getHttpServer().address() && `http://127.0.0.1:${h.app.getHttpServer().address().port}/api/files`, {
    method: 'POST', headers: { cookie: h.cookies.technician, origin: process.env.FRONTEND_ORIGIN, 'x-omega-request': '1' }, body: photo.form });
  await h.success(await reupload(), 201);
  await h.success(await h.request('PUT', `/jobs/${job.id}/assignments`, { version: 1, supervisorId: h.accounts.supervisor.id, technicianIds: [h.accounts.technician2.id] }));
  await h.error(await reupload(), 404, 'NOT_FOUND');
  const events = await h.db.query("SELECT payload FROM public.audit_outbox WHERE payload->>'action'='file.attach' AND payload #>> '{details,sheetId}'=$1", [String(sheet.currentVersionId)]);
  assert.equal(events.length, 2);
});
test('D2 history returns preserved predecessors with exact instants, not only the current version', async () => {
  const job = await team(), sheet = await create(job), at = '2090-01-01T00:00:00.123456Z';
  let next;
  await h.db.transaction(async m => {
    await m.query("UPDATE public.service_sheet_versions SET status='approved',hours=3,submitted_at=$1,approved_at=$1,approval_origin='automatic' WHERE id=$2", [at, sheet.currentVersionId]);
    [next] = await m.query('INSERT INTO public.service_sheet_versions(sheet_id,job_id,number,replaces_version_id) VALUES($1,$2,2,$3) RETURNING id', [sheet.id, job.id, sheet.currentVersionId]);
    await m.query('UPDATE public.service_sheets SET current_version_id=$1,version=2 WHERE id=$2', [next.id, sheet.id]);
  });
  const current = await h.success(await get(sheet)), original = await h.success(await get(sheet, 'technician', `/versions/${sheet.currentVersionId}`));
  assert.deepEqual(current.versionIds, [sheet.currentVersionId, next.id]); assert.equal(current.currentVersion.id, next.id);
  assert.equal(original.hours, '3.000'); assert.equal(original.approvedAt, at); assert.equal(original.status, 'approved');
});

test('version evidence returns only its saved live selection, with File metadata and the existing read scope', async t => {
  const { FilesStorage } = await import('../../dist/files/storage/files-storage.js');
  const job = await team();
  const removed = (await upload(job, 'before')).file;
  const first = (await upload(job, 'during')).file;
  const second = (await upload(job, 'after')).file;
  const signature = (await upload(job, 'signature')).file;
  const sheet = await create(job, { photoFileIds: [removed.id], signatureFileId: signature.id });
  const edited = await h.success(await h.request('PATCH', `/service-sheets/${sheet.id}`,
    { expectedVersion: sheet.version, photoFileIds: [second.id, first.id] }, { role: 'technician' }));
  const ids = edited.currentVersion;
  const scoped = file => ({ ...file, sheetId: ids.id });
  const expected = { sheetId: sheet.id, versionId: ids.id, revision: edited.version,
    photos: [scoped(first), scoped(second)], signature: scoped(signature) };
  const storage = t.mock.method(h.app.get(FilesStorage), 'get', async () => { throw new Error('metadata must not read object storage'); });
  try {
    for (const role of ['technician', 'management', 'supervisor']) assert.deepEqual(await h.success(await evidence(edited, role)), expected);
    assert.equal(storage.mock.callCount(), 0);
  } finally { storage.mock.restore(); }

  await h.error(await evidence(edited, 'technician2'), 404, 'NOT_FOUND');
  await h.error(await evidence(edited, 'supervisor2'), 404, 'NOT_FOUND');
  const empty = await create(job);
  assert.deepEqual(await h.success(await evidence(empty)), { sheetId: empty.id, versionId: empty.currentVersionId,
    revision: empty.version, photos: [], signature: null });
  await h.error(await evidence(edited, 'technician', empty.currentVersionId), 404, 'NOT_FOUND');
  await h.error(await get(edited, 'technician', `/versions/${ids.id}/evidence?extra=1`), 400, 'VALIDATION_FAILED', 'query', 'UNEXPECTED_PARAMETER');
  assert.equal((await h.request('DELETE', `/files/${first.id}`, {}, { role: 'technician' })).status, 204);
  assert.equal((await h.request('DELETE', `/files/${signature.id}`, {}, { role: 'technician' })).status, 204);
  assert.deepEqual(await h.success(await evidence(edited)), { ...expected, photos: [scoped(second)], signature: null });
});

const patch = (sheet, body = {}, options = {}) => h.request('PATCH', `/service-sheets/${sheet.id}`, body, { role: 'technician', ...options });
const updates = sheet => h.db.query("SELECT payload FROM public.audit_outbox WHERE payload->>'action'='service_sheet.update' AND payload->>'recordId'=$1 ORDER BY payload #>> '{details,versionAfter}'", [String(sheet.id)]);
async function material(t, unit = 'M', name = 'D3 Material %_\\') {
  const { Item } = await import('../../dist/items/item.entity.js');
  const item = await h.db.manager.save(Item, { itemCode: randomUUID().toUpperCase(), name, unit, currentListPrice: '1.00' });
  t.after(async () => {
    await h.db.transaction(async m => {
      await m.query('ALTER TABLE public.service_sheet_materials DISABLE TRIGGER service_sheet_materials_history');
      await m.query('DELETE FROM public.service_sheet_materials WHERE item_id=$1', [item.id]);
      await m.query('ALTER TABLE public.service_sheet_materials ENABLE TRIGGER service_sheet_materials_history');
      await m.delete(Item, item.id);
    });
  });
  return item;
}
test('D3 PATCH role/session authorization precedes input/lookup; authorship and current assignment hide IDs', async () => {
  const job = await team(), sheet = await create(job);
  for (const role of roles.filter(role => role !== 'technician')) {
    await h.error(await patch({ id: 'bad' }, { wrong: true }, { role }), 403, 'FORBIDDEN');
  }
  await h.error(await patch({ id: 'bad' }, {}, { cookie: '' }), 401, 'SESSION_REQUIRED');
  await h.error(await patch(sheet, { expectedVersion: 1, hours: '2' }, { role: 'technician2' }), 404, 'NOT_FOUND');
  for (const id of ['01', '0', '-1', '2147483648', 'bad', '2147483647']) await h.error(await patch({ id }), 404, 'NOT_FOUND');
  await h.success(await h.request('PUT', `/jobs/${job.id}/assignments`, { version: 1, supervisorId: h.accounts.supervisor.id, technicianIds: [h.accounts.technician2.id] }));
  await h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [job.id]);
  await h.error(await patch(sheet, { expectedVersion: 1, hours: '2' }), 404, 'NOT_FOUND');
  assert.deepEqual(await updates(sheet), []);
});
test('D3 PATCH transport protects case/trailing-slash variants with origin, marker, JSON, limit and strict input', async () => {
  const sheet = await create(await team());
  for (const path of pathVariants(`/service-sheets/${sheet.id}`)) {
    const send = (body, options = {}) => h.request('PATCH', path, body, { role: 'technician', ...options });
    for (const headers of [{ origin: '' }, { origin: process.env.FRONTEND_ORIGIN + '/' }, { 'x-omega-request': '' }]) {
      await h.error(await send({}, { headers }), 403, 'REQUEST_ORIGIN_REJECTED');
    }
    await h.error(await send({}, { headers: { 'content-type': 'text/plain' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    await h.error(await send('{', { raw: true }), 400, 'BAD_REQUEST');
    await h.error(await send({ description: 'x'.repeat(102401) }), 413, 'PAYLOAD_TOO_LARGE');
    await h.error(await send([]), 400, 'VALIDATION_FAILED', 'body', 'INVALID_TYPE');
    await h.error(await send({ hours: '1' }), 400, 'VALIDATION_FAILED', 'expectedVersion', 'REQUIRED');
    await h.error(await send({ expectedVersion: 1, version: 1 }), 400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');
    await h.success(await send({ expectedVersion: 1, hours: null }, { headers: { 'content-type': 'application/json; charset=utf-8', 'idempotency-key': '' } }));
  }
  await h.error(await h.request('PATCH', `/service-sheets/${sheet.id}?q=x`, { expectedVersion: 1, hours: null }, { role: 'technician' }),
    400, 'VALIDATION_FAILED', 'query', 'UNEXPECTED_PARAMETER');
});
test('D3 PATCH updates the current draft, preserves omissions, clears scalars, and emits only safe atomic audit', async () => {
  const sheet = await create(await team(), { hours: '2', description: 'Original' });
  const [{ last_activity_at: activity }] = await h.db.query('SELECT last_activity_at FROM public.auth_sessions WHERE account_id=$1 AND revoked_at IS NULL', [h.accounts.technician.id]);
  const next = await h.success(await patch(sheet, { expectedVersion: 1, description: '  Nueva\nDescripción  ' }));
  assert.equal(next.version, 2); assert.equal(next.currentVersionId, sheet.currentVersionId); assert.deepEqual(next.versionIds, sheet.versionIds);
  assert.equal(next.currentVersion.description, 'Nueva\nDescripción'); assert.equal(next.currentVersion.hours, '2.000');
  assert.equal(next.updatedAt, next.currentVersion.updatedAt); assert.ok(next.updatedAt > sheet.updatedAt);
  assert.deepEqual(await h.success(await patch(sheet, { expectedVersion: 2, description: ' Nueva\nDescripción ', hours: '02.0' })), next);
  await h.error(await patch(sheet, { expectedVersion: 1, description: 'Original' }), 409, 'VERSION_CONFLICT');
  const cleared = await h.success(await patch(sheet, { expectedVersion: 2, hours: null, description: ' \n ' }));
  assert.equal(cleared.currentVersion.hours, null); assert.equal(cleared.currentVersion.description, null); assert.equal(cleared.version, 3);
  const events = (await updates(sheet)).map(r => ({ ...r.payload, occurredAt: new Date(r.payload.occurredAt) }));
  assert.equal(events.length, 2);
  assert.deepEqual(events[0].details, { jobId: sheet.jobId, versionId: sheet.currentVersionId, versionBefore: 1, versionAfter: 2 });
  assert.ok(events.every(e => auditEventSchema.safeParse(e).success));
  const views = await auditViews(h.db.manager, events);
  assert.deepEqual(views[0].record, { kind: 'service_sheet', id: sheet.id, label: null });
  assert.equal(views[0].related[0].kind, 'job'); assert.deepEqual(views[0].details, events[0].details);
  const [{ last_activity_at: after }] = await h.db.query('SELECT last_activity_at FROM public.auth_sessions WHERE account_id=$1 AND revoked_at IS NULL', [h.accounts.technician.id]);
  assert.deepEqual(after, activity);
});
test('D3 PATCH stale/approved/closed states never overwrite and simultaneous edits yield one conflict', async () => {
  const job = await team(), sheet = await create(job);
  const responses = await Promise.all(['1', '2'].map(hours => patch(sheet, { expectedVersion: 1, hours })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const winner = await h.success(responses.find(r => r.status === 200));
  await h.error(responses.find(r => r.status === 409), 409, 'VERSION_CONFLICT');
  assert.deepEqual(await h.success(await get(sheet)), winner); assert.equal((await updates(sheet)).length, 1);
  await h.db.query("UPDATE public.service_sheet_versions SET status='approved',submitted_at=now(),approved_at=now(),approval_origin='automatic' WHERE id=$1", [sheet.currentVersionId]);
  await h.error(await patch(sheet, { expectedVersion: 1, hours: '3' }), 409, 'VERSION_CONFLICT');
  await h.error(await patch(sheet, { expectedVersion: 2, hours: '3' }), 409, 'SHEET_IMMUTABLE');
  const draft = await create(job);
  await h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [job.id]);
  await h.error(await patch(draft, { expectedVersion: 1, hours: null }), 409, 'JOB_CLOSED');
});
test('D3 PATCH validates catalog changes/materials, replaces whole sets and never changes inventory', async t => {
  let warehouseId, jobId;
  t.after(async () => {
    if (!warehouseId) return;
    await h.db.query('DELETE FROM public.inventory_job_balances WHERE job_id=$1', [jobId]);
    await h.db.query('DELETE FROM public.inventory_balances WHERE warehouse_id=$1', [warehouseId]);
    await h.db.query('DELETE FROM public.warehouses WHERE id=$1', [warehouseId]);
  });
  const a = await material(t), b = await material(t, 'UN'), sheet = await create(await team());
  [{ id: warehouseId }] = await h.db.query("INSERT INTO public.warehouses(name) VALUES($1) RETURNING id", [randomUUID()]);
  await h.db.query('INSERT INTO public.inventory_balances(warehouse_id,item_id,quantity,version) VALUES($1,$2,17.125,4)', [warehouseId, a.id]);
  await h.db.query('INSERT INTO public.inventory_job_balances(job_id,item_id,quantity) VALUES($1,$2,2.375)', [sheet.jobId, a.id]);
  jobId = sheet.jobId;
  const stock = async () => ({ movements: await h.db.query('SELECT * FROM public.inventory_movements ORDER BY id'),
    balances: await h.db.query('SELECT * FROM public.inventory_balances ORDER BY warehouse_id,item_id'),
    jobBalances: await h.db.query('SELECT * FROM public.inventory_job_balances ORDER BY job_id,item_id') });
  const before = await stock();
  for (const [line, field] of [[{ itemId: 2147483647, unit: 'M', quantity: '1' }, 'itemId'],
    [{ itemId: a.id, unit: 'UN', quantity: '1' }, 'unit'], [{ itemId: a.id, unit: 'M', quantity: '0' }, 'quantity']]) {
    await h.error(await patch(sheet, { expectedVersion: 1, materials: [line] }), 400, 'VALIDATION_FAILED', 'materials.0.' + field);
  }
  await h.db.query('UPDATE public.items SET is_active=false WHERE id=$1', [a.id]);
  await h.error(await patch(sheet, { expectedVersion: 1, materials: [{ itemId: a.id, unit: 'M', quantity: '1' }] }), 400, 'VALIDATION_FAILED', 'materials.0.itemId');
  await h.db.query('UPDATE public.items SET is_active=true WHERE id=$1', [a.id]);
  await h.error(await patch(sheet, { expectedVersion: 1, serviceTypeId: 'PLACEHOLDER_SERVICE_TYPE_1', checklistVersion: 1 }), 400, 'VALIDATION_FAILED', 'answers', 'REQUIRED');
  await h.error(await patch(sheet, { expectedVersion: 1, serviceTypeId: 'PLACEHOLDER_SERVICE_TYPE_1', checklistVersion: 1, answers: [{ itemId: 'safety', checked: true }] }), 400, 'VALIDATION_FAILED', 'serviceTypeId');
  await h.db.query("UPDATE public.service_sheet_versions SET service_type_id='PLACEHOLDER_SERVICE_TYPE_1',checklist_version=1,answers=$1::jsonb WHERE id=$2",
    [JSON.stringify([{ itemId: 'safety', checked: true }]), sheet.currentVersionId]);
  await h.error(await patch(sheet, { expectedVersion: 1, serviceTypeId: null, checklistVersion: null, answers: [{ itemId: 'safety', checked: true }] }),
    400, 'VALIDATION_FAILED', 'answers.0.itemId');
  await h.success(await patch(sheet, { expectedVersion: 1, serviceTypeId: null, checklistVersion: null, answers: [] }));
  let next = await h.success(await patch(sheet, { expectedVersion: 2, materials: [b, a].map(i => ({ itemId: i.id, unit: i.unit, quantity: '0.125' })) }));
  assert.equal(next.currentVersion.materials.length, 2);
  next = await h.success(await patch(sheet, { expectedVersion: 3, materials: [{ itemId: b.id, unit: 'UN', quantity: '999999999999999.999' }] }));
  assert.deepEqual(next.currentVersion.materials, [{ itemId: b.id, unit: 'UN', quantity: '999999999999999.999' }]);
  next = await h.success(await patch(sheet, { expectedVersion: 4, materials: [] })); assert.deepEqual(next.currentVersion.materials, []);
  assert.deepEqual(await stock(), before);
});
test('D3 PATCH outbox failure rolls back payload, materials, revision and events', async t => {
  const item = await material(t), sheet = await create(await team(), { description: 'Original' });
  const outbox = h.app.get(AuditOutboxService), insert = outbox.insert;
  const mock = t.mock.method(outbox, 'insert', async function (manager, event) { await insert.call(this, manager, event); throw Error('synthetic D3 rollback'); });
  try { await h.error(await patch(sheet, { expectedVersion: 1, description: 'Rollback', materials: [{ itemId: item.id, unit: 'M', quantity: '1' }] }), 500, 'INTERNAL_ERROR'); }
  finally { mock.mock.restore(); }
  assert.deepEqual(await h.success(await get(sheet)), sheet); assert.deepEqual(await updates(sheet), []);
});
for (const change of ['expiry', 'closure', 'assignment']) test(`D3 PATCH rechecks ${change} after waiting on job lock and rolls back`, async t => {
  const job = await team(), sheet = await create(job), runner = h.db.createQueryRunner();
  const query = EntityManager.prototype.query; let elapsed = false, response;
  const clock = t.mock.method(EntityManager.prototype, 'query', async function (sql, ...args) {
    const result = await query.call(this, sql, ...args);
    return elapsed && sql === 'SELECT clock_timestamp() AS now' ? [{ now: new Date(Date.now() + 31 * 60000) }] : result;
  });
  await runner.startTransaction();
  try {
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    await runner.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [job.id]);
    response = patch(sheet, { expectedVersion: 1, description: 'Waiting' });
    let blocked = false;
    for (let i = 0; i < 100; i++) {
      const [{ waiting }] = await h.db.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting', [pid]);
      if (waiting) { blocked = true; break; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(blocked);
    if (change === 'expiry') elapsed = true;
    if (change === 'closure') await runner.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [job.id]);
    if (change === 'assignment') await runner.query('UPDATE public.job_assignments SET unassigned_at=now(),unassigned_by=$1 WHERE job_id=$2 AND account_id=$3',
      [h.accounts.management.id, job.id, h.accounts.technician.id]);
    await runner.commitTransaction();
    await h.error(await response, change === 'expiry' ? 401 : change === 'closure' ? 409 : 404,
      change === 'expiry' ? 'SESSION_REQUIRED' : change === 'closure' ? 'JOB_CLOSED' : 'NOT_FOUND');
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); if (response) await response; clock.mock.restore();
  }
  assert.deepEqual(await h.success(await get(sheet, 'management')), sheet); assert.deepEqual(await updates(sheet), []);
});
test('D3 options allows exactly three roles, exposes marked catalog/units and minimum active material projection', async t => {
  const a = await material(t), b = await material(t, 'UN', 'D3 Material %_\\'), inactive = await material(t);
  await h.db.query('UPDATE public.items SET is_active=false WHERE id=$1', [inactive.id]);
  const route = '/service-sheet-options', query = '?q=' + encodeURIComponent('  d3 material %_\\  ');
  for (const role of roles) {
    const response = await h.request('GET', route + query, undefined, { role });
    if (!['technician', 'supervisor', 'management'].includes(role)) { await h.error(response, 403, 'FORBIDDEN'); continue; }
    const options = await h.success(response);
    assert.equal(options.catalogVersion, 1); assert.deepEqual(options.units, ['UN', 'M']);
    assert.equal(options.serviceTypes[0].id, 'PLACEHOLDER_SERVICE_TYPE_1'); assert.equal(options.serviceTypes[0].enabledInProduction, false);
    assert.deepEqual(options.serviceTypes[0].checklist.map(i => i.id), ['safety', 'operation', 'cleanup']);
    assert.deepEqual(options.materials, { items: [a, b].map(i => ({ id: i.id, itemCode: i.itemCode, name: i.name, unit: i.unit })), total: 2, limit: 20, offset: 0 });
  }
  await h.error(await h.request('GET', route + '?bad=1', undefined, { cookie: '' }), 401, 'SESSION_REQUIRED');
  await h.error(await h.request('GET', route + '?bad=1', undefined, { role: 'finance' }), 403, 'FORBIDDEN');
  const page = await h.success(await h.request('GET', route + query + '&limit=1&offset=1', undefined, { role: 'technician' }));
  assert.deepEqual(page.materials.items.map(i => i.id), [b.id]); assert.equal(page.materials.total, 2);
  const empty = await h.success(await h.request('GET', route + query + '&offset=100', undefined, { role: 'technician' }));
  assert.equal(empty.materials.total, 2); assert.deepEqual(empty.materials.items, []);
  const code = await h.success(await h.request('GET', route + '?q=' + a.itemCode.toLowerCase(), undefined, { role: 'technician' }));
  assert.deepEqual(code.materials.items.map(i => i.id), [a.id]);
  await h.error(await h.request('GET', '/items', undefined, { role: 'technician' }), 403, 'FORBIDDEN');
  for (const path of [route + '/', route.toUpperCase(), '/Service-Sheet-Options/']) {
    await h.success(await h.request('GET', path + query, undefined, { role: 'technician' }));
    for (const invalid of ['?q=', '?q=a&q=b', '?q[x]=a', '?limit=0', '?offset=-1', '?bad=1']) {
      const response = await h.request('GET', path + invalid, undefined, { role: 'technician' });
      assert.equal(response.status, 400); assert.equal((await response.json()).code, 'VALIDATION_FAILED');
    }
    for (const bodyHeaders of [{ 'content-length': '2' }, { 'transfer-encoding': 'chunked' }]) await new Promise((resolve, reject) => {
      const req = httpRequest(new URL('/api' + path, h.app.getHttpServer().address() && `http://127.0.0.1:${h.app.getHttpServer().address().port}`),
        { method: 'GET', headers: { cookie: h.cookies.technician, ...bodyHeaders } }, res => {
          assert.equal(res.statusCode, 400); assert.equal(res.headers['cache-control'], 'no-store'); res.resume(); res.on('end', resolve);
        }); req.on('error', reject); req.end('{}');
    });
  }
});
test('D3 PATCH retains bound evidence, replaces selections without unlinking or freezing, and binds new files atomically', async t => {
  const job = await team(), first = (await upload(job, 'before')).file, second = (await upload(job, 'after')).file;
  const sheet = await create(job, { photoFileIds: [first.id] }), outbox = h.app.get(AuditOutboxService), insert = outbox.insert;
  const mock = t.mock.method(outbox, 'insert', async function (manager, event) {
    await insert.call(this, manager, event); if (event.action === 'service_sheet.update') throw Error('synthetic D3 binding rollback');
  });
  try { await h.error(await patch(sheet, { expectedVersion: 1, photoFileIds: [second.id] }), 500, 'INTERNAL_ERROR'); }
  finally { mock.mock.restore(); }
  assert.deepEqual(await h.success(await get(sheet)), sheet);
  assert.deepEqual(await h.db.query('SELECT sheet_id FROM public.files WHERE id=$1', [second.id]), [{ sheet_id: null }]);
  const next = await h.success(await patch(sheet, { expectedVersion: 1, photoFileIds: [second.id] }));
  assert.deepEqual(next.currentVersion.photoFileIds, [second.id]);
  assert.deepEqual(await h.success(await patch(sheet, { expectedVersion: 2, photoFileIds: [second.id] })), next);
  assert.deepEqual(await h.db.query('SELECT sheet_id,immutable_at FROM public.files WHERE id=ANY($1::int[]) ORDER BY id', [[first.id, second.id]]),
    Array(2).fill({ sheet_id: sheet.currentVersionId, immutable_at: null }));
  await h.error(await patch(await create(job), { expectedVersion: 1, photoFileIds: [first.id] }), 400, 'VALIDATION_FAILED', 'photoFileIds.0');
});
test('D3 options count and rows share a snapshot across concurrent material deactivation', async t => {
  const item = await material(t), query = EntityManager.prototype.query;
  const mock = t.mock.method(EntityManager.prototype, 'query', async function (sql, ...args) {
    const result = await query.call(this, sql, ...args);
    if (sql.startsWith('SELECT count(*)::int AS total FROM public.items WHERE is_active')) {
      await h.db.query('UPDATE public.items SET is_active=false WHERE id=$1', [item.id]);
    }
    return result;
  });
  try {
    const options = await h.success(await h.request('GET', '/service-sheet-options?q=' + item.itemCode, undefined, { role: 'technician' }));
    assert.equal(options.materials.total, 1); assert.equal(options.materials.items[0].id, item.id);
  } finally { mock.mock.restore(); }
});

test('D4 PATCH replaces/deselects draft evidence, preserves context and emits only safe atomic events', async () => {
  const job = await team(), sheet = await create(job), a = (await upload(job, 'before')).file,
    b = (await upload(job, 'after')).file, signature = (await upload(job, 'signature')).file;
  let next = await h.success(await patch(sheet, { expectedVersion: 1, photoFileIds: [b.id, a.id], signatureFileId: signature.id }));
  assert.deepEqual(next.currentVersion.photoFileIds, [a.id, b.id]); assert.equal(next.currentVersion.signatureFileId, signature.id);
  const unchanged = await h.success(await patch(sheet, { expectedVersion: 2, photoFileIds: [a.id, b.id] }));
  assert.deepEqual(unchanged, next);
  next = await h.success(await patch(sheet, { expectedVersion: 2, photoFileIds: [b.id], signatureFileId: null }));
  assert.deepEqual(next.currentVersion.photoFileIds, [b.id]); assert.equal(next.currentVersion.signatureFileId, null);
  await h.error(await patch(await create(job), { expectedVersion: 1, photoFileIds: [a.id] }), 400, 'VALIDATION_FAILED', 'photoFileIds.0');
  const cleared = await h.success(await patch(sheet, { expectedVersion: 3, photoFileIds: [] }));
  assert.deepEqual(cleared.currentVersion.photoFileIds, []);
  assert.deepEqual(await h.db.query('SELECT sheet_id FROM public.files WHERE id=ANY($1::int[])', [[a.id, b.id, signature.id]]),
    Array(3).fill({ sheet_id: sheet.currentVersionId }));
  const events = await h.db.query("SELECT payload FROM public.audit_outbox WHERE payload->>'action'='file.attach' AND payload #>> '{details,sheetId}'=$1 ORDER BY payload->>'recordId'", [String(sheet.currentVersionId)]);
  assert.equal(events.length, 3);
  for (const { payload } of events) {
    assert.ok(auditEventSchema.safeParse({ ...payload, occurredAt: new Date(payload.occurredAt) }).success);
    assert.deepEqual(Object.keys(payload.details).sort(), ['jobId', 'sheetId', 'slot']);
  }
  assert.equal((await updates(sheet)).length, 3);
  assert.equal((await h.request('DELETE', `/files/${a.id}`, {}, { role: 'technician' })).status, 204);
});
test('D4 evidence rejection matrix hides missing/deleted/foreign/other-version files and rejects photo/signature/PDF swaps', async () => {
  const job = await team(), otherJob = await team(), sheet = await create(job);
  const photo = (await upload(job, 'before')).file, sig = (await upload(job, 'signature')).file,
    pdf = (await upload(job, 'document')).file, peer = (await upload(job, 'signature', 'technician2')).file,
    foreign = (await upload(otherJob, 'before')).file, deleted = (await upload(job, 'before')).file;
  assert.equal((await h.request('DELETE', `/files/${deleted.id}`, {}, { role: 'technician' })).status, 204);
  await create(job, { photoFileIds: [photo.id] });
  for (const [field, value] of [['photoFileIds', [2147483647]], ['photoFileIds', [deleted.id]], ['photoFileIds', [foreign.id]],
    ['photoFileIds', [sig.id]], ['photoFileIds', [pdf.id]], ['photoFileIds', [photo.id]], ['signatureFileId', peer.id],
    ['signatureFileId', pdf.id], ['signatureFileId', photo.id]]) {
    await h.error(await patch(sheet, { expectedVersion: 1, [field]: value }), 400, 'VALIDATION_FAILED', field === 'photoFileIds' ? 'photoFileIds.0' : field);
  }
  await h.error(await patch(sheet, { expectedVersion: 1, photoFileIds: [sig.id, sig.id] }), 400, 'VALIDATION_FAILED', 'photoFileIds.1', 'DUPLICATE');
  assert.deepEqual(await h.success(await get(sheet)), sheet); assert.deepEqual(await updates(sheet), []);
});
test('D4 storage metadata/bytes/integrity failures and outbox failures roll back bindings, selections and revision', async t => {
  const { FilesStorage } = await import('../../dist/files/storage/files-storage.js'), { Readable } = await import('node:stream');
  const job = await team(), original = (await upload(job, 'before')).file, replacement = (await upload(job, 'after')).file,
    signature = (await upload(job, 'signature')).file, sheet = await create(job, { photoFileIds: [original.id] });
  const storage = h.app.get(FilesStorage), read = storage.get, outbox = h.app.get(AuditOutboxService), insert = outbox.insert;
  const body = { expectedVersion: 1, photoFileIds: [replacement.id], signatureFileId: signature.id };
  for (const failure of ['missing', 'type', 'size', 'checksum', 'invalid-bytes']) {
    const mock = t.mock.method(storage, 'get', async function (...args) {
      const object = await read.apply(this, args);
      if (failure === 'checksum') {
        const chunks = []; for await (const bytes of object.body) chunks.push(bytes);
        const bytes = Buffer.concat(chunks); bytes[14] ^= 1;
        return { ...object, body: Readable.from([bytes]) };
      }
      object.body.destroy();
      if (failure === 'missing') return null;
      if (failure === 'type') return { ...object, body: Readable.from([]), contentType: 'application/pdf' };
      if (failure === 'size') return { ...object, body: Readable.from([]), byteSize: object.byteSize + 1 };
      return { ...object, body: Readable.from([Buffer.alloc(object.byteSize, failure === 'checksum' ? 1 : 0)]) };
    });
    try { await h.error(await patch(sheet, body), 503, 'STORAGE_UNAVAILABLE'); } finally { mock.mock.restore(); }
  }
  for (const action of ['file.attach', 'service_sheet.update']) {
    const mock = t.mock.method(outbox, 'insert', async function (manager, event) {
      await insert.call(this, manager, event); if (event.action === action) throw Error('synthetic D4 rollback');
    });
    try { await h.error(await patch(sheet, body), 500, 'INTERNAL_ERROR'); } finally { mock.mock.restore(); }
    assert.deepEqual(await h.success(await get(sheet)), sheet);
    assert.deepEqual(await h.db.query('SELECT sheet_id FROM public.files WHERE id=ANY($1::int[])', [[replacement.id, signature.id]]), [{ sheet_id: null }, { sheet_id: null }]);
    assert.deepEqual(await updates(sheet), []);
    assert.deepEqual(await h.db.query("SELECT event_id FROM public.audit_outbox WHERE payload->>'action'='file.attach' AND payload #>> '{details,sheetId}'=$1 AND payload->>'recordId'=ANY($2::text[])",
      [String(sheet.currentVersionId), [replacement.id, signature.id].map(String)]), []);
  }
  const saved = await h.success(await patch(sheet, body)); assert.equal(saved.version, 2);
});
test('D4 two evidence PATCHes at one revision bind only the winner', async t => {
  const job = await team(), sheet = await create(job), a = (await upload(job, 'before')).file, b = (await upload(job, 'during')).file;
  const responses = await pausedEvent(t, 'service_sheet.update',
    () => patch(sheet, { expectedVersion: 1, photoFileIds: [a.id] }),
    () => patch(sheet, { expectedVersion: 1, photoFileIds: [b.id] }));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  await h.error(responses.find(r => r.status === 409), 409, 'VERSION_CONFLICT');
  const saved = await h.success(responses.find(r => r.status === 200));
  const selected = saved.currentVersion.photoFileIds[0], loser = selected === a.id ? b.id : a.id;
  assert.deepEqual(await h.db.query('SELECT sheet_id FROM public.files WHERE id=$1', [loser]), [{ sheet_id: null }]);
  assert.deepEqual(await h.success(await get(sheet)), saved); assert.equal((await updates(sheet)).length, 1);
});
for (const first of ['patch', 'delete']) test(`D4 ${first} vs concurrent evidence mutation serializes under B5 locks`, async t => {
  const job = await team(), sheet = await create(job), file = (await upload(job, 'before')).file,
    outbox = h.app.get(AuditOutboxService), insert = outbox.insert, reached = Promise.withResolvers(), resume = Promise.withResolvers();
  let pid;
  const mock = t.mock.method(outbox, 'insert', async function (manager, event) {
    [{ pid }] = await manager.query('SELECT pg_backend_pid() AS pid');
    await insert.call(this, manager, event);
    if (event.action === (first === 'patch' ? 'service_sheet.update' : 'file.delete')) { reached.resolve(); await barrier(resume.promise, 'release barrier'); }
  });
  const save = () => patch(sheet, { expectedVersion: 1, photoFileIds: [file.id] });
  const remove = () => h.request('DELETE', `/files/${file.id}`, {}, { role: 'technician' });
  let pending, other;
  try {
    pending = first === 'patch' ? save() : remove(); await barrier(reached.promise, 'reach barrier');
    other = first === 'patch' ? remove() : save();
    let blocked = false;
    for (let i = 0; i < 100; i++) {
      const [{ waiting }] = await h.db.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting', [pid]);
      if (waiting) { blocked = true; break; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(blocked, 'Concurrent mutation must wait for the first transaction'); resume.resolve();
    if (first === 'patch') await h.success(await pending); else assert.equal((await pending).status, 204);
    if (first === 'patch') assert.equal((await other).status, 204);
    else await h.error(await other, 400, 'VALIDATION_FAILED', 'photoFileIds.0');
  } finally { resume.resolve(); await Promise.allSettled([pending, other]); mock.mock.restore(); }
  const saved = await h.success(await get(sheet));
  assert.deepEqual(saved.currentVersion.photoFileIds, first === 'patch' ? [file.id] : []);
  assert.equal(saved.version, first === 'patch' ? 2 : 1);
});
// Same-actor DELETE takes an exclusive account lock, so the pair above alone cannot prove B5 contention.
// Hold each business lock in an account-free transaction and prove both HTTP paths wait at that exact lock.
for (const lock of ['job', 'key', 'file']) test(`D4 PATCH and DELETE both wait on the ${lock} lock independently of account serialization`, async () => {
  for (const method of ['PATCH', 'DELETE']) {
    const job = await team(), sheet = await create(job), file = (await upload(job, 'before')).file, runner = h.db.createQueryRunner();
    let response;
    try {
      await runner.startTransaction(); const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
      if (lock === 'job') await runner.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [job.id]);
      if (lock === 'file') await runner.query('SELECT id FROM public.files WHERE id=$1 FOR UPDATE', [file.id]);
      if (lock === 'key') {
        const [{ storage_key: key }] = await runner.query('SELECT storage_key FROM public.files WHERE id=$1', [file.id]);
        await runner.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['files:' + key]);
      }
      response = method === 'PATCH' ? patch(sheet, { expectedVersion: 1, photoFileIds: [file.id] })
        : h.request('DELETE', `/files/${file.id}`, {}, { role: 'technician' });
      await waitForLock(pid, lock === 'key' ? /pg_advisory_xact_lock/ : new RegExp('FROM "public"\\."' + (lock === 'job' ? 'jobs' : 'files') + '"'));
      await runner.commitTransaction();
      if (method === 'PATCH') await h.success(await response); else assert.equal((await response).status, 204);
    } finally { if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); if (response) await response; }
  }
});
test('D4 Files hooks use the caller transaction, freeze exact instants, roll back together and protect HTTP/cleanup', async () => {
  const { FilesService } = await import('../../dist/files/files.service.js'), { FilesStorage } = await import('../../dist/files/storage/files-storage.js'),
    { FilesCleanupWorker } = await import('../../dist/files/files-cleanup.worker.js');
  const job = await team(), photo = (await upload(job, 'before')).file, sig = (await upload(job, 'signature')).file,
    sheet = await create(job, { hours: '0', photoFileIds: [photo.id], signatureFileId: sig.id }), files = h.app.get(FilesService),
    ids = [sig.id, photo.id], at = '2090-01-01T00:00:00.123456Z', actor = { id: h.accounts.technician.id, role: 'technician' };
  await assert.rejects(() => files.requireUsableFiles(h.db.manager, actor, job.id, ids), /caller transaction/);
  await assert.rejects(() => files.markFilesImmutable(h.db.manager, ids, at), /caller transaction/);
  const freeze = async m => {
    await m.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [job.id]);
    await m.query('SELECT id FROM public.service_sheets WHERE id=$1 FOR UPDATE', [sheet.id]);
    await m.query('SELECT id FROM public.service_sheet_versions WHERE id=$1 FOR UPDATE', [sheet.currentVersionId]);
    assert.deepEqual((await files.requireUsableFiles(m, actor, job.id, ids)).map(f => f.id), [photo.id, sig.id]);
    await files.markFilesImmutable(m, ids, at);
    await m.query("UPDATE public.service_sheet_versions SET status='approved',submitted_at=$1,approved_at=$1,approval_origin='automatic' WHERE id=$2", [at, sheet.currentVersionId]);
  };
  await assert.rejects(() => h.db.transaction(async m => { await freeze(m); throw Error('synthetic atomic freeze rollback'); }), /atomic freeze rollback/);
  assert.deepEqual(await h.success(await get(sheet)), sheet);
  assert.deepEqual(await h.db.query('SELECT immutable_at FROM public.files WHERE id=ANY($1::int[])', [ids]), [{ immutable_at: null }, { immutable_at: null }]);
  await h.db.transaction(freeze);
  assert.deepEqual(await h.db.query(`SELECT to_char(immutable_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at FROM public.files WHERE id=ANY($1::int[])`, [ids]), [{ at }, { at }]);
  await h.db.transaction(m => files.markFilesImmutable(m, ids, at));
  await assert.rejects(() => h.db.transaction(m => files.markFilesImmutable(m, ids, '2090-01-01T00:00:00.123457Z')), e => e.code === 'FILE_IMMUTABLE');
  await h.error(await patch(sheet, { expectedVersion: 1, photoFileIds: [] }), 409, 'SHEET_IMMUTABLE');
  const other = await create(job);
  await h.error(await patch(other, { expectedVersion: 1, photoFileIds: [photo.id] }), 409, 'FILE_IMMUTABLE');
  for (const fileId of ids) {
    await h.error(await h.request('DELETE', `/files/${fileId}`, {}, { role: 'technician' }), 409, 'FILE_IMMUTABLE');
    await h.error(await h.request('POST', `/files/${fileId}/links`, { jobId: job.id }, { role: 'technician' }), 409, 'FILE_IMMUTABLE');
    for (const suffix of ['', '/content']) await h.error(await h.request('GET', `/files/${fileId}${suffix}`, undefined, { role: 'technician2' }), 404, 'NOT_FOUND');
  }
  const worker = new FilesCleanupWorker({ get: async () => h.db }, h.app.get(FilesStorage), h.app.get(AuditOutboxService),
    { enabled: true, now: () => new Date('2091-01-01Z') });
  try { await worker.sweep(); } finally { await worker.onModuleDestroy(); }
  const content = await h.request('GET', `/files/${photo.id}/content`, undefined, { role: 'technician' });
  assert.equal(content.status, 200); assert.ok((await content.arrayBuffer()).byteLength > 0);
  await h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [job.id]);
  await h.error(await patch(other, { expectedVersion: 1, signatureFileId: sig.id }), 409, 'JOB_CLOSED');
});

// Assert the actual waiting statement and lock, not merely two outstanding HTTP promises.
async function barrier(promise, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out: ' + label)), 5000);
    })]);
  } finally { clearTimeout(timer); }
}
async function waitForLock(pid, statement) {
  for (let i = 0; i < 150; i++) {
    const rows = await h.db.query(`SELECT a.query,l.locktype FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid
      WHERE NOT l.granted AND $1=ANY(pg_blocking_pids(a.pid))`, [pid]);
    const row = rows.find(r => statement.test(r.query));
    if (row) { assert.ok(['transactionid', 'advisory', 'tuple'].includes(row.locktype)); return row; }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('Expected overlapping transactions waiting at ' + statement);
}
async function pausedEvent(t, action, first, second, statement = /FROM "public"\."jobs"/) {
  const outbox = h.app.get(AuditOutboxService), insert = outbox.insert, reached = Promise.withResolvers(), resume = Promise.withResolvers();
  let pid, a, b, paused = false;
  const mock = t.mock.method(outbox, 'insert', async function (m, event) {
    await insert.call(this, m, event);
    if (!paused && event.action === action) {
      paused = true; [{ pid }] = await m.query('SELECT pg_backend_pid() AS pid'); reached.resolve(); await barrier(resume.promise, 'release barrier');
    }
  });
  try {
    a = first(); await barrier(reached.promise, 'reach barrier'); b = second(); await waitForLock(pid, statement); resume.resolve();
    return await Promise.all([a, b]);
  } finally { resume.resolve(); await Promise.allSettled([a, b]); mock.mock.restore(); }
}

describe('D5 submit / D6 corrections', () => {
  const catalogModule = createRequire(import.meta.url)('../../dist/service-sheets/service-sheet-catalog.js');
  const catalog = catalogModule.serviceSheetCatalog, repo = new ServiceSheetsRepository();
  // D1's frozen production definition is untouched. Only this test process replaces the exported catalog.
  before(() => { catalogModule.serviceSheetCatalog = { ...catalog, serviceTypes: catalog.serviceTypes.map(t => ({ ...t, enabledInProduction: true })) }; });
  after(() => { catalogModule.serviceSheetCatalog = catalog; });
  const submit = (sheet, options = {}, body = { expectedVersion: sheet.version }) =>
    h.request('POST', `/service-sheets/${sheet.id}/submit`, body, { role: 'technician', ...options });
  async function ready(extra = {}) {
    const job = await team(), photos = [];
    // Three distinct before photos are valid: stage distribution is still an open business question.
    for (let i = 0; i < 3; i++) photos.push((await upload(job, 'before')).file.id);
    const signature = (await upload(job, 'signature')).file.id;
    return create(job, { serviceTypeId: catalog.serviceTypes[0].id, checklistVersion: 1,
      answers: catalog.serviceTypes[0].checklist.map(i => ({ itemId: i.id, checked: true })),
      description: 'Revisión ficticia', hours: '3.125', photoFileIds: photos, signatureFileId: signature, ...extra });
  }
  const events = sheet => h.db.query(`SELECT payload FROM public.audit_outbox WHERE payload->>'recordId'=$1
    AND payload->>'action' IN ('service_sheet.submit','service_sheet.approve') ORDER BY payload->>'action'`, [String(sheet.id)]);
  const snapshot = async (sheet, role = 'technician') => ({
    sheet: await h.success(await get(sheet, role)),
    files: await h.db.query('SELECT id,sheet_id,immutable_at FROM public.files WHERE sheet_id=$1 ORDER BY id', [sheet.currentVersionId]),
    receipts: await h.db.query('SELECT key FROM public.service_sheet_receipts WHERE sheet_id=$1 ORDER BY key', [sheet.id]),
    events: await events(sheet),
  });
  test('missing and future-only rates reject without changes or consuming the key', async () => {
    const sheet = await ready(), key = randomUUID(), before = await snapshot(sheet);
    assert.deepEqual(await h.db.query('SELECT id FROM public.labor_rates'), []);
    await h.error(await submit(sheet, { key }), 409, 'LABOR_RATE_NOT_CONFIGURED');
    assert.deepEqual(await snapshot(sheet), before);
    await h.success(await h.request('POST', '/costing/labor-rates', { hourlyRate: '1.00', reason: 'Prueba futura', effectiveFrom: '2199-01-01T00:00:00.123456Z' }), 201);
    await h.error(await submit(sheet, { key }), 409, 'LABOR_RATE_NOT_CONFIGURED');
    assert.deepEqual(await snapshot(sheet), before);
    await h.success(await h.request('POST', '/costing/labor-rates', { hourlyRate: '1.00', reason: 'Prueba vigente' }), 201);
    await h.success(await submit(sheet, { key }));
  });
  test('approval freezes exact database microseconds, links safe events and exposes current D1 labor/facts without stock changes', async t => {
    const sheet = await ready(), key = randomUUID();
    let item;
    t.after(() => h.db.query('DELETE FROM public.inventory_job_balances WHERE item_id=$1', [item.id]));
    item = await material(t);
    await h.db.query('INSERT INTO public.inventory_job_balances(job_id,item_id,quantity) VALUES($1,$2,7.125)', [sheet.jobId, item.id]);
    const stock = () => h.db.query(`SELECT 'warehouse' AS source,to_jsonb(b) AS value FROM public.inventory_balances b
      UNION ALL SELECT 'job',to_jsonb(j) FROM public.inventory_job_balances j ORDER BY source,value`);
    const balances = await stock(), movements = await h.db.query('SELECT id FROM public.inventory_movements ORDER BY id');
    const activity = await h.db.query('SELECT last_activity_at FROM public.auth_sessions WHERE account_id=$1 ORDER BY id', [h.accounts.technician.id]);
    const approved = await h.success(await submit(sheet, { key })), v = approved.currentVersion, at = v.approvedAt;
    assert.equal(approved.version, 2); assert.equal(v.status, 'approved'); assert.equal(v.approvalOrigin, 'automatic');
    assert.match(at, /T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    assert.equal(v.submittedAt, at); assert.equal(v.updatedAt, at); assert.equal(approved.updatedAt, at);
    assert.deepEqual(await h.db.query(`SELECT immutable_at=approved_at AS exact FROM public.files f
      JOIN public.service_sheet_versions v ON v.id=f.sheet_id WHERE v.id=$1`, [v.id]), Array(4).fill({ exact: true }));
    assert.deepEqual(await h.success(await get(sheet)), approved);
    assert.deepEqual(await stock(), balances); assert.deepEqual(await h.db.query('SELECT id FROM public.inventory_movements ORDER BY id'), movements);
    assert.deepEqual(await h.db.query('SELECT last_activity_at FROM public.auth_sessions WHERE account_id=$1 ORDER BY id', [h.accounts.technician.id]), activity);
    assert.notEqual((await h.db.query('SELECT status FROM public.jobs WHERE id=$1', [sheet.jobId]))[0].status, 'finalizada');
    assert.deepEqual(await repo.currentApproved(sheet.jobId, h.db.manager), [{ sheetKey: String(sheet.id), versionKey: String(v.id), hours: '3.125', approvedAt: at }]);
    assert.deepEqual(await repo.facts(sheet.jobId, h.db.manager), { approvedSignedCount: 1, pendingCount: 0, observedCount: 0 });
    const rows = await events(sheet); assert.equal(rows.length, 2);
    const [approval, submission] = rows.map(r => auditEventSchema.parse({ ...r.payload, occurredAt: new Date(r.payload.occurredAt) }));
    assert.deepEqual(submission.actor, { kind: 'user', userId: h.accounts.technician.id }); assert.deepEqual(approval.actor, { kind: 'system' });
    assert.deepEqual(submission.details, { jobId: sheet.jobId, versionId: v.id });
    assert.deepEqual(approval.details, { ...submission.details, submissionEventId: submission.eventId });
    for (const event of [approval, submission]) {
      const [view] = await auditViews(h.db.manager, [event]); assert.equal(view.record.id, sheet.id); assert.equal(view.related[0].id, sheet.jobId);
      assert.equal(auditEventSchema.safeParse({ ...event, details: { ...event.details, description: 'private' } }).success, false);
    }
    assert.deepEqual(await h.success(await submit(sheet, { key: key.toUpperCase() })), approved);
    await h.error(await submit(approved), 409, 'SHEET_IMMUTABLE');
    await h.error(await submit(sheet), 409, 'VERSION_CONFLICT');
    await h.error(await submit(sheet, { key }, { expectedVersion: 2 }), 409, 'IDEMPOTENCY_KEY_REUSED');
    const other = await ready(); await h.error(await submit(other, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
    await h.error(await post({ id: sheet.jobId }, {}, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
    await h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [sheet.jobId]);
    assert.deepEqual(await h.success(await submit(sheet, { key })), approved); assert.deepEqual(await events(sheet), rows);
    await h.db.query('UPDATE public.job_assignments SET unassigned_at=clock_timestamp(),unassigned_by=$1 WHERE job_id=$2 AND account_id=$3',
      [h.accounts.management.id, sheet.jobId, h.accounts.technician.id]);
    await h.error(await submit(sheet, { key }), 404, 'NOT_FOUND');
  });
  test('trial service types publish distinct checklists and approve only with their own required answers', async () => {
    const trialCatalog = createRequire(import.meta.url)('../fixtures/service-sheet-trial-catalog.json');
    const enabled = catalogModule.serviceSheetCatalog;
    catalogModule.serviceSheetCatalog = trialCatalog;
    try {
      const options = await h.success(await h.request('GET', '/service-sheet-options', undefined, { role: 'technician' }));
      assert.deepEqual(options.serviceTypes, trialCatalog.serviceTypes);
      await h.success(await h.request('POST', '/costing/labor-rates', { hourlyRate: '1.00', reason: 'Catálogo ficticio' }), 201);
      for (const [index, type] of trialCatalog.serviceTypes.entries()) {
        const required = type.checklist.filter(item => item.required).map(item => ({ itemId: item.id, checked: true }));
        const foreignItem = trialCatalog.serviceTypes[1 - index].checklist.find(item => !type.checklist.some(own => own.id === item.id));
        assert.ok(foreignItem, 'Each trial type has a checklist item exclusive to it.');
        const sheet = await ready({ serviceTypeId: type.id, checklistVersion: type.checklistVersion, answers: required.slice(0, 1) });
        await h.error(await patch(sheet, { expectedVersion: sheet.version, answers: [{ itemId: foreignItem.id, checked: true }] }),
          400, 'VALIDATION_FAILED', 'answers.0.itemId', 'OUT_OF_RANGE');
        const key = randomUUID();
        await h.error(await submit(sheet, { key }), 400, 'VALIDATION_FAILED', 'answers', 'REQUIRED');
        const saved = await h.success(await patch(sheet, { expectedVersion: sheet.version, answers: required }));
        const approved = await h.success(await submit(saved, { key }));
        assert.equal(approved.currentVersion.serviceTypeId, type.id);
        assert.equal(approved.currentVersion.checklistVersion, type.checklistVersion);
        assert.equal(approved.currentVersion.approvalOrigin, 'automatic');
      }
    } finally {
      catalogModule.serviceSheetCatalog = enabled;
    }
  });
  for (const [name, extra, field, detail] of [
    ['two photos', { photoFileIds: [] }, 'photoFileIds', 'OUT_OF_RANGE'],
    ['signature', { signatureFileId: null }, 'signatureFileId', 'REQUIRED'],
    ['description', { description: null }, 'description', 'REQUIRED'], ['hours', { hours: null }, 'hours', 'REQUIRED'],
    ['missing checklist answer', { answers: [] }, 'answers', 'REQUIRED'],
    ['false checklist answer', { answers: [{ itemId: 'safety', checked: false }] }, 'answers.0.checked', 'OUT_OF_RANGE'],
    ['service type', { serviceTypeId: null, checklistVersion: null, answers: [] }, 'serviceTypeId', 'REQUIRED'],
  ]) test(`incomplete ${name} leaves draft, files, receipts and events unchanged`, async () => {
    let sheet = await ready(extra);
    if (name === 'two photos') {
      const photos = [(await upload({ id: sheet.jobId }, 'during')).file.id, (await upload({ id: sheet.jobId }, 'after')).file.id];
      sheet = await h.success(await patch(sheet, { expectedVersion: 1, photoFileIds: photos }));
    }
    const before = await snapshot(sheet), key = randomUUID();
    await h.error(await submit(sheet, { key }), 400, 'VALIDATION_FAILED', field, detail);
    assert.deepEqual(await snapshot(sheet), before);
  });
  test('production-disabled catalog cannot be submitted, and zero hours remains valid', async () => {
    const sheet = await ready({ hours: '0' }), before = await snapshot(sheet);
    const enabled = catalogModule.serviceSheetCatalog; catalogModule.serviceSheetCatalog = catalog;
    try { await h.error(await submit(sheet), 400, 'VALIDATION_FAILED', 'serviceTypeId'); }
    finally { catalogModule.serviceSheetCatalog = enabled; }
    assert.deepEqual(await snapshot(sheet), before); assert.equal((await h.success(await submit(sheet))).currentVersion.hours, '0.000');
  });
  for (const damage of ['deleted photo', 'foreign photo', 'foreign signature', 'invalid photo', 'inactive material', 'changed unit', 'missing object']) {
    test(`${damage} is revalidated at submit with no mutations`, async t => {
      const item = await material(t), sheet = await ready({ materials: [{ itemId: item.id, unit: 'M', quantity: '1' }] });
      let fileId = damage === 'foreign signature' ? sheet.currentVersion.signatureFileId : sheet.currentVersion.photoFileIds[0];
      if (damage === 'deleted photo') assert.equal((await h.request('DELETE', `/files/${fileId}`, {}, { role: 'technician' })).status, 204);
      if (damage.startsWith('foreign') || damage === 'invalid photo') {
        const replacement = (await upload({ id: sheet.jobId }, damage === 'invalid photo' ? 'document'
          : damage === 'foreign signature' ? 'signature' : 'before', damage.startsWith('foreign') ? 'technician2' : 'technician')).file;
        // Persist an invalid selection directly to exercise submit's independent revalidation, without bypassing DB guards.
        await h.db.query('UPDATE public.files SET sheet_id=$1 WHERE id=$2', [sheet.currentVersionId, replacement.id]);
        if (damage === 'foreign signature') await h.db.query('UPDATE public.service_sheet_versions SET signature_file_id=$1 WHERE id=$2', [replacement.id, sheet.currentVersionId]);
        else await h.db.query('UPDATE public.service_sheet_photos SET file_id=$1 WHERE version_id=$2 AND file_id=$3', [replacement.id, sheet.currentVersionId, fileId]);
        fileId = replacement.id;
      }
      if (damage === 'inactive material') await h.db.query('UPDATE public.items SET is_active=false WHERE id=$1', [item.id]);
      if (damage === 'changed unit') await h.db.query("UPDATE public.items SET unit='UN' WHERE id=$1", [item.id]);
      const { FilesStorage } = await import('../../dist/files/storage/files-storage.js');
      if (damage === 'missing object') t.mock.method(h.app.get(FilesStorage), 'get', async () => null);
      const before = await snapshot(sheet), key = randomUUID();
      await h.error(await submit(sheet, { key }), damage === 'missing object' ? 503 : 400,
        damage === 'missing object' ? 'STORAGE_UNAVAILABLE' : 'VALIDATION_FAILED', damage === 'missing object' ? undefined
          : damage === 'inactive material' ? 'materials.0.itemId' : damage === 'changed unit' ? 'materials.0.unit'
            : damage === 'foreign signature' ? 'signatureFileId' : `photoFileIds.${before.sheet.currentVersion.photoFileIds.indexOf(fileId)}`);
      assert.deepEqual(await snapshot(sheet), before);
    });
  }
  test('outbox failure rolls back approval, freezes and receipt; corrected retry uses the same key', async t => {
    const sheet = await ready(), key = randomUUID(), before = await snapshot(sheet), outbox = h.app.get(AuditOutboxService), insert = outbox.insert;
    const mock = t.mock.method(outbox, 'insert', async function (m, event) {
      await insert.call(this, m, event); if (event.action === 'service_sheet.approve') throw Error('synthetic');
    });
    try { await h.error(await submit(sheet, { key }), 500, 'INTERNAL_ERROR'); } finally { mock.mock.restore(); }
    assert.deepEqual(await snapshot(sheet), before); await h.success(await submit(sheet, { key }));
  });
  test('approval waits for rate creation and samples its instant afterwards', async t => {
    const sheet = await ready();
    const [rateResponse, approvalResponse] = await pausedEvent(t, 'labor_rate.create',
      () => h.request('POST', '/costing/labor-rates', { hourlyRate: '2.00', reason: 'Tarifa concurrente ficticia' }),
      () => submit(sheet), /pg_advisory_xact_lock\(1796083200/);
    const rate = await h.success(rateResponse, 201), approved = await h.success(approvalResponse);
    assert.deepEqual(await h.db.query(`SELECT r.id,v.approved_at>=r.effective_from AS after FROM public.service_sheet_versions v
      JOIN LATERAL (SELECT id,effective_from FROM public.labor_rates WHERE effective_from<=v.approved_at ORDER BY effective_from DESC LIMIT 1) r ON true
      WHERE v.id=$1`, [approved.currentVersionId]), [{ id: rate.id, after: true }]);
  });
  test('a later correction pointer does not change the authorized original receipt', async () => {
    const sheet = await ready(), key = randomUUID(), approved = await h.success(await submit(sheet, { key }));
    await h.db.transaction(async m => {
      await m.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [sheet.jobId]);
      const [{ id }] = await m.query(`INSERT INTO public.service_sheet_versions(sheet_id,job_id,number,replaces_version_id)
        VALUES($1,$2,2,$3) RETURNING id`, [sheet.id, sheet.jobId, sheet.currentVersionId]);
      await m.query('UPDATE public.service_sheets SET current_version_id=$1,version=version+1 WHERE id=$2', [id, sheet.id]);
    });
    assert.deepEqual(await h.success(await submit(sheet, { key })), approved);
    assert.deepEqual(await repo.currentApproved(sheet.jobId, h.db.manager), []);
    assert.deepEqual(await repo.facts(sheet.jobId, h.db.manager), { approvedSignedCount: 0, pendingCount: 1, observedCount: 0 });
    assert.equal((await events(sheet)).length, 2);
  });
  test('session expiry after writing both events rolls back the complete approval', async t => {
    const sheet = await ready(), before = await snapshot(sheet), query = EntityManager.prototype.query, outbox = h.app.get(AuditOutboxService), insert = outbox.insert;
    let elapsed = false;
    const clock = t.mock.method(EntityManager.prototype, 'query', async function (sql, ...args) {
      const rows = await query.call(this, sql, ...args);
      return elapsed && sql === 'SELECT clock_timestamp() AS now' ? [{ now: new Date(Date.now() + 31 * 60000) }] : rows;
    });
    const mock = t.mock.method(outbox, 'insert', async function (m, event) {
      await insert.call(this, m, event); if (event.action === 'service_sheet.approve') elapsed = true;
    });
    try { await h.error(await submit(sheet), 401, 'SESSION_REQUIRED'); }
    finally { mock.mock.restore(); clock.mock.restore(); }
    assert.deepEqual(await snapshot(sheet), before);
  });
  test('roles/authorship/assignment precede lookup and input; strict body/key/query and case-insensitive transport', async () => {
    const sheet = await ready(), other = { id: 'bad', version: 1 };
    for (const role of roles.filter(r => r !== 'technician')) await h.error(await submit(other, { role }, { bad: true }), 403, 'FORBIDDEN');
    await h.error(await submit(other, { cookie: '' }), 401, 'SESSION_REQUIRED');
    await h.error(await submit(sheet, { role: 'technician2' }), 404, 'NOT_FOUND');
    await h.error(await submit(other), 404, 'NOT_FOUND');
    const unassigned = await h.create({ technicianIds: [h.accounts.technician2.id] });
    await h.error(await submit({ id: (await create(unassigned, {}, { role: 'technician2' })).id, version: 1 }), 404, 'NOT_FOUND');
    for (const body of [{}, [], null, { expectedVersion: '1' }, { expectedVersion: 0 }, { expectedVersion: 1, hours: '2' }]) {
      assert.equal((await submit(sheet, {}, body)).status, 400);
    }
    await h.error(await fetch(await h.app.getUrl() + `/api/service-sheets/${sheet.id}/submit`, { method: 'POST',
      headers: { cookie: h.cookies.technician, origin: process.env.FRONTEND_ORIGIN, 'x-omega-request': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: 1 }) }), 400, 'VALIDATION_FAILED', 'Idempotency-Key', 'REQUIRED');
    for (const key of ['', 'bad']) await h.error(await submit(sheet, { headers: { 'idempotency-key': key } }), 400, 'VALIDATION_FAILED', 'Idempotency-Key', 'INVALID_FORMAT');
    for (const path of pathVariants(`/service-sheets/${sheet.id}/submit`)) {
      for (const headers of [{ origin: '' }, { 'x-omega-request': '' }, { origin: 'https://evil.example.test' }]) {
        await h.error(await h.request('POST', path, { expectedVersion: 1 }, { role: 'technician', headers }), 403, 'REQUEST_ORIGIN_REJECTED');
      }
      await h.error(await h.request('POST', path, {}, { role: 'technician', headers: { 'content-type': 'text/plain' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
      await h.error(await h.request('POST', path, '{', { role: 'technician', raw: true }), 400, 'BAD_REQUEST');
      await h.error(await h.request('POST', path, { unexpected: 'x'.repeat(102401) }, { role: 'technician' }), 413, 'PAYLOAD_TOO_LARGE');
    }
    await h.error(await h.request('POST', `/service-sheets/${sheet.id}/submit?extra=1`, { expectedVersion: 1 }, { role: 'technician' }), 400, 'VALIDATION_FAILED', 'query', 'UNEXPECTED_PARAMETER');
    const path = `/SERVICE-SHEETS/${sheet.id}/SUBMIT/`, key = randomUUID();
    const result = await h.success(await h.request('POST', path, { expectedVersion: 1 }, { role: 'technician', key, headers: { 'content-type': 'application/json; charset=utf-8' } }));
    assert.deepEqual(await h.success(await submit(sheet, { key })), result);
  });
  for (const sameKey of [true, false]) test(`overlapping submits with ${sameKey ? 'same' : 'different'} keys approve exactly once`, async t => {
    const sheet = await ready(), key = randomUUID();
    const [a, b] = await pausedEvent(t, 'service_sheet.submit', () => submit(sheet, { key }),
      () => submit(sheet, { key: sameKey ? key : randomUUID() }), sameKey ? /pg_advisory_xact_lock/ : /FROM "public"\."jobs"/);
    const result = await h.success(a);
    if (sameKey) assert.deepEqual(await h.success(b), result); else await h.error(b, 409, 'VERSION_CONFLICT');
    assert.equal((await events(sheet)).length, 2);
  });
  for (const first of ['submit', 'patch']) test(`${first} vs overlapping draft mutation honors revision and atomicity`, async t => {
    const sheet = await ready(), save = () => patch(sheet, { expectedVersion: 1, hours: '2' });
    const [a, b] = await pausedEvent(t, 'service_sheet.' + (first === 'submit' ? 'submit' : 'update'),
      first === 'submit' ? () => submit(sheet) : save, first === 'submit' ? save : () => submit(sheet));
    await h.success(a); await h.error(b, 409, 'VERSION_CONFLICT');
    assert.equal((await h.success(await get(sheet))).currentVersion.status, first === 'submit' ? 'approved' : 'draft');
  });
  for (const first of ['submit', 'close']) test(`${first} vs closure job lock observes committed facts/state`, async t => {
    const sheet = await ready(), runner = h.db.createQueryRunner(); let pending;
    try {
      if (first === 'close') {
        await runner.startTransaction(); const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
        await runner.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [sheet.jobId]);
        pending = submit(sheet); await waitForLock(pid, /FROM "public"\."jobs"/);
        await runner.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [sheet.jobId]); await runner.commitTransaction();
        await h.error(await pending, 409, 'JOB_CLOSED');
        assert.equal((await h.success(await get(sheet))).currentVersion.status, 'draft'); assert.deepEqual(await events(sheet), []);
      } else {
        const close = async () => {
          await runner.startTransaction(); await runner.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [sheet.jobId]);
          assert.equal((await repo.facts(sheet.jobId, runner.manager)).approvedSignedCount, 1);
          assert.equal((await repo.currentApproved(sheet.jobId, runner.manager)).length, 1);
          await runner.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [sheet.jobId]); await runner.commitTransaction();
        };
        const [a] = await pausedEvent(t, 'service_sheet.submit', () => submit(sheet), close, /FROM public.jobs/); await h.success(a);
      }
    } finally { if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); if (pending) await pending; }
  });
  test('expiry after waiting for the job lock rolls back everything', async t => {
    const sheet = await ready(), before = await snapshot(sheet), runner = h.db.createQueryRunner(), query = EntityManager.prototype.query;
    let elapsed = false, response;
    const mock = t.mock.method(EntityManager.prototype, 'query', async function (sql, ...args) {
      const rows = await query.call(this, sql, ...args);
      return elapsed && sql === 'SELECT clock_timestamp() AS now' ? [{ now: new Date(Date.now() + 31 * 60000) }] : rows;
    });
    try {
      await runner.startTransaction(); const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
      await runner.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [sheet.jobId]);
      response = submit(sheet); await waitForLock(pid, /FROM "public"\."jobs"/); elapsed = true; await runner.commitTransaction();
      await h.error(await response, 401, 'SESSION_REQUIRED');
    } finally { if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); if (response) await response; mock.mock.restore(); }
    assert.deepEqual(await snapshot(sheet), before);
  });
  const correct = (sheet, options = {}, body = { expectedVersion: sheet.version }) =>
    h.request('POST', `/service-sheets/${sheet.id}/corrections`, body, { role: 'technician', ...options });
  const corrected = async sheet => h.success(await correct(sheet), 201);
  const approved = async extra => h.success(await submit(await ready(extra)));
  const corrections = sheet => h.db.query("SELECT payload FROM public.audit_outbox WHERE payload->>'action'='service_sheet.correct' AND payload->>'recordId'=$1", [String(sheet.id)]);
  const historyState = async (sheet, role) => ({
    ...(await snapshot(sheet, role)),
    versions: await h.db.query('SELECT to_jsonb(v) AS value FROM public.service_sheet_versions v WHERE sheet_id=$1 ORDER BY number', [sheet.id]),
    corrections: await corrections(sheet),
  });
  test('D6 complete correction lifecycle preserves immutable history/evidence and D12 current facts go 1→0→1', async t => {
    const item = await material(t), original = await approved({ materials: [{ itemId: item.id, unit: 'M', quantity: '2.125' }] });
    const v1 = original.currentVersion, key = randomUUID(), body = { expectedVersion: original.version };
    const frozen = await h.db.query('SELECT to_jsonb(f) AS value FROM public.files f WHERE sheet_id=$1 ORDER BY id', [v1.id]);
    const stock = await h.db.query('SELECT to_jsonb(m) FROM public.inventory_movements m ORDER BY id');
    const activity = await h.db.query('SELECT last_activity_at FROM public.auth_sessions WHERE account_id=$1 ORDER BY id', [h.accounts.technician.id]);
    const facts = async (sheet, hours, pendingCount) => h.db.transaction(async m => {
      const labor = await repo.currentApproved(sheet.jobId, m);
      assert.deepEqual(labor, pendingCount ? [] : [{ sheetKey: String(sheet.id), versionKey: String(sheet.currentVersionId),
        hours, approvedAt: sheet.currentVersion.approvedAt }]);
      assert.deepEqual(await repo.facts(sheet.jobId, m), { approvedSignedCount: pendingCount ? 0 : 1, pendingCount, observedCount: 0 });
    });
    await facts(original, '3.125', 0);
    const response = await correct(original, { key }), draft = await h.success(response, 201), v2 = draft.currentVersion;
    const location = `/api/service-sheets/${draft.id}/versions/${v2.id}`;
    assert.equal(response.headers.get('location'), location);
    assert.equal(draft.version, original.version + 1); assert.deepEqual(draft.versionIds, [v1.id, v2.id]);
    assert.deepEqual(v2, { ...v1, id: v2.id, number: 2, replacesVersionId: v1.id, status: 'draft',
      photoFileIds: [], signatureFileId: null, submittedAt: null, approvedAt: null, approvalOrigin: null,
      createdAt: v2.createdAt, updatedAt: v2.createdAt });
    assert.equal(draft.updatedAt, v2.createdAt); assert.ok(v2.createdAt > v1.approvedAt);
    assert.deepEqual(await h.db.query('SELECT DISTINCT catalog_version,service_type_id,checklist_version FROM public.service_sheet_versions WHERE sheet_id=$1', [draft.id]),
      [{ catalog_version: 1, service_type_id: v1.serviceTypeId, checklist_version: v1.checklistVersion }]);
    await facts(draft, null, 1);
    await h.error(await submit(draft), 400, 'VALIDATION_FAILED', 'signatureFileId', 'REQUIRED');
    await h.error(await patch(draft, { expectedVersion: draft.version, photoFileIds: v1.photoFileIds }), 409, 'FILE_IMMUTABLE');
    await h.error(await patch(draft, { expectedVersion: draft.version, signatureFileId: v1.signatureFileId }), 409, 'FILE_IMMUTABLE');
    for (const id of [...v1.photoFileIds, v1.signatureFileId]) {
      await h.error(await h.request('DELETE', `/files/${id}`, {}, { role: 'technician' }), 409, 'FILE_IMMUTABLE');
      await h.success(await h.request('GET', `/files/${id}`, undefined, { role: 'technician' }));
    }
    const photos = [];
    for (const slot of ['before', 'during', 'after']) photos.push((await upload({ id: draft.jobId }, slot)).file.id);
    const signature = (await upload({ id: draft.jobId }, 'signature')).file.id;
    const edited = await h.success(await patch(draft, { expectedVersion: draft.version, hours: '4', description: 'Corrección',
      photoFileIds: photos, signatureFileId: signature }));
    const rate = await h.success(await h.request('POST', '/costing/labor-rates', { hourlyRate: '2.00', reason: 'Tarifa corrección' }), 201);
    const next = await h.success(await submit(edited)); await facts(next, '4.000', 0);
    assert.ok(next.currentVersion.approvedAt > v1.approvedAt);
    const [applicable] = await h.db.query('SELECT id FROM public.labor_rates WHERE effective_from<=$1 ORDER BY effective_from DESC LIMIT 1', [next.currentVersion.approvedAt]);
    assert.equal(applicable.id, rate.id);
    assert.deepEqual(await h.db.query('SELECT immutable_at=approved_at AS exact FROM public.files f JOIN public.service_sheet_versions v ON v.id=f.sheet_id WHERE v.id=$1', [v2.id]), Array(4).fill({ exact: true }));
    assert.deepEqual(await h.db.query('SELECT to_jsonb(f) AS value FROM public.files f WHERE sheet_id=$1 ORDER BY id', [v1.id]), frozen);
    for (const role of ['technician', 'management', 'supervisor']) {
      assert.deepEqual(await h.success(await get(draft, role, `/versions/${v1.id}`)), v1);
      assert.deepEqual(await h.success(await get(draft, role, `/versions/${v2.id}`)), next.currentVersion);
    }
    for (const version of [v1, next.currentVersion]) {
      const metadata = await h.success(await evidence(draft, 'management', version.id));
      assert.equal(metadata.revision, next.version);
      assert.deepEqual(metadata.photos.map(photo => photo.id), version.photoFileIds);
      assert.equal(metadata.signature.id, version.signatureFileId);
      assert.ok(metadata.photos.every(photo => photo.sheetId === version.id && photo.immutableAt));
    }
    for (const sql of ["UPDATE public.service_sheet_versions SET hours=9 WHERE id=$1", 'DELETE FROM public.service_sheet_versions WHERE id=$1']) {
      await assert.rejects(() => h.db.query(sql, [v1.id]), e => e.driverError?.code === '23514');
    }
    await assert.rejects(() => h.db.query('UPDATE public.service_sheet_materials SET quantity=9 WHERE version_id=$1', [v1.id]), e => e.driverError?.code === '23514');
    const rows = await corrections(draft); assert.equal(rows.length, 1);
    const event = auditEventSchema.parse({ ...rows[0].payload, occurredAt: new Date(rows[0].payload.occurredAt) });
    assert.deepEqual(event.details, { jobId: draft.jobId, versionId: v2.id, replacesVersionId: v1.id });
    assert.deepEqual(event.actor, { kind: 'user', userId: h.accounts.technician.id });
    const [view] = await auditViews(h.db.manager, [event]);
    assert.deepEqual(view.record, { kind: 'service_sheet', id: draft.id, label: null });
    assert.equal(view.related[0].id, draft.jobId); assert.deepEqual(view.details, event.details);
    assert.deepEqual(await h.db.query('SELECT to_jsonb(m) FROM public.inventory_movements m ORDER BY id'), stock);
    assert.deepEqual(await h.db.query('SELECT last_activity_at FROM public.auth_sessions WHERE account_id=$1 ORDER BY id', [h.accounts.technician.id]), activity);
    const third = await corrected(next); assert.equal(third.currentVersion.number, 3); assert.equal(third.currentVersion.replacesVersionId, v2.id);
    await h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [draft.jobId]);
    const replay = await correct(original, { key: key.toUpperCase() }, body);
    assert.equal(replay.headers.get('location'), location); assert.deepEqual(await h.success(replay, 201), draft);
  });
  test('D6 retains the historical catalog and validates copied materials under locks without consuming a failed key', async t => {
    const item = await material(t), sheet = await approved({ materials: [{ itemId: item.id, unit: 'M', quantity: '1' }] });
    const before = await historyState(sheet), key = randomUUID();
    for (const change of [{ is_active: false }, { is_active: true, unit: 'UN' }]) {
      await h.db.query('UPDATE public.items SET is_active=$1,unit=$2 WHERE id=$3', [change.is_active, change.unit ?? 'M', item.id]);
      await h.error(await correct(sheet, { key }), 400, 'VALIDATION_FAILED', change.is_active ? 'materials.0.unit' : 'materials.0.itemId');
      assert.deepEqual(await historyState(sheet), before);
    }
    await h.db.query("UPDATE public.items SET unit='M' WHERE id=$1", [item.id]);
    const enabled = catalogModule.serviceSheetCatalog; catalogModule.serviceSheetCatalog = { catalogVersion: 2, serviceTypes: [] };
    try {
      const next = await h.success(await correct(sheet, { key }), 201);
      assert.equal(next.currentVersion.serviceTypeId, sheet.currentVersion.serviceTypeId);
      assert.equal(next.currentVersion.checklistVersion, sheet.currentVersion.checklistVersion);
      assert.deepEqual(await h.db.query('SELECT DISTINCT catalog_version FROM public.service_sheet_versions WHERE sheet_id=$1', [sheet.id]), [{ catalog_version: 1 }]);
    } finally { catalogModule.serviceSheetCatalog = enabled; }
  });
  test('D6 strict revision/state validation fails without consuming keys; cross-operation/path/payload reuse conflicts', async () => {
    const draft = await ready(), key = randomUUID();
    await h.error(await correct(draft, { key }), 409, 'SHEET_NOT_APPROVED');
    const sheet = await h.success(await submit(draft));
    await h.error(await correct(draft, { key }), 409, 'VERSION_CONFLICT');
    for (const body of [{}, [], null, { expectedVersion: '2' }, { expectedVersion: 0 }, { expectedVersion: 2147483648 }, { expectedVersion: 2, hours: '1' }]) {
      assert.equal((await correct(sheet, { key }, body)).status, 400);
    }
    const next = await h.success(await correct(sheet, { key }), 201);
    await h.error(await correct(next), 409, 'SHEET_NOT_APPROVED');
    await h.error(await correct(next, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
    await h.error(await correct(await approved(), { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
    await h.error(await submit(sheet, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
    await h.error(await post({ id: sheet.jobId }, {}, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
    assert.deepEqual(await h.success(await correct(sheet, { key } ), 201), next);
    assert.equal((await corrections(sheet)).length, 1);
  });
  test('D6 authorization precedes input/lookup and protects history/replays for all roles and lost assignments', async () => {
    const sheet = await approved(), key = randomUUID();
    for (const role of roles.filter(r => r !== 'technician')) await h.error(await correct({ id: 'bad' }, { role }, { bad: true }), 403, 'FORBIDDEN');
    await h.error(await correct({ id: 'bad' }, { cookie: '' }), 401, 'SESSION_REQUIRED');
    await h.error(await correct(sheet, { role: 'technician2' }), 404, 'NOT_FOUND');
    for (const id of ['bad', '01', '0', '-1', '2147483648', '2147483647']) await h.error(await correct({ id, version: 1 }), 404, 'NOT_FOUND');
    await h.success(await correct(sheet, { key }), 201);
    for (const role of ['finance', 'warehouse', 'reader', 'technician2', 'supervisor2']) {
      await h.error(await get(sheet, role, `/versions/${sheet.currentVersionId}`), role.endsWith('2') ? 404 : 403, role.endsWith('2') ? 'NOT_FOUND' : 'FORBIDDEN');
    }
    await h.db.query('UPDATE public.job_assignments SET unassigned_at=clock_timestamp(),unassigned_by=$1 WHERE job_id=$2 AND account_id=$3',
      [h.accounts.management.id, sheet.jobId, h.accounts.technician.id]);
    await h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [sheet.jobId]);
    await h.error(await correct(sheet, { key }), 404, 'NOT_FOUND');
    await h.error(await correct(sheet), 404, 'NOT_FOUND');
    await h.error(await get(sheet, 'technician', `/versions/${sheet.currentVersionId}`), 404, 'NOT_FOUND');
  });
  test('D6 case-insensitive transport enforces origin/marker/JSON/size/query/key and canonical replay', async () => {
    const sheet = await approved();
    for (const path of pathVariants(`/service-sheets/${sheet.id}/corrections`)) {
      for (const headers of [{ origin: '' }, { origin: 'https://evil.example.test' }, { 'x-omega-request': '' }]) {
        await h.error(await h.request('POST', path, {}, { role: 'technician', headers }), 403, 'REQUEST_ORIGIN_REJECTED');
      }
      await h.error(await h.request('POST', path, {}, { role: 'technician', headers: { 'content-type': 'text/plain' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
      await h.error(await h.request('POST', path, '{', { role: 'technician', raw: true }), 400, 'BAD_REQUEST');
      await h.error(await h.request('POST', path, { x: 'x'.repeat(102401) }, { role: 'technician' }), 413, 'PAYLOAD_TOO_LARGE');
    }
    const path = `/SERVICE-SHEETS/${sheet.id}/CORRECTIONS/`, body = { expectedVersion: sheet.version }, key = randomUUID();
    await h.error(await h.request('POST', path + '?extra=1', body, { role: 'technician' }), 400, 'VALIDATION_FAILED', 'query', 'UNEXPECTED_PARAMETER');
    for (const key of ['', 'bad']) await h.error(await correct(sheet, { headers: { 'idempotency-key': key } }), 400, 'VALIDATION_FAILED', 'Idempotency-Key', 'INVALID_FORMAT');
    await h.error(await fetch(await h.app.getUrl() + '/api' + path, { method: 'POST', headers: {
      cookie: h.cookies.technician, origin: process.env.FRONTEND_ORIGIN, 'x-omega-request': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    400, 'VALIDATION_FAILED', 'Idempotency-Key', 'REQUIRED');
    const result = await h.success(await h.request('POST', path, body, { role: 'technician', key, headers: { 'content-type': 'application/json; charset=utf-8' } }), 201);
    assert.deepEqual(await h.success(await correct(sheet, { key }), 201), result);
  });
  for (const sameKey of [true, false]) test(`D6 overlapping corrections with ${sameKey ? 'same' : 'different'} keys create exactly one version`, async t => {
    const sheet = await approved(), key = randomUUID();
    const [a, b] = await pausedEvent(t, 'service_sheet.correct', () => correct(sheet, { key }),
      () => correct(sheet, { key: sameKey ? key : randomUUID() }), sameKey ? /pg_advisory_xact_lock/ : /FROM "public"\."jobs"/);
    const next = await h.success(a, 201);
    if (sameKey) assert.deepEqual(await h.success(b, 201), next); else await h.error(b, 409, 'VERSION_CONFLICT');
    assert.equal(next.versionIds.length, 2); assert.equal((await corrections(sheet)).length, 1);
  });
  for (const first of ['correct', 'close']) test(`D6 ${first} vs closure serializes at the real job lock`, async t => {
    const sheet = await approved(), runner = h.db.createQueryRunner(); let pending;
    try {
      if (first === 'close') {
        await runner.startTransaction(); const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
        await runner.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [sheet.jobId]);
        pending = correct(sheet); await waitForLock(pid, /FROM "public"\."jobs"/);
        await runner.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [sheet.jobId]); await runner.commitTransaction();
        await h.error(await pending, 409, 'JOB_CLOSED');
        assert.deepEqual(await h.success(await get(sheet)), sheet); assert.deepEqual(await corrections(sheet), []);
      } else {
        const close = async () => {
          await runner.startTransaction(); await runner.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [sheet.jobId]);
          assert.deepEqual(await repo.currentApproved(sheet.jobId, runner.manager), []);
          assert.deepEqual(await repo.facts(sheet.jobId, runner.manager), { approvedSignedCount: 0, pendingCount: 1, observedCount: 0 });
          await runner.rollbackTransaction(); // C1's closure must reject this pending draft.
        };
        const [a] = await pausedEvent(t, 'service_sheet.correct', () => correct(sheet), close, /FROM public.jobs/); await h.success(a, 201);
      }
    } finally { if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); if (pending) await pending; }
  });
  for (const failure of ['outbox', 'expiry']) test(`D6 ${failure} after outbox insertion rolls back history/pointer/receipt and permits retry`, async t => {
    const sheet = await approved(), before = await historyState(sheet), key = randomUUID();
    const outbox = h.app.get(AuditOutboxService), insert = outbox.insert, query = EntityManager.prototype.query; let elapsed = false;
    const clock = t.mock.method(EntityManager.prototype, 'query', async function (sql, ...args) {
      const rows = await query.call(this, sql, ...args);
      return elapsed && sql === 'SELECT clock_timestamp() AS now' ? [{ now: new Date(Date.now() + 31 * 60000) }] : rows;
    });
    const mock = t.mock.method(outbox, 'insert', async function (m, event) {
      await insert.call(this, m, event);
      if (event.action === 'service_sheet.correct') {
        if (failure === 'outbox') throw Error('synthetic D6 rollback');
        elapsed = true;
      }
    });
    try { await h.error(await correct(sheet, { key }), failure === 'outbox' ? 500 : 401, failure === 'outbox' ? 'INTERNAL_ERROR' : 'SESSION_REQUIRED'); }
    finally { mock.mock.restore(); clock.mock.restore(); }
    assert.deepEqual(await historyState(sheet), before);
    await h.success(await correct(sheet, { key }), 201);
  });
  for (const change of ['expiry', 'assignment']) test(`D6 revalidates ${change} after waiting for the job lock`, async t => {
    const sheet = await approved(), before = await historyState(sheet), runner = h.db.createQueryRunner(), query = EntityManager.prototype.query;
    let elapsed = false, pending;
    const mock = t.mock.method(EntityManager.prototype, 'query', async function (sql, ...args) {
      const rows = await query.call(this, sql, ...args);
      return elapsed && sql === 'SELECT clock_timestamp() AS now' ? [{ now: new Date(Date.now() + 31 * 60000) }] : rows;
    });
    try {
      await runner.startTransaction(); const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
      await runner.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [sheet.jobId]);
      pending = correct(sheet); await waitForLock(pid, /FROM "public"\."jobs"/);
      if (change === 'expiry') elapsed = true;
      else await runner.query('UPDATE public.job_assignments SET unassigned_at=clock_timestamp(),unassigned_by=$1 WHERE job_id=$2 AND account_id=$3', [h.accounts.management.id, sheet.jobId, h.accounts.technician.id]);
      await runner.commitTransaction(); await h.error(await pending, change === 'expiry' ? 401 : 404, change === 'expiry' ? 'SESSION_REQUIRED' : 'NOT_FOUND');
    } finally { if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); if (pending) await pending; mock.mock.restore(); }
    assert.deepEqual(await historyState(sheet, 'management'), before);
  });

});
