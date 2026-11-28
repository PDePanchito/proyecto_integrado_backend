const assert = require('node:assert/strict');
const { setTimeout } = require('node:timers/promises');
const test = require('node:test');
const { Logger } = require('@nestjs/common');
const { createApp } = require('../dist/app');
const { AuditOutboxService } = require('../dist/audit/audit-outbox.service');
const { DatabaseService } = require('../dist/database/database.service');
const { FilesCleanupWorker } = require('../dist/files/files-cleanup.worker');
const { FakeFilesStorage } = require('../dist/files/storage/fake-files-storage');
const { FilesStorage } = require('../dist/files/storage/files-storage');
const { UnconfiguredFilesStorage } = require('../dist/files/storage/unconfigured-files-storage');
const day = 86400000;
const key = n => 'b5/' + n.toString(16).padStart(32, '0');
const emptyOutbox = { insert: async () => { throw new Error('No logical deletion expected'); } };

function looseDatabase(query = async () => [], existsBy = async () => false) {
  return { get: async () => ({ query,
    transaction: async action => action({ query: async () => [], existsBy }),
  }) };
}
function cleanup(t, database, storage, options = {}) {
  const worker = new FilesCleanupWorker(database, storage, emptyOutbox, { enabled: true, ...options });
  t.after(() => worker.onModuleDestroy());
  return worker;
}

