require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { AuditOutboxService } = require('../dist/audit/audit-outbox.service.js');
const { Account } = require('../dist/auth/account.entity.js');
const { AuthSession } = require('../dist/auth/session.entity.js');
const { InventoryController } = require('../dist/inventory/inventory.controller.js');
const { configureInventoryHttp } = require('../dist/inventory/inventory-http.js');
const { InventoryService } = require('../dist/inventory/inventory.service.js');
const { Warehouse } = require('../dist/warehouses/warehouse.entity.js');

const identity = { id: randomUUID(), accountId: 13 };
const key = randomUUID();
const conflict = error => error.code === 'WAREHOUSE_ALREADY_INITIALIZED' && error.getStatus() === 409;
const issue = (field, code) => error => error.getStatus() === 400 &&
  error.details.some(entry => entry.field === field && entry.code === code);

function fixture({ initial = [], role = 'management', expiredAfterLock = false, failOutbox = false } = {}) {
  const warehouses = [...initial], events = [], timeline = [];
  let tail = Promise.resolve(), transactionCount = 0;
  const now = new Date('2026-12-12T12:00:00.000Z');
  const db = { async transaction(isolation, run) {
    assert.equal(isolation, 'READ COMMITTED');
    const number = ++transactionCount;
    let unlock, locked = false, warehouse, event;
    const manager = {
      async findOne(entity, options) {
        assert.equal(options.lock.mode, 'pessimistic_read');
        if (entity === Account) return { id: options.where.id, role: 'management', isActive: true };
        assert.equal(entity, AuthSession);
        return { roleAtLogin: role, startedAt: now, lastActivityAt: now };
      },
      async find(entity, options) {
        assert.equal(entity, Warehouse);
        assert.equal(options.take, 2);
        assert.equal(locked, true);
        timeline.push([number, 'read']);
        return warehouses.slice(0, 2);
      },
      async query(sql, values) {
        if (sql === 'SELECT clock_timestamp() AS now') {
          return [{ now: locked && expiredAfterLock ? new Date(now.getTime() + 30 * 60_000) : now }];
        }
        if (sql === "SELECT pg_advisory_xact_lock(hashtext('inventory.first_warehouse')::bigint)") {
          timeline.push([number, 'wait']);
          const previous = tail;
          tail = new Promise(resolve => { unlock = resolve; });
          await previous;
          locked = true;
          return [];
        }
        assert.equal(locked, true);
        if (sql === 'INSERT INTO public.warehouses (name) VALUES ($1) RETURNING id, name') {
          assert.equal(warehouses.length, 0);
          warehouse = { id: 41, name: values[0] };
          return [warehouse];
        }
        assert.match(sql, /^INSERT INTO public\.audit_outbox /);
        if (failOutbox) throw new Error('Outbox unavailable');
        event = JSON.parse(values[1]);
        assert.equal(event.eventId, values[0]);
        return [];
      },
    };
    try {
      const result = await run(manager);
      if (warehouse) warehouses.push(warehouse);
      if (event) events.push(event);
      timeline.push([number, 'commit']);
      return result;
    } finally { unlock?.(); }
  } };
  const service = new InventoryService({ get: async () => db }, {}, new AuditOutboxService());
  return { service, warehouses, events, timeline };
}

test('the first warehouse POST uses the inventory origin and JSON guards', () => {
  const method = InventoryController.prototype.createFirstWarehouse;
  assert.equal(Reflect.getMetadata('path', method), 'warehouses');
  assert.equal(Reflect.getMetadata('method', method), 1);
  let middleware;
  const origin = 'https://omega.example.test', previous = process.env.FRONTEND_ORIGIN;
  process.env.FRONTEND_ORIGIN = origin;
  try { configureInventoryHttp({ use(path, fn) { assert.equal(path, '/api/inventory'); middleware = fn; } }); }
  finally {
    if (previous === undefined) delete process.env.FRONTEND_ORIGIN;
    else process.env.FRONTEND_ORIGIN = previous;
  }

  for (const [headers, status, code] of [
    [{ origin: `${origin}.other`, 'x-omega-request': '1', 'content-type': 'application/json' }, 403, 'REQUEST_ORIGIN_REJECTED'],
    [{ origin, 'content-type': 'application/json' }, 403, 'REQUEST_ORIGIN_REJECTED'],
    [{ origin, 'x-omega-request': '1', 'content-type': 'text/plain' }, 415, undefined],
  ]) {
    let nextCalled = false;
    middleware({ method: 'POST', path: '/warehouses', get: name => headers[name] }, {
      set: (name, value) => assert.deepEqual([name, value], ['Cache-Control', 'no-store']),
    }, error => {
      nextCalled = true;
      assert.equal(error.getStatus(), status);
      assert.equal(error.code, code);
    });
    assert.equal(nextCalled, true);
  }
});

