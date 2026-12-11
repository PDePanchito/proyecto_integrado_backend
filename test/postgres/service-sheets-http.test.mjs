import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { before, after, test } from 'node:test';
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
  await h.db.query(`DELETE FROM public.service_sheet_photos WHERE version_id IN
    (SELECT v.id FROM public.service_sheet_versions v JOIN public.service_sheets s ON s.id=v.sheet_id WHERE s.author_id=ANY($1::int[]))`,
  [Object.values(h.accounts).map(a => a.id)]);
  await h.db.query(`UPDATE public.service_sheet_versions SET signature_file_id=NULL WHERE signature_file_id IS NOT NULL
    AND sheet_id IN (SELECT id FROM public.service_sheets WHERE author_id=ANY($1::int[]))`, [Object.values(h.accounts).map(a => a.id)]);
  await h.cleanup();
});
const post = (job, body = {}, options = {}) => h.request('POST', `/jobs/${job.id}/service-sheets`, body, { role: 'technician', ...options });
const create = async (job, body, options) => h.success(await post(job, body, options), 201);
const get = (sheet, role = 'technician', path = '') => h.request('GET', `/service-sheets/${sheet.id}${path}`, undefined, { role });
const list = (job, role = 'technician', query = '') => h.request('GET', `/jobs/${job.id}/service-sheets${query}`, undefined, { role });
async function team() { return h.create({ technicianIds: [h.accounts.technician.id, h.accounts.technician2.id] }); }
async function upload(job, slot, role = 'technician') {
  const { image } = await import('../helpers/files.mjs');
  const form = new FormData(), uploadId = randomUUID();
  for (const [key, value] of Object.entries({ uploadId, slot, jobId: job.id })) form.append(key, String(value));
  form.append('file', new Blob([await image(slot === 'signature' ? 'png' : 'jpeg')]), 'demo');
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
    for (const path of [`/service-sheets/${sheet.id}`, `/service-sheets/${sheet.id}/versions/${sheet.currentVersionId}`, `/jobs/${job.id}/service-sheets`]) {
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
    reached.resolve(); await resume.promise; return originalGet.apply(this, args);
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
    } else await reached.promise;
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