test('cleanup remains idle without PostgreSQL configuration or when disabled', async t => {
  const original = process.env.DATABASE_URL;
  t.after(() => { if (original === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = original; });
  delete process.env.DATABASE_URL;
  for (const options of [{}, { enabled: false }]) {
    const get = t.mock.fn(() => { throw new Error('Must remain idle'); });
    const worker = new FilesCleanupWorker({ get }, new FakeFilesStorage(), emptyOutbox, options);
    worker.onModuleInit();
    await worker.sweep();
    await worker.onModuleDestroy();
    assert.equal(get.mock.callCount(), 0);
  }
});

test('startup, hourly default, interval, no overlap, safe errors and shutdown waiting', async t => {
  const diagnostics = t.mock.method(Logger.prototype, 'error', () => {});
  let calls = 0, release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const worker = cleanup(t, { get: async () => {
    calls++;
    if (calls === 1) throw new Error('synthetic-private');
    entered(); await gate;
    return { query: async () => [] };
  } }, new UnconfiguredFilesStorage(), { intervalMs: 5 });
  t.after(() => release());
  worker.onModuleInit();
  await started;
  const running = worker.sweep();
  assert.equal(worker.sweep(), running);
  let stopped = false;
  const stopping = worker.onModuleDestroy().then(() => { stopped = true; });
  await setTimeout(15);
  assert.equal(stopped, false);
  assert.equal(calls, 2);
  release(); await stopping;
  await worker.sweep();
  assert.equal(calls, 2);
  assert.deepEqual(diagnostics.mock.calls.map(call => call.arguments), [[{ code: 'INTERNAL_ERROR' }]]);
  const hourly = cleanup(t, looseDatabase(), new UnconfiguredFilesStorage());
  assert.equal(hourly.intervalMs, 3600000);
});

test('unconfigured storage skips every physical operation but still runs orphan expiration scans', async t => {
  const storage = new UnconfiguredFilesStorage();
  const list = t.mock.method(storage, 'listPrefix', () => { throw new Error('Must not call storage'); });
  const query = t.mock.fn(async () => []);
  await cleanup(t, looseDatabase(query), storage).sweep();
  assert.equal(query.mock.callCount(), 1);
  assert.match(query.mock.calls[0].arguments[0], /deleted_at IS NULL/);
  assert.equal(list.mock.callCount(), 0);
});

test('loose objects respect the exact 24 h boundary, confirmed rows, pagination and refreshed metadata', async t => {
  let now = new Date('2026-01-01T00:00:00Z');
  const storage = new FakeFilesStorage({ now: () => now });
  for (let n = 1; n <= 4; n++) await storage.put(key(n), Buffer.from('demo'), 'image/jpeg');
  const list = storage.listPrefix.bind(storage);
  t.mock.method(storage, 'listPrefix', options => list({ ...options, limit: 2 }));
  const checks = [];
  const db = looseDatabase(undefined, async (_entity, where) => { checks.push(where.storageKey); return where.storageKey === key(2); });
  const worker = cleanup(t, db, storage, { now: () => now });
  now = new Date(now.getTime() + day - 1);
  await worker.sweep();
  assert.equal((await list()).objects.length, 4);
  assert.deepEqual(checks, []);
  now = new Date(now.getTime() + 1);
  const head = storage.head.bind(storage);
  t.mock.method(storage, 'head', async (objectKey, options) => {
    const value = await head(objectKey, options);
    return objectKey === key(3) ? { ...value, lastModified: now } : value;
  });
  await worker.sweep();
  assert.deepEqual((await list()).objects.map(object => object.key), [key(2), key(3)]);
  assert.deepEqual(checks, [key(1), key(2), key(3), key(4)]);
});

test('failed Postgres discovery or confirmation never causes a storage delete', async t => {
  t.mock.method(Logger.prototype, 'error', () => {});
  t.mock.method(Logger.prototype, 'warn', () => {});
  const storage = new FakeFilesStorage({ now: () => new Date(0) });
  await storage.put(key(1), Buffer.from('demo'), 'image/jpeg');
  const remove = t.mock.method(storage, 'delete');
  for (const db of [looseDatabase(async () => { throw new Error('private'); }),
    looseDatabase(undefined, async () => { throw new Error('private'); })]) {
    await cleanup(t, db, storage, { now: () => new Date(day) }).sweep();
    assert.equal(remove.mock.callCount(), 0);
  }
});

test('storage/list failures retry on later sweeps and do not stop other objects', async t => {
  t.mock.method(Logger.prototype, 'error', () => {});
  t.mock.method(Logger.prototype, 'warn', () => {});
  let failList = true, failDelete = true;
  const storage = new FakeFilesStorage({ now: () => new Date(0), faults: {
    listPrefix: () => { if (failList) throw new Error('private'); },
    delete: () => { if (failDelete) { failDelete = false; throw new Error('private'); } },
  } });
  for (let n = 1; n <= 2; n++) await storage.put(key(n), Buffer.from('demo'), 'image/jpeg');
  const worker = cleanup(t, looseDatabase(), storage, { now: () => new Date(day) });
  await worker.sweep();
  failList = false;
  await worker.sweep();
  assert.deepEqual((await storage.listPrefix()).objects.map(object => object.key), [key(1)]);
  await worker.sweep();
  assert.deepEqual((await storage.listPrefix()).objects, []);
});

test('Nest waits for cleanup before closing its database and storage', async t => {
  const storage = new FakeFilesStorage();
  const app = await createApp({ storage, cleanup: { enabled: true } });
  let release, entered, closing;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  t.after(async () => { release(); await (closing ?? app.close()); });
  const order = [];
  t.mock.method(app.get(DatabaseService), 'get', async () => {
    entered(); await gate;
    return { query: async () => [] };
  });
  t.mock.method(app.get(DatabaseService), 'onModuleDestroy', async () => { order.push('database closed'); });
  storage.onModuleDestroy = async () => { order.push('storage closed'); };
  assert.equal(app.get(FilesStorage), storage);
  assert.ok(app.get(AuditOutboxService));
  await app.init();
  await started;
  closing = app.close();
  await setTimeout(10);
  assert.deepEqual(order, []);
  release(); await closing;
  assert.deepEqual(order.sort(), ['database closed', 'storage closed']);
});

// Transactions expose a separate committed snapshot, allowing the storage callback to
// verify that logical deletion and its audit event are already durable before delete.
function rowDatabase(initial, { used = false, failQuery = false } = {}) {
  let row = structuredClone(initial), events = [];
  const { File } = require('../dist/files/file.entity');
  const { Account } = require('../dist/auth/account.entity');
  const db = {
    query: async (_sql, [afterId]) => row.id > afterId ? [{ id: row.id, uploaded_by: row.uploadedBy,
      job_id: row.jobId, storage_key: row.storageKey }] : [],
    transaction: async action => {
      let pending = structuredClone(row);
      const pendingEvents = [];
      const manager = {
        query: async sql => {
          if (failQuery && sql.startsWith('SELECT 1 FROM')) throw new Error('synthetic-private');
          return sql.startsWith('SELECT 1 FROM') && used ? [{}] : [];
        },
        findOne: async entity => entity === File ? pending : entity === Account ? { id: pending.uploadedBy } : { id: pending.jobId },
        existsBy: async () => true,
        update: async (_entity, _id, changes) => { pending = { ...pending, ...changes }; },
        record: event => pendingEvents.push(event),
      };
      await action(manager);
      row = pending; events.push(...pendingEvents);
    },
  };
  return { database: { get: async () => db }, row: () => row, events: () => events };
}
function looseRow() {
  return { id: 1, uploadedBy: 12, storageKey: key(1), jobId: null, sheetId: null,
    createdAt: new Date(0), immutableAt: null, deletedAt: null, deletionReason: null, storageDeletedAt: null };
}

test('orphan expiration commits system audit before storage delete, and failures retry without duplicating audit', async t => {
  t.mock.method(Logger.prototype, 'warn', () => {});
  const db = rowDatabase(looseRow());
  let fail = true;
  const storage = new FakeFilesStorage({ now: () => new Date(0), faults: { delete: () => {
    assert.deepEqual(db.row().deletedAt, new Date(day));
    assert.equal(db.events().length, 1);
    assert.equal(db.row().storageDeletedAt, null);
    if (fail) throw new Error('synthetic-private');
  } } });
  await storage.put(key(1), Buffer.from('demo'), 'image/jpeg');
  const outbox = { insert: async (manager, event) => manager.record(event) };
  const first = new FilesCleanupWorker(db.database, storage, outbox, { enabled: true, now: () => new Date(day) });
  t.after(() => first.onModuleDestroy());
  await first.sweep(); await first.onModuleDestroy();
  assert.equal(db.row().storageDeletedAt, null); assert.ok(await storage.head(key(1)));
  assert.equal(db.row().deletionReason, 'orphan_expired');
  assert.deepEqual(db.events()[0].actor, { kind: 'system' });
  assert.deepEqual(db.events()[0].details, { jobId: null, sheetId: null, reason: 'orphan_expired' });
  fail = false;
  const second = new FilesCleanupWorker(db.database, storage, outbox, { enabled: true, now: () => new Date(day) });
  t.after(() => second.onModuleDestroy());
  await second.sweep();
  assert.deepEqual(db.row().storageDeletedAt, new Date(day));
  assert.equal(await storage.head(key(1)), null); assert.equal(db.events().length, 1);
});

test('orphan outbox/query failures roll back the row and retain its object', async t => {
  t.mock.method(Logger.prototype, 'warn', () => {});
  for (const failQuery of [false, true]) {
    const db = rowDatabase(looseRow(), { failQuery });
    const storage = new FakeFilesStorage({ now: () => new Date(0) });
    await storage.put(key(1), Buffer.from('demo'), 'image/jpeg');
    const worker = new FilesCleanupWorker(db.database, storage,
      { insert: async () => { throw new Error('synthetic-private'); } }, { enabled: true, now: () => new Date(day) });
    t.after(() => worker.onModuleDestroy());
    await worker.sweep();
    assert.equal(db.row().deletedAt, null); assert.equal(db.row().storageDeletedAt, null);
    assert.deepEqual(db.events(), []); assert.ok(await storage.head(key(1)));
  }
});

test('stale cleanup candidates are rechecked for TTL, context, approval, evidence and retention under locks', async t => {
  for (const [changes, options] of [
    [{ createdAt: new Date(1) }, {}], [{ jobId: 7 }, {}], [{ jobId: 7, sheetId: 8 }, {}],
    [{ jobId: 7, sheetId: 8, immutableAt: new Date(1) }, {}], [{}, { used: true }],
    [{ deletedAt: new Date(1), deletionReason: 'author' }, {}],
  ]) {
    const db = rowDatabase({ ...looseRow(), ...changes }, options);
    const storage = new FakeFilesStorage({ now: () => new Date(0) });
    await storage.put(key(1), Buffer.from('demo'), 'image/jpeg');
    await cleanup(t, db.database, storage, { now: () => new Date(day) }).sweep();
    assert.deepEqual(db.row(), { ...looseRow(), ...changes });
    assert.deepEqual(db.events(), []); assert.ok(await storage.head(key(1)));
  }
});

test('author retention ends exactly 24 h after deleted_at and does not emit a physical deletion event', async t => {
  let now = new Date(day);
  const db = rowDatabase({ ...looseRow(), deletedAt: new Date(1), deletionReason: 'author' });
  const storage = new FakeFilesStorage({ now: () => new Date(0) });
  await storage.put(key(1), Buffer.from('demo'), 'image/jpeg');
  const worker = cleanup(t, db.database, storage, { now: () => now });
  await worker.sweep(); assert.ok(await storage.head(key(1)));
  now = new Date(day + 1); await worker.sweep();
  assert.equal(await storage.head(key(1)), null);
  assert.deepEqual(db.row().storageDeletedAt, now); assert.deepEqual(db.events(), []);
});
