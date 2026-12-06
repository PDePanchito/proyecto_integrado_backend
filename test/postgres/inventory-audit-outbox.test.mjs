import { completeJob, removeJobs } from '../helpers/jobs.mjs';
import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { after, afterEach, before, test } from 'node:test';
import { hash } from 'argon2';
import { Logger } from '@nestjs/common';
import { AuditError } from '../../dist/audit/audit.error.js';
import { auditEventSchema } from '../../dist/audit/audit-event.js';
import { AuditService } from '../../dist/audit/audit.service.js';
import { enqueue, worker } from './helpers/audit-outbox.mjs';
import { EntityManager } from 'typeorm';
import { createApp } from '../../dist/app.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { Item } from '../../dist/items/item.entity.js';
import { Party } from '../../dist/parties/party.entity.js';
import { Supplier } from '../../dist/suppliers/supplier.entity.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';

const roles = ['warehouse', 'management'];
const origin = 'https://inventory.example.test';
const password = randomBytes(24).toString('base64url');
const namespace = `inventory-audit-${randomUUID()}`;
const accounts = {}, cookies = {}, accountIds = [], itemIds = [], jobIds = [];
let db, app, base, passwordHash, warehouse, supplier, party, existing;
const code = () => randomUUID().toUpperCase();
async function actor(role) {
  const account = await db.getRepository(Account).save({ username: randomUUID(), displayName: 'Inventario Demo', passwordHash, role });
  accountIds.push(account.id);
  return account;
}
async function login(account) {
  return '__Host-omega_session=' + (await app.get(AuthService).login(account.username, password, null)).token;
}
async function item(unit = 'UN', extra = {}) {
  const row = await db.getRepository(Item).save({ itemCode: code(), name: 'Artículo ficticio', unit, currentListPrice: '125.50', ...extra });
  itemIds.push(row.id);
  return row;
}
async function job(status = 'en_proceso') {
  const row = await completeJob(db.manager, { jobCode: code(), name: 'Obra ficticia', status });
  jobIds.push(row.id);
  return row;
}
async function request(method, path, body, options = {}) {
  const cookie = Object.hasOwn(options, 'cookie') ? options.cookie : cookies[options.role ?? 'warehouse'];
  const response = await fetch(base + path, { method,
    headers: { origin, 'x-omega-request': '1', 'content-type': 'application/json', 'idempotency-key': options.key ?? randomUUID(),
      ...(cookie && { cookie }), ...options.headers },
    ...(body !== undefined && { body: options.raw ? body : JSON.stringify(body) }) });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response;
}
async function error(response, status, code, field, detail) {
  assert.equal(response.status, status);
  const value = await response.json();
  assert.equal(value.code, code, JSON.stringify(value));
  assert.deepEqual(Object.keys(value).sort(), field ? ['code', 'details'] : ['code']);
  if (field) assert.ok(value.details.some(entry => entry.field === field && entry.code === detail), JSON.stringify(value));
  return value;
}
async function success(response, status = 201) {
  assert.equal(response.status, status, await response.clone().text());
  return response.json();
}
const purchase = (lines, extra = {}) => ({ type: 'ingreso_compra', warehouseId: warehouse.id, supplierId: supplier.id,
  documentNumber: 'FACTURA FICTICIA', occurredAt: '2026-01-01T10:00:00-03:00', lines, ...extra });
const ordinary = (type, lines, extra = {}) => ({ type, warehouseId: warehouse.id, occurredAt: '2026-01-01T14:00:00Z', lines, ...extra });
const create = (body, options) => request('POST', '/movements', body, options).then(success);
const seed = (entry, quantity = '10', unitCost = '200.00') => create(purchase([{ itemId: entry.id, quantity, unitCost }]));
const detail = (id, role = 'warehouse') => request('GET', '/movements/' + id, undefined, { role }).then(response => success(response, 200));
async function balance(entry, work) {
  const value = await success(await request('GET', `/balances?warehouseId=${warehouse.id}&itemId=${entry.id}${work ? '&jobId=' + work.id : ''}`), 200);
  assert.equal(value.total, 1);
  return value.items[0];
}
const reversal = id => request('POST', `/movements/${id}/reversal-requests`, { reason: 'Corrección ficticia' }).then(success);
const decision = (kind, id, action = 'authorize', options = {}) => request('POST', `/${kind}/${id}/decision`,
  { action, reason: 'Decisión ficticia' }, { role: 'management', ...options });
