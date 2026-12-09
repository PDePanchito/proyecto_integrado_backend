import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { hash } from 'argon2';
import { EntityManager } from 'typeorm';
import { createApp } from '../../dist/app.js';
import { auditEventSchema } from '../../dist/audit/audit-event.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { Item } from '../../dist/items/item.entity.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';

const roles = ['management', 'warehouse', 'finance', 'supervisor', 'technician', 'reader'];
const accountIds = [], itemIds = [], warehouseIds = [], cookies = {};
const origin = 'https://omega.example.test';
const prefix = 'D2' + randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
let db, app, base;
const fixture = (extra = {}) => ({ itemCode: prefix + randomUUID().slice(0, 8), name: prefix + ' Demo', unit: 'M',
  currentListPrice: '12345.67', minimumStock: '10', criticalStock: '2', ...extra });
async function request(method, path = '', body, role = 'management', headers = {}) {
  const response = await fetch(base + path, { method,
    headers: { origin, 'x-omega-request': '1', 'content-type': 'application/json', ...(role && { cookie: cookies[role] }), ...headers },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response;
}
async function ok(response, status = 200) {
  assert.equal(response.status, status, await response.clone().text());
  return response.json();
}
async function error(response, status, code, field, detailCode) {
  const value = await ok(response, status);
  assert.equal(value.code, code);
  assert.deepEqual(Object.keys(value).sort(), field ? ['code', 'details'] : ['code']);
  if (field) assert.ok(value.details.some(detail => detail.field === field && detail.code === detailCode), JSON.stringify(value));
  return value;
}
async function create(extra = {}) {
  const response = await request('POST', '', fixture(extra));
  const value = await ok(response, 201);
  itemIds.push(value.id);
  assert.equal(response.headers.get('location'), `/api/items/${value.id}`);
  return value;
}
const patch = (row, extra) => request('PATCH', '/' + row.id, { expectedVersion: row.version, ...extra });
const events = id => db.query(`SELECT payload FROM public.audit_outbox WHERE payload->>'module'='items'
  AND payload->>'recordId'=$1 ORDER BY (payload#>>'{details,versionAfter}')::int NULLS FIRST`, [String(id)]);

before(async () => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname), 'Only disposable local PostgreSQL is permitted.');
  process.env.DATABASE_URL = url;
  delete process.env.MONGODB_URI;
  process.env.FRONTEND_ORIGIN = origin;
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  db = await createPostgresDataSource(url).initialize();
  await db.runMigrations();
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl() + '/api/items';
  const password = randomBytes(24).toString('base64url');
  const passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  for (const role of roles) {
    const actor = await db.getRepository(Account).save({ username: randomUUID(), displayName: 'D2 QA', role, passwordHash });
    accountIds.push(actor.id);
    const { token } = await app.get(AuthService).login(actor.username, password, null);
    cookies[role] = '__Host-omega_session=' + token;
  }
});
after(async () => {
  await app?.close();
  if (!db?.isInitialized) return;
  try {
    await db.query(`DELETE FROM public.audit_outbox WHERE payload#>>'{actor,userId}'=ANY($1::text[])`, [accountIds.map(String)]);
    await db.query('DELETE FROM public.inventory_balances WHERE warehouse_id=ANY($1::int[])', [warehouseIds]);
    await db.query('DELETE FROM public.items WHERE item_code LIKE $1', [prefix + '%']);
    await db.query('DELETE FROM public.warehouses WHERE id=ANY($1::int[])', [warehouseIds]);
    for (const [table, column] of [['auth_events', 'account_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
      await db.query(`DELETE FROM public.${table} WHERE ${column}=ANY($1::int[])`, [accountIds]);
    }
  } finally { await db.destroy(); }
});

test('catalog roles authorize before lookups and warehouse responses never contain prices', async () => {
  const row = await create();
  for (const role of [null, ...roles]) {
    for (const path of ['', '/' + row.id, '/2147483647', '/bad-id']) {
      if (['management', 'warehouse'].includes(role)) continue;
      await error(await request('GET', path, undefined, role), role ? 403 : 401, role ? 'FORBIDDEN' : 'SESSION_REQUIRED');
    }
    for (const [method, path] of [['POST', ''], ['PATCH', '/' + row.id], ['PATCH', '/bad-id'], ['PATCH', '/2147483647']]) {
      if (role === 'management') continue;
      const value = await error(await request(method, path, { currentListPrice: '987654321.12' }, role), role ? 403 : 401,
        role ? 'FORBIDDEN' : 'SESSION_REQUIRED');
      assert.equal(JSON.stringify(value).includes('987654321.12'), false);
      assert.equal(Object.hasOwn(value, 'currentListPrice'), false);
    }
  }
  for (const role of ['management', 'warehouse']) {
    const detail = await ok(await request('GET', '/' + row.id, undefined, role));
    const list = await ok(await request('GET', '?q=' + prefix, undefined, role));
    for (const value of [detail, ...list.items]) assert.equal(Object.hasOwn(value, 'currentListPrice'), role === 'management');
  }
  for (const id of ['2147483647', '0', '01', '-1', '1e2', 'bad', '2147483648']) {
    await error(await request('GET', '/' + id), 404, 'NOT_FOUND');
    await error(await request('PATCH', '/' + id, { expectedVersion: 1, name: 'Demo' }), 404, 'NOT_FOUND');
  }
});

test('create persists normalized fields, permits zero prices and enforces unique codes including races', async () => {
  const rawCode = prefix + '-CODE';
  const row = await create({ itemCode: ' ' + rawCode.toLowerCase() + ' ', currentListPrice: '0', location: ' A-01 ', description: ' ' });
  assert.equal(row.itemCode, rawCode);
  assert.equal(row.currentListPrice, '0.00');
  assert.equal(row.location, 'A-01');
  assert.equal(row.description, null);
  assert.equal(row.minimumStock, '10.000');
  assert.equal(row.version, 1);
  assert.equal(row.isActive, true);
  assert.deepEqual(await ok(await request('GET', '/' + row.id)), row);
  assert.equal((await db.manager.findOneByOrFail(Item, { id: row.id })).currentListPrice, '0.00');
  for (const itemCode of [rawCode, rawCode.toLowerCase()]) await error(await request('POST', '', fixture({ itemCode })), 409, 'ITEM_CODE_TAKEN');
  const input = fixture({ itemCode: prefix + '-RACE' });
  const responses = await Promise.all([request('POST', '', input), request('POST', '', { ...input, itemCode: input.itemCode.toLowerCase() })]);
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
  const winner = await ok(responses.find(response => response.status === 201), 201);
  itemIds.push(winner.id);
  await error(responses.find(response => response.status === 409), 409, 'ITEM_CODE_TAKEN');
  assert.equal((await events(winner.id)).length, 1);
});

test('strict validation rejects invalid price, threshold, code and stock fields without persistence', async () => {
  const row = await create();
  for (const [field, value] of [['currentListPrice', '-1'], ['currentListPrice', '1.001'], ['currentListPrice', 1],
    ['currentListPrice', '10000000000000000'], ['minimumStock', '-1'], ['minimumStock', '1.0001'],
    ['criticalStock', '11'], ['minimumStock', '1000000000000000'], ['location', 'a'.repeat(81)], ['description', 'a'.repeat(501)]]) {
    for (const response of [await request('POST', '', fixture({ [field]: value })), await patch(row, { [field]: value })]) {
      const result = await ok(response, 400);
      assert.equal(result.code, 'VALIDATION_FAILED');
      assert.ok(result.details.some(detail => detail.field === field || detail.field === 'criticalStock'));
    }
  }
  for (const field of ['stock', 'quantity', 'balance', 'balances', 'warehouseId', 'initialStock']) {
    await error(await request('POST', '', fixture({ [field]: '1' })), 400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');
    await error(await patch(row, { [field]: '1' }), 400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');
  }
  const { currentListPrice, ...missing } = fixture();
  assert.equal(typeof currentListPrice, 'string');
  await error(await request('POST', '', missing), 400, 'VALIDATION_FAILED', 'currentListPrice', 'REQUIRED');
  await error(await patch(row, { itemCode: row.itemCode }), 400, 'ITEM_CODE_IMMUTABLE');
  await error(await patch(row, {}), 400, 'VALIDATION_FAILED', 'body', 'REQUIRED');
  assert.deepEqual(await ok(await request('GET', '/' + row.id)), row);
  assert.equal((await events(row.id)).length, 1);
});

test('patch validates merged thresholds, versions, no-ops, deactivation/reactivation and concurrent edits', async () => {
  let row = await create();
  await error(await patch(row, { minimumStock: '1' }), 400, 'VALIDATION_FAILED', 'criticalStock', 'OUT_OF_RANGE');
  row = await ok(await patch(row, { criticalStock: '1', minimumStock: '1', currentListPrice: '9007199254740993.99' }));
  assert.equal(row.version, 2);
  assert.equal(row.currentListPrice, '9007199254740993.99');
  await error(await patch(row, { expectedVersion: 1, name: 'Stale' }), 409, 'VERSION_CONFLICT');
  const noOp = await ok(await patch(row, { minimumStock: '01.000', location: ' ' }));
  assert.deepEqual(noOp, row);
  for (const isActive of [false, true]) {
    row = await ok(await patch(row, { isActive }));
    assert.equal(row.isActive, isActive);
    const list = await ok(await request('GET', `?q=${row.itemCode}&isActive=${isActive}`));
    assert.deepEqual(list.items, [row]);
  }
  const results = await Promise.all([patch(row, { name: 'Race A' }), patch(row, { name: 'Race B' })]);
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  assert.equal((await ok(results.find(response => response.status === 200))).version, row.version + 1);
  await error(results.find(response => response.status === 409), 409, 'VERSION_CONFLICT');
});

test('lists search literal code/name substrings, paginate in stable order and use per-warehouse balances', async () => {
  const first = await create({ name: prefix + ' Same', itemCode: prefix + '_A' });
  const second = await create({ name: prefix + ' Same', itemCode: prefix + '-B' });
  const page = await ok(await request('GET', `?q=${prefix}%20Same&limit=1&offset=1`));
  assert.deepEqual(page, { items: [second], total: 2, limit: 1, offset: 1 });
  assert.deepEqual((await ok(await request('GET', '?q=' + prefix + '_A'))).items, [first]);
  assert.equal((await ok(await request('GET', '?q=' + prefix + '%25'))).total, 0);
  await error(await request('GET', '?isActive=yes'), 400, 'VALIDATION_FAILED', 'query.isActive', 'INVALID_FORMAT');
  const warehouses = await db.getRepository(Warehouse).save([{ name: prefix + ' A' }, { name: prefix + ' B' }]);
  warehouseIds.push(...warehouses.map(row => row.id));
  await db.query('INSERT INTO public.inventory_balances (warehouse_id,item_id,quantity) VALUES ($1,$2,7.125)', [warehouses[0].id, first.id]);
  const inventoryBase = base.replace('/items', '/inventory');
  for (const role of ['management', 'warehouse']) {
    const lookup = await fetch(inventoryBase + '/lookups?kind=warehouses&limit=100', { headers: { cookie: cookies[role] } });
    assert.equal(lookup.status, 200);
    for (const [index, warehouse] of warehouses.entries()) {
      const response = await fetch(inventoryBase + `/balances?warehouseId=${warehouse.id}&itemId=${first.id}`, { headers: { cookie: cookies[role] } });
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const balance = (await ok(response)).items[0];
      assert.equal(balance.warehouseId, warehouse.id);
      assert.equal(balance.quantity, index === 0 ? '7.125' : '0.000');
      assert.equal(Object.hasOwn(balance, 'currentListPrice'), role === 'management');
    }
  }
});

test('unsupported methods match suppliers and transport rejects CSRF, query/body misuse and invalid JSON', async () => {
  const row = await create();
  for (const method of ['DELETE', 'PUT']) {
    for (const body of [undefined, {}]) {
      const supplierResponse = await fetch(base.replace('/items', '/suppliers') + '/' + row.id, { method,
        headers: { origin, 'x-omega-request': '1', 'content-type': 'application/json', cookie: cookies.management },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      const response = await request(method, '/' + row.id, body);
      if (method === 'PUT' && body !== undefined) {
        await error(response.clone(), 400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');
      } else await error(response.clone(), 404, 'NOT_FOUND');
      assert.equal(response.status, supplierResponse.status);
      assert.deepEqual(await response.json(), await supplierResponse.json());
    }
  }
  await error(await request('POST', '', fixture(), 'management', { origin: 'https://foreign.example' }), 403, 'REQUEST_ORIGIN_REJECTED');
  await error(await request('PATCH', '/' + row.id, {}, 'management', { 'x-omega-request': '0' }), 403, 'REQUEST_ORIGIN_REJECTED');
  await error(await request('POST', '', fixture(), 'management', { 'content-type': 'text/plain' }), 415, 'UNSUPPORTED_MEDIA_TYPE');
  await error(await request('GET', '/' + row.id + '?q=x'), 400, 'VALIDATION_FAILED', 'query', 'UNEXPECTED_PARAMETER');
  await error(await request('PATCH', '/' + row.id + '?q=x', {}), 400, 'VALIDATION_FAILED', 'query', 'UNEXPECTED_PARAMETER');
  const response = await fetch(base, { method: 'POST', headers: { origin, 'x-omega-request': '1', cookie: cookies.management,
    'content-type': 'application/json' }, body: '{' });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  await error(response, 400, 'BAD_REQUEST');
});

test('catalog outbox is atomic and contains only transition metadata and changed field names', async t => {
  const row = await create();
  const next = await ok(await patch(row, { currentListPrice: '987654321.12', description: 'Private description', isActive: false }));
  const queued = await events(row.id);
  assert.equal(queued.length, 2);
  assert.deepEqual(queued[0].payload.details, { version: 1 });
  assert.equal(queued[0].payload.action, 'item.create');
  assert.equal(queued[1].payload.action, 'item.update');
  assert.deepEqual(queued[1].payload.details, { versionBefore: 1, versionAfter: 2,
    changedFields: ['currentListPrice', 'description', 'isActive'] });
  for (const { payload } of queued) {
    assert.equal(auditEventSchema.safeParse({ ...payload, occurredAt: new Date(payload.occurredAt) }).success, true);
    for (const value of ['987654321.12', 'Private description', '12345.67']) assert.equal(JSON.stringify(payload).includes(value), false);
  }
  const query = EntityManager.prototype.query;
  t.mock.method(EntityManager.prototype, 'query', function (sql, ...args) {
    if (sql.startsWith('INSERT INTO public.audit_outbox')) {
      return query.call(this, "INSERT INTO public.audit_outbox (event_id,payload) VALUES ($1,'{}'::jsonb)", args[0].slice(0, 1));
    }
    return query.call(this, sql, ...args);
  });
  const input = fixture();
  await error(await request('POST', '', input), 500, 'INTERNAL_ERROR');
  await error(await patch(next, { name: 'Must roll back' }), 500, 'INTERNAL_ERROR');
  assert.equal(await db.manager.countBy(Item, { itemCode: input.itemCode.toUpperCase() }), 0);
  assert.deepEqual(await ok(await request('GET', '/' + row.id)), next);
  assert.equal((await events(row.id)).length, 2);
});

test('item mutation rate limits use the shared safe 429 response without echoing inputs', async t => {
  const limited = await createApp();
  t.after(() => limited.close());
  await limited.listen(0, '127.0.0.1');
  const target = await limited.getUrl() + '/api/items';
  for (let attempt = 0; attempt <= 120; attempt++) {
    const response = await fetch(target, { method: 'POST', headers: { origin, 'x-omega-request': '1',
      'content-type': 'application/json' }, body: '{"currentListPrice":"987654321.12"}' });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    await error(response, attempt === 120 ? 429 : 401, attempt === 120 ? 'RATE_LIMITED' : 'SESSION_REQUIRED');
  }
});