test('the first warehouse requires Gerencia, an exact body, a UUID and no query', async () => {
  const { service, warehouses, events, timeline } = fixture();
  await assert.rejects(service.createFirstWarehouse(null, key, { name: 'Test' }, {}), { code: 'SESSION_REQUIRED' });
  for (const role of ['warehouse', 'finance', 'supervisor', 'technician', 'reader']) {
    const denied = fixture({ role });
    await assert.rejects(denied.service.createFirstWarehouse(identity, null, null, { unexpected: true }), { code: 'FORBIDDEN' });
    assert.deepEqual(denied.timeline, []);
  }
  for (const [body, field, code] of [
    [null, 'body', 'INVALID_TYPE'], [{}, 'name', 'REQUIRED'], [{ name: '  ' }, 'name', 'REQUIRED'],
    [{ name: 'test\twarehouse' }, 'name', 'INVALID_FORMAT'], [{ name: 'x'.repeat(201) }, 'name', 'OUT_OF_RANGE'],
    [{ name: 'Test', id: 7 }, 'body', 'UNEXPECTED_PARAMETER'],
  ]) await assert.rejects(service.createFirstWarehouse(identity, key, body, {}), issue(field, code));
  await assert.rejects(service.createFirstWarehouse(identity, undefined, { name: 'Test' }, {}), issue('Idempotency-Key', 'REQUIRED'));
  await assert.rejects(service.createFirstWarehouse(identity, 'invalid', { name: 'Test' }, {}), issue('Idempotency-Key', 'INVALID_FORMAT'));
  await assert.rejects(service.createFirstWarehouse(identity, key, { name: 'Test' }, { x: 1 }), issue('query', 'UNEXPECTED_PARAMETER'));
  assert.deepEqual([warehouses, events, timeline], [[], [], []]);
});

for (const sameName of [true, false]) {
  test(`concurrent Gerencia requests with ${sameName ? 'the same' : 'different'} names emit one event`, async () => {
    const { service, warehouses, events, timeline } = fixture();
    const [first, second] = await Promise.allSettled([
      service.createFirstWarehouse(identity, key, { name: '  Bodega de ensayo  ' }, {}),
      service.createFirstWarehouse({ accountId: 19, id: randomUUID() }, randomUUID(),
        { name: sameName ? 'Bodega de ensayo' : 'Otra bodega' }, {}),
    ]);
    const warehouse = { id: 41, name: 'Bodega de ensayo' };
    assert.deepEqual(first, { status: 'fulfilled', value: { status: 201, body: warehouse } });
    if (sameName) assert.deepEqual(second, { status: 'fulfilled', value: { status: 200, body: warehouse } });
    else assert.ok(second.status === 'rejected' && conflict(second.reason));
    assert.deepEqual(timeline.slice(0, 5), [[1, 'wait'], [2, 'wait'], [1, 'read'], [1, 'commit'], [2, 'read']]);
    assert.deepEqual(await service.createFirstWarehouse(identity, key, { name: warehouse.name }, {}), { status: 200, body: warehouse });
    assert.deepEqual(warehouses, [warehouse]);
    assert.equal(events.length, 1);
    const { eventId, occurredAt, ...event } = events[0];
    assert.match(eventId, /^[a-f0-9-]{36}$/);
    assert.ok(Number.isFinite(Date.parse(occurredAt)));
    assert.deepEqual(event, { actor: { kind: 'user', userId: identity.accountId }, module: 'inventory', outcome: 'success',
      action: 'warehouse.create', entity: 'warehouse', recordId: warehouse.id, details: {} });
  });
}

test('an existing multi-warehouse catalog conflicts even if one name matches', async () => {
  const { service, events } = fixture({ initial: [{ id: 1, name: 'Test' }, { id: 2, name: 'Other' }] });
  await assert.rejects(service.createFirstWarehouse(identity, key, { name: 'Test' }, {}), conflict);
  assert.deepEqual(events, []);
});

test('the first warehouse rechecks expiry after serialization and rolls back an outbox failure', async () => {
  const expired = fixture({ expiredAfterLock: true });
  await assert.rejects(expired.service.createFirstWarehouse(identity, key, { name: 'Test' }, {}), { code: 'SESSION_REQUIRED' });
  assert.deepEqual(expired.timeline, [[1, 'wait']]);
  const failedAudit = fixture({ failOutbox: true });
  await assert.rejects(failedAudit.service.createFirstWarehouse(identity, key, { name: 'Test' }, {}), /Outbox unavailable/);
  assert.deepEqual([expired.warehouses, expired.events, failedAudit.warehouses, failedAudit.events], [[], [], [], []]);
});