async function count(entry, quantity) {
  const { version } = await balance(entry);
  return success(await request('POST', '/counts', { warehouseId: warehouse.id, itemId: entry.id,
    countedQuantity: quantity, expectedVersion: version }));
}

before(async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Use a disposable local TEST_DATABASE_URL.');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(process.env.TEST_DATABASE_URL).hostname),
    'Only local databases are permitted.');
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  delete process.env.MONGODB_URI;
  process.env.FRONTEND_ORIGIN = origin;
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  db = await createPostgresDataSource(process.env.TEST_DATABASE_URL).initialize();
  await db.runMigrations();
  // Preserve unrelated events while allowing workers to drain only this suite's rows.
  existing = db.createQueryRunner();
  await existing.startTransaction();
  await existing.query('SELECT event_id FROM public.audit_outbox FOR UPDATE');
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl() + '/api/inventory';
  passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  for (const role of roles) {
    accounts[role] = await actor(role);
    cookies[role] = await login(accounts[role]);
  }
  // BOD-01 is an alias to this generated id, including when other warehouses already exist.
  warehouse = await db.getRepository(Warehouse).save({ name: 'BOD-01 ' + namespace });
  party = await db.getRepository(Party).save({ rut: `${randomInt(10000000, 100000000)}-K`,
    legalName: 'Proveedor ficticio ' + namespace, businessLine: 'Materiales demo' });
  supplier = await db.getRepository(Supplier).save({ supplierCode: code(), partyId: party.id,
    contactName: 'Contacto Demo', contactPhone: '+56900000001', paymentDays: 30 });
});

