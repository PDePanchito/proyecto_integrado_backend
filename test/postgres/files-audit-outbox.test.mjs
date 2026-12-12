import { completeJob, completeSheetVersion, removeJobs } from '../helpers/jobs.mjs';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, afterEach, before, test } from 'node:test';
import { hash } from 'argon2';
import { Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { createApp } from '../../dist/app.js';
import { AuditError } from '../../dist/audit/audit.error.js';
import { auditEventSchema } from '../../dist/audit/audit-event.js';
import { AuditOutboxService } from '../../dist/audit/audit-outbox.service.js';
import { AuditService } from '../../dist/audit/audit.service.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { File } from '../../dist/files/file.entity.js';
import { FileUploadReceipt } from '../../dist/files/file-upload-receipt.entity.js';
import { FilesCleanupWorker } from '../../dist/files/files-cleanup.worker.js';
import { lockFileKey } from '../../dist/files/files-idempotency.js';
import { FakeFilesStorage } from '../../dist/files/storage/fake-files-storage.js';
import { newFileStorageKey } from '../../dist/files/storage/files-storage.js';
import { UnconfiguredFilesStorage } from '../../dist/files/storage/unconfigured-files-storage.js';
import { InventoryCount } from '../../dist/inventory/inventory-count.entity.js';
import { InventoryEvidenceLink } from '../../dist/inventory/inventory-evidence-link.entity.js';
import { Item } from '../../dist/items/item.entity.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';
import { image } from '../helpers/files.mjs';
import { worker } from './helpers/audit-outbox.mjs';

const origin = 'https://files-audit.example.test';
const password = randomBytes(24).toString('base64url');
const day = 86400000;
let db, app, base, account, outsider, cookie, otherCookie, job, jpeg, existing;
let now = new Date(), deleteFault, putFault;
const storage = new FakeFilesStorage({ now: () => now, faults: {
  delete: async () => { await deleteFault?.(); }, put: async () => { await putFault?.(); },
} });
const fileIds = [];
async function request(method, path = '', body, actorCookie = cookie) {
  const form = body instanceof FormData;
  return fetch(base + path, { method,
    headers: { origin, 'x-omega-request': '1', cookie: actorCookie, ...(!form && { 'content-type': 'application/json' }) },
    ...(body !== undefined && { body: form ? body : JSON.stringify(body) }),
  });
}
async function upload(fields = {}, bytes = jpeg, actorCookie = cookie) {
  const form = new FormData();
  for (const [field, value] of Object.entries({ uploadId: randomUUID(), slot: 'before', ...fields })) form.append(field, String(value));
  form.append('file', new Blob([bytes]), 'fixture.jpg');
  return request('POST', '', form, actorCookie);
}
async function created(fields = {}) {
  const response = await upload(fields);
  assert.equal(response.status, 201);
  const view = await response.json(); fileIds.push(view.id);
  return view;
}
async function rows(id) {
  return db.query(`SELECT * FROM public.audit_outbox WHERE payload->>'module'='files'
    AND (payload->>'recordId')::int = ANY($1::int[]) ORDER BY payload->>'action', event_id`, [[id].flat()]);
}
async function clearQueue() {
  await db.query(`DELETE FROM public.audit_outbox WHERE payload->>'module'='files'
    AND (payload->>'recordId')::int = ANY($1::int[])`, [fileIds]);
}
function cleanup(t, options = {}) {
  const instance = new FilesCleanupWorker({ get: async () => db }, options.storage ?? storage, app.get(AuditOutboxService),
    { enabled: true, now: () => now });
  t.after(() => instance.onModuleDestroy());
  return instance;
}
async function fixture(changes = {}, targetStorage = storage) {
  const key = newFileStorageKey();
  await targetStorage.put(key, jpeg, 'image/jpeg');
  const row = await db.getRepository(File).save({ uploadedBy: account.id, createdAt: now,
    kind: 'photo', slot: 'before', contentType: 'image/jpeg', byteSize: jpeg.length,
    checksumSha256: 'a'.repeat(64), storageKey: key, ...changes });
  fileIds.push(row.id);
  return row;
}
const read = id => db.getRepository(File).findOneByOrFail({ id });

before(async () => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url, 'Use a disposable local TEST_DATABASE_URL.');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Only local databases are permitted.');
  process.env.DATABASE_URL = url;
  process.env.FILES_STORAGE = 'fake';
  delete process.env.MONGODB_URI;
  process.env.FRONTEND_ORIGIN = origin;
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  db = await createPostgresDataSource(url).initialize();
  await db.runMigrations();
  existing = db.createQueryRunner();
  await existing.startTransaction();
  await existing.query('SELECT event_id FROM public.audit_outbox FOR UPDATE');
  // Keep unrelated file histories out of these explicit cleanup sweeps, just as outbox fixtures above.
  await existing.query('SELECT id FROM public.files FOR UPDATE');
  app = await createApp({ storage, cleanup: { enabled: false }, workAccess: {
    canAccessWork: async (actor, id) => actor.id === account?.id && id === job?.id,
  } });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl() + '/api/files';
  const passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  account = await db.getRepository(Account).save({ username: randomUUID(), displayName: 'Files Demo', passwordHash, role: 'technician' });
  outsider = await db.getRepository(Account).save({ username: randomUUID(), displayName: 'Other Demo', passwordHash, role: 'technician' });
  cookie = '__Host-omega_session=' + (await app.get(AuthService).login(account.username, password, null)).token;
  otherCookie = '__Host-omega_session=' + (await app.get(AuthService).login(outsider.username, password, null)).token;
  // The delivery tests below count calls for file events. Keep the fixture logins out of that queue.
  await db.query(`DELETE FROM public.audit_outbox WHERE payload->>'action'='auth.login_succeeded'
    AND payload->>'recordId'=ANY($1::text[])`, [[String(account.id), String(outsider.id)]]);
  job = await completeJob(db.manager, { jobCode: randomUUID().toUpperCase(), name: 'Obra Demo', status: 'en_proceso' });
  jpeg = await image();
});
afterEach(async () => {
  deleteFault = undefined; putFault = undefined;
  if (!db?.isInitialized) return;
  await clearQueue();
  // Do not leave earlier fixtures eligible for unrelated later TTL sweeps.
  await db.query(`UPDATE public.files SET deleted_at=GREATEST(clock_timestamp(),created_at)
    WHERE uploaded_by=$1 AND deleted_at IS NULL AND immutable_at IS NULL`, [account.id]);
  now = new Date();
});
after(async () => {
  await app?.close();
  if (!db?.isInitialized) return;
  try {
    if (existing?.isTransactionActive) await existing.rollbackTransaction();
    await existing?.release();
    await clearQueue();
    await db.transaction(async manager => {
      await manager.query('DELETE FROM public.inventory_evidence_links WHERE attachment_id=ANY($1::int[])', [fileIds]);
      await manager.query('DELETE FROM public.file_upload_receipts WHERE actor_id=ANY($1::int[])', [[account.id, outsider.id]]);
      await manager.query('ALTER TABLE public.files DISABLE TRIGGER files_protect_history');
      await manager.query('DELETE FROM public.files WHERE id=ANY($1::int[])', [fileIds]);
      await manager.query('ALTER TABLE public.files ENABLE TRIGGER files_protect_history');
      await manager.query('ALTER TABLE public.inventory_counts DISABLE TRIGGER inventory_counts_decision_only');
      const [counts] = await manager.query('DELETE FROM public.inventory_counts WHERE recorded_by=$1 RETURNING warehouse_id,item_id', [account.id]);
      await manager.query('ALTER TABLE public.inventory_counts ENABLE TRIGGER inventory_counts_decision_only');
      await manager.query('DELETE FROM public.items WHERE id=ANY($1::int[])', [counts.map(row => row.item_id)]);
      await manager.query('DELETE FROM public.warehouses WHERE id=ANY($1::int[])', [counts.map(row => row.warehouse_id)]);
      await removeJobs(manager, [job.id]);
      for (const [table, column] of [['auth_events', 'account_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
        await manager.query(`DELETE FROM public.${table} WHERE ${column}=ANY($1::int[])`, [[account.id, outsider.id]]);
      }
    });
  } finally { await db.destroy(); }
});

test('effective mutations emit strict events; upload with a job emits both; replays, reads and rejects emit none', async () => {
  const uploadId = randomUUID();
  const view = await created({ uploadId, jobId: job.id });
  let events = await rows(view.id);
  assert.deepEqual(events.map(row => row.payload.action), ['file.attach', 'file.upload']);
  assert.deepEqual(events[0].payload.details, { jobId: job.id, sheetId: null, slot: 'before' });
  assert.deepEqual(events[1].payload.details, { jobId: job.id, sheetId: null, kind: 'photo', slot: 'before',
    contentType: 'image/jpeg', byteSize: view.byteSize });
  for (const { event_id, payload } of events) {
    assert.equal(payload.eventId, event_id);
    assert.equal(payload.recordId, view.id);
    assert.deepEqual(payload.actor, { kind: 'user', userId: account.id });
    assert.equal(payload.module, 'files'); assert.equal(payload.entity, 'file'); assert.equal(payload.outcome, 'success');
    assert.equal(auditEventSchema.safeParse({ ...payload, occurredAt: new Date(payload.occurredAt) }).success, true);
    assert.deepEqual(Object.keys(payload).sort(), ['action', 'actor', 'details', 'entity', 'eventId', 'module', 'occurredAt', 'outcome', 'recordId']);
    for (const field of ['url', 'key', 'storageKey', 'bytes', 'credentials', 'token', 'filename']) {
      assert.equal(auditEventSchema.safeParse({ ...payload, occurredAt: new Date(), details: { ...payload.details, [field]: 'private' } }).success, false);
    }
  }
  const replay = await upload({ uploadId, slot: 'after' });
  assert.equal(replay.status, 201); assert.deepEqual(await replay.json(), view);
  for (const [method, path, body, actorCookie, status] of [
    ['GET', `/${view.id}`, undefined, cookie, 200], ['GET', `/${view.id}/content`, undefined, cookie, 200],
    ['GET', `?jobId=${job.id}`, undefined, cookie, 200],
    ['POST', `/${view.id}/links`, { jobId: job.id }, cookie, 200],
    ['DELETE', `/${view.id}`, {}, otherCookie, 404],
    ['POST', `/${view.id}/links`, { jobId: 2147483647 }, cookie, 404],
  ]) {
    const response = await request(method, path, body, actorCookie);
    assert.equal(response.status, status); await response.arrayBuffer();
  }
  assert.equal((await upload({ uploadId }, Buffer.from('different'))).status, 409);
  assert.deepEqual(await rows(view.id), events);
  const loose = await created();
  assert.deepEqual((await rows(loose.id)).map(row => row.payload.action), ['file.upload']);
  assert.equal((await request('POST', `/${loose.id}/links`, { jobId: job.id })).status, 200);
  assert.equal((await request('DELETE', `/${loose.id}`, {})).status, 204);
  assert.equal((await request('DELETE', `/${loose.id}`, {})).status, 404);
  events = await rows(loose.id);
  assert.equal(events.length, 3);
  assert.deepEqual(events.find(row => row.payload.action === 'file.delete').payload.details,
    { jobId: job.id, sheetId: null, reason: 'author' });
  assert.ok(await storage.head((await read(loose.id)).storageKey), 'author deletion retains the object');
});

test('outbox SQL failures roll back upload, receipt, attach and delete, including the second event', async t => {
  const loose = await created();
  const initial = await rows(loose.id);
  const beforeFiles = await db.getRepository(File).countBy({ uploadedBy: account.id });
  const beforeReceipts = await db.getRepository(FileUploadReceipt).countBy({ actorId: account.id });
  const beforeObjects = (await storage.listPrefix()).objects.length;
  const original = EntityManager.prototype.query;
  const query = t.mock.method(EntityManager.prototype, 'query', function (sql, ...args) {
    if (sql.startsWith('INSERT INTO public.audit_outbox')) {
      const payload = JSON.parse(args[0][1]);
      if (payload.action !== 'file.upload') return original.call(this, 'SELECT 1 / 0');
    }
    return original.call(this, sql, ...args);
  });
  const uploadId = randomUUID();
  assert.equal((await upload({ jobId: job.id, uploadId })).status, 500);
  assert.equal((await request('POST', `/${loose.id}/links`, { jobId: job.id })).status, 500);
  assert.equal((await request('DELETE', `/${loose.id}`, {})).status, 500);
  assert.equal(await db.getRepository(File).countBy({ uploadedBy: account.id }), beforeFiles);
  assert.equal(await db.getRepository(FileUploadReceipt).countBy({ actorId: account.id }), beforeReceipts);
  assert.equal((await storage.listPrefix()).objects.length, beforeObjects);
  assert.equal((await read(loose.id)).jobId, null); assert.equal((await read(loose.id)).deletedAt, null);
  assert.deepEqual(await rows(loose.id), initial);
  query.mock.restore();
  await created({ jobId: job.id, uploadId });
});

test('Mongo down never fails HTTP; retry keeps eventId/payload and backoff caps without discard', async t => {
  t.mock.method(Logger.prototype, 'warn', () => {});
  const append = t.mock.method(app.get(AuditService), 'append', async () => { throw new AuditError('AUDIT_STORAGE_UNAVAILABLE'); });
  const view = await created();
  assert.equal(append.mock.callCount(), 0);
  const [original] = await rows(view.id);
  let deliveryNow = new Date(Date.now() + 1000);
  const delivery = worker(t, db, app.get(AuditService).append, { now: () => deliveryNow });
  for (const [index, delay] of [5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000].entries()) {
    await delivery.drain();
    const [retained] = await rows(view.id);
    assert.deepEqual(retained.payload, original.payload); assert.equal(retained.event_id, original.event_id);
    assert.equal(retained.attempts, index + 1); assert.equal(retained.last_error_code, 'AUDIT_STORAGE_UNAVAILABLE');
    assert.equal(retained.next_attempt_at.getTime(), deliveryNow.getTime() + delay);
    assert.equal(append.mock.calls[index].arguments[0].eventId, original.event_id);
    await delivery.drain(); assert.equal(append.mock.callCount(), index + 1);
    deliveryNow = retained.next_attempt_at;
  }
  append.mock.mockImplementation(async () => {});
  await delivery.drain(); assert.deepEqual(await rows(view.id), []);
});

test('two outbox workers use SKIP LOCKED and deliver distinct claimed events', async t => {
  const view = await created({ jobId: job.id });
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  t.after(() => release());
  const delivered = [];
  const one = worker(t, db, async event => { delivered.push(event.eventId); entered(); await gate; });
  const two = worker(t, db, async event => { delivered.push(event.eventId); });
  const draining = one.drain();
  try { await started; await two.drain(); assert.equal(new Set(delivered).size, 2); assert.equal(delivered.length, 2); }
  finally { release(); await draining; }
  assert.deepEqual(await rows(view.id), []);
});

test('crash after append replays the same eventId and payload after rollback', async t => {
  t.mock.method(Logger.prototype, 'error', () => {});
  const view = await created();
  const [original] = await rows(view.id);
  const calls = [], stored = new Map();
  const append = async value => { calls.push(value); stored.set(value.eventId, value); };
  const query = EntityManager.prototype.query;
  let fail = true;
  const acknowledge = t.mock.method(EntityManager.prototype, 'query', function (sql, ...args) {
    if (fail && sql.startsWith('DELETE FROM public.audit_outbox')) { fail = false; return query.call(this, 'SELECT 1 / 0'); }
    return query.call(this, sql, ...args);
  });
  await worker(t, db, append).drain();
  const [retained] = await rows(view.id);
  assert.deepEqual(retained.payload, original.payload); assert.equal(retained.attempts, 0);
  acknowledge.mock.restore();
  await worker(t, db, append).drain();
  assert.equal(calls.length, 2); assert.deepEqual(calls[0], calls[1]); assert.equal(stored.size, 1);
  assert.equal(calls[0].eventId, original.event_id); assert.deepEqual(await rows(view.id), []);
});

test('TTL: before 24 h objects stay; expiry commits one system event before removal; author retention starts at deletion', async t => {
  now = new Date();
  const orphan = await fixture();
  const author = await fixture();
  const authorDeletedAt = new Date(now.getTime() + 6 * 60 * 60 * 1000);
  await db.getRepository(File).update(author.id, { deletedAt: authorDeletedAt, deletionReason: 'author' });
  const looseKey = newFileStorageKey(); await storage.put(looseKey, jpeg, 'image/jpeg');
  const sweep = cleanup(t);
  now = new Date(now.getTime() + day - 1);
  await sweep.sweep();
  for (const key of [orphan.storageKey, author.storageKey, looseKey]) assert.ok(await storage.head(key));
  assert.equal((await read(orphan.id)).deletedAt, null);
  assert.deepEqual(await rows(orphan.id), []);
  now = new Date(now.getTime() + 1);
  const remove = storage.delete.bind(storage);
  const observe = t.mock.method(storage, 'delete', async (key, options) => {
    if (key === orphan.storageKey) {
      assert.ok((await read(orphan.id)).deletedAt, 'logical deletion must be visible from another connection');
      assert.equal((await rows(orphan.id)).length, 1, 'audit must commit before physical deletion');
    }
    return remove(key, options);
  });
  await sweep.sweep();
  assert.equal(await storage.head(orphan.storageKey), null); assert.equal(await storage.head(looseKey), null);
  assert.ok(await storage.head(author.storageKey));
  const [event] = await rows(orphan.id);
  assert.deepEqual(event.payload.actor, { kind: 'system' });
  assert.deepEqual(event.payload.details, { jobId: null, sheetId: null, reason: 'orphan_expired' });
  assert.ok((await read(orphan.id)).storageDeletedAt);
  now = new Date(authorDeletedAt.getTime() + day - 1); await sweep.sweep();
  assert.ok(await storage.head(author.storageKey));
  now = new Date(now.getTime() + 1); await sweep.sweep();
  assert.equal(await storage.head(author.storageKey), null);
  assert.equal((await rows(orphan.id)).length, 1, 'physical deletion never emits another event');
  assert.deepEqual(await rows(author.id), []);
  observe.mock.restore();
});

test('cleanup storage failures survive worker restart and retry orphan, author and loose objects on the next sweep', async t => {
  t.mock.method(Logger.prototype, 'warn', () => {});
  now = new Date();
  const orphan = await fixture(), author = await fixture();
  await db.getRepository(File).update(author.id, { deletedAt: now, deletionReason: 'author' });
  const looseKey = newFileStorageKey(); await storage.put(looseKey, jpeg, 'image/jpeg');
  now = new Date(now.getTime() + day);
  deleteFault = () => { throw new Error('synthetic-private'); };
  const first = cleanup(t); await first.sweep(); await first.onModuleDestroy();
  for (const row of [orphan, author]) {
    const stored = await read(row.id); assert.ok(stored.deletedAt); assert.equal(stored.storageDeletedAt, null);
    assert.ok(await storage.head(row.storageKey));
  }
  const [original] = await rows(orphan.id);
  // Delivery may remove the outbox row before a retry; retention cannot depend on that row.
  await clearQueue();
  deleteFault = undefined;
  await cleanup(t).sweep();
  for (const row of [orphan, author]) { assert.ok((await read(row.id)).storageDeletedAt); assert.equal(await storage.head(row.storageKey), null); }
  assert.equal(await storage.head(looseKey), null);
  assert.equal(original.payload.details.reason, 'orphan_expired');
  assert.deepEqual(await rows(orphan.id), []);
});

test('cleanup outbox failure rolls back logical deletion and never removes its object', async t => {
  t.mock.method(Logger.prototype, 'warn', () => {});
  now = new Date();
  const row = await fixture(); now = new Date(now.getTime() + day);
  const original = EntityManager.prototype.query;
  t.mock.method(EntityManager.prototype, 'query', function (sql, ...args) {
    if (sql.startsWith('INSERT INTO public.audit_outbox')) return original.call(this, 'SELECT 1 / 0');
    return original.call(this, sql, ...args);
  });
  await cleanup(t).sweep();
  assert.equal((await read(row.id)).deletedAt, null); assert.equal((await read(row.id)).deletionReason, null);
  assert.ok(await storage.head(row.storageKey)); assert.deepEqual(await rows(row.id), []);
});

test('attached, approved and inventory-linked files survive expiry; unconfigured storage still expires orphans logically', async t => {
  now = new Date();
  const attached = await fixture({ jobId: job.id });
  const approved = await fixture({ jobId: job.id, sheetId: await completeSheetVersion(db.manager, job.id, account.id), immutableAt: now });
  const evidence = await fixture();
  const warehouse = await db.getRepository(Warehouse).save({ name: `TTL ${randomUUID()}` });
  const item = await db.getRepository(Item).save({ itemCode: randomUUID().toUpperCase(), name: 'TTL Demo', unit: 'UN', currentListPrice: '1.00' });
  const count = await db.getRepository(InventoryCount).save({ warehouseId: warehouse.id, itemId: item.id, unit: 'UN',
    expectedQuantity: '1.000', countedQuantity: '1.000', expectedVersion: '0', recordedBy: account.id, status: 'closed' });
  await db.getRepository(InventoryEvidenceLink).save({ countId: count.id, attachmentId: evidence.id });
  const orphan = await fixture();
  now = new Date(now.getTime() + day);
  await cleanup(t, { storage: new UnconfiguredFilesStorage() }).sweep();
  assert.ok((await read(orphan.id)).deletedAt); assert.equal((await read(orphan.id)).storageDeletedAt, null);
  assert.ok(await storage.head(orphan.storageKey));
  await cleanup(t).sweep();
  for (const row of [attached, approved, evidence]) {
    assert.equal((await read(row.id)).deletedAt, null); assert.ok(await storage.head(row.storageKey));
    assert.deepEqual(await rows(row.id), []);
  }
  assert.equal((await request('GET', `/${orphan.id}`)).status, 404);
  assert.equal((await request('GET', `/${orphan.id}/content`)).status, 404);
});

test('cleanup and two workers cannot delete an in-flight upload: key lock waits then rechecks the committed row', async t => {
  now = new Date();
  const objectKey = newFileStorageKey(); await storage.put(objectKey, jpeg, 'image/jpeg');
  now = new Date(now.getTime() + day);
  const publisher = db.createQueryRunner();
  await publisher.startTransaction();
  await lockFileKey(publisher.manager, objectKey);
  let entered;
  const checking = new Promise(resolve => { entered = resolve; });
  const query = EntityManager.prototype.query;
  const observe = t.mock.method(EntityManager.prototype, 'query', function (sql, ...args) {
    if (sql.startsWith('SELECT pg_advisory_xact_lock') && args[0][0] === `files:${objectKey}`) entered();
    return query.call(this, sql, ...args);
  });
  const first = cleanup(t).sweep(), second = cleanup(t).sweep();
  try {
    await checking;
    assert.ok(await storage.head(objectKey));
    const row = await publisher.manager.save(File, { uploadedBy: account.id, jobId: job.id,
      kind: 'photo', slot: 'before', contentType: 'image/jpeg', byteSize: jpeg.length,
      checksumSha256: 'a'.repeat(64), storageKey: objectKey });
    fileIds.push(row.id);
    await publisher.commitTransaction();
    await Promise.all([first, second]);
    assert.ok(await storage.head(objectKey)); assert.equal((await read(row.id)).deletedAt, null);
  } finally {
    if (publisher.isTransactionActive) await publisher.rollbackTransaction();
    await publisher.release(); observe.mock.restore();
  }
});

test('an upload held inside put remains unexposed and survives cleanup until its transaction commits', async t => {
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  putFault = async () => { entered(); await gate; };
  t.after(() => release());
  const before = await db.getRepository(File).countBy({ uploadedBy: account.id });
  const pending = upload({ jobId: job.id });
  await started;
  assert.equal(await db.getRepository(File).countBy({ uploadedBy: account.id }), before);
  await cleanup(t).sweep();
  release();
  const response = await pending; assert.equal(response.status, 201);
  const view = await response.json(); fileIds.push(view.id);
  assert.ok(await storage.head((await read(view.id)).storageKey));
});

test('two cleanup workers expire an orphan once and confirm physical deletion without a second event', async t => {
  now = new Date();
  const row = await fixture(); now = new Date(now.getTime() + day);
  await Promise.all([cleanup(t).sweep(), cleanup(t).sweep()]);
  assert.ok((await read(row.id)).deletedAt); assert.ok((await read(row.id)).storageDeletedAt);
  assert.equal(await storage.head(row.storageKey), null);
  const events = await rows(row.id); assert.equal(events.length, 1);
  assert.equal(events[0].payload.action, 'file.delete');
  assert.equal(events[0].payload.details.reason, 'orphan_expired');
});
