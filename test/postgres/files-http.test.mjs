import { completeJob, completeSheetVersion, removeJobs } from '../helpers/jobs.mjs';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { Readable } from 'node:stream';
import { after, before, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { hash } from 'argon2';
import { decodeJwt } from 'jose';
import sharp from 'sharp';
import { EntityManager } from 'typeorm';
import { createApp } from '../../dist/app.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { AuthSession } from '../../dist/auth/session.entity.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { File } from '../../dist/files/file.entity.js';
import { FileUploadReceipt } from '../../dist/files/file-upload-receipt.entity.js';
import { FilesStorageError } from '../../dist/files/storage/files-storage.js';
import { FakeFilesStorage } from '../../dist/files/storage/fake-files-storage.js';
import { UnconfiguredFilesStorage } from '../../dist/files/storage/unconfigured-files-storage.js';
import { defaultWorkAccess } from '../../dist/jobs/default-work-access.js';
import { Job } from '../../dist/jobs/job.entity.js';
import { demoPdf, image } from '../helpers/files.mjs';

const roles = ['technician', 'supervisor', 'management', 'finance', 'warehouse', 'reader'];
const origin = 'https://omega.example.test';
const password = randomBytes(24).toString('base64url');
const accounts = {}, cookies = {}, accountIds = [], jobIds = [], assignments = new Set();
let app, db, base, passwordHash, jpeg, work, putFault, puts = 0;
const storage = new FakeFilesStorage({ faults: {
  put: async () => { puts++; await putFault?.(); },
} });
const workAccess = { async canAccessWork(actor, jobId, manager) {
  return assignments.has(`${actor.id}:${jobId}`) || defaultWorkAccess.canAccessWork(actor, jobId, manager);
} };
async function actor(role, username = randomUUID()) {
  const account = await db.getRepository(Account).save({ username, displayName: 'Archivos Demo', role, passwordHash });
  accountIds.push(account.id);
  return account;
}
async function login(account) {
  const { token } = await app.get(AuthService).login(account.username, password, null);
  return '__Host-omega_session=' + token;
}
async function job(status = 'en_proceso', assign = true) {
  const row = await completeJob(db.manager, { jobCode: `OBR-${randomUUID().toUpperCase()}`, name: 'Obra Demo', status });
  jobIds.push(row.id);
  if (assign) for (const role of ['technician', 'supervisor']) assignments.add(`${accounts[role].id}:${row.id}`);
  return row;
}
async function request(method, path = '', body, options = {}) {
  const cookie = Object.hasOwn(options, 'cookie') ? options.cookie : cookies[options.role ?? 'technician'];
  const form = body instanceof FormData;
  const response = await fetch((options.base ?? base) + path, { method,
    headers: { origin, 'x-omega-request': '1', ...(!form && { 'content-type': 'application/json' }),
      ...(cookie && { cookie }), ...options.headers },
    ...(body !== undefined && { body: form || options.raw ? body : JSON.stringify(body) }),
  });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response;
}
function form(bytes = jpeg, fields = {}, extras = []) {
  const body = new FormData();
  for (const [key, value] of Object.entries({ uploadId: randomUUID(), slot: 'before', ...fields })) {
    if (value !== undefined) body.append(key, String(value));
  }
  for (const [key, value] of extras) body.append(key, value);
  // Intentionally bogus client MIME and filename: only bytes determine acceptance.
  if (bytes !== null) body.append('file', new Blob([bytes], { type: 'text/plain' }), 'renamed.jpg');
  return body;
}
async function error(response, status, code, field, detail) {
  assert.equal(response.status, status);
  const body = await response.json();
  assert.equal(body.code, code);
  assert.deepEqual(Object.keys(body).sort(), field ? ['code', 'details'] : ['code']);
  if (field) assert.ok(body.details.some(item => item.field === field && item.code === detail), JSON.stringify(body));
}
async function success(response, status = 201) {
  assert.equal(response.status, status);
  const body = await response.json();
  assert.equal(JSON.stringify(body).includes('storageKey'), false);
  if (status === 201) assert.equal(response.headers.get('location'), `/api/files/${body.id}`);
  return body;
}
const upload = (fields = {}, bytes = jpeg, options = {}) => request('POST', '', form(bytes, fields), options);
const activeCount = () => db.query('SELECT id FROM public.files WHERE uploaded_by=ANY($1::int[]) AND deleted_at IS NULL ORDER BY id', [accountIds]);
const receipts = () => db.query('SELECT * FROM public.file_upload_receipts WHERE actor_id=ANY($1::int[]) ORDER BY actor_id,upload_id', [accountIds]);
const objects = async () => (await storage.listPrefix()).objects;
async function clearDrafts() {
  // Make cases independent without weakening production history constraints.
  await db.query(`UPDATE public.files SET deleted_at=clock_timestamp()
    WHERE uploaded_by=ANY($1::int[]) AND deleted_at IS NULL AND immutable_at IS NULL`, [accountIds]);
}

before(async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Use a disposable local TEST_DATABASE_URL.');
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.FILES_STORAGE = 'fake';
  delete process.env.MONGODB_URI;
  process.env.FRONTEND_ORIGIN = origin;
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  db = await createPostgresDataSource(process.env.TEST_DATABASE_URL).initialize();
  await db.runMigrations();
  app = await createApp({ storage, workAccess, cleanup: { enabled: false } });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl() + '/api/files';
  passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  for (const role of roles) { accounts[role] = await actor(role); cookies[role] = await login(accounts[role]); }
  accounts.technician2 = await actor('technician'); cookies.technician2 = await login(accounts.technician2);
  work = await job();
  jpeg = await image();
});
after(async () => {
  await app?.close();
  if (!db?.isInitialized) return;
  try {
    // Test-only fixture removal: the history trigger is restored atomically, even on failure.
    await db.transaction(async manager => {
      await manager.query('DELETE FROM public.inventory_evidence_links WHERE attachment_id IN (SELECT id FROM public.files WHERE uploaded_by=ANY($1::int[])) OR count_id IN (SELECT id FROM public.inventory_counts WHERE recorded_by=ANY($1::int[]))', [accountIds]);
      await manager.query("DELETE FROM public.audit_outbox WHERE payload->>'module'='files' AND (payload->>'recordId')::int IN (SELECT id FROM public.files WHERE uploaded_by=ANY($1::int[]))", [accountIds]);
      await manager.query('DELETE FROM public.file_upload_receipts WHERE actor_id=ANY($1::int[])', [accountIds]);
      await manager.query('ALTER TABLE public.files DISABLE TRIGGER files_protect_history');
      await manager.query('DELETE FROM public.files WHERE uploaded_by=ANY($1::int[])', [accountIds]);
      await manager.query('ALTER TABLE public.files ENABLE TRIGGER files_protect_history');
      await removeJobs(manager, jobIds);
      await manager.query('ALTER TABLE public.inventory_counts DISABLE TRIGGER inventory_counts_decision_only');
      const [counts] = await manager.query('DELETE FROM public.inventory_counts WHERE recorded_by=ANY($1::int[]) RETURNING warehouse_id,item_id', [accountIds]);
      await manager.query('ALTER TABLE public.inventory_counts ENABLE TRIGGER inventory_counts_decision_only');
      await manager.query('DELETE FROM public.items WHERE id=ANY($1::int[])', [counts.map(row => row.item_id)]);
      await manager.query('DELETE FROM public.warehouses WHERE id=ANY($1::int[])', [counts.map(row => row.warehouse_id)]);
      for (const [table, column] of [['auth_events', 'account_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
        await manager.query(`DELETE FROM public.${table} WHERE ${column}=ANY($1::int[])`, [accountIds]);
      }
    });
  } finally { await db.destroy(); }
});

test('upload DTO, private CP-48 stream, metadata and paginated list', async () => {
  const row = await success(await upload({ jobId: work.id }));
  assert.deepEqual(Object.keys(row).sort(), ['id', 'kind', 'slot', 'jobId', 'sheetId', 'contentType', 'byteSize',
    'checksumSha256', 'uploadedBy', 'createdAt', 'immutableAt'].sort());
  assert.equal(row.jobId, work.id); assert.equal(row.sheetId, null); assert.equal(row.immutableAt, null);
  assert.equal(row.uploadedBy, accounts.technician.id);
  assert.equal(row.contentType, 'image/jpeg');
  assert.equal(new Date(row.createdAt).toISOString(), row.createdAt);
  assert.deepEqual(await success(await request('GET', `/${row.id}`), 200), row);
  const content = await request('GET', `/${row.id}/content`);
  assert.equal(content.status, 200);
  assert.equal(content.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(content.headers.get('content-type'), 'image/jpeg');
  assert.equal(Number(content.headers.get('content-length')), jpeg.length);
  assert.deepEqual(Buffer.from(await content.arrayBuffer()), jpeg);
  const list = await success(await request('GET', `?jobId=${work.id}&limit=1&offset=0`), 200);
  assert.equal(list.total, 1); assert.equal(list.limit, 1); assert.equal(list.offset, 0);
  assert.deepEqual(list.items, [row]);
  assert.deepEqual(await success(await request('GET', `?jobId=${work.id}&offset=99`), 200), { items: [], total: 1, limit: 20, offset: 99 });
});

test('same-length corrupted content cannot complete a download before the delayed stream end', async () => {
  const row = await success(await upload({ jobId: work.id })), get = storage.get;
  storage.get = async function (key, options) {
    const object = await get.call(this, key, options);
    const bytes = Buffer.concat(await Array.fromAsync(object.body));
    bytes[bytes.length - 1] ^= 1;
    return { ...object, body: Readable.from((async function* () {
      yield bytes.subarray(0, -1);
      yield bytes.subarray(-1);
      await setTimeout(50);
    })()) };
  };
  try {
    const response = await request('GET', `/${row.id}/content`);
    assert.equal(response.status, 200);
    assert.equal(Number(response.headers.get('content-length')), row.byteSize);
    await assert.rejects(() => response.arrayBuffer(), TypeError);
  } finally { storage.get = get; }
});

test('role matrix: excluded roles get 404 before ids/body; management and supervisor cannot mutate', async () => {
  const row = await success(await upload({ jobId: work.id }));
  for (const role of roles) {
    const allowed = ['technician', 'supervisor', 'management'].includes(role);
    for (const path of [`/${row.id}`, `/${row.id}/content`, `?jobId=${work.id}`]) {
      const response = await request('GET', path, undefined, { role });
      if (allowed) { assert.equal(response.status, 200); await response.arrayBuffer(); }
      else await error(response, 404, 'NOT_FOUND');
    }
    if (role === 'technician') continue;
    for (const [method, path, body] of [['POST', '', form()], ['POST', `/${row.id}/links`, { jobId: work.id }], ['DELETE', `/${row.id}`, {}]]) {
      await error(await request(method, path, body, { role }), allowed ? 403 : 404, allowed ? 'FORBIDDEN' : 'NOT_FOUND');
    }
    if (!allowed) await error(await request('DELETE', '/invalid?unexpected=1', 'malformed', { role, raw: true }), 404, 'NOT_FOUND');
  }
  for (const path of [`/${row.id}`, `/${row.id}/content`, '/2147483647', `?jobId=${work.id}`]) {
    await error(await request('GET', path, undefined, { role: 'technician2' }), 404, 'NOT_FOUND');
  }
  const loose = await success(await upload());
  for (const role of ['technician2', 'management', 'supervisor']) {
    await error(await request('GET', `/${loose.id}`, undefined, { role }), 404, 'NOT_FOUND');
  }
  const outside = await job('en_proceso', false);
  await error(await upload({ jobId: outside.id }), 404, 'NOT_FOUND');
});

test('CP-47: binary formats, exact input cap, corrupt files and strict multipart', async () => {
  await clearDrafts();
  await error(await upload({}, Buffer.from('renamed text.jpg')), 415, 'UNSUPPORTED_MEDIA_TYPE');
  await error(await upload({}, Buffer.from('GIF89a')), 415, 'UNSUPPORTED_MEDIA_TYPE');
  for (const format of ['jpeg', 'png', 'webp']) {
    const bytes = await image(format);
    await error(await upload({}, bytes.subarray(0, bytes.length - 5)), 400, 'VALIDATION_FAILED', 'file', 'INVALID_FORMAT');
  }
  await error(await upload({}, Buffer.alloc(8388609)), 413, 'PAYLOAD_TOO_LARGE');
  await error(await request('POST', '', form(null)), 400, 'VALIDATION_FAILED', 'file', 'REQUIRED');
  await error(await request('POST', '', form(jpeg, { uploadId: undefined })), 400, 'VALIDATION_FAILED', 'uploadId', 'REQUIRED');
  await error(await request('POST', '', form(jpeg, { slot: 'other' })), 400, 'VALIDATION_FAILED', 'slot', 'INVALID_FORMAT');
  await error(await request('POST', '', form(jpeg, {}, [['uploadId', randomUUID()]])), 400, 'VALIDATION_FAILED', 'uploadId', 'DUPLICATE');
  await error(await request('POST', '', form(jpeg, {}, [['sheetId', '1']])), 400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');
  const duplicate = form(); duplicate.append('file', new Blob([jpeg]), 'second.jpg');
  await error(await request('POST', '', duplicate), 400, 'VALIDATION_FAILED', 'file', 'DUPLICATE');
  await error(await request('POST', '', {}), 415, 'UNSUPPORTED_MEDIA_TYPE');
  await error(await request('POST', '', '--broken', { raw: true, headers: { 'content-type': 'multipart/form-data; boundary=demo' } }), 400, 'BAD_REQUEST');
  const bytes = demoPdf(), padded = Buffer.concat([bytes.subarray(0, -1), Buffer.alloc(8388608 - bytes.length, 32), Buffer.from('\n')]);
  const exact = await success(await upload({ slot: 'document' }, padded));
  assert.equal(exact.byteSize, 8388608);
});

test('compression fully decodes photos; signatures and PDFs retain original bytes', async () => {
  await clearDrafts();
  for (const format of ['jpeg', 'png', 'webp']) {
    const row = await success(await upload({}, await image(format, 1400, 700)));
    assert.equal(row.contentType, 'image/jpeg');
    const bytes = Buffer.from(await (await request('GET', `/${row.id}/content`)).arrayBuffer());
    const metadata = await sharp(bytes).metadata();
    assert.deepEqual([metadata.width, metadata.height], [900, 450]);
    assert.equal(metadata.exif, undefined); await sharp(bytes).stats();
  }
  for (const [slot, bytes] of [['signature', await image('png', 1200)], ['signature', await image('webp')], ['document', demoPdf()]]) {
    const row = await success(await upload({ slot }, bytes));
    const response = await request('GET', `/${row.id}/content`);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    if (slot === 'document') assert.equal(response.headers.get('content-disposition'), `attachment; filename="file-${row.id}.pdf"`);
  }
});

test('idempotent replay uses initial DTO and Location; races publish once; different bytes conflict', async () => {
  await clearDrafts();
  const uploadId = randomUUID(), initialPuts = puts;
  const first = await upload({ uploadId, jobId: work.id });
  const original = await success(first);
  const repeat = await upload({ uploadId, slot: 'signature' });
  assert.deepEqual(await success(repeat), original);
  assert.equal(repeat.headers.get('location'), first.headers.get('location'));
  assert.equal(puts, initialPuts + 1);
  await error(await upload({ uploadId }, await image('png')), 409, 'IDEMPOTENCY_KEY_REUSED');
  assignments.delete(`${accounts.technician.id}:${work.id}`);
  try { await error(await upload({ uploadId }), 404, 'NOT_FOUND'); }
  finally { assignments.add(`${accounts.technician.id}:${work.id}`); }
  const raceId = randomUUID(), beforePuts = puts;
  const result = await Promise.all([upload({ uploadId: raceId }), upload({ uploadId: raceId })]);
  assert.deepEqual(await success(result[0]), await success(result[1]));
  assert.equal(puts, beforePuts + 1);
  assert.equal((await receipts()).filter(row => row.upload_id === raceId).length, 1);
  await request('DELETE', `/${original.id}`, {});
  await error(await upload({ uploadId }), 404, 'NOT_FOUND');
});

test('put failure, a paused publication and PostgreSQL rollback leave no usable reference; keys can retry', async t => {
  await clearDrafts();
  const uploadId = randomUUID(), initial = await activeCount(), initialReceipts = await receipts(), initialObjects = await objects();
  putFault = () => { throw new FilesStorageError('STORAGE_UNAVAILABLE'); };
  try { await error(await upload({ uploadId }), 503, 'STORAGE_UNAVAILABLE'); }
  finally { putFault = undefined; }
  assert.deepEqual(await activeCount(), initial); assert.deepEqual(await receipts(), initialReceipts);
  assert.deepEqual(await objects(), initialObjects);
  const pause = Promise.withResolvers(), resume = Promise.withResolvers();
  putFault = async () => { pause.resolve(); await resume.promise; };
  const pending = upload({ uploadId, jobId: work.id });
  await pause.promise;
  try {
    assert.deepEqual(await activeCount(), initial);
    assert.equal((await success(await request('GET', `?jobId=${work.id}`, undefined, { role: 'management' }), 200)).total, 0);
  } finally { putFault = undefined; resume.resolve(); }
  await success(await pending);
  const before = await objects(), failedId = randomUUID(), save = EntityManager.prototype.save;
  let failed = false;
  const mock = t.mock.method(EntityManager.prototype, 'save', async function (entity, ...args) {
    if (entity === File && !failed) { failed = true; throw new Error('Synthetic database rollback'); }
    return save.call(this, entity, ...args);
  });
  try { await error(await upload({ uploadId: failedId }), 500, 'INTERNAL_ERROR'); }
  finally { mock.mock.restore(); }
  assert.equal(failed, true); assert.deepEqual(await objects(), before);
  assert.equal((await receipts()).some(row => row.upload_id === failedId), false);
  await success(await upload({ uploadId: failedId }));
});

test('a lost commit acknowledgement preserves the committed object and receipt for replay', async t => {
  await clearDrafts();
  const uploadId = randomUUID(), before = await objects();
  const runner = db.createQueryRunner(), prototype = Object.getPrototypeOf(runner);
  const commit = prototype.commitTransaction;
  let lost = false;
  const mock = t.mock.method(prototype, 'commitTransaction', async function (...args) {
    const receipt = !lost && await this.manager.findOneBy(FileUploadReceipt, { actorId: accounts.technician.id, uploadId });
    const result = await commit.apply(this, args);
    if (receipt && !lost) { lost = true; throw new Error('Synthetic lost commit acknowledgement'); }
    return result;
  });
  try { await error(await upload({ uploadId }), 500, 'INTERNAL_ERROR'); }
  finally { mock.mock.restore(); await runner.release(); }
  assert.equal(lost, true);
  assert.equal((await objects()).length, before.length + 1);
  const receipt = await db.getRepository(FileUploadReceipt).findOneByOrFail({ actorId: accounts.technician.id, uploadId });
  const response = await upload({ uploadId });
  assert.deepEqual(await success(response), receipt.responseBody);
  assert.deepEqual(Buffer.from(await (await request('GET', `/${receipt.fileId}/content`)).arrayBuffer()), jpeg);
});

test('soft delete, attachment idempotency, closed jobs, immutable files and evidence references', async () => {
  await clearDrafts();
  const loose = await success(await upload());
  await error(await request('DELETE', `/${loose.id}`, {}, { role: 'technician2' }), 404, 'NOT_FOUND');
  const attached = await success(await request('POST', `/${loose.id}/links`, { jobId: work.id }), 200);
  assert.equal(attached.jobId, work.id);
  const again = await request('POST', `/${loose.id}/links`, { jobId: work.id });
  assert.equal(again.headers.get('location'), `/api/files/${loose.id}`);
  assert.deepEqual(await success(again, 200), attached);
  const other = await job();
  await error(await request('POST', `/${loose.id}/links`, { jobId: other.id }), 409, 'FILE_ALREADY_ATTACHED');
  const closed = await job('finalizada');
  await error(await upload({ jobId: closed.id }), 409, 'JOB_CLOSED');
  const draft = await success(await upload());
  await error(await request('POST', `/${draft.id}/links`, { jobId: closed.id }), 409, 'JOB_CLOSED');
  await db.getRepository(Job).update(work.id, { status: 'finalizada' });
  assert.equal((await request('GET', `/${loose.id}/content`)).status, 200);
  const deletion = await request('DELETE', `/${loose.id}`, {});
  assert.equal(deletion.status, 204); assert.equal(await deletion.text(), ''); assert.equal(deletion.headers.get('location'), null);
  for (const path of [`/${loose.id}`, `/${loose.id}/content`]) await error(await request('GET', path), 404, 'NOT_FOUND');
  assert.equal((await success(await request('GET', `?jobId=${work.id}`), 200)).total, 0);
  await db.getRepository(Job).update(work.id, { status: 'en_proceso' });
  const approved = await success(await upload({ jobId: work.id }));
  await db.getRepository(File).update(approved.id, { sheetId: await completeSheetVersion(db.manager, work.id, accounts.technician.id), immutableAt: () => 'clock_timestamp()' });
  await error(await request('DELETE', `/${approved.id}`, {}), 409, 'FILE_IMMUTABLE');
  await error(await request('POST', `/${approved.id}/links`, { jobId: other.id }), 409, 'FILE_IMMUTABLE');
  const used = await success(await upload());
  // Use a real closed inventory count; all committed fixtures are removed in after().
  await db.transaction(async manager => {
    const [{ id: warehouseId }] = await manager.query('INSERT INTO public.warehouses(name) VALUES ($1) RETURNING id', [randomUUID()]);
    const [{ id: itemId }] = await manager.query(`INSERT INTO public.items(item_code,name,unit,current_list_price)
      VALUES ($1,'Evidencia Demo','UN',1) RETURNING id`, [`ART-${randomUUID().toUpperCase()}`]);
    const [{ id: countId }] = await manager.query(`INSERT INTO public.inventory_counts
      (warehouse_id,item_id,unit,expected_quantity,counted_quantity,expected_version,recorded_by,status)
      VALUES ($1,$2,'UN',1,1,0,$3,'closed') RETURNING id`, [warehouseId, itemId, accounts.technician.id]);
    await manager.query('INSERT INTO public.inventory_evidence_links(count_id,attachment_id) VALUES ($1,$2)', [countId, used.id]);
  });
  await error(await request('DELETE', `/${used.id}`, {}), 409, 'FILE_IN_USE');

});

test('ten-file caps serialize uploads and attaching into a full job; deleted files free capacity', async () => {
  await clearDrafts();
  const full = await job();
  const ids = [];
  for (let index = 0; index < 9; index++) ids.push((await success(await upload({ jobId: full.id }))).id);
  assignments.add(`${accounts.technician2.id}:${full.id}`);
  const race = await Promise.all([upload({ jobId: full.id }), upload({ jobId: full.id }, jpeg, { role: 'technician2' })]);
  assert.deepEqual(race.map(response => response.status).sort(), [201, 409]);
  for (const response of race) if (response.status === 409) await error(response, 409, 'FILE_LIMIT_REACHED'); else await success(response);
  const loose = await success(await upload());
  await error(await request('POST', `/${loose.id}/links`, { jobId: full.id }), 409, 'FILE_LIMIT_REACHED');
  assert.equal((await request('DELETE', `/${ids[0]}`, {})).status, 204);
  await success(await request('POST', `/${loose.id}/links`, { jobId: full.id }), 200);
  for (let index = 0; index < 10; index++) await success(await upload());
  await error(await upload(), 409, 'FILE_LIMIT_REACHED');
});

test('job closure wins against a waiting publication and does not consume its uploadId', async () => {
  const closing = await job(), uploadId = randomUUID(), before = await objects();
  const runner = db.createQueryRunner();
  let pending, blocked = false;
  try {
    await runner.connect();
    await runner.startTransaction();
    await runner.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [closing.id]);
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    pending = upload({ jobId: closing.id, uploadId });
    for (let attempt = 0; attempt < 100; attempt++) {
      const [{ waiting }] = await db.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting', [pid]);
      if (waiting) { blocked = true; break; }
      await setTimeout(20);
    }
    await runner.commitTransaction();
    await error(await pending, 409, 'JOB_CLOSED');
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    await pending;
  }
  assert.equal(blocked, true, 'Publication and closure must contend on the job row');
  assert.deepEqual(await objects(), before);
  assert.equal((await receipts()).some(row => row.upload_id === uploadId), false);
  await success(await upload({ jobId: (await job()).id, uploadId }));
});

test('sessions and origin protect content and mutations without extending session activity', async () => {
  await clearDrafts();
  const row = await success(await upload());
  await error(await request('GET', `/${row.id}/content`, undefined, { cookie: null }), 401, 'SESSION_REQUIRED');
  const cookie = await login(accounts.technician), sessionId = decodeJwt(cookie.split('=')[1]).jti;
  const session = await db.getRepository(AuthSession).findOneByOrFail({ id: sessionId });
  await success(await upload({}, jpeg, { cookie }));
  const response = await request('GET', `/${row.id}/content`, undefined, { cookie }); await response.arrayBuffer();
  assert.deepEqual((await db.getRepository(AuthSession).findOneByOrFail({ id: sessionId })).lastActivityAt, session.lastActivityAt);
  await db.getRepository(AuthSession).update(sessionId, { startedAt: new Date(Date.now() - 2 * 3600000), lastActivityAt: new Date(Date.now() - 31 * 60000) });
  await error(await request('GET', `/${row.id}/content`, undefined, { cookie }), 401, 'SESSION_REQUIRED');
  const revoked = await login(accounts.technician), revokedId = decodeJwt(revoked.split('=')[1]).jti;
  await db.getRepository(AuthSession).update(revokedId, { revokedAt: () => 'clock_timestamp()' });
  await error(await request('GET', `/${row.id}/content`, undefined, { cookie: revoked }), 401, 'SESSION_REQUIRED');
  await db.getRepository(Account).update(accounts.technician.id, { isActive: false });
  try { await error(await request('GET', `/${row.id}/content`), 401, 'SESSION_REQUIRED'); }
  finally {
    await db.getRepository(Account).update(accounts.technician.id, { isActive: true });
    cookies.technician = await login(accounts.technician);
  }
  for (const headers of [{ origin: 'https://other.example' }, { 'x-omega-request': '' }]) {
    await error(await upload({}, jpeg, { headers }), 403, 'REQUEST_ORIGIN_REJECTED');
  }
  for (const query of ['jobId=1&limit=101', 'jobId=1&offset=-1', 'unexpected=1', 'jobId=1&jobId=2']) {
    const response = await request('GET', '?' + query); assert.equal(response.status, 400); await response.arrayBuffer();
  }
  await error(await request('GET', `/${row.id}?limit=1`), 400, 'VALIDATION_FAILED', 'query', 'UNEXPECTED_PARAMETER');
  await error(await request('DELETE', `/${row.id}`, { sheetId: 1 }), 400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');
  for (const id of ['bad', '0', '-1', '01', '2147483648']) await error(await request('GET', '/' + id), 404, 'NOT_FOUND');
  const missing = await success(await upload());
  const entity = await db.getRepository(File).findOneByOrFail({ id: missing.id });
  await storage.delete(entity.storageKey);
  await error(await request('GET', `/${missing.id}/content`), 503, 'STORAGE_UNAVAILABLE');
});

test('session expiration during put prevents confirmation and compensates storage', async t => {
  await clearDrafts();
  const before = await objects(), activeBefore = await activeCount(), query = EntityManager.prototype.query;
  let elapsed = false;
  const mock = t.mock.method(EntityManager.prototype, 'query', async function (sql, ...args) {
    const result = await query.call(this, sql, ...args);
    return elapsed && sql === 'SELECT clock_timestamp() AS now' ? [{ now: new Date(Date.now() + 31 * 60000) }] : result;
  });
  putFault = () => { elapsed = true; };
  try { await error(await upload(), 401, 'SESSION_REQUIRED'); }
  finally { putFault = undefined; mock.mock.restore(); }
  assert.deepEqual(await objects(), before);
  assert.deepEqual(await activeCount(), activeBefore);
});

test('cut multipart never publishes bytes or consumes an upload receipt', async () => {
  await clearDrafts();
  const initial = await receipts(), before = puts;
  await new Promise(resolve => {
    const req = httpRequest(base, { method: 'POST', headers: { origin, cookie: cookies.technician,
      'x-omega-request': '1', 'content-type': 'multipart/form-data; boundary=demo' } });
    req.on('error', resolve);
    req.write('--demo\r\nContent-Disposition: form-data; name="file"; filename="demo.jpg"\r\nContent-Type: image/jpeg\r\n\r\n');
    req.write(jpeg.subarray(0, 10));
    // Let authentication finish so this exercises an interrupted multipart rather than connection setup.
    setTimeout(100).then(() => req.destroy());
  });
  await setTimeout(30);
  assert.deepEqual(await receipts(), initial); assert.equal(puts, before);
});

test('unconfigured storage returns 503 for an authorized upload while health and auth still start', async () => {
  const noStorage = await createApp({ storage: new UnconfiguredFilesStorage(), workAccess });
  try {
    await noStorage.listen(0, '127.0.0.1');
    const url = await noStorage.getUrl();
    assert.equal((await fetch(url + '/api/health')).status, 200);
    await error(await request('POST', '', form(), { base: url + '/api/files' }), 503, 'STORAGE_NOT_CONFIGURED');
    const auth = await fetch(url + '/api/auth/session', { headers: { cookie: cookies.technician } });
    assert.equal(auth.status, 200);
  } finally { await noStorage.close(); }
});
