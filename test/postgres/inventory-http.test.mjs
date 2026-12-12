import { AuditOutboxService } from '../../dist/audit/audit-outbox.service.js';
import { completeJob, removeJobs } from '../helpers/jobs.mjs';
import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { after, before, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { hash } from 'argon2';
import { decodeJwt, SignJWT } from 'jose';
import { EntityManager } from 'typeorm';
import { createApp } from '../../dist/app.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { AuthSession } from '../../dist/auth/session.entity.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { DatabaseService } from '../../dist/database/database.service.js';
import { Item } from '../../dist/items/item.entity.js';
import { Job } from '../../dist/jobs/job.entity.js';
import { Party } from '../../dist/parties/party.entity.js';
import { Supplier } from '../../dist/suppliers/supplier.entity.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';

const roles = ['warehouse', 'management', 'finance', 'supervisor', 'technician', 'reader'];
const origin = 'https://inventory.example.test';
const password = randomBytes(24).toString('base64url');
const namespace = `inventory-http-${randomUUID()}`;
const accounts = {}, cookies = {}, accountIds = [], itemIds = [], jobIds = [], supplierIds = [], partyIds = [];
let db, app, base, passwordHash, warehouse, supplier, party;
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
async function job(status = 'en_proceso', extra = {}) {
  const row = await completeJob(db.manager, { jobCode: code(), name: 'Obra ficticia', status, ...extra });
  jobIds.push(row.id);
  return row;
}
async function supplierFixture(supplierCode = code(), identity = {}) {
  const owner = await db.getRepository(Party).save({ rut: `${randomInt(10000000, 100000000)}-K`,
    legalName: 'Proveedor ficticio ' + namespace, businessLine: 'Materiales demo', ...identity });
  partyIds.push(owner.id);
  const row = await db.getRepository(Supplier).save({ supplierCode, partyId: owner.id, contactName: 'Contacto Demo', contactPhone: '+56900000001', paymentDays: 30 });
  supplierIds.push(row.id);
  return { supplier: row, party: owner };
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
function noCosts(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    assert.ok(!['unitCost', 'lineAmount', 'currentListPrice'].includes(key), key);
    noCosts(child);
  }
}

before(async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Use a disposable local TEST_DATABASE_URL.');
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  delete process.env.MONGODB_URI;
  process.env.FRONTEND_ORIGIN = origin;
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  db = await createPostgresDataSource(process.env.TEST_DATABASE_URL).initialize();
  await db.runMigrations();
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl() + '/api/inventory';
  passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  for (const role of roles) {
    accounts[role] = await actor(role);
    cookies[role] = await login(accounts[role]);
  }
  // BOD-01 is an alias to this generated id, including when other warehouses already exist.
  warehouse = await db.getRepository(Warehouse).save({ name: 'Bodega Central Demo Chillán' });
  ({ supplier, party } = await supplierFixture());
});

