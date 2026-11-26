import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { after, before, test } from 'node:test';
import { hash } from 'argon2';
import { decodeJwt, SignJWT } from 'jose';
import { EntityManager } from 'typeorm';
import { createApp } from '../../dist/app.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { AuthSession } from '../../dist/auth/session.entity.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { Item } from '../../dist/items/item.entity.js';
import { Job } from '../../dist/jobs/job.entity.js';
import { Party } from '../../dist/parties/party.entity.js';
import { Supplier } from '../../dist/suppliers/supplier.entity.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';

const roles = ['warehouse', 'management', 'finance', 'supervisor', 'technician', 'reader'];
const origin = 'https://inventory.example.test';
const password = randomBytes(24).toString('base64url');
const namespace = `inventory-http-${randomUUID()}`;
const accounts = {}, cookies = {}, accountIds = [], itemIds = [], jobIds = [];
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
async function job(status = 'en_proceso') {
  const row = await db.getRepository(Job).save({ jobCode: code(), name: 'Obra ficticia', status });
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
  warehouse = await db.getRepository(Warehouse).save({ name: 'BOD-01 ' + namespace });
  party = await db.getRepository(Party).save({ rut: `${randomInt(10000000, 100000000)}-K`,
    legalName: 'Proveedor ficticio ' + namespace, businessLine: 'Materiales demo' });
  supplier = await db.getRepository(Supplier).save({ supplierCode: code(), partyId: party.id });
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
      await manager.query('DELETE FROM public.jobs WHERE id=ANY($1::int[])', [jobIds]);
      if (supplier) await manager.delete(Supplier, supplier.id);
      if (party) await manager.delete(Party, party.id);
      if (warehouse) await manager.delete(Warehouse, warehouse.id);
      for (const [table, column] of [['auth_events', 'account_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
        await manager.query(`DELETE FROM public.${table} WHERE ${column}=ANY($1::int[])`, [accountIds]);
      }
    });
  } finally { await db.destroy(); }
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
  const pending = await reversal(outgoing.id);
  await error(await request('POST', `/movements/${outgoing.id}/reversal-requests`, { reason: 'Otra' }), 409, 'REVERSAL_PENDING');
  const beforeReject = await balance(entry, work), rejectKey = randomUUID();
  const rejected = await success(await decision('reversal-requests', pending.id, 'reject', { key: rejectKey }), 200);
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.reversalMovementId, null);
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