after(async () => {
  await app?.close();
  if (!db?.isInitialized) return;
  try {
    if (existing?.isTransactionActive) await existing.rollbackTransaction();
    await existing?.release();
    await clearQueue();
    // The production ledger deliberately forbids deletion. Suspend only the named immutability
    // triggers under table locks in one cleanup transaction, deleting exclusively this suite's fixtures.
    await db.transaction(async manager => {
      for (const [table, trigger] of [['inventory_movements', 'inventory_movements_immutable'],
        ['inventory_movement_lines', 'inventory_movement_lines_immutable'],
        ['inventory_reversal_requests', 'inventory_reversal_requests_decision_only'], ['inventory_counts', 'inventory_counts_decision_only']]) {
        await manager.query(`ALTER TABLE public.${table} DISABLE TRIGGER ${trigger}`);
      }
      await manager.query('DELETE FROM public.inventory_idempotency WHERE actor_id=ANY($1::int[])', [accountIds]);
      await manager.query('DELETE FROM public.inventory_reversal_requests WHERE requested_by=ANY($1::int[])', [accountIds]);
      // RESTRICT self-references require removing reversals before their originals.
      for (const reversed of [true, false]) {
        await manager.query(`DELETE FROM public.inventory_movement_lines WHERE movement_id IN
          (SELECT id FROM public.inventory_movements WHERE author_id=ANY($1::int[]) AND (type='reversa')=$2)`, [accountIds, reversed]);
        await manager.query(`DELETE FROM public.inventory_movements WHERE author_id=ANY($1::int[]) AND (type='reversa')=$2`, [accountIds, reversed]);
      }
      await manager.query('DELETE FROM public.inventory_counts WHERE recorded_by=ANY($1::int[])', [accountIds]);
      for (const [table, trigger] of [['inventory_movements', 'inventory_movements_immutable'],
        ['inventory_movement_lines', 'inventory_movement_lines_immutable'],
        ['inventory_reversal_requests', 'inventory_reversal_requests_decision_only'], ['inventory_counts', 'inventory_counts_decision_only']]) {
        await manager.query(`ALTER TABLE public.${table} ENABLE TRIGGER ${trigger}`);
      }
      await manager.query('DELETE FROM public.inventory_job_balances WHERE item_id=ANY($1::int[])', [itemIds]);
      await manager.query('DELETE FROM public.inventory_balances WHERE item_id=ANY($1::int[])', [itemIds]);
      await manager.query('DELETE FROM public.items WHERE id=ANY($1::int[])', [itemIds]);
      await removeJobs(manager, jobIds);
      if (supplier) await manager.delete(Supplier, supplier.id);
      if (party) await manager.delete(Party, party.id);
      if (warehouse) await manager.delete(Warehouse, warehouse.id);
      for (const [table, column] of [['auth_events', 'account_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
        await manager.query(`DELETE FROM public.${table} WHERE ${column}=ANY($1::int[])`, [accountIds]);
      }
    });
  } finally { await db.destroy(); }
});

async function rows(id) {
  return db.query(`SELECT * FROM public.audit_outbox WHERE payload #>> '{actor,userId}' = ANY($1::text[])
    AND ($2::text IS NULL OR payload ->> 'recordId' = $2) ORDER BY event_id`, [accountIds.map(String), id == null ? null : String(id)]);
}
async function clearQueue() {
  await db.query(`DELETE FROM public.audit_outbox WHERE payload #>> '{actor,userId}' = ANY($1::text[])`, [accountIds.map(String)]);
}
function event(overrides = {}) {
  return {
    eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: accounts.warehouse.id },
    module: 'inventory', entity: 'movement', recordId: 123, outcome: 'success', action: 'movement.create',
    details: { type: 'ingreso_compra', warehouseId: warehouse.id, jobId: null, reversesId: null, countId: null, lineCount: 1 },
    ...overrides,
  };
}
afterEach(async () => { if (db?.isInitialized) await clearQueue(); });

// Assert the full envelope and exact details, independently of the production allowlist.
async function emits(operation, expected) {
  const before = new Set((await rows()).map(row => row.event_id));
  const result = await operation();
  const added = (await rows()).filter(row => !before.has(row.event_id));
  const wanted = expected(result);
  assert.equal(added.length, wanted.length);
  for (const value of wanted) {
    const row = added.find(row => row.payload.action === value.action && row.payload.recordId === value.recordId);
    assert.ok(row, JSON.stringify(value));
    assert.equal(row.event_id, row.payload.eventId);
    assert.deepEqual(Object.keys(row.payload).sort(), ['action', 'actor', 'details', 'entity', 'eventId', 'module', 'occurredAt', 'outcome', 'recordId']);
    assert.deepEqual(row.payload.actor, { kind: 'user', userId: accounts[value.role ?? 'warehouse'].id });
    assert.equal(row.payload.module, 'inventory');
    assert.equal(row.payload.outcome, 'success');
    assert.equal(row.payload.entity, value.entity);
    assert.deepEqual(row.payload.details, value.details);
    assert.equal(auditEventSchema.safeParse({ ...row.payload, occurredAt: new Date(row.payload.occurredAt) }).success, true);
  }
  return result;
}
const movementEvent = (view, role = 'warehouse') => ({ action: 'movement.create', entity: 'movement', recordId: view.id, role,
  details: { type: view.type, warehouseId: warehouse.id, jobId: view.jobId, reversesId: view.reversesId, countId: view.countId,
    lineCount: view.lines.length } });
const reversalEvent = (action, view) => ({ action: 'reversal.' + action, entity: 'reversal_request', recordId: view.id,
  role: action === 'request' ? 'warehouse' : 'management', details: { movementId: view.movementId, status: view.status,
    ...(action === 'authorize' && { reversalMovementId: view.reversalMovementId }) } });
const countEvent = (action, view) => ({ action: 'count.' + action, entity: 'count', recordId: view.id,
  role: action === 'create' ? 'warehouse' : 'management', details: { warehouseId: warehouse.id, itemId: view.itemId, status: view.status,
    ...(action === 'authorize' && { adjustmentMovementId: view.adjustmentMovementId }) } });

test('every successful action emits only allowlisted details with warehouse creators and management decisions', async () => {
  const entry = await item(), second = await item('M'), work = await job();
  const incoming = await emits(() => create(purchase([
    { itemId: entry.id, quantity: '10', unitCost: '987.65' }, { itemId: second.id, quantity: '2.125', unitCost: '123.45' },
  ], { purchaseOrderReference: 'OC FICTICIA PRIVADA' })), view => [movementEvent(view)]);
  for (const type of ['egreso_obra', 'devolucion_obra', 'merma']) {
    await emits(() => create(ordinary(type, [{ itemId: entry.id, quantity: '1' }],
      type === 'merma' ? { reason: 'Motivo ficticio privado' } : { jobId: work.id })), view => [movementEvent(view)]);
  }
  const rejectedRequest = await emits(() => reversal(incoming.id), view => [reversalEvent('request', view)]);
  await emits(() => decision('reversal-requests', rejectedRequest.id, 'reject').then(response => success(response, 200)),
    view => [reversalEvent('reject', view)]);
  const pending = await emits(() => reversal(incoming.id), view => [reversalEvent('request', view)]);
  // Replace the unit consumed by the loss before reversing the full purchase.
  await emits(() => seed(entry, '1'), view => [movementEvent(view)]);
  await emits(async () => {
    const view = await success(await decision('reversal-requests', pending.id), 200);
    return { view, movement: await detail(view.reversalMovementId, 'management') };
  }, ({ view, movement }) => [reversalEvent('authorize', view), movementEvent(movement, 'management')]);

  const empty = await item();
  const zero = await emits(() => count(empty, '0'), view => [countEvent('create', view)]);
  assert.equal(zero.status, 'closed'); assert.equal(zero.adjustmentMovementId, null);
  const counted = await emits(() => count(entry, '12'), view => [countEvent('create', view)]);
  assert.equal(counted.status, 'pending');
  await emits(async () => {
    const view = await success(await decision('counts', counted.id), 200);
    return { view, movement: await detail(view.adjustmentMovementId, 'management') };
  }, ({ view, movement }) => [countEvent('authorize', view), movementEvent(movement, 'management')]);
  const rejectedCount = await emits(() => count(entry, '5'), view => [countEvent('create', view)]);
  const rejected = await emits(() => decision('counts', rejectedCount.id, 'reject').then(response => success(response, 200)),
    view => [countEvent('reject', view)]);
  assert.equal(rejected.adjustmentMovementId, null);
});

test('idempotent replays and rejected HTTP paths leave the outbox unchanged', async () => {
  const entry = await item(), key = randomUUID();
  const body = purchase([{ itemId: entry.id, quantity: '2', unitCost: '555.55' }]);
  const created = await create(body, { key }), original = await rows();
  assert.deepEqual(await create(body, { key }), created);
  assert.deepEqual(await rows(), original);
  await error(await request('POST', '/movements', body, { role: 'management' }), 403, 'FORBIDDEN');
  await error(await request('POST', '/movements', {}), 400, 'VALIDATION_FAILED', 'type', 'REQUIRED');
  await error(await request('POST', '/movements', { ...body, documentNumber: 'Otra' }, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
  await error(await request('POST', '/movements', ordinary('merma', [{ itemId: entry.id, quantity: '3' }], { reason: 'Ficticio' })),
    409, 'INSUFFICIENT_STOCK');
  assert.deepEqual(await rows(), original);
  const pending = await reversal(created.id), decisionKey = randomUUID();
  const authorized = await success(await decision('reversal-requests', pending.id, 'authorize', { key: decisionKey }), 200);
  const decided = await rows();
  assert.deepEqual(await success(await decision('reversal-requests', pending.id, 'authorize', { key: decisionKey }), 200), authorized);
  await error(await decision('reversal-requests', pending.id), 409, 'ALREADY_DECIDED');
  assert.deepEqual(await rows(), decided);
  const counted = await count(entry, '1'), countKey = randomUUID();
  const countDecision = await success(await decision('counts', counted.id, 'reject', { key: countKey }), 200);
  const rejected = await rows();
  assert.deepEqual(await success(await decision('counts', counted.id, 'reject', { key: countKey }), 200), countDecision);
  await error(await decision('counts', counted.id), 409, 'ALREADY_DECIDED');
  assert.deepEqual(await rows(), rejected);
  const stale = await count(entry, '3');
  await seed(entry, '1');
  const beforeConflict = await rows();
  await error(await decision('counts', stale.id), 409, 'VERSION_CONFLICT');
  assert.deepEqual(await rows(), beforeConflict);
  assert.equal((await success(await request('GET', '/counts/' + stale.id), 200)).status, 'pending');
  await error(await request('POST', `/movements/${authorized.reversalMovementId}/reversal-requests`, { reason: 'Ficticio' }),
    409, 'REVERSAL_NOT_ALLOWED');
  assert.deepEqual(await rows(), beforeConflict);
  const another = await seed(entry, '1');
  await create(ordinary('merma', [{ itemId: entry.id, quantity: '2' }], { reason: 'Ficticio' }));
  const cannotReverse = await reversal(another.id), beforeFailure = await rows();
  await error(await decision('reversal-requests', cannotReverse.id), 409, 'REVERSAL_NOT_ALLOWED');
  assert.deepEqual(await rows(), beforeFailure);
});

test('PostgreSQL outbox insert errors roll back every mutation, including both events of an authorization', async t => {
  const entry = await item(), incoming = await seed(entry);
  const pending = await reversal(incoming.id), counted = await count(entry, '12');
  const requestTarget = await seed(await item()), countTarget = await item();
  const body = purchase([{ itemId: entry.id, quantity: '2', unitCost: '999.99' }]);
  const query = EntityManager.prototype.query;
  let insertNumber = 0, failAt = 1;
  const mock = t.mock.method(EntityManager.prototype, 'query', function (sql, ...args) {
    if (sql.startsWith('INSERT INTO public.audit_outbox') && ++insertNumber === failAt) {
      return query.call(this, "INSERT INTO public.audit_outbox (event_id, payload) VALUES ($1, '{}'::jsonb)", args[0].slice(0, 1));
    }
    return query.call(this, sql, ...args);
  });
  const snapshot = async () => {
    return {
      stock: await db.query('SELECT * FROM public.inventory_balances WHERE warehouse_id=$1 ORDER BY item_id', [warehouse.id]),
      price: (await db.getRepository(Item).findOneByOrFail({ id: entry.id })).currentListPrice,
      movements: await db.query('SELECT * FROM public.inventory_movements WHERE warehouse_id=$1 ORDER BY id', [warehouse.id]),
      lines: await db.query(`SELECT l.* FROM public.inventory_movement_lines l JOIN public.inventory_movements m ON m.id=l.movement_id
        WHERE m.warehouse_id=$1 ORDER BY l.id`, [warehouse.id]),
      requests: await db.query('SELECT * FROM public.inventory_reversal_requests WHERE requested_by=$1 ORDER BY id', [accounts.warehouse.id]),
      counts: await db.query('SELECT * FROM public.inventory_counts WHERE warehouse_id=$1 ORDER BY id', [warehouse.id]),
      keys: await db.query('SELECT * FROM public.inventory_idempotency WHERE actor_id=ANY($1::int[]) ORDER BY key', [accountIds]),
      events: await rows(),
    };
  };
  const original = await snapshot();
  const cases = [
    ['/movements', body, 'warehouse', 1],
    [`/movements/${requestTarget.id}/reversal-requests`, { reason: 'Rollback' }, 'warehouse', 1],
    ['/counts', { warehouseId: warehouse.id, itemId: countTarget.id, countedQuantity: '0', expectedVersion: '0' }, 'warehouse', 1],
    ['/counts', { warehouseId: warehouse.id, itemId: countTarget.id, countedQuantity: '1', expectedVersion: '0' }, 'warehouse', 1],
    ...['authorize', 'reject'].flatMap(action => [
      [`/reversal-requests/${pending.id}/decision`, { action, reason: 'Rollback' }, 'management', action === 'authorize' ? 2 : 1],
      [`/counts/${counted.id}/decision`, { action, reason: 'Rollback' }, 'management', action === 'authorize' ? 2 : 1],
    ]),
  ];
  const keys = [];
  for (const [path, input, role, failure] of cases) {
    insertNumber = 0; failAt = failure;
    const key = randomUUID(); keys.push(key);
    await error(await request('POST', path, input, { role, key }), 500, 'INTERNAL_ERROR');
    assert.deepEqual(await snapshot(), original);
  }
  mock.mock.restore();
  await create(body, { key: keys[0] });
  assert.equal((await balance(entry)).quantity, '12.000');
});

test('Mongo unavailable leaves HTTP successful and retries unchanged payloads with capped backoff', async t => {
  const append = t.mock.method(app.get(AuditService), 'append', async () => { throw new AuditError('AUDIT_STORAGE_UNAVAILABLE'); });
  const diagnostics = t.mock.method(Logger.prototype, 'warn', () => {});
  const view = await seed(await item());
  assert.equal(append.mock.callCount(), 0, 'The HTTP transaction never calls Mongo');
  const [original] = await rows(view.id);
  let now = new Date(Date.now() + 1000);
  const delivery = worker(t, db, app.get(AuditService).append, { now: () => now });
  for (const [index, delay] of [5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000].entries()) {
    await delivery.drain();
    const [retained] = await rows(view.id);
    assert.deepEqual(retained.payload, original.payload);
    assert.equal(retained.attempts, index + 1);
    assert.equal(retained.last_error_code, 'AUDIT_STORAGE_UNAVAILABLE');
    assert.equal(retained.next_attempt_at.getTime(), now.getTime() + delay);
    assert.ok(append.mock.calls[index].arguments[0].occurredAt instanceof Date);
    assert.equal(append.mock.calls[index].arguments[0].eventId, original.event_id);
    await delivery.drain();
    assert.equal(append.mock.callCount(), index + 1, 'A row is not due before backoff expires');
    now = retained.next_attempt_at;
  }
  assert.deepEqual(diagnostics.mock.calls[0].arguments, [{ eventId: original.event_id, attempts: 1, code: 'AUDIT_STORAGE_UNAVAILABLE' }]);
  append.mock.mockImplementation(async () => {});
  await delivery.drain();
  assert.deepEqual(await rows(view.id), []);
});

test('two concurrent workers skip claimed rows and deliver every event once', async t => {
  const first = event(), second = event({ recordId: 124 });
  await enqueue(db, first);
  await enqueue(db, second);
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  t.after(() => release());
  const delivered = [];
  const one = worker(t, db, async value => { delivered.push(value.eventId); entered(); await gate; });
  const two = worker(t, db, async value => { delivered.push(value.eventId); });
  const draining = one.drain();
  try {
    await started;
    // This must finish while worker one still holds its row lock.
    await two.drain();
    assert.equal(delivered.length, 2);
    assert.equal(new Set(delivered).size, 2);
  } finally { release(); await draining; }
  assert.deepEqual(await rows(123), []);
  assert.deepEqual(await rows(124), []);
});

test('crash after append rolls back acknowledgement and replays exactly the same event', async t => {
  const value = event();
  await enqueue(db, value);
  const stored = new Map(), calls = [];
  const append = async input => {
    assert.ok(input.occurredAt instanceof Date);
    calls.push(input);
    if (stored.has(input.eventId)) assert.deepEqual(input, stored.get(input.eventId));
    else stored.set(input.eventId, structuredClone(input));
  };
  const diagnostics = t.mock.method(Logger.prototype, 'error', () => {});
  const query = EntityManager.prototype.query;
  let fail = true;
  const acknowledgement = t.mock.method(EntityManager.prototype, 'query', function (sql, ...args) {
    if (fail && sql.startsWith('DELETE FROM public.audit_outbox')) {
      fail = false;
      return query.call(this, 'SELECT 1 / 0');
    }
    return query.call(this, sql, ...args);
  });
  const first = worker(t, db, append);
  await first.drain();
  await first.onModuleDestroy();
  const [retained] = await rows(value.recordId);
  assert.deepEqual(retained.payload, JSON.parse(JSON.stringify(value)));
  assert.equal(retained.attempts, 0);
  assert.equal(retained.last_error_code, null);
  acknowledgement.mock.restore();
  await worker(t, db, append).drain();
  assert.deepEqual(calls, [value, value]);
  assert.equal(stored.size, 1);
  assert.deepEqual(await rows(value.recordId), []);
  assert.deepEqual(diagnostics.mock.calls[0].arguments, [{ code: 'INTERNAL_ERROR' }]);
});

test('invalid events and permanent audit errors remain queued with safe diagnostics', async t => {
  const diagnostics = t.mock.method(Logger.prototype, 'warn', () => {});
  const invalid = event({ details: { ...event().details, reason: 'synthetic-private' } });
  await enqueue(db, invalid);
  const append = t.mock.fn();
  await worker(t, db, append).drain();
  assert.equal(append.mock.callCount(), 0);
  let [retained] = await rows(invalid.recordId);
  assert.deepEqual(retained.payload, JSON.parse(JSON.stringify(invalid)));
  assert.equal(retained.attempts, 1);
  assert.equal(retained.last_error_code, 'AUDIT_INVALID_EVENT');
  assert.deepEqual(diagnostics.mock.calls.at(-1).arguments,
    [{ eventId: invalid.eventId, attempts: 1, code: 'AUDIT_INVALID_EVENT' }]);
  await clearQueue();
  for (const code of ['AUDIT_NOT_CONFIGURED', 'AUDIT_ID_CONFLICT', 'AUDIT_INVALID_ID', 'INTERNAL_ERROR']) {
    const value = event();
    await enqueue(db, value);
    const fail = code === 'INTERNAL_ERROR' ? new Error('synthetic-private') : new AuditError(code);
    await worker(t, db, async () => { throw fail; }).drain();
    [retained] = await rows(value.recordId);
    assert.deepEqual(retained.payload, JSON.parse(JSON.stringify(value)));
    assert.equal(retained.attempts, 1);
    assert.equal(retained.last_error_code, code);
    assert.deepEqual(diagnostics.mock.calls.at(-1).arguments, [{ eventId: value.eventId, attempts: 1, code }]);
    await clearQueue();
  }
});
