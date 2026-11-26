const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout } = require('node:timers/promises');
const test = require('node:test');
const { Logger } = require('@nestjs/common');
const { AuditOutboxWorker } = require('../dist/audit/audit-outbox.worker');

test('the lifecycle worker stays idle if either database URI is missing', async t => {
  const original = { DATABASE_URL: process.env.DATABASE_URL, MONGODB_URI: process.env.MONGODB_URI };
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  for (const [postgres, mongo] of [[undefined, undefined], ['postgres://unused', undefined], [undefined, 'mongodb://unused/test']]) {
    for (const [key, value] of [['DATABASE_URL', postgres], ['MONGODB_URI', mongo]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    const get = t.mock.fn(() => { throw new Error('Must remain idle'); });
    const append = t.mock.fn();
    const worker = new AuditOutboxWorker({ get }, { append }, { intervalMs: 1 });
    worker.onModuleInit();
    await worker.drain();
    await setTimeout(10);
    await worker.onModuleDestroy();
    assert.equal(get.mock.callCount(), 0);
    assert.equal(append.mock.callCount(), 0);
  }
});

test('startup and interval drains handle connection failures and shutdown awaits active work', async t => {
  const diagnostics = t.mock.method(Logger.prototype, 'error', () => {});
  let finish, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const active = new Promise(resolve => { finish = resolve; });
  let calls = 0;
  const worker = new AuditOutboxWorker({ get: async () => {
    calls++;
    if (calls === 1) throw new Error('private connection diagnostic');
    entered();
    return { transaction: async () => { await active; return false; } };
  } }, { append: async () => {} }, { enabled: true, intervalMs: 5 });
  t.after(() => { finish(); return worker.onModuleDestroy(); });
  worker.onModuleInit();
  await setTimeout(20);
  await started;
  const firstDrain = worker.drain();
  assert.equal(worker.drain(), firstDrain);
  let stopped = false;
  const shutdown = worker.onModuleDestroy().then(() => { stopped = true; });
  await setTimeout(15);
  assert.equal(stopped, false);
  assert.equal(calls, 2);
  finish();
  await shutdown;
  await setTimeout(10);
  assert.equal(calls, 2);
  assert.deepEqual(diagnostics.mock.calls.map(call => call.arguments), [[{ code: 'INTERNAL_ERROR' }]]);
});

test('Nest shutdown finishes an active delivery before closing PostgreSQL and Mongo resources', async t => {
  const { createApp } = require('../dist/app');
  const { AuditService } = require('../dist/audit/audit.service');
  const { DatabaseService } = require('../dist/database/database.service');
  const original = { DATABASE_URL: process.env.DATABASE_URL, MONGODB_URI: process.env.MONGODB_URI };
  process.env.DATABASE_URL = 'postgres://127.0.0.1/unused_test';
  process.env.MONGODB_URI = 'mongodb://127.0.0.1/unused_test';
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const app = await createApp();
  let finish, entered, closing;
  const started = new Promise(resolve => { entered = resolve; });
  const active = new Promise(resolve => { finish = resolve; });
  t.after(async () => { finish(); await (closing ?? app.close()); });
  const value = { eventId: randomUUID(), occurredAt: new Date().toISOString(),
    actor: { kind: 'user', userId: 12 }, module: 'clients', entity: 'client', recordId: 41,
    outcome: 'success', action: 'client.create', details: { partyId: 15, version: 1 } };
  const order = [];
  t.mock.method(app.get(DatabaseService), 'get', async () => ({
    transaction: async callback => callback({ query: async sql => {
      if (sql.startsWith('SELECT')) return [{ event_id: value.eventId, payload: value, attempts: 0 }];
      order.push('acknowledged');
      return [];
    } }),
  }));
  t.mock.method(app.get(AuditService), 'append', async event => {
    assert.ok(event.occurredAt instanceof Date);
    entered();
    await active;
    order.push('appended');
  });
  for (const [service, label] of [[DatabaseService, 'postgres closed'], [AuditService, 'mongo closed']]) {
    t.mock.method(app.get(service), 'onModuleDestroy', async () => { order.push(label); });
  }
  await app.init();
  await started;
  closing = app.close();
  await setTimeout(10);
  assert.deepEqual(order, []);
  finish();
  await closing;
  assert.deepEqual(order.slice(0, 2), ['appended', 'acknowledged']);
  assert.deepEqual(order.slice(2).sort(), ['mongo closed', 'postgres closed']);
});