after(async () => {
  await app?.close();
  if (!db?.isInitialized) return;
  try {
    // The production ledger deliberately forbids deletion. Suspend only the named immutability
    // triggers under table locks in one cleanup transaction, deleting exclusively this suite's fixtures.
    await db.transaction(async manager => {
      await manager.query(`DELETE FROM public.audit_outbox WHERE payload #>> '{actor,userId}' = ANY($1::text[])`, [accountIds.map(String)]);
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
      await manager.query('DELETE FROM public.suppliers WHERE id=ANY($1::int[])', [supplierIds]);
      await manager.query('DELETE FROM public.parties WHERE id=ANY($1::int[])', [partyIds]);
      if (warehouse) await manager.delete(Warehouse, warehouse.id);
      for (const [table, column] of [['auth_events', 'account_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
        await manager.query(`DELETE FROM public.${table} WHERE ${column}=ANY($1::int[])`, [accountIds]);
      }
    });
  } finally { await db.destroy(); }
});

test('first warehouse registration is management-only, serializes competing requests, and emits one outbox event', async t => {
  const warehouses = db.getRepository(Warehouse);
  const name = `Primera bodega ficticia ${namespace}`;
  const otherName = `${name} alternativa`;
  const path = '/warehouses';
  const body = { name };
  await error(await request('POST', path, body, { cookie: '' }), 401, 'SESSION_REQUIRED');
  for (const role of roles.filter(role => role !== 'management')) {
    await error(await request('POST', path, body, { role }), 403, 'FORBIDDEN');
  }

  const otherManager = await actor('management');
  const contenders = [
    { cookie: cookies.management, key: randomUUID(), id: accounts.management.id },
    { cookie: await login(otherManager), key: randomUUID(), id: otherManager.id },
  ];
  // Run before inventory fixtures reference the suite warehouse. Never remove unrelated rows.
  assert.equal(await warehouses.count(), 1, 'The disposable catalog should contain only the suite fixture');
  t.after(() => db.transaction(async manager => {
    await manager.query('DELETE FROM public.warehouses WHERE btrim(name)=ANY($1::text[])', [[name, otherName]]);
    await manager.query(`INSERT INTO public.warehouses (id, name) OVERRIDING SYSTEM VALUE
      VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`, [warehouse.id, warehouse.name]);
  }));
  assert.equal((await warehouses.delete(warehouse.id)).affected, 1);
  assert.equal(await warehouses.count(), 0);

  const runner = db.createQueryRunner();
  await runner.connect();
  let racing, responses;
  try {
    await runner.startTransaction();
    await runner.query("SELECT pg_advisory_xact_lock(hashtext('inventory.first_warehouse')::bigint)");
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    racing = Promise.allSettled(contenders.map(options => request('POST', path, body, options)));
    assert.ok(await waitForBlocked(pid, contenders.length), 'Both HTTP transactions must wait on warehouse initialization');
    await runner.commitTransaction();
    responses = (await racing).map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    await racing;
  }

  assert.deepEqual(responses.map(response => response.status).sort(), [200, 201]);
  assert.ok(responses.every(response => response.headers.get('location') === null));
  const winner = responses.findIndex(response => response.status === 201);
  const created = await success(responses[winner]);
  assert.ok(Number.isInteger(created.id) && created.id > 0);
  assert.deepEqual(created, { id: created.id, name });
  assert.deepEqual(await success(responses[1 - winner], 200), created);
  assert.deepEqual(await success(await request('POST', path, { name: `  ${name}  ` }, contenders[winner]), 200), created);
  await error(await request('POST', path, { name: otherName }, { role: 'management' }), 409, 'WAREHOUSE_ALREADY_INITIALIZED');
  assert.deepEqual(await db.query('SELECT id, name FROM public.warehouses'), [created]);

  const events = await db.query(`SELECT payload FROM public.audit_outbox WHERE payload->>'action'='warehouse.create'
    AND payload #>> '{actor,userId}'=ANY($1::text[])`, [accountIds.map(String)]);
  assert.equal(events.length, 1);
  const { actor: eventActor, module, action, entity, recordId, outcome, details } = events[0].payload;
  assert.deepEqual({ actor: eventActor, module, action, entity, recordId, outcome, details }, {
    actor: { kind: 'user', userId: contenders[winner].id }, module: 'inventory', action: 'warehouse.create',
    entity: 'warehouse', recordId: created.id, outcome: 'success', details: {},
  });
});

test('inventory pages use constant SELECT budgets and match detail or receipt projections', async t => {
  const entry = await item(), sibling = await item('M');
  const first = await create(purchase([
    { itemId: entry.id, quantity: '10', unitCost: '12.50' },
    { itemId: sibling.id, quantity: '4.125', unitCost: '3.30' },
  ]));
  const second = await seed(entry, '2', '15.75');
  const firstRequest = await reversal(first.id);
  const rejected = await success(await decision('reversal-requests', firstRequest.id, 'reject'), 200);
  const secondRequest = await reversal(first.id);
  const pending = await count(entry, '14');
  const adjusted = await success(await decision('counts', pending.id), 200);
  const closed = await count(entry, '14');
  assert.ok(adjusted.adjustmentMovementId);
  assert.equal(closed.adjustmentMovementId, null);

  // Observe the Nest-owned connection, after setup, and only SELECTs inside the page transaction.
  const logger = (await app.get(DatabaseService).get()).logger;
  const logQuery = logger.logQuery;
  const pageRunners = new Set();
  let reads;
  const mock = t.mock.method(logger, 'logQuery', function (sql, params, runner) {
    if (reads && sql === 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ') pageRunners.add(runner);
    else if (pageRunners.has(runner) && /^\s*SELECT\b/i.test(sql)) reads.push(sql);
    else if (sql === 'COMMIT' || sql === 'ROLLBACK') pageRunners.delete(runner);
    return logQuery.call(this, sql, params, runner);
  });

  async function measured(path, limit, role, budget) {
    reads = [];
    try {
      const page = await success(await request('GET', `${path}&limit=${limit}`, undefined, { role }), 200);
      assert.equal(reads.length, budget, reads.join('\n'));
      assert.deepEqual([page.total, page.limit, page.offset, page.items.length], [2, limit, 0, limit]);
      return { page, statements: reads };
    } finally {
      reads = undefined;
      pageRunners.clear();
    }
  }

  try {
    const movements = `/movements?warehouseId=${warehouse.id}&itemId=${entry.id}&type=ingreso_compra`;
    for (const role of ['warehouse', 'management']) {
      const single = await measured(movements, 1, role, 3);
      const { page, statements } = await measured(movements, 2, role, 3);
      assert.deepEqual(single.page.items, page.items.slice(0, 1));
      assert.deepEqual(page.items, [await detail(second.id, role), await detail(first.id, role)]);
      assert.deepEqual(page.items[1].lines.map(line => line.itemId), [entry.id, sibling.id]);
      assert.deepEqual(page.items.map(row => Object.keys(row.author).sort()), [['displayName', 'id'], ['displayName', 'id']]);
      const header = statements.find(sql => sql.includes('JOIN "public"."accounts" "author"'));
      assert.ok(header, statements.join('\n'));
      assert.deepEqual(header.split(' FROM ')[0].match(/"author"\."[^"]+"/g), ['"author"."id"', '"author"."display_name"']);
      if (role === 'warehouse') {
        noCosts(page);
        assert.ok(statements.every(sql => !/unit_cost|unitCost|lineAmount/.test(sql)));
      } else {
        assert.equal(page.items[1].lines[0].unitCost, '12.50');
        assert.equal(page.items[1].lines[1].lineAmount, '13.61250');
      }
    }

    const counts = `/counts?warehouseId=${warehouse.id}&itemId=${entry.id}`;
    const singleCount = await measured(counts, 1, 'warehouse', 3);
    const fullCounts = await measured(counts, 2, 'warehouse', 3);
    assert.deepEqual(singleCount.page.items, [closed]);
    assert.deepEqual(fullCounts.page.items, [closed, adjusted]);
    for (const entry of fullCounts.page.items) {
      assert.deepEqual(entry, await success(await request('GET', `/counts/${entry.id}`), 200));
    }
    noCosts(fullCounts.page);

    // Reversal requests have collection reads only. Compare with the current POST receipts.
    const reversals = `/reversal-requests?movementId=${first.id}`;
    const singleReversal = await measured(reversals, 1, 'management', 2);
    const fullReversals = await measured(reversals, 2, 'management', 2);
    assert.deepEqual(singleReversal.page.items, [secondRequest]);
    assert.deepEqual(fullReversals.page.items, [secondRequest, rejected]);
    noCosts(fullReversals.page);
  } finally { mock.mock.restore(); }
});

test('six roles authorize every inventory route before looking up malformed or missing ids', async () => {
  const entry = await item();
  const movement = await seed(entry);
  const pending = await reversal(movement.id);
  const pendingCount = await count(entry, '11');
  const gets = ['/movements', '/movements/' + movement.id, '/reversal-requests', '/counts', '/counts/' + pendingCount.id,
    '/balances?warehouseId=' + warehouse.id, '/lookups?kind=items'];
  for (const role of roles) {
    const canRead = ['warehouse', 'management'].includes(role);
    for (const path of gets) {
      const response = await request('GET', path, undefined, { role });
      if (canRead) { assert.equal(response.status, 200); if (role === 'warehouse') noCosts(await response.json()); }
      else await error(response, 403, 'FORBIDDEN');
    }
    for (const [method, path, body] of [
      ['POST', '/movements', purchase([{ itemId: entry.id, quantity: '1', unitCost: '1' }])],
      ['POST', `/movements/${movement.id}/reversal-requests`, { reason: 'Solicitud' }],
      ['POST', '/counts', { warehouseId: warehouse.id, itemId: entry.id, countedQuantity: '12', expectedVersion: '1' }],
      ['POST', `/reversal-requests/${pending.id}/decision`, { action: 'reject', reason: 'Rechazo' }],
      ['POST', `/counts/${pendingCount.id}/decision`, { action: 'reject', reason: 'Rechazo' }],
    ]) {
      const decisionRoute = path.endsWith('/decision');
      const allowed = role === (decisionRoute ? 'management' : 'warehouse');
      const response = await request(method, path, body, { role });
      if (!allowed) await error(response, 403, 'FORBIDDEN');
      else assert.equal(response.status, decisionRoute ? 200 : path === '/movements' ? 201 : 409, await response.text());
    }
    for (const id of ['bad', '2147483648', '2147483647', '0', '-1', '1.2']) {
      for (const path of ['/movements/' + id, '/counts/' + id]) await error(await request('GET', path, undefined, { role }), canRead ? 404 : 403, canRead ? 'NOT_FOUND' : 'FORBIDDEN');
    }
    for (const method of ['PATCH', 'DELETE']) {
      const response = await request(method, '/movements/' + movement.id, {}, { role });
      await error(response, canRead ? 405 : 403, canRead ? 'MOVEMENT_IMMUTABLE' : 'FORBIDDEN');
      assert.equal(response.headers.get('allow'), canRead ? 'GET' : null);
    }
  }
});

test('ordinary movement contracts, costs, stock, delivered balances, folios and whole-header item filter', async () => {
  const un = await item(), meter = await item('M'), work = await job();
  const input = purchase([{ itemId: un.id, quantity: '10', unitCost: '1500.25' }, { itemId: meter.id, quantity: '5.125', unitCost: '250.10' }],
    { purchaseOrderReference: 'OC DEMO' });
  const response = await request('POST', '/movements', input);
  const ingreso = await success(response);
  assert.equal(response.headers.get('location'), `/api/inventory/movements/${ingreso.id}`);
  assert.equal(ingreso.folio, 'MOV-' + ingreso.id);
  assert.equal(ingreso.author.id, accounts.warehouse.id);
  for (const key of ['jobId', 'reason', 'reversesId', 'countId']) assert.equal(ingreso[key], null);
  noCosts(ingreso);
  const managed = await detail(ingreso.id, 'management');
  assert.equal(managed.lines[0].unitCost, '1500.25');
  assert.equal(managed.lines[0].lineAmount, '15002.50000');
  assert.equal(managed.lines[1].lineAmount, '1281.76250');
  assert.equal((await db.getRepository(Item).findOneByOrFail({ id: un.id })).currentListPrice, '1500.25');
  const history = await success(await request('GET', '/movements?itemId=' + meter.id), 200);
  assert.equal(history.total, 1);
  assert.equal(history.items[0].lines.length, 2);
  const out = await create(ordinary('egreso_obra', [{ itemId: un.id, quantity: '4' }], { jobId: work.id }));
  assert.equal((await detail(out.id, 'management')).lines[0].unitCost, '1500.25');
  await create(ordinary('devolucion_obra', [{ itemId: un.id, quantity: '1' }], { jobId: work.id }));
  const loss = await create(ordinary('merma', [{ itemId: un.id, quantity: '2' }], { reason: 'Rotura ficticia' }));
  assert.equal(loss.jobId, null);
  const stock = await balance(un, work);
  assert.equal(stock.quantity, '5.000');
  assert.equal(stock.netDelivered, '3.000');
  assert.equal(stock.version, '4');
  noCosts(stock);
  const list = await success(await request('GET', `/movements?warehouseId=${warehouse.id}&itemId=${un.id}&limit=2&offset=1`), 200);
  assert.deepEqual([list.total, list.limit, list.offset, list.items.length], [4, 2, 1, 2]);
  assert.equal(list.items[0].type, 'devolucion_obra');
  const all = await success(await request('GET', '/movements'), 200);
  assert.deepEqual([all.limit, all.offset], [20, 0]);
  const managementBalance = await success(await request('GET', `/balances?warehouseId=${warehouse.id}&itemCode=${un.itemCode}`, undefined, { role: 'management' }), 200);
  assert.equal(managementBalance.items[0].currentListPrice, '1500.25');
});

test('ordinary failures roll back fully, FK 404, inactive OUT_OF_RANGE and closed jobs', async () => {
  const entry = await item(), work = await job();
  await seed(entry, '2');
  const before = await balance(entry, work);
  await error(await request('POST', '/movements', ordinary('egreso_obra', [{ itemId: entry.id, quantity: '3' }], { jobId: work.id })), 409, 'INSUFFICIENT_STOCK');
  await error(await request('POST', '/movements', ordinary('devolucion_obra', [{ itemId: entry.id, quantity: '1' }], { jobId: work.id })), 409, 'EXCESS_RETURN');
  assert.deepEqual(await balance(entry, work), before);
  for (const patch of [{ warehouseId: 2147483647 }, { supplierId: 2147483647 }, { lines: [{ itemId: 2147483647, quantity: '1', unitCost: '1' }] }]) {
    await error(await request('POST', '/movements', purchase([{ itemId: entry.id, quantity: '1', unitCost: '1' }], patch)), 404, 'NOT_FOUND');
  }
  await error(await request('POST', '/movements', ordinary('egreso_obra', [{ itemId: entry.id, quantity: '1' }], { jobId: 2147483647 })), 404, 'NOT_FOUND');
  await db.getRepository(Item).update(entry.id, { isActive: false });
  await error(await request('POST', '/movements', purchase([{ itemId: entry.id, quantity: '1', unitCost: '1' }])), 400, 'VALIDATION_FAILED', 'lines.0.itemId', 'OUT_OF_RANGE');
  await db.getRepository(Item).update(entry.id, { isActive: true });
  await db.getRepository(Supplier).update(supplier.id, { isActive: false });
  await error(await request('POST', '/movements', purchase([{ itemId: entry.id, quantity: '1', unitCost: '1' }])), 400, 'VALIDATION_FAILED', 'supplierId', 'OUT_OF_RANGE');
  await db.getRepository(Supplier).update(supplier.id, { isActive: true });
  await db.getRepository(Job).update(work.id, { status: 'finalizada' });
  for (const type of ['egreso_obra', 'devolucion_obra']) await error(await request('POST', '/movements',
    ordinary(type, [{ itemId: entry.id, quantity: '1' }], { jobId: work.id })), 409, 'JOB_CLOSED');
  assert.deepEqual(await balance(entry, work), before);
});

test('strict validation covers requiredness, scalar types, forbidden metadata, decimals, quantities and dates', async () => {
  const entry = await item(), meter = await item('M'), work = await job();
  const valid = purchase([{ itemId: entry.id, quantity: '1', unitCost: '10' }]);
  for (const field of ['type', 'warehouseId', 'supplierId', 'documentNumber', 'occurredAt', 'lines']) {
    const value = { ...valid }; delete value[field];
    await error(await request('POST', '/movements', value), 400, 'VALIDATION_FAILED', field, 'REQUIRED');
  }
  for (const field of ['author', 'folio', 'stockDelta', 'reversesId', 'countId', 'extra']) {
    await error(await request('POST', '/movements', { ...valid, [field]: 1 }), 400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');
  }
  for (const [patch, field, code] of [
    [{ warehouseId: '1' }, 'warehouseId', 'INVALID_TYPE'], [{ warehouseId: null }, 'warehouseId', 'INVALID_TYPE'],
    [{ warehouseId: 0 }, 'warehouseId', 'OUT_OF_RANGE'], [{ supplierId: 1.5 }, 'supplierId', 'OUT_OF_RANGE'],
    [{ documentNumber: '' }, 'documentNumber', 'REQUIRED'], [{ documentNumber: 3 }, 'documentNumber', 'INVALID_TYPE'],
    [{ lines: {} }, 'lines', 'INVALID_TYPE'], [{ lines: [] }, 'lines', 'OUT_OF_RANGE'],
    [{ lines: Array.from({ length: 101 }, () => valid.lines[0]) }, 'lines', 'OUT_OF_RANGE'],
    [{ occurredAt: '2026-01-01T10:00:00' }, 'occurredAt', 'INVALID_FORMAT'],
    [{ occurredAt: '2026-02-30T10:00:00Z' }, 'occurredAt', 'INVALID_FORMAT'],
    [{ occurredAt: new Date(Date.now() + 3600000).toISOString() }, 'occurredAt', 'OUT_OF_RANGE'],
    [{ lines: [valid.lines[0], valid.lines[0]] }, 'lines.1.itemId', 'DUPLICATE'],
  ]) await error(await request('POST', '/movements', { ...valid, ...patch }), 400, 'VALIDATION_FAILED', field, code);
  for (const [field, values] of [['quantity', [null, 1, '0', '-1', '1e2', '1,5', '1.0001', '1000000000000000', '1.5']],
    ['unitCost', [null, 1, '0', '-1', '1e2', '1,5', '1.001', '10000000000000000']]]) {
    for (const value of values) {
      const code = typeof value !== 'string' ? 'INVALID_TYPE' : /^-?\d+(\.\d+)?$/.test(value) ? 'OUT_OF_RANGE' : 'INVALID_FORMAT';
      await error(await request('POST', '/movements', { ...valid, lines: [{ ...valid.lines[0], [field]: value }] }),
        400, 'VALIDATION_FAILED', 'lines.0.' + field, code);
    }
  }
  for (const field of ['itemId', 'quantity', 'unitCost']) {
    const line = { ...valid.lines[0] }; delete line[field];
    await error(await request('POST', '/movements', { ...valid, lines: [line] }), 400, 'VALIDATION_FAILED', 'lines.0.' + field, 'REQUIRED');
  }
  for (const type of ['egreso_obra', 'devolucion_obra', 'merma']) {
    const extra = type === 'merma' ? { reason: 'Motivo' } : { jobId: work.id };
    await error(await request('POST', '/movements', ordinary(type, [{ itemId: entry.id, quantity: '1', unitCost: '10' }], extra)),
      400, 'VALIDATION_FAILED', 'lines.0', 'UNEXPECTED_PARAMETER');
  }
  for (const reason of ['', ' '.repeat(3), 'x'.repeat(1001), 1]) {
    await error(await request('POST', '/movements', ordinary('merma', [{ itemId: entry.id, quantity: '1' }], { reason })),
      400, 'VALIDATION_FAILED', 'reason', typeof reason !== 'string' ? 'INVALID_TYPE' : reason.length > 1000 ? 'OUT_OF_RANGE' : 'REQUIRED');
  }
  await error(await request('POST', '/movements', ordinary('merma', [{ itemId: entry.id, quantity: '1' }], { reason: 'Motivo', jobId: work.id })),
    400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');
  await seed(meter, '1.125');
  for (const [path, field, code] of [['/movements?extra=1', 'query', 'UNEXPECTED_PARAMETER'],
    ['/movements?limit=0', 'query.limit', 'OUT_OF_RANGE'], ['/counts?limit=101', 'query.limit', 'OUT_OF_RANGE'],
    ['/movements?offset=-1', 'query.offset', 'INVALID_FORMAT'], ['/movements?limit=1e1', 'query.limit', 'INVALID_FORMAT'],
    ['/movements?itemId=0', 'query.itemId', 'OUT_OF_RANGE'], ['/counts?status=invalid', 'query.status', 'INVALID_FORMAT'],
    ['/balances', 'query.warehouseId', 'REQUIRED'], ['/lookups', 'query.kind', 'REQUIRED'], ['/lookups?kind=invalid', 'query.kind', 'INVALID_FORMAT'],
    ['/movements?limit=1&limit=2', 'query.limit', 'INVALID_TYPE']]) {
    await error(await request('GET', path), 400, 'VALIDATION_FAILED', field, code);
  }
  for (const field of ['warehouseId', 'itemId', 'countedQuantity', 'expectedVersion']) {
    const value = { warehouseId: warehouse.id, itemId: entry.id, countedQuantity: '1', expectedVersion: '0' }; delete value[field];
    await error(await request('POST', '/counts', value), 400, 'VALIDATION_FAILED', field, 'REQUIRED');
  }
  for (const [expectedVersion, detail] of [[1, 'INVALID_TYPE'], ['bad', 'INVALID_FORMAT'], ['-1', 'INVALID_FORMAT'],
    ['9223372036854775808', 'OUT_OF_RANGE']]) {
    await error(await request('POST', '/counts', { warehouseId: warehouse.id, itemId: entry.id, countedQuantity: '0', expectedVersion }),
      400, 'VALIDATION_FAILED', 'expectedVersion', detail);
  }
  for (const [path, body, field] of [['/counts/2147483647/decision', { reason: 'Prueba' }, 'action'],
    ['/counts/2147483647/decision', { action: 'reject' }, 'reason']]) {
    await error(await request('POST', path, body, { role: 'management' }), 400, 'VALIDATION_FAILED', field, 'REQUIRED');
  }
  await error(await request('POST', '/counts', { warehouseId: warehouse.id, itemId: entry.id, countedQuantity: '0', expectedVersion: '0', expectedQuantity: '0' }),
    400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');
});

test('origin, CSRF, JSON, parser errors, idempotency header and GET bodies use safe error envelopes', async () => {
  const entry = await item();
  const body = purchase([{ itemId: entry.id, quantity: '1', unitCost: '1' }]);
  for (const headers of [{ origin: '' }, { origin: origin + '/' }, { origin: 'https://elsewhere.test' },
    { 'x-omega-request': '' }, { 'x-omega-request': 'true' }]) {
    await error(await request('POST', '/movements', body, { headers }), 403, 'REQUEST_ORIGIN_REJECTED');
  }
  for (const type of ['', 'text/plain', 'application/merge-patch+json']) await error(await request('POST', '/movements', body,
    { headers: { 'content-type': type } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
  await error(await request('POST', '/movements', '{"private":', { raw: true }), 400, 'BAD_REQUEST');
  await error(await request('POST', '/movements', JSON.stringify('x'.repeat(102400)), { raw: true }), 413, 'PAYLOAD_TOO_LARGE');
  await error(await request('POST', '/movements', body, { headers: { 'content-encoding': 'unknown' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
  for (const value of ['', '1', 'not-a-uuid']) await error(await request('POST', '/movements', body,
    { headers: { 'idempotency-key': value } }), 400, 'VALIDATION_FAILED', 'Idempotency-Key', 'INVALID_FORMAT');
  // The CSRF marker alone cannot act as an idempotency key.
  const response = await fetch(base + '/movements', { method: 'POST', headers: {
    origin, 'x-omega-request': '1', 'content-type': 'application/json', cookie: cookies.warehouse,
  }, body: JSON.stringify(body) });
  await error(response, 400, 'VALIDATION_FAILED', 'Idempotency-Key', 'REQUIRED');
  await error(await request('POST', '/movements?extra=1', body), 400, 'VALIDATION_FAILED', 'query', 'UNEXPECTED_PARAMETER');
  for (const path of ['/movements', '/counts', '/lookups?kind=items']) {
    const result = await new Promise((resolve, reject) => {
      const req = httpRequest(base + path, { method: 'GET', headers: {
        cookie: cookies.warehouse, 'content-type': 'application/json', 'content-length': '2',
      } }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk)); res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, cache: res.headers['cache-control'], body: JSON.parse(Buffer.concat(chunks).toString()) }));
      });
      req.on('error', reject); req.end('{}');
    });
    assert.equal(result.status, 400); assert.equal(result.cache, 'no-store');
    assert.deepEqual(result.body, { code: 'VALIDATION_FAILED', details: [{ field: 'body', code: 'UNEXPECTED_PARAMETER' }] });
  }
});

test('missing, forged, expired, revoked, disabled sessions; session activity and role-at-login match B4', async () => {
  const entry = await item(), created = await seed(entry);
  const claims = decodeJwt(cookies.warehouse.split('=')[1]);
  const invalid = [null, '__Host-omega_session=bad', cookies.warehouse + '; ' + cookies.warehouse];
  for (const [payload, key] of [[{ ...claims, exp: 0 }, Buffer.from(process.env.SESSION_SIGNING_KEY, 'base64url')],
    [{ ...claims, sub: String(accounts.management.id) }, Buffer.from(process.env.SESSION_SIGNING_KEY, 'base64url')], [claims, randomBytes(32)]]) {
    invalid.push('__Host-omega_session=' + await new SignJWT(payload).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).sign(key));
  }
  for (const changes of [{ revokedAt: new Date() }, { lastActivityAt: new Date(Date.now() - 31 * 60000) },
    { startedAt: new Date(Date.now() - 9 * 3600000) }]) {
    const account = await actor('warehouse'), cookie = await login(account);
    await db.getRepository(AuthSession).update(decodeJwt(cookie.split('=')[1]).jti, { startedAt: new Date(Date.now() - 2 * 3600000), ...changes });
    invalid.push(cookie);
  }
  const disabled = await actor('warehouse');
  invalid.push(await login(disabled));
  await db.getRepository(Account).update(disabled.id, { isActive: false });
  for (const cookie of invalid) {
    for (const [method, path, body] of [['GET', '/movements', undefined], ['GET', '/movements/' + created.id, undefined],
      ['POST', '/movements', purchase([{ itemId: entry.id, quantity: '1', unitCost: '1' }])],
      ['POST', '/counts', {}], ['POST', `/movements/${created.id}/reversal-requests`, { reason: 'Prueba' }],
      ['POST', '/counts/2147483647/decision', {}], ['PATCH', '/movements/' + created.id, {}]]) {
      await error(await request(method, path, body, { cookie }), 401, 'SESSION_REQUIRED');
    }
  }
  const account = await actor('warehouse'), cookie = await login(account);
  const sessionId = decodeJwt(cookie.split('=')[1]).jti;
  const before = await db.getRepository(AuthSession).findOneByOrFail({ id: sessionId });
  await db.getRepository(Account).update(account.id, { role: 'reader' });
  await create(purchase([{ itemId: entry.id, quantity: '1', unitCost: '1' }]), { cookie });
  await success(await request('GET', '/movements', undefined, { cookie }), 200);
  const denied = await login(account);
  await db.getRepository(Account).update(account.id, { role: 'warehouse' });
  await error(await request('GET', '/movements', undefined, { cookie: denied }), 403, 'FORBIDDEN');
  assert.deepEqual((await db.getRepository(AuthSession).findOneByOrFail({ id: sessionId })).lastActivityAt, before.lastActivityAt);
});

test('idempotency preserves exact status, body and Location, redacts warehouse replay and consumes only successes', async () => {
  const entry = await item(), work = await job(), key = randomUUID();
  const body = purchase([{ itemId: entry.id, quantity: '2', unitCost: '750.50' }]);
  const first = await request('POST', '/movements', body, { key });
  const created = await success(first);
  const replay = await request('POST', '/movements', { lines: body.lines, ...body }, { key });
  assert.equal(replay.headers.get('location'), first.headers.get('location'));
  assert.deepEqual(await success(replay), created);
  noCosts(created);
  noCosts((await db.query('SELECT response_body FROM public.inventory_idempotency WHERE actor_id=$1 AND key=$2', [accounts.warehouse.id, key]))[0].response_body);
  await error(await request('POST', '/movements', { ...body, documentNumber: 'OTRA FACTURA' }, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
  await error(await request('POST', '/counts', {}, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
  const failedKey = randomUUID();
  const outgoing = ordinary('egreso_obra', [{ itemId: entry.id, quantity: '3' }], { jobId: work.id });
  await error(await request('POST', '/movements', outgoing, { key: failedKey }), 409, 'INSUFFICIENT_STOCK');
  assert.equal((await db.query('SELECT * FROM public.inventory_idempotency WHERE actor_id=$1 AND key=$2', [accounts.warehouse.id, failedKey])).length, 0);
  await seed(entry, '1');
  await success(await request('POST', '/movements', outgoing, { key: failedKey }));
  assert.equal((await balance(entry, work)).quantity, '0.000');
  const pairKey = randomUUID();
  const pair = await Promise.all([request('POST', '/movements', body, { key: pairKey }), request('POST', '/movements', body, { key: pairKey })]);
  assert.deepEqual(await success(pair[0]), await success(pair[1]));
  assert.equal((await balance(entry)).quantity, '2.000');
});

test('reversal reject/retry/authorize copies original costs, works with inactive catalog and closed jobs', async () => {
  const entry = await item(), work = await job();
  await seed(entry, '10', '100');
  const outgoing = await create(ordinary('egreso_obra', [{ itemId: entry.id, quantity: '4' }], { jobId: work.id }));
  const beforeRequest = await balance(entry, work);
  for (const reason of [undefined, '', '   ']) {
    await error(await request('POST', `/movements/${outgoing.id}/reversal-requests`, reason === undefined ? {} : { reason }),
      400, 'VALIDATION_FAILED', 'reason', 'REQUIRED'); // CP-36
  }
  assert.deepEqual(await balance(entry, work), beforeRequest);
  const pending = await reversal(outgoing.id);
  assert.equal(pending.status, 'pending');
  await error(await decision('reversal-requests', pending.id, 'authorize', { role: 'warehouse' }), 403, 'FORBIDDEN');
  assert.deepEqual(await balance(entry, work), beforeRequest);
  await error(await request('POST', `/movements/${outgoing.id}/reversal-requests`, { reason: 'Otra' }), 409, 'REVERSAL_PENDING');
  const beforeReject = await balance(entry, work), rejectKey = randomUUID();
  const rejected = await success(await decision('reversal-requests', pending.id, 'reject', { key: rejectKey }), 200);
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.reversalMovementId, null);
  assert.equal(rejected.decisionReason, 'Decisión ficticia');
  assert.equal(rejected.decidedBy, accounts.management.id);
  assert.ok(Number.isFinite(Date.parse(rejected.decidedAt))); // CP-38
  assert.deepEqual(await balance(entry, work), beforeReject);
  assert.deepEqual(await success(await decision('reversal-requests', pending.id, 'reject', { key: rejectKey }), 200), rejected);
  await error(await decision('reversal-requests', pending.id, 'reject'), 409, 'ALREADY_DECIDED');
  const again = await reversal(outgoing.id);
  await seed(entry, '1', '999');
  await db.getRepository(Item).update(entry.id, { isActive: false });
  await db.getRepository(Job).update(work.id, { status: 'finalizada' });
  const key = randomUUID();
  const authorized = await success(await decision('reversal-requests', again.id, 'authorize', { key }), 200);
  assert.equal(authorized.status, 'authorized');
  assert.deepEqual(await success(await decision('reversal-requests', again.id, 'authorize', { key }), 200), authorized);
  await error(await decision('reversal-requests', again.id), 409, 'ALREADY_DECIDED');
  const reversed = await detail(authorized.reversalMovementId, 'management');
  assert.equal(reversed.type, 'reversa'); assert.equal(reversed.reversesId, outgoing.id);
  assert.equal(reversed.lines[0].unitCost, '100.00');
  assert.equal(reversed.lines[0].stockDelta, '4.000'); assert.equal(reversed.lines[0].deliveredDelta, '-4.000');
  assert.equal((await balance(entry, work)).quantity, '11.000'); assert.equal((await balance(entry, work)).netDelivered, '0.000');
  const [cost] = await db.query(`SELECT SUM(l.delivered_delta * l.unit_cost)::text AS amount
    FROM public.inventory_movement_lines l JOIN public.inventory_movements m ON m.id=l.movement_id
    WHERE m.job_id=$1`, [work.id]);
  assert.equal(cost.amount, '0.00000', 'D12 includes the original and its opposite-cost reversal');
  noCosts(await detail(reversed.id));
  await error(await request('POST', `/movements/${reversed.id}/reversal-requests`, { reason: 'No reversa' }), 409, 'REVERSAL_NOT_ALLOWED');
  await error(await request('POST', `/movements/${outgoing.id}/reversal-requests`, { reason: 'Duplicado' }), 409, 'ALREADY_DECIDED');
});

test('reversal failures leave requests pending when stock or net delivered would become negative', async () => {
  const entry = await item(), work = await job();
  const incoming = await seed(entry, '5', '100');
  const outgoing = await create(ordinary('egreso_obra', [{ itemId: entry.id, quantity: '5' }], { jobId: work.id }));
  const requestIncoming = await reversal(incoming.id);
  const failKey = randomUUID();
  await error(await decision('reversal-requests', requestIncoming.id, 'authorize', { key: failKey }), 409, 'REVERSAL_NOT_ALLOWED');
  const pending = await success(await request('GET', `/reversal-requests?movementId=${incoming.id}`), 200);
  assert.equal(pending.items[0].status, 'pending');
  await create(ordinary('devolucion_obra', [{ itemId: entry.id, quantity: '5' }], { jobId: work.id }));
  const requestOutgoing = await reversal(outgoing.id);
  await error(await decision('reversal-requests', requestOutgoing.id), 409, 'REVERSAL_NOT_ALLOWED');
  assert.equal((await success(await request('GET', `/reversal-requests?movementId=${outgoing.id}`), 200)).items[0].status, 'pending');
  // A failed decision did not consume its key; fixing the stock permits the original retry.
  const authorized = await success(await decision('reversal-requests', requestIncoming.id, 'authorize', { key: failKey }), 200);
  assert.equal(authorized.status, 'authorized');
  assert.equal((await balance(entry)).quantity, '0.000');
  assert.equal((await db.getRepository(Item).findOneByOrFail({ id: entry.id })).currentListPrice, '100.00');
});

test('purchase and loss reversals, including all lines, preserve list price and support inactive suppliers', async () => {
  const a = await item(), b = await item('M');
  const incoming = await create(purchase([{ itemId: a.id, quantity: '10', unitCost: '100' }, { itemId: b.id, quantity: '2.125', unitCost: '250' }]));
  await seed(a, '1', '999');
  const pending = await reversal(incoming.id);
  await db.getRepository(Supplier).update(supplier.id, { isActive: false });
  const authorized = await success(await decision('reversal-requests', pending.id), 200);
  await db.getRepository(Supplier).update(supplier.id, { isActive: true });
  const reversed = await detail(authorized.reversalMovementId, 'management');
  assert.equal(reversed.lines.length, 2);
  assert.deepEqual(reversed.lines.map(line => line.unitCost), ['100.00', '250.00']);
  assert.equal((await db.getRepository(Item).findOneByOrFail({ id: a.id })).currentListPrice, '999.00');
  assert.equal((await balance(a)).quantity, '1.000'); assert.equal((await balance(b)).quantity, '0.000');
  const loss = await create(ordinary('merma', [{ itemId: a.id, quantity: '1' }], { reason: 'Merma ficticia' }));
  const lossRequest = await reversal(loss.id);
  await success(await decision('reversal-requests', lossRequest.id), 200);
  assert.equal((await balance(a)).quantity, '1.000');
});

test('counts compute expected under lock, close zero, authorize adjustments, reject, and replay decisions', async () => {
  const entry = await item();
  const zero = await count(entry, '0');
  assert.equal(zero.status, 'closed'); assert.equal(zero.expectedQuantity, '0.000'); assert.equal(zero.difference, '0.000');
  for (const key of ['decisionReason', 'decidedBy', 'decidedAt', 'adjustmentMovementId']) assert.equal(zero[key], null);
  await error(await decision('counts', zero.id), 409, 'ALREADY_DECIDED');
  await seed(entry, '10', '175.50');
  const pending = await count(entry, '12');
  assert.equal(pending.status, 'pending'); assert.equal(pending.expectedQuantity, '10.000'); assert.equal(pending.difference, '2.000');
  assert.equal((await balance(entry)).quantity, '10.000');
  await error(await request('POST', '/counts', { warehouseId: warehouse.id, itemId: entry.id, countedQuantity: '12', expectedVersion: '1' }), 409, 'COUNT_PENDING');
  const key = randomUUID();
  const authorized = await success(await decision('counts', pending.id, 'authorize', { key }), 200);
  assert.equal(authorized.status, 'authorized'); assert.ok(authorized.adjustmentMovementId);
  assert.deepEqual(await success(await decision('counts', pending.id, 'authorize', { key }), 200), authorized);
  await error(await decision('counts', pending.id), 409, 'ALREADY_DECIDED');
  const adjustment = await detail(authorized.adjustmentMovementId, 'management');
  assert.equal(adjustment.type, 'ajuste_conteo'); assert.equal(adjustment.countId, pending.id);
  assert.equal(adjustment.lines[0].stockDelta, '2.000'); assert.equal(adjustment.lines[0].unitCost, '175.50');
  assert.equal((await balance(entry)).quantity, '12.000'); assert.equal((await balance(entry)).version, '2');
  const negative = await count(entry, '9');
  await success(await decision('counts', negative.id), 200);
  assert.equal((await balance(entry)).quantity, '9.000');
  const rejectedCount = await count(entry, '5'), before = await balance(entry), rejectKey = randomUUID();
  const rejected = await success(await decision('counts', rejectedCount.id, 'reject', { key: rejectKey }), 200);
  assert.equal(rejected.status, 'rejected'); assert.equal(rejected.adjustmentMovementId, null);
  assert.deepEqual(await balance(entry), before);
  assert.deepEqual(await success(await decision('counts', rejectedCount.id, 'reject', { key: rejectKey }), 200), rejected);
  await error(await decision('counts', rejectedCount.id, 'reject'), 409, 'ALREADY_DECIDED');
  assert.equal((await count(entry, '9')).status, 'closed');
  const stored = await success(await request('GET', '/counts/' + pending.id), 200);
  assert.deepEqual(stored, authorized);
  const filtered = await success(await request('GET', `/counts?warehouseId=${warehouse.id}&itemId=${entry.id}&status=authorized`), 200);
  assert.equal(filtered.total, 2);
  // Adjustments may themselves be reversed.
  const reverseAdjustment = await reversal(adjustment.id);
  await success(await decision('reversal-requests', reverseAdjustment.id), 200);
  assert.equal((await balance(entry)).quantity, '7.000');
});

test('VERSION_CONFLICT leaves counts pending; warehouse must recount after management rejects', async () => {
  const entry = await item();
  await seed(entry, '10');
  await error(await request('POST', '/counts', { warehouseId: warehouse.id, itemId: entry.id, countedQuantity: '11', expectedVersion: '0' }), 409, 'VERSION_CONFLICT');
  const pending = await count(entry, '11');
  await seed(entry, '1');
  const before = await balance(entry);
  const key = randomUUID();
  await error(await decision('counts', pending.id, 'authorize', { key }), 409, 'VERSION_CONFLICT');
  const stored = await success(await request('GET', '/counts/' + pending.id), 200);
  assert.equal(stored.status, 'pending'); assert.equal(stored.decidedAt, null); assert.equal(stored.adjustmentMovementId, null);
  assert.deepEqual(await balance(entry), before);
  await error(await decision('counts', pending.id, 'authorize', { key }), 409, 'VERSION_CONFLICT');
  await error(await request('POST', '/counts', { warehouseId: warehouse.id, itemId: entry.id, countedQuantity: '12', expectedVersion: before.version }), 409, 'COUNT_PENDING');
  await success(await decision('counts', pending.id, 'reject'), 200);
  assert.equal((await count(entry, '11')).status, 'closed');
});

test('lookups include inactive catalog and closed jobs, redact prices and balances expose delivered only for jobId', async () => {
  const inactive = await item('M', { isActive: false }), closed = await job('finalizada');
  await db.getRepository(Supplier).update(supplier.id, { isActive: false });
  for (const role of ['warehouse', 'management']) {
    const lookup = await success(await request('GET', '/lookups?kind=items&limit=100', undefined, { role }), 200);
    const items = lookup.items;
    assert.deepEqual([lookup.limit, lookup.offset], [100, 0]);
    const found = items.find(row => row.id === inactive.id);
    assert.equal(found.isActive, false); assert.equal(found.unit, 'M');
    if (role === 'warehouse') noCosts(items); else assert.equal(found.currentListPrice, '125.50');
    const jobs = (await success(await request('GET', '/lookups?kind=jobs&limit=100', undefined, { role }), 200)).items;
    assert.equal(jobs.find(row => row.id === closed.id).status, 'finalizada');
    const suppliers = (await success(await request('GET', '/lookups?kind=suppliers&limit=100', undefined, { role }), 200)).items;
    assert.equal(suppliers.find(row => row.id === supplier.id).isActive, false);
    assert.equal(suppliers.find(row => row.id === supplier.id).legalName, party.legalName);
    const warehouses = (await success(await request('GET', '/lookups?kind=warehouses&limit=100', undefined, { role }), 200)).items;
    assert.ok(warehouses.some(row => row.id === warehouse.id));
  }
  await db.getRepository(Supplier).update(supplier.id, { isActive: true });
  const stock = await balance(inactive);
  assert.equal(stock.quantity, '0.000'); assert.equal(stock.version, '0'); assert.equal(Object.hasOwn(stock, 'netDelivered'), false);
  assert.equal((await balance(inactive, closed)).netDelivered, '0.000');
});

test('concurrent stock and return races have one winner with no draft or partial balance effects', async () => {
  const entry = await item(), work = await job();
  await seed(entry, '5');
  const outgoing = ordinary('egreso_obra', [{ itemId: entry.id, quantity: '5' }], { jobId: work.id });
  const race = await Promise.all([request('POST', '/movements', outgoing), request('POST', '/movements', outgoing)]);
  assert.deepEqual(race.map(response => response.status).sort(), [201, 409]);
  await error(race.find(response => response.status === 409), 409, 'INSUFFICIENT_STOCK');
  assert.deepEqual([(await balance(entry, work)).quantity, (await balance(entry, work)).netDelivered], ['0.000', '5.000']);
  const returning = ordinary('devolucion_obra', [{ itemId: entry.id, quantity: '5' }], { jobId: work.id });
  const returns = await Promise.all([request('POST', '/movements', returning), request('POST', '/movements', returning)]);
  assert.deepEqual(returns.map(response => response.status).sort(), [201, 409]);
  await error(returns.find(response => response.status === 409), 409, 'EXCESS_RETURN');
  const stock = await balance(entry, work);
  assert.equal(stock.quantity, '5.000'); assert.equal(stock.netDelivered, '0.000'); assert.equal(stock.version, '3');
  const history = await success(await request('GET', '/movements?itemId=' + entry.id), 200);
  assert.equal(history.total, 3);
  const [ledger] = await db.query(`SELECT sum(l.stock_delta)::text AS stock, sum(l.delivered_delta)::text AS delivered
    FROM public.inventory_movement_lines l JOIN public.inventory_movements m ON m.id=l.movement_id WHERE m.warehouse_id=$1 AND l.item_id=$2`, [warehouse.id, entry.id]);
  assert.equal(ledger.stock, stock.quantity); assert.equal(ledger.delivered, stock.netDelivered);
});

test('failure after balance and price writes rolls back the complete mutation and leaves its key reusable', async t => {
  const entry = await item(), key = randomUUID();
  const body = purchase([{ itemId: entry.id, quantity: '2', unitCost: '999' }]);
  const query = EntityManager.prototype.query;
  const mock = t.mock.method(EntityManager.prototype, 'query', function (sql, ...args) {
    if (sql.includes('INSERT INTO public.inventory_idempotency')) throw new Error('Injected transaction rollback');
    return query.call(this, sql, ...args);
  });
  await error(await request('POST', '/movements', body, { key }), 500, 'INTERNAL_ERROR');
  mock.mock.restore();
  assert.equal((await balance(entry)).quantity, '0.000'); assert.equal((await balance(entry)).version, '0');
  assert.equal((await db.getRepository(Item).findOneByOrFail({ id: entry.id })).currentListPrice, '125.50');
  assert.equal((await success(await request('GET', '/movements?itemId=' + entry.id), 200)).total, 0);
  await success(await request('POST', '/movements', body, { key }));
  assert.equal((await balance(entry)).quantity, '2.000');
});

test('V1 M01–M15 and D5 corrections: official fictitious inventory, balances and OBR-001 cost', async () => {
  const gas = await item('UN', { itemCode: 'ART-001', name: 'Gas refrigerante R-410A, cilindro 11,3 kg',
    currentListPrice: '85000.00', minimumStock: '10', criticalStock: '5' });
  const filter = await item('UN', { itemCode: 'ART-002', name: 'Filtro secador 3/8 pulgada',
    currentListPrice: '6500.00', minimumStock: '5', criticalStock: '2' });
  const copper = await item('M', { itemCode: 'ART-003', name: 'Cañería de cobre 1/4 pulgada',
    currentListPrice: '1600.00', minimumStock: '10', criticalStock: '5' });
  const work = await job('en_proceso', { jobCode: 'OBR-001' });
  const other = await job('en_proceso', { jobCode: 'OBR-002' });
  const closed = await job('finalizada', { jobCode: 'OBR-003' });
  const prv1 = (await supplierFixture('PRV-01', { rut: '66666666-6', legalName: 'Refrigeración Sur Demo SpA' })).supplier;
  const prv2 = (await supplierFixture('PRV-02', { rut: '55555555-5', legalName: 'Cobres y Aislantes Demo Ltda.' })).supplier;
  // BOD-01 resolves to warehouse.id generated by the suite; stock is formed only by M01–M03.
  for (const entry of [gas, filter, copper]) assert.equal((await balance(entry)).quantity, '0.000');
  for (const [entry, quantity, unitCost, supplierId, documentNumber, purchaseOrderReference] of [
    [gas, '24', '85000.00', prv1.id, 'FAC-DEMO-1001', 'OC-DEMO-0001'], // M01
    [filter, '6', '6500.00', prv1.id, 'FAC-DEMO-1001', 'OC-DEMO-0001'], // M02
    [copper, '50', '1600.00', prv2.id, 'FAC-DEMO-2001', null], // M03
  ]) {
    const incoming = await create(purchase([{ itemId: entry.id, quantity, unitCost }],
      { supplierId, documentNumber, purchaseOrderReference, occurredAt: '2026-11-23T10:00:00-03:00' }));
    assert.equal(incoming.type, 'ingreso_compra');
    assert.equal(incoming.supplierId, supplierId);
    assert.equal(incoming.documentNumber, documentNumber);
    assert.equal(incoming.purchaseOrderReference, purchaseOrderReference);
    assert.equal(incoming.author.id, accounts.warehouse.id);
    assert.equal(incoming.occurredAt, '2026-11-23T13:00:00.000Z');
    assert.equal((await balance(entry)).quantity, quantity + '.000');
    noCosts(incoming);
  }
  const outgoing = (entry, quantity, jobId = work.id) => ordinary('egreso_obra', [{ itemId: entry.id, quantity }],
    { jobId, occurredAt: '2026-11-23T14:00:00Z' });
  const returning = (quantity, jobId = work.id) => ordinary('devolucion_obra', [{ itemId: gas.id, quantity }],
    { jobId, occurredAt: '2026-11-23T15:00:00Z' });
  const key = randomUUID(), m04 = outgoing(gas, '2');
  const sent = await request('POST', '/movements', m04, { key });
  const original = await success(sent); // M04 / CP-23
  assert.equal((await balance(gas, work)).quantity, '22.000');
  assert.equal((await balance(gas, work)).netDelivered, '2.000');
  const replay = await request('POST', '/movements', m04, { key }); // M05 / CP-24
  assert.deepEqual(await success(replay), original);
  assert.equal(replay.headers.get('location'), sent.headers.get('location'));
  noCosts(original);
  assert.equal((await balance(gas, work)).quantity, '22.000');
  const history = async () => success(await request('GET', `/movements?warehouseId=${warehouse.id}&jobId=${work.id}`), 200);
  assert.equal((await history()).total, 1);
  await create(returning('1')); // M06 / CP-25
  assert.equal((await balance(gas, work)).quantity, '23.000');
  assert.equal((await balance(gas, work)).netDelivered, '1.000');
  const snapshot = async () => ({
    balances: await Promise.all([gas, filter, copper].map(entry => balance(entry, work))),
    movements: await db.query('SELECT * FROM public.inventory_movements WHERE warehouse_id=$1 ORDER BY id', [warehouse.id]),
    delivered: await db.query('SELECT * FROM public.inventory_job_balances WHERE job_id=ANY($1::int[]) ORDER BY job_id,item_id',
      [[work.id, other.id, closed.id]]),
  });
  const refused = async (body, status, code, field, detail) => {
    const before = await snapshot();
    await error(await request('POST', '/movements', body), status, code, field, detail);
    assert.deepEqual(await snapshot(), before, 'Rejected script steps leave no movement, draft or balance change');
  };
  await refused(returning('2'), 409, 'EXCESS_RETURN'); // M07 / CP-26
  await refused(outgoing(gas, '30'), 409, 'INSUFFICIENT_STOCK'); // M08 / CP-27
  await refused(returning('1', other.id), 409, 'EXCESS_RETURN'); // M09 / CP-28
  await refused(outgoing(gas, '1', closed.id), 409, 'JOB_CLOSED'); // M10 / CP-29
  await refused(outgoing(gas, '0'), 400, 'VALIDATION_FAILED', 'lines.0.quantity', 'OUT_OF_RANGE'); // M11
  await refused(outgoing(gas, '-1'), 400, 'VALIDATION_FAILED', 'lines.0.quantity', 'OUT_OF_RANGE'); // CP-30
  const reason = 'Tramo aplastado durante el traslado (demo).';
  const loss = await create(ordinary('merma', [{ itemId: copper.id, quantity: '2' }],
    { reason, occurredAt: '2026-11-23T16:00:00Z' })); // M12
  assert.equal(loss.reason, reason);
  await refused(ordinary('merma', [{ itemId: copper.id, quantity: '1' }]),
    400, 'VALIDATION_FAILED', 'reason', 'REQUIRED'); // M13 / CP-31
  assert.equal((await balance(copper)).quantity, '48.000');
  const m14 = await create(outgoing(filter, '2')); // M14 / CP-32 checks balances only; alert UI belongs to D7.
  assert.equal((await balance(filter)).quantity, '4.000');
  await create(outgoing(filter, '3')); // M15
  assert.equal((await balance(filter)).quantity, '1.000');
  assert.deepEqual(await Promise.all([gas, filter, copper].map(async entry => (await balance(entry)).quantity)),
    ['23.000', '1.000', '48.000']);
  assert.equal((await balance(gas, work)).netDelivered, '1.000');
  assert.equal((await balance(filter, work)).netDelivered, '5.000');
  assert.equal((await history()).total, 4);
  const [cost] = await db.query(`SELECT SUM(l.delivered_delta * l.unit_cost)::text AS amount
    FROM public.inventory_movements m JOIN public.inventory_movement_lines l ON l.movement_id=m.id WHERE m.job_id=$1`, [work.id]);
  assert.equal(cost.amount, '117500.00000', 'V1 OBR-001 materials cost is CLP 117.500, computed in PostgreSQL');

  // CP-33 backend lookup: manual entry and scanning use the same code, without changing inventory.
  const beforeLookup = await snapshot();
  await error(await request('GET', `/balances?warehouseId=${warehouse.id}&itemCode=ART-999`), 404, 'NOT_FOUND');
  for (let attempt = 0; attempt < 2; attempt++) {
    const found = await success(await request('GET', `/balances?warehouseId=${warehouse.id}&itemCode=ART-001`), 200);
    assert.equal(found.items[0].itemId, gas.id);
    assert.equal(found.items[0].quantity, '23.000');
    noCosts(found);
  }
  assert.deepEqual(await snapshot(), beforeLookup);

  // CP-36: a reversal request and a denied warehouse decision leave the ledger and balances unchanged.
  const beforeLossReview = await snapshot();
  const lossRequests = `/movements/${loss.id}/reversal-requests`;
  await error(await request('POST', lossRequests, {}), 400, 'VALIDATION_FAILED', 'reason', 'REQUIRED');
  const lossRequest = await success(await request('POST', lossRequests, { reason: 'Merma registrada por error (demo).' }));
  assert.equal(lossRequest.status, 'pending');
  await error(await decision('reversal-requests', lossRequest.id, 'authorize', { role: 'warehouse' }), 403, 'FORBIDDEN');
  assert.deepEqual(await snapshot(), beforeLossReview);

  // CP-37: approval restores the two metres. Replay returns the first receipt.
  const reversalKey = randomUUID();
  const authorizeLoss = () => decision('reversal-requests', lossRequest.id, 'authorize', { key: reversalKey });
  const authorized = await success(await authorizeLoss(), 200);
  assert.equal(authorized.status, 'authorized');
  const restoredCopper = await balance(copper);
  assert.equal(restoredCopper.quantity, '50.000');
  assert.deepEqual(await success(await authorizeLoss(), 200), authorized);
  assert.deepEqual(await balance(copper), restoredCopper);
  const lossHistory = await success(await request('GET', `/movements?itemId=${copper.id}&type=reversa`), 200);
  assert.equal(lossHistory.total, 1);
  const [lossReversal] = lossHistory.items;
  assert.deepEqual([lossReversal.id, lossReversal.reversesId, lossReversal.reason, lossReversal.author.id],
    [authorized.reversalMovementId, loss.id, authorized.decisionReason, accounts.management.id]);
  assert.ok(Number.isFinite(Date.parse(lossReversal.occurredAt)));
  assert.deepEqual([lossReversal.lines[0].reversesLineId, lossReversal.lines[0].stockDelta], [loss.lines[0].id, '2.000']);
  assert.deepEqual(await detail(loss.id), loss);

  // CP-38: rejection retains the original delivery and its audit fields.
  const beforeReject = await snapshot();
  const outputRequest = await reversal(m14.id);
  const rejectionReason = 'La salida fue correcta (demo).';
  const rejected = await success(await request('POST', `/reversal-requests/${outputRequest.id}/decision`,
    { action: 'reject', reason: rejectionReason }, { role: 'management' }), 200);
  assert.deepEqual([rejected.status, rejected.decisionReason, rejected.decidedBy, rejected.reversalMovementId],
    ['rejected', rejectionReason, accounts.management.id, null]);
  assert.ok(Number.isFinite(Date.parse(rejected.decidedAt)));
  const rejectedHistory = await success(await request('GET', `/reversal-requests?movementId=${m14.id}&status=rejected`), 200);
  assert.deepEqual(rejectedHistory.items, [rejected]);
  assert.deepEqual(await snapshot(), beforeReject);

  // CP-39: count approval creates exactly one adjustment, outside the job ledger.
  const physicalCount = await count(filter, '0.000');
  assert.deepEqual([physicalCount.status, physicalCount.expectedQuantity, physicalCount.countedQuantity,
    physicalCount.difference, physicalCount.expectedVersion], ['pending', '1.000', '0.000', '-1.000', '3']);
  assert.equal((await balance(filter)).quantity, '1.000');
  const countKey = randomUUID();
  const authorizeCount = () => decision('counts', physicalCount.id, 'authorize', { key: countKey });
  const counted = await success(await authorizeCount(), 200);
  assert.equal(counted.status, 'authorized');
  assert.deepEqual(await success(await authorizeCount(), 200), counted);
  assert.deepEqual(await success(await request('GET', `/counts/${physicalCount.id}`), 200), counted);
  const countHistory = await success(await request('GET', `/movements?itemId=${filter.id}&type=ajuste_conteo`), 200);
  assert.equal(countHistory.total, 1);
  const [adjustment] = countHistory.items;
  assert.deepEqual([adjustment.id, adjustment.countId, adjustment.jobId, adjustment.lines[0].stockDelta,
    adjustment.lines[0].deliveredDelta], [counted.adjustmentMovementId, physicalCount.id, null, '-1.000', '0.000']);
  const finalFilter = await balance(filter, work);
  assert.deepEqual([finalFilter.quantity, finalFilter.version, finalFilter.netDelivered], ['0.000', '4', '5.000']);

  const costs = await success(await fetch(`${await app.getUrl()}/api/jobs/${work.id}/costs`, {
    headers: { cookie: cookies.management },
  }), 200);
  assert.equal(costs.materials.amount, cost.amount, 'CP-40: D5 actions preserve the CLP 117.500 job material cost');
});

async function waitForBlocked(pid, minimum = 1) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const [{ total }] = await db.query(`WITH RECURSIVE waiting AS (
      SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))
      UNION SELECT a.pid FROM pg_stat_activity a JOIN waiting w ON w.pid = ANY(pg_blocking_pids(a.pid))
    ) SELECT count(*)::integer AS total FROM waiting`, [pid]);
    if (total >= minimum) return true;
    await setTimeout(20);
  }
  return false;
}

test('balances keep a repeatable-read snapshot when a concurrent purchase updates the item price', async t => {
  const entry = await item(), work = await job();
  const runner = db.createQueryRunner();
  await runner.connect();
  const snapshot = Promise.withResolvers(), resume = Promise.withResolvers();
  const prototype = Object.getPrototypeOf(runner), query = prototype.query;
  let pendingPurchase, pendingRead, mock, paused = false;
  try {
    await runner.startTransaction();
    await runner.query('SELECT id FROM public.items WHERE id=$1 FOR UPDATE', [entry.id]);
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    pendingPurchase = request('POST', '/movements', purchase([{ itemId: entry.id, quantity: '2', unitCost: '999.00' }]));
    assert.ok(await waitForBlocked(pid), 'The purchase must be waiting on the item row');
    // Pause after the warehouse query has established the GET snapshot, before its item check.
    mock = t.mock.method(prototype, 'query', async function (sql, ...args) {
      const result = await query.call(this, sql, ...args);
      if (!paused && sql.includes('FROM "public"."warehouses" "r"')) {
        paused = true;
        snapshot.resolve(true);
        await resume.promise;
      }
      return result;
    });
    pendingRead = request('GET', `/balances?warehouseId=${warehouse.id}&itemId=${entry.id}&jobId=${work.id}`,
      undefined, { role: 'management' });
    assert.ok(await Promise.race([snapshot.promise, setTimeout(2000, false)]), 'The GET must establish its warehouse snapshot');
    await runner.commitTransaction();
    await success(await pendingPurchase);
    resume.resolve();
    const result = await success(await pendingRead, 200);
    assert.equal(result.total, 1);
    assert.deepEqual([result.items[0].quantity, result.items[0].version, result.items[0].currentListPrice,
      result.items[0].netDelivered], ['0.000', '0', '125.50', '0.000']);
  } finally {
    resume.resolve();
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    await Promise.allSettled([pendingPurchase, pendingRead]);
    mock?.mock.restore();
  }
  assert.equal((await balance(entry)).quantity, '2.000');
  assert.equal((await db.getRepository(Item).findOneByOrFail({ id: entry.id })).currentListPrice, '999.00');
});

test('concurrent purchases serialize prices; a racing loss and later movements copy a consistent locked price', async () => {
  const a = await item(), b = await item('M'), work = await job();
  const secondSupplier = (await supplierFixture()).supplier;
  await create(purchase([{ itemId: a.id, quantity: '10', unitCost: '125.50' }, { itemId: b.id, quantity: '10', unitCost: '250.00' }]));
  const runner = db.createQueryRunner();
  await runner.connect();
  const pending = [];
  let blocked;
  try {
    await runner.startTransaction();
    await runner.query('SELECT id FROM public.items WHERE id=$1 FOR UPDATE', [a.id]);
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    // Distinct suppliers ensure contention is on the item price, rather than a shared supplier lock.
    pending.push(request('POST', '/movements', purchase([
      { itemId: a.id, quantity: '2', unitCost: '100.25' }, { itemId: b.id, quantity: '3', unitCost: '200.50' },
    ])));
    pending.push(request('POST', '/movements', purchase([
      { itemId: b.id, quantity: '3', unitCost: '400.50' }, { itemId: a.id, quantity: '2', unitCost: '300.25' },
    ], { supplierId: secondSupplier.id })));
    pending.push(request('POST', '/movements', ordinary('merma', [
      { itemId: b.id, quantity: '1' }, { itemId: a.id, quantity: '1' },
    ], { reason: 'Prueba de precio concurrente (demo)' })));
    blocked = await waitForBlocked(pid, 3);
    await runner.commitTransaction();
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    await Promise.allSettled(pending);
  }
  assert.ok(blocked, 'All three HTTP mutations must overlap while waiting on the price row');
  const [first, second, loss] = await Promise.all(pending.map(async response => success(await response)));
  const purchases = [first, second].sort((x, y) => x.id - y.id);
  const prices = movement => movement.id === first.id ? ['100.25', '200.50'] : ['300.25', '400.50'];
  const storedPrices = async id => {
    const view = await detail(id, 'management');
    return [a, b].map(entry => view.lines.find(line => line.itemId === entry.id).unitCost);
  };
  assert.deepEqual(await storedPrices(first.id), prices(first));
  assert.deepEqual(await storedPrices(second.id), prices(second));
  const preceding = purchases.filter(movement => movement.id < loss.id).at(-1);
  assert.deepEqual(await storedPrices(loss.id), preceding ? prices(preceding) : ['125.50', '250.00']);
  const latest = prices(purchases.at(-1));
  assert.deepEqual(await Promise.all([a, b].map(async entry =>
    (await db.getRepository(Item).findOneByOrFail({ id: entry.id })).currentListPrice)), latest);
  for (const type of ['egreso_obra', 'devolucion_obra', 'merma']) {
    const movement = await create(ordinary(type, [{ itemId: b.id, quantity: '1' }, { itemId: a.id, quantity: '1' }],
      type === 'merma' ? { reason: 'Precio vigente (demo)' } : { jobId: work.id }));
    assert.deepEqual(await storedPrices(movement.id), latest);
  }
  const counted = await count(a, '15');
  const adjusted = await success(await decision('counts', counted.id), 200);
  assert.equal((await detail(adjusted.adjustmentMovementId, 'management')).lines[0].unitCost, latest[0]);
});

test('reversal versus return race cannot remove the same net delivery twice', async () => {
  const entry = await item(), work = await job();
  await seed(entry, '5');
  const sent = await create(ordinary('egreso_obra', [{ itemId: entry.id, quantity: '5' }], { jobId: work.id }));
  const pending = await reversal(sent.id);
  const [reversed, returned] = await Promise.all([
    decision('reversal-requests', pending.id),
    request('POST', '/movements', ordinary('devolucion_obra', [{ itemId: entry.id, quantity: '5' }], { jobId: work.id })),
  ]);
  if (reversed.status === 200) {
    assert.equal((await success(reversed, 200)).status, 'authorized');
    await error(returned, 409, 'EXCESS_RETURN');
  } else {
    await success(returned);
    await error(reversed, 409, 'REVERSAL_NOT_ALLOWED');
    const requests = await success(await request('GET', '/reversal-requests?movementId=' + sent.id), 200);
    assert.equal(requests.items[0].status, 'pending');
  }
  const stock = await balance(entry, work);
  assert.deepEqual([stock.quantity, stock.netDelivered, stock.version], ['5.000', '0.000', '3']);
  assert.equal((await success(await request('GET', '/movements?itemId=' + entry.id), 200)).total, 3);
});

test('a job closing while an output or return waits on its row rejects the new movement atomically', async () => {
  for (const type of ['egreso_obra', 'devolucion_obra']) {
    const entry = await item(), work = await job();
    await seed(entry, '5');
    await create(ordinary('egreso_obra', [{ itemId: entry.id, quantity: '2' }], { jobId: work.id }));
    const before = await balance(entry, work);
    const runner = db.createQueryRunner();
    await runner.connect();
    let pending, blocked;
    try {
      await runner.startTransaction();
      await runner.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [work.id]);
      const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
      pending = request('POST', '/movements', ordinary(type, [{ itemId: entry.id, quantity: '1' }], { jobId: work.id }));
      blocked = await waitForBlocked(pid);
      await runner.commitTransaction();
      await error(await pending, 409, 'JOB_CLOSED');
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.release();
      if (pending) await pending;
    }
    assert.ok(blocked, 'Job closure and movement must contend for the same job row');
    assert.deepEqual(await balance(entry, work), before);
    assert.equal((await success(await request('GET', '/movements?itemId=' + entry.id), 200)).total, 2);
  }
});

test('idle expiry during a business-lock wait rolls back writes, price, outbox and idempotency', async t => {
  const entry = await item(), account = await actor('warehouse'), cookie = await login(account), key = randomUUID();
  const body = purchase([{ itemId: entry.id, quantity: '2', unitCost: '999.00' }]);
  const runner = db.createQueryRunner();
  await runner.connect();
  const query = EntityManager.prototype.query;
  let elapsed = false, pending, blocked;
  // Advance only the database-time result used by authorization, after proving the request is waiting.
  const time = t.mock.method(EntityManager.prototype, 'query', async function (sql, ...args) {
    const result = await query.call(this, sql, ...args);
    return elapsed && sql === 'SELECT clock_timestamp() AS now' ? [{ now: new Date(Date.now() + 31 * 60000) }] : result;
  });
  try {
    await runner.startTransaction();
    await runner.query('SELECT id FROM public.items WHERE id=$1 FOR UPDATE', [entry.id]);
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    pending = request('POST', '/movements', body, { cookie, key });
    blocked = await waitForBlocked(pid);
    elapsed = true;
    await runner.commitTransaction();
    await error(await pending, 401, 'SESSION_REQUIRED');
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    if (pending) await pending;
    time.mock.restore();
  }
  assert.ok(blocked, 'The initially valid session must expire after the business-lock wait');
  const stock = await balance(entry);
  assert.deepEqual([stock.quantity, stock.version], ['0.000', '0']);
  assert.equal((await db.getRepository(Item).findOneByOrFail({ id: entry.id })).currentListPrice, '125.50');
  assert.equal((await success(await request('GET', '/movements?itemId=' + entry.id), 200)).total, 0);
  assert.deepEqual(await db.query('SELECT key FROM public.inventory_idempotency WHERE actor_id=$1', [account.id]), []);
  assert.deepEqual(await db.query(`SELECT event_id FROM public.audit_outbox
    WHERE payload->>'module'='inventory' AND payload #>> '{actor,userId}'=$1`, [String(account.id)]), []);
  // Returning to the real clock proves the failed attempt did not consume the key.
  await create(body, { cookie, key });
});

test('all suite ledger deltas reconcile with warehouse and job materialized balances, including reversals and counts', async () => {
  const stock = await db.query(`WITH ledger AS (
    SELECT m.warehouse_id, l.item_id, SUM(l.stock_delta) AS quantity, count(*) AS version
    FROM public.inventory_movements m JOIN public.inventory_movement_lines l ON l.movement_id=m.id
    WHERE m.warehouse_id=$1 GROUP BY m.warehouse_id,l.item_id
  ), balances AS (SELECT * FROM public.inventory_balances WHERE warehouse_id=$1)
  SELECT COALESCE(l.item_id,b.item_id) AS item_id FROM ledger l FULL JOIN balances b USING (warehouse_id,item_id)
  WHERE COALESCE(l.quantity,0) <> COALESCE(b.quantity,0) OR COALESCE(l.version,0) <> COALESCE(b.version,0)`, [warehouse.id]);
  assert.deepEqual(stock, [], 'Every stock delta and per-item version increment must reconcile');
  const delivered = await db.query(`WITH ledger AS (
    SELECT m.job_id, l.item_id, SUM(l.delivered_delta) AS quantity
    FROM public.inventory_movements m JOIN public.inventory_movement_lines l ON l.movement_id=m.id
    WHERE m.job_id=ANY($1::int[]) GROUP BY m.job_id,l.item_id
  ), balances AS (SELECT * FROM public.inventory_job_balances WHERE job_id=ANY($1::int[]))
  SELECT COALESCE(l.job_id,b.job_id) AS job_id, COALESCE(l.item_id,b.item_id) AS item_id
  FROM ledger l FULL JOIN balances b USING (job_id,item_id)
  WHERE COALESCE(l.quantity,0) <> COALESCE(b.quantity,0)`, [jobIds]);
  assert.deepEqual(delivered, [], 'Net job delivery is the sum of every original and reversal delta');
});

for (const first of ['inventory', 'client']) test(`D3 client reassignment versus first inventory reference: ${first} commits first`, async () => {
  const work = await job(), nextClientJob = await job(), entry = await item();
  await seed(entry);
  const outbox = app.get(AuditOutboxService), insert = outbox.insert;
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const action = first === 'inventory' ? 'movement.create' : 'job.update';
  let a, b;
  outbox.insert = async (manager, event) => {
    await insert.call(outbox, manager, event);
    if (event.action === action) {
      const [{ pid }] = await manager.query('SELECT pg_backend_pid() AS pid'); entered.resolve(pid); await resume.promise;
    }
  };
  const movement = () => request('POST', '/movements', ordinary('egreso_obra', [{ itemId: entry.id, quantity: '1' }], { jobId: work.id }));
  const appUrl = await app.getUrl();
  const patch = () => fetch(appUrl + `/api/jobs/${work.id}`, { method: 'PATCH', headers: { origin, 'x-omega-request': '1',
    'content-type': 'application/json', cookie: cookies.management }, body: JSON.stringify({ version: 1, clientId: nextClientJob.clientId }) });
  try {
    a = first === 'inventory' ? movement() : patch();
    const pid = await Promise.race([entered.promise, setTimeout(5000).then(() => { throw Error('Barrier timeout'); })]);
    b = first === 'inventory' ? patch() : movement();
    let blocked = false;
    for (let i = 0; i < 200; i++) {
      const [row] = await db.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked', [pid]);
      if (row.blocked) { blocked = true; break; }
      await setTimeout(10);
    }
    assert.equal(blocked, true); resume.resolve();
    await success(await a, first === 'inventory' ? 201 : 200);
    if (first === 'inventory') await error(await b, 409, 'JOB_CLIENT_LOCKED');
    else {
      await success(await b, 201);
      assert.equal((await db.manager.findOneByOrFail(Job, { id: work.id })).clientId, nextClientJob.clientId);
    }
  } finally { resume.resolve(); await Promise.allSettled([a, b]); outbox.insert = insert; }
});

test('D2 prices advance catalog versions on purchase and zero prices fail D4 validation atomically', async () => {
  const entry = await item('M');
  const catalog = base.replace('/inventory', '/items') + '/' + entry.id;
  const catalogRequest = (method, body) => fetch(catalog, { method,
    headers: { origin, 'x-omega-request': '1', 'content-type': 'application/json', cookie: cookies.management },
    ...(body && { body: JSON.stringify(body) }) });
  await seed(entry, '10', '200.00');
  const afterPurchase = await success(await catalogRequest('GET'), 200);
  assert.equal(afterPurchase.version, entry.version + 1);
  await error(await catalogRequest('PATCH', { expectedVersion: entry.version, currentListPrice: '1' }), 409, 'VERSION_CONFLICT');
  await seed(entry, '1', '200.00');
  assert.equal((await success(await catalogRequest('GET'), 200)).version, afterPurchase.version, 'Same price does not advance catalog version');
  const zero = await success(await catalogRequest('PATCH', { expectedVersion: afterPurchase.version, currentListPrice: '0' }), 200);
  const before = await balance(entry);
  const response = await request('POST', '/movements', ordinary('merma', [{ itemId: entry.id, quantity: '1' }], { reason: 'Demo' }));
  noCosts(await error(response, 400, 'VALIDATION_FAILED', 'lines.0.itemId', 'OUT_OF_RANGE'));
  assert.deepEqual(await balance(entry), before);
  const pending = await count(entry, '12');
  await error(await decision('counts', pending.id), 400, 'VALIDATION_FAILED', 'itemId', 'OUT_OF_RANGE');
  assert.deepEqual(await balance(entry), before);
  await error(await catalogRequest('PATCH', { expectedVersion: zero.version, unit: 'UN' }),
    400, 'VALIDATION_FAILED', 'unit', 'OUT_OF_RANGE');
  const restored = await success(await catalogRequest('PATCH', { expectedVersion: zero.version, currentListPrice: '1' }), 200);
  assert.equal(restored.version, zero.version + 1);
  await create(ordinary('merma', [{ itemId: entry.id, quantity: '1' }], { reason: 'Demo' }));
});
