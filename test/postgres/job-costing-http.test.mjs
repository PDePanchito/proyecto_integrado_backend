import { Job } from '../../dist/jobs/job.entity.js';
import { completeJob, removeJobs } from '../helpers/jobs.mjs';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { randomBytes, randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { hash } from 'argon2';
import { decodeJwt } from 'jose';
import { EntityManager } from 'typeorm';
import { createApp } from '../../dist/app.js';
import { AuditOutboxService } from '../../dist/audit/audit-outbox.service.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { AuthSession } from '../../dist/auth/session.entity.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { InventoryMovement } from '../../dist/inventory/inventory-movement.entity.js';
import { InventoryMovementLine } from '../../dist/inventory/inventory-movement-line.entity.js';
import { Item } from '../../dist/items/item.entity.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';

const roles = ['management', 'finance', 'warehouse', 'supervisor', 'technician', 'reader'];
const accounts = {}, cookies = {}, accountIds = [], jobIds = [], itemIds = [], warehouseIds = [];
const labor = new Map(), budgets = new Map(), collections = new Map(), sheetFacts = new Map();
const pending = { status: 'unavailable', reason: 'NOT_INTEGRATED' };
const available = data => ({ status: 'available', data });
const origin = 'https://costing.example.test';
const password = randomBytes(24).toString('base64url');
let db, app, base, warehouse, observeManager;
const port = (values, method) => ({ async [method](id, manager) {
  if (observeManager) await observeManager(method, manager);
  return values.get(id) ?? pending;
} });

async function request(method, path, body, options = {}) {
  const cookie = Object.hasOwn(options, 'cookie') ? options.cookie : cookies[options.role ?? 'management'];
  const response = await fetch(base + path, { method, headers: {
    origin, 'x-omega-request': '1', 'content-type': 'application/json', ...(cookie && { cookie }), ...options.headers,
  }, ...(body !== undefined && { body: options.raw ? body : JSON.stringify(body) }) });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response;
}
async function success(response, status = 200) {
  assert.equal(response.status, status, await response.clone().text());
  return response.json();
}
async function failure(response, status, code) {
  assert.equal(response.status, status);
  const body = await response.json();
  assert.equal(body.code, code, JSON.stringify(body));
  return body;
}
const rate = body => request('POST', '/costing/labor-rates', { hourlyRate: '18000.00', reason: 'Tarifa ficticia', ...body })
  .then(response => success(response, 201));
const costs = job => request('GET', `/jobs/${job.id}/costs`).then(response => success(response));
async function job(status = 'en_proceso') {
  const row = await completeJob(db.manager, { jobCode: randomUUID().toUpperCase(), name: 'OBR-001 ficticia D12', status });
  jobIds.push(row.id); return row;
}
async function item(unit = 'UN') {
  const row = await db.manager.save(Item, { itemCode: randomUUID().toUpperCase(), name: 'Artículo ficticio D12', unit,
    currentListPrice: '1.00' });
  itemIds.push(row.id); return row;
}
async function newWarehouse() {
  const row = await db.manager.save(Warehouse, { name: 'Bodega ficticia D12 ' + randomUUID() });
  warehouseIds.push(row.id); return row;
}
// Persist complete ledger facts, including the real deferred D4/D5 integrity checks.
async function movement(work, type, lines, store = warehouse, original) {
  return db.transaction(async manager => {
    const header = await manager.save(InventoryMovement, {
      type, warehouseId: store.id, jobId: work.id, authorId: accounts.warehouse.id,
      occurredAt: new Date('2026-01-01T12:00:00Z'), lineCount: lines.length, reversesId: original?.id,
    });
    const saved = [];
    for (const [index, line] of lines.entries()) {
      saved.push(await manager.save(InventoryMovementLine, {
        movementId: header.id, lineNumber: index + 1, itemId: line.itemId, unit: line.unit,
        quantity: line.quantity, unitCost: line.unitCost,
        stockSign: original ? -line.stockSign : type === 'egreso_obra' ? -1 : 1,
        deliveredSign: original ? -line.deliveredSign : type === 'egreso_obra' ? 1 : -1,
        reversesLineId: original ? line.id : null,
      }));
    }
    return { ...header, lines: saved };
  });
}

before(async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Use a disposable local TEST_DATABASE_URL.');
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  delete process.env.MONGODB_URI;
  process.env.FRONTEND_ORIGIN = origin;
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  db = await createPostgresDataSource(process.env.TEST_DATABASE_URL).initialize();
  await db.runMigrations();
  app = await createApp({ cleanup: { enabled: false } }, { approvedLabor: port(labor, 'currentApproved'), approvedBudget: port(budgets, 'total'),
    collectedAmount: port(collections, 'total'), sheetClosureFacts: port(sheetFacts, 'facts') });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl() + '/api';
  const passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  for (const role of roles) {
    const actor = await db.manager.save(Account, { username: randomUUID(), displayName: 'Costing Demo', passwordHash, role });
    accounts[role] = actor; accountIds.push(actor.id);
    cookies[role] = '__Host-omega_session=' + (await app.get(AuthService).login(actor.username, password, null)).token;
  }
  warehouse = await newWarehouse();
});

after(async () => {
  await app?.close();
  if (!db?.isInitialized) return;
  try {
    await db.transaction(async manager => {
      // Only this suite's fixtures; production append-only protection is restored before commit.
      await manager.query("DELETE FROM public.audit_outbox WHERE payload #>> '{actor,userId}'=ANY($1::text[])", [accountIds.map(String)]);
      for (const table of ['job_closures', 'labor_rates', 'inventory_movement_lines', 'inventory_movements']) {
        await manager.query(`ALTER TABLE public.${table} DISABLE TRIGGER ${table}_immutable`);
      }
      await manager.query('ALTER TABLE public.inventory_reversal_requests DISABLE TRIGGER inventory_reversal_requests_decision_only');
      await manager.query('DELETE FROM public.inventory_idempotency WHERE actor_id=ANY($1::int[])', [accountIds]);
      await manager.query('DELETE FROM public.inventory_reversal_requests WHERE requested_by=ANY($1::int[])', [accountIds]);
      await manager.query('ALTER TABLE public.inventory_reversal_requests ENABLE TRIGGER inventory_reversal_requests_decision_only');
      await manager.query('DELETE FROM public.job_closures WHERE job_id=ANY($1::int[])', [jobIds]);
      await manager.query('DELETE FROM public.inventory_job_balances WHERE job_id=ANY($1::int[])', [jobIds]);
      await manager.query('DELETE FROM public.inventory_balances WHERE item_id=ANY($1::int[])', [itemIds]);
      await manager.query('DELETE FROM public.labor_rates WHERE created_by=ANY($1::int[])', [accountIds]);
      for (const reversed of [true, false]) {
        await manager.query(`DELETE FROM public.inventory_movement_lines WHERE movement_id IN
          (SELECT id FROM public.inventory_movements WHERE job_id=ANY($1::int[]) AND (type='reversa')=$2)`, [jobIds, reversed]);
        await manager.query("DELETE FROM public.inventory_movements WHERE job_id=ANY($1::int[]) AND (type='reversa')=$2", [jobIds, reversed]);
      }
      for (const table of ['job_closures', 'labor_rates', 'inventory_movement_lines', 'inventory_movements']) {
        await manager.query(`ALTER TABLE public.${table} ENABLE TRIGGER ${table}_immutable`);
      }
      await removeJobs(manager, jobIds);
      for (const [table, ids] of [['items', itemIds], ['warehouses', warehouseIds]]) {
        await manager.query(`DELETE FROM public.${table} WHERE id=ANY($1::int[])`, [ids]);
      }
      for (const [table, column] of [['auth_events', 'account_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
        await manager.query(`DELETE FROM public.${table} WHERE ${column}=ANY($1::int[])`, [accountIds]);
      }
    });
  } finally { await db.destroy(); }
});

test('six roles, anonymous/invalid sessions and missing ids authorize before resource lookup', async () => {
  const work = await job();
  for (const role of roles) {
    for (const path of ['/costing/labor-rates', `/jobs/${work.id}/costs`, '/jobs/bad/costs', '/jobs/2147483647/costs',
      '/jobs/0/costs', '/jobs/2147483648/costs']) {
      const response = await request('GET', path, undefined, { role });
      if (role !== 'management') await failure(response, 403, 'FORBIDDEN');
      else if (path === '/costing/labor-rates' || path === `/jobs/${work.id}/costs`) await success(response);
      else await failure(response, 404, 'NOT_FOUND');
    }
    if (role !== 'management') await failure(await request('POST', '/costing/labor-rates', {}, { role }), 403, 'FORBIDDEN');
  }
  for (const cookie of [null, '__Host-omega_session=invalid']) {
    for (const [method, path, body] of [['GET', '/costing/labor-rates'], ['GET', `/jobs/${work.id}/costs`],
      ['GET', '/jobs/bad/costs'], ['POST', '/costing/labor-rates', {}]]) {
      await failure(await request(method, path, body, { cookie }), 401, 'SESSION_REQUIRED');
    }
  }
});

test('rate creation has no idempotency requirement, paginates by effective time and writes one safe outbox event', async () => {
  const now = await rate({});
  assert.equal(now.hourlyRate, '18000.00');
  assert.equal(now.createdBy, accounts.management.id);
  assert.equal(now.createdAt, now.effectiveFrom);
  await failure(await request('POST', '/costing/labor-rates', {
    hourlyRate: '18000', effectiveFrom: now.effectiveFrom, reason: 'Misma vigencia inmediata',
  }), 409, 'LABOR_RATE_EFFECTIVE_FROM_CONFLICT');
  const futureTime = '2190-01-01T00:00:00.123456Z';
  const future = await rate({ hourlyRate: '22000.25', effectiveFrom: futureTime });
  assert.equal(future.effectiveFrom, futureTime, 'HTTP preserves the exact PostgreSQL boundary');
  const list = await success(await request('GET', '/costing/labor-rates?limit=1&offset=0'));
  const [expected] = await db.query('SELECT id FROM public.labor_rates ORDER BY effective_from DESC LIMIT 1');
  assert.equal(list.items[0].id, expected.id);
  assert.deepEqual([list.limit, list.offset], [1, 0]);
  const all = await success(await request('GET', '/costing/labor-rates?limit=100'));
  assert.ok(all.items.some(row => row.id === future.id));
  const [count] = await db.query('SELECT count(*)::integer AS count FROM public.labor_rates');
  assert.equal(all.total, count.count);
  const events = await db.query("SELECT payload FROM public.audit_outbox WHERE payload->>'action'='labor_rate.create' AND payload->>'recordId'=$1", [String(future.id)]);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].payload.details, {});
  assert.deepEqual(events[0].payload.actor, { kind: 'user', userId: accounts.management.id });
  await failure(await request('POST', '/costing/labor-rates', { hourlyRate: '1', effectiveFrom: futureTime, reason: 'Duplicada' }),
    409, 'LABOR_RATE_EFFECTIVE_FROM_CONFLICT');
  await failure(await request('POST', '/costing/labor-rates', { hourlyRate: '1', effectiveFrom: '2000-01-01T00:00:00Z', reason: 'Antigua' }),
    400, 'VALIDATION_FAILED');
});

test('rate transaction rolls back if the audit outbox fails, and simultaneous equal instants conflict once', async () => {
  const outbox = app.get(AuditOutboxService), insert = outbox.insert;
  const effectiveFrom = '2191-01-01T00:00:00Z';
  outbox.insert = async () => { throw new Error('private outbox failure'); };
  try {
    await failure(await request('POST', '/costing/labor-rates', { hourlyRate: '1', effectiveFrom, reason: 'Rollback' }), 500, 'INTERNAL_ERROR');
    assert.deepEqual(await db.query('SELECT id FROM public.labor_rates WHERE effective_from=$1', [effectiveFrom]), []);
  } finally { outbox.insert = insert; }
  const payload = { hourlyRate: '1', effectiveFrom, reason: 'Concurrente' };
  const responses = await Promise.all([request('POST', '/costing/labor-rates', payload), request('POST', '/costing/labor-rates', payload)]);
  assert.deepEqual(responses.map(value => value.status).sort(), [201, 409]);
  const created = await success(responses.find(value => value.status === 201), 201);
  await failure(responses.find(value => value.status === 409), 409, 'LABOR_RATE_EFFECTIVE_FROM_CONFLICT');
  const [count] = await db.query("SELECT count(*)::integer AS n FROM public.audit_outbox WHERE payload->>'action'='labor_rate.create' AND payload->>'recordId'=$1", [String(created.id)]);
  assert.equal(count.n, 1);
});

test('V1-like OBR-001 materials = 117500 with returns and both reversal types counted exactly once', async () => {
  const work = await job(), other = await job(), gas = await item(), filter = await item();
  const gasLine = { itemId: gas.id, unit: 'UN', quantity: '2', unitCost: '85000.00' };
  const filterLine = { itemId: filter.id, unit: 'UN', quantity: '5', unitCost: '6500.00' };
  await movement(work, 'egreso_obra', [gasLine, filterLine]);
  await movement(work, 'devolucion_obra', [{ ...gasLine, quantity: '1' }]);
  const extra = await movement(work, 'egreso_obra', [{ ...filterLine, quantity: '2' }]);
  await movement(work, 'reversa', extra.lines, warehouse, extra);
  const returned = await movement(work, 'devolucion_obra', [{ ...filterLine, quantity: '1' }]);
  await movement(work, 'reversa', returned.lines, warehouse, returned);
  await movement(other, 'egreso_obra', [gasLine]);
  const result = await costs(work);
  assert.equal(result.materials.amount, '117500.00000');
  assert.equal(result.materials.movementCount, 6, 'two lines in the first movement count as one movement');
  const detail = result.materials.items.find(row => row.itemId === filter.id);
  assert.deepEqual(detail, { itemId: filter.id, unit: 'UN',
    delivered: { quantity: '7.000', amount: '45500.00000' }, returned: { quantity: '1.000', amount: '6500.00000' },
    reversedDeliveries: { quantityDelta: '-2.000', amountDelta: '-13000.00000' },
    reversedReturns: { quantityDelta: '1.000', amountDelta: '6500.00000' }, netQuantity: '5.000', netAmount: '32500.00000' });
  assert.deepEqual(result.realCost, { amount: null, partial: true, knownAmount: '117500.00000' });
  assert.deepEqual(result.labor, { ...pending, hours: null, amount: null, contributions: null });
  assert.deepEqual(result.budget, { ...pending, amount: null });
  assert.deepEqual(result.collected, { ...pending, amount: null });
  assert.deepEqual(result.estimatedMargin, { status: 'unavailable', amount: null });
  assert.equal(result.closure, null);
});

test('ledger cost spans warehouses, retains fractional precision, different return prices and negative net costs', async () => {
  const work = await job(), meter = await item('M'), second = await newWarehouse();
  const line = { itemId: meter.id, unit: 'M', quantity: '0.125', unitCost: '0.01' };
  await movement(work, 'egreso_obra', [line]);
  await movement(work, 'egreso_obra', [line], second);
  await movement(work, 'devolucion_obra', [{ ...line, quantity: '0.250', unitCost: '0.02' }], second);
  const result = await costs(work);
  assert.equal(result.materials.amount, '-0.00250');
  assert.equal(result.materials.movementCount, 3);
  assert.equal(result.materials.items[0].netQuantity, '0.000');
  assert.equal(result.realCost.knownAmount, '-0.00250');
});

test('D6 current corrected versions replace old hours, with rate selection by approvedAt and exact boundary', async () => {
  const work = await job();
  const first = await rate({ hourlyRate: '18000', effectiveFrom: '2192-01-01T00:00:00.123456Z' });
  const second = await rate({ hourlyRate: '22000', effectiveFrom: '2193-01-01T00:00:00.123456Z' });
  const v1 = { sheetKey: 'S1', versionKey: 'v1', hours: '2.000', approvedAt: first.effectiveFrom };
  labor.set(work.id, available([v1]));
  budgets.set(work.id, available({ budgetKey: 'B1', versionKey: 'v1', amount: '100000' }));
  collections.set(work.id, available({ amount: '25000' }));
  let result = await costs(work);
  assert.equal(result.labor.amount, '36000.00000');
  assert.equal(result.labor.contributions[0].rateId, first.id);
  assert.deepEqual(result.realCost, { amount: '36000.00000', partial: false, knownAmount: '36000.00000' });
  assert.deepEqual(result.estimatedMargin, { status: 'available', amount: '64000.00000' });
  assert.equal(result.collected.amount, '25000.00');
  assert.equal(result.budget.amount, '100000.00');
  // A pending correction means no CURRENT approved contribution, even if v1 used to be approved.
  labor.set(work.id, available([]));
  result = await costs(work);
  assert.equal(result.labor.hours, '0.000');
  assert.equal(result.labor.amount, '0.00000');
  labor.set(work.id, available([{ ...v1, versionKey: 'v2', hours: '3.125', approvedAt: second.effectiveFrom }]));
  result = await costs(work);
  assert.equal(result.labor.hours, '3.125');
  assert.equal(result.labor.amount, '68750.00000');
  assert.equal(result.labor.contributions.length, 1);
  assert.equal(result.labor.contributions[0].versionKey, 'v2');
  assert.equal(result.labor.contributions[0].rateId, second.id);
  // A later rate cannot change the historical v1 approvedAt valuation.
  await rate({ hourlyRate: '50000', effectiveFrom: '2194-01-01T00:00:00Z' });
  labor.set(work.id, available([v1]));
  assert.equal((await costs(work)).labor.amount, '36000.00000');
  const [beforeSecond] = await db.query(`SELECT to_char(($1::timestamptz - interval '1 microsecond')
    AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS instant`, [second.effectiveFrom]);
  labor.set(work.id, available([{ ...v1, approvedAt: beforeSecond.instant }]));
  assert.equal((await costs(work)).labor.contributions[0].rateId, first.id);
});

test('missing rates never present partial labor sums as realCost, and duplicate sheet versions fail safely', async () => {
  const work = await job();
  const v1 = { sheetKey: 'S1', versionKey: 'v1', hours: '2', approvedAt: '1900-01-01T00:00:00Z' };
  labor.set(work.id, available([v1]));
  const result = await costs(work);
  assert.equal(result.labor.reason, 'LABOR_RATE_NOT_CONFIGURED');
  assert.equal(result.realCost.amount, null);
  assert.equal(result.realCost.partial, true);
  for (const data of [[v1, { ...v1, versionKey: 'v2' }], [{ ...v1, hours: '1e3' }], [{ ...v1, approvedAt: 'invalid' }]]) {
    labor.set(work.id, available(data));
    assert.deepEqual(await failure(await request('GET', `/jobs/${work.id}/costs`), 500, 'INTERNAL_ERROR'), { code: 'INTERNAL_ERROR' });
  }
});

test('a large exact cost is not rounded through JavaScript and budget/collections remain independent', async () => {
  const work = await job(), entry = await item('M');
  await movement(work, 'egreso_obra', [{ itemId: entry.id, unit: 'M', quantity: '999999999999999.999', unitCost: '9999999999999999.99' }]);
  labor.set(work.id, available([]));
  collections.set(work.id, available({ amount: '0' }));
  const result = await costs(work);
  assert.equal(result.materials.amount, '9999999999999999980000000000000.00001');
  assert.equal(result.realCost.amount, result.materials.amount);
  assert.equal(result.estimatedMargin.status, 'unavailable');
  assert.deepEqual(result.collected, { status: 'available', amount: '0.00' });
});

test('GET shares a repeatable-read manager across ports and never writes or extends session activity', async () => {
  const work = await job('finalizada');
  const sessionId = decodeJwt(cookies.management.split('=')[1]).jti;
  const before = await db.manager.findOneByOrFail(AuthSession, { id: sessionId });
  const rates = await db.query('SELECT count(*)::text AS n FROM public.labor_rates');
  const outbox = await db.query('SELECT count(*)::text AS n FROM public.audit_outbox');
  const managers = [];
  observeManager = async (_method, manager) => {
    assert.equal(manager.queryRunner.isTransactionActive, true);
    const [row] = await manager.query('SHOW transaction_isolation');
    assert.equal(row.transaction_isolation, 'repeatable read');
    managers.push(manager);
  };
  try {
    assert.equal((await costs(work)).closure, null);
    assert.equal(managers.length, 3);
    assert.ok(managers.every(manager => manager === managers[0]));
  } finally { observeManager = undefined; }
  await success(await request('GET', '/costing/labor-rates'));
  assert.deepEqual(await db.query('SELECT count(*)::text AS n FROM public.labor_rates'), rates);
  assert.deepEqual(await db.query('SELECT count(*)::text AS n FROM public.audit_outbox'), outbox);
  assert.deepEqual((await db.manager.findOneByOrFail(AuthSession, { id: sessionId })).lastActivityAt, before.lastActivityAt);
});

test('roleAtLogin governs costing, and revoked, expired or inactive sessions fail', async () => {
  const work = await job();
  await db.manager.update(Account, accounts.management.id, { role: 'reader' });
  await db.manager.update(Account, accounts.reader.id, { role: 'management' });
  try {
    await costs(work);
    await conditionsResponse(await close(work), ['SHEET_FACTS_UNAVAILABLE', 'LABOR_UNAVAILABLE', 'NON_POSITIVE_MATERIAL_COST']);
    await failure(await request('GET', `/jobs/${work.id}/costs`, undefined, { role: 'reader' }), 403, 'FORBIDDEN');
    await failure(await request('POST', `/jobs/${work.id}/close`, {}, { role: 'reader' }), 403, 'FORBIDDEN');
  } finally {
    await db.manager.update(Account, accounts.management.id, { role: 'management' });
    await db.manager.update(Account, accounts.reader.id, { role: 'reader' });
  }
  const sessionId = decodeJwt(cookies.management.split('=')[1]).jti;
  const session = await db.manager.findOneByOrFail(AuthSession, { id: sessionId });
  const expiredAt = new Date(Date.now() - 31 * 60000);
  for (const change of [{ revokedAt: new Date() }, { startedAt: expiredAt, lastActivityAt: expiredAt }]) {
    await db.manager.update(AuthSession, sessionId, change);
    try {
      await failure(await request('GET', `/jobs/${work.id}/costs`), 401, 'SESSION_REQUIRED');
      await failure(await close(work), 401, 'SESSION_REQUIRED');
    }
    finally { await db.manager.update(AuthSession, sessionId, {
      revokedAt: session.revokedAt, startedAt: session.startedAt, lastActivityAt: session.lastActivityAt,
    }); }
  }
  await db.manager.update(Account, accounts.management.id, { isActive: false });
  try {
    await failure(await request('GET', '/costing/labor-rates'), 401, 'SESSION_REQUIRED');
    await failure(await close(work), 401, 'SESSION_REQUIRED');
  } finally {
    await db.manager.update(Account, accounts.management.id, { isActive: true });
    // Reactivation deliberately does not restore sessions revoked by the database trigger.
    await db.manager.update(AuthSession, sessionId, { revokedAt: session.revokedAt });
  }
});

test('transport rejects untrusted origins, unexpected query/body, malformed JSON and oversized input without caching', async () => {
  const body = { hourlyRate: '18000', reason: 'Transporte ficticio' };
  for (const headers of [{ origin: '' }, { origin: 'https://other.example.test' }, { 'x-omega-request': '' }]) {
    await failure(await request('POST', '/costing/labor-rates', body, { headers }), 403, 'REQUEST_ORIGIN_REJECTED');
  }
  await failure(await request('POST', '/costing/labor-rates', body, { headers: { 'content-type': 'text/plain' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
  await failure(await request('POST', '/costing/labor-rates?extra=private', body), 400, 'VALIDATION_FAILED');
  await failure(await request('GET', '/costing/labor-rates?limit=101'), 400, 'VALIDATION_FAILED');
  await failure(await request('GET', `/jobs/${(await job()).id}/costs?extra=private`), 400, 'VALIDATION_FAILED');
  await failure(await request('POST', '/costing/labor-rates', '{"reason":', { raw: true }), 400, 'BAD_REQUEST');
  await failure(await request('POST', '/costing/labor-rates', { ...body, reason: 'x'.repeat(102400) }), 413, 'PAYLOAD_TOO_LARGE');
  // Fetch forbids GET bodies, so exercise the shared middleware through a real Node HTTP request.
  const { request: httpRequest } = await import('node:http');
  const path = `/jobs/${(await job()).id}/costs`;
  const response = await new Promise((resolve, reject) => {
    const req = httpRequest(base + path, { method: 'GET', headers: { cookie: cookies.management,
      'content-type': 'application/json', 'content-length': '2' } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, cache: res.headers['cache-control'], body: JSON.parse(Buffer.concat(chunks)) }));
    });
    req.on('error', reject); req.end('{}');
  });
  assert.equal(response.status, 400);
  assert.equal(response.cache, 'no-store');
  assert.equal(response.body.code, 'VALIDATION_FAILED');
});

const close = work => request('POST', `/jobs/${work.id}/close`, {});
const goodFacts = { approvedSignedCount: 1, pendingCount: 0, observedCount: 0 };
const inventory = (path, body, role = 'warehouse') => request('POST', '/inventory' + path, body,
  { role, headers: { 'idempotency-key': randomUUID() } });
const reversalRequest = original => inventory(`/movements/${original.id}/reversal-requests`, { reason: 'Corrección ficticia D12' });
const reversalDecision = (id, action) => inventory(`/reversal-requests/${id}/decision`,
  { action, reason: 'Decisión ficticia D12' }, 'management');
async function closeable() {
  const work = await job(), entry = await item();
  const original = await movement(work, 'egreso_obra', [{ itemId: entry.id, unit: 'UN', quantity: '1', unitCost: '1.00' }]);
  // Original delivery is already in the ledger; provide its balances for real D5 reversal decisions.
  await db.query('INSERT INTO public.inventory_balances (warehouse_id,item_id,quantity) VALUES ($1,$2,0)', [warehouse.id, entry.id]);
  await db.query('INSERT INTO public.inventory_job_balances (job_id,item_id,quantity) VALUES ($1,$2,1)', [work.id, entry.id]);
  sheetFacts.set(work.id, available({ ...goodFacts }));
  const configured = await rate({ hourlyRate: '2.00' });
  labor.set(work.id, available([{ sheetKey: 'S1', versionKey: 'v1', hours: '1.000', approvedAt: configured.effectiveFrom }]));
  return { work, original, entry };
}
async function noClosure(work) {
  assert.deepEqual(await db.query('SELECT job_id FROM public.job_closures WHERE job_id=$1', [work.id]), []);
  assert.equal((await db.manager.findOneByOrFail(Job, { id: work.id })).status, 'en_proceso');
  assert.deepEqual(await db.query("SELECT event_id FROM public.audit_outbox WHERE payload->>'action'='job.close' AND payload->>'recordId'=$1", [String(work.id)]), []);
}
async function conditions(work, expected) {
  const body = await failure(await close(work), 409, 'JOB_CLOSE_CONDITIONS');
  assert.deepEqual(body, { code: 'JOB_CLOSE_CONDITIONS', conditions: expected });
  await noClosure(work);
}

// Inspect actual lock waits instead of relying on HTTP scheduling or a fixed sleep.
async function waitBlocked(pid) {
  for (let i = 0; i < 100; i++) {
    const [row] = await db.query('SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting', [pid]);
    if (row.waiting) return;
    await setTimeout(20);
  }
  assert.fail('Expected a transaction to wait on the job row');
}
async function reached(promise) {
  return Promise.race([promise, setTimeout(5000).then(() => { throw new Error('Transaction barrier timed out'); })]);
}

// Every unavailable source suppresses conditions derived from unknown values.
test('each closure condition is isolated, with fixed order for combined failures', async () => {
  const { work, original } = await closeable();
  for (const [condition, facts] of [
    ['SHEET_FACTS_UNAVAILABLE', pending],
    ['NO_APPROVED_SIGNED_SHEET', available({ ...goodFacts, approvedSignedCount: 0 })],
    ['PENDING_SHEETS', available({ ...goodFacts, pendingCount: 1 })],
    ['OBSERVED_SHEETS', available({ ...goodFacts, observedCount: 1 })],
  ]) {
    sheetFacts.set(work.id, facts);
    await conditions(work, [condition]);
  }
  sheetFacts.set(work.id, available(goodFacts));
  const goodLabor = labor.get(work.id);
  labor.set(work.id, pending);
  await conditions(work, ['LABOR_UNAVAILABLE']);
  labor.set(work.id, available([{ ...goodLabor.data[0], approvedAt: '1900-01-01T00:00:00Z' }]));
  await conditions(work, ['LABOR_UNAVAILABLE']);
  labor.set(work.id, available([]));
  await conditions(work, ['NON_POSITIVE_LABOR_COST']);
  labor.set(work.id, goodLabor);
  const requestRow = await success(await reversalRequest(original), 201);
  await conditions(work, ['PENDING_INVENTORY_REVERSALS']);
  sheetFacts.set(work.id, available({ approvedSignedCount: 0, pendingCount: 2, observedCount: 3 }));
  labor.set(work.id, available([]));
  await conditions(work, ['NO_APPROVED_SIGNED_SHEET', 'PENDING_SHEETS', 'OBSERVED_SHEETS',
    'NON_POSITIVE_LABOR_COST', 'PENDING_INVENTORY_REVERSALS']);
  await success(await reversalDecision(requestRow.id, 'reject'));
  sheetFacts.set(work.id, available(goodFacts));
  labor.set(work.id, goodLabor);
  // Empty and negative material totals are both blocked, preserving their actual signed values.
  const empty = await job();
  sheetFacts.set(empty.id, available(goodFacts)); labor.set(empty.id, goodLabor);
  await conditions(empty, ['NON_POSITIVE_MATERIAL_COST']);
  await movement(work, 'devolucion_obra', [{ ...original.lines[0], quantity: '1', unitCost: '2.00' }]);
  await conditions(work, ['NON_POSITIVE_MATERIAL_COST']);
  sheetFacts.set(work.id, pending); labor.set(work.id, pending);
  await conditions(work, ['SHEET_FACTS_UNAVAILABLE', 'LABOR_UNAVAILABLE', 'NON_POSITIVE_MATERIAL_COST']);
  const defaultWork = await job();
  await conditions(defaultWork, ['SHEET_FACTS_UNAVAILABLE', 'LABOR_UNAVAILABLE', 'NON_POSITIVE_MATERIAL_COST']);
});

test('success persists snapshot/status/outbox atomically without budget or collected, and blocks further outputs', async () => {
  const { work, entry, original } = await closeable();
  const before = await costs(work);
  const closed = await success(await close(work));
  assert.equal(closed.jobId, work.id);
  assert.equal(closed.status, 'finalizada');
  assert.deepEqual(closed.closedBy, { id: accounts.management.id, displayName: accounts.management.displayName });
  assert.ok(!Number.isNaN(Date.parse(closed.closedAt)));
  assert.equal(closed.snapshot.schemaVersion, 1);
  assert.equal(closed.snapshot.materials.amount, before.materials.amount);
  assert.deepEqual(closed.snapshot.materials.items, before.materials.items);
  assert.deepEqual(closed.snapshot.labor.contributions, before.labor.contributions);
  assert.deepEqual(closed.snapshot.budget, { ...pending, amount: null });
  assert.equal(closed.snapshot.realCost, before.realCost.amount);
  assert.deepEqual(closed.snapshot.sheetFacts, goodFacts);
  const [saved] = await db.query('SELECT closed_by, snapshot FROM public.job_closures WHERE job_id=$1', [work.id]);
  assert.equal(saved.closed_by, accounts.management.id);
  assert.deepEqual(saved.snapshot, closed.snapshot);
  const d3After = await db.manager.findOneByOrFail(Job, { id: work.id });
  assert.equal(d3After.status, 'finalizada');
  assert.equal(d3After.version, work.version);
  assert.deepEqual(d3After.updatedAt, work.updatedAt);
  const events = await db.query("SELECT payload FROM public.audit_outbox WHERE payload->>'action'='job.close' AND payload->>'recordId'=$1", [String(work.id)]);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].payload.details, { status: 'finalizada', snapshotVersion: 1 });
  assert.deepEqual(events[0].payload.actor, { kind: 'user', userId: accounts.management.id });
  const closure = { closedAt: closed.closedAt, closedBy: closed.closedBy, snapshot: closed.snapshot };
  assert.deepEqual((await costs(work)).closure, closure);
  await failure(await close(work), 409, 'JOB_ALREADY_CLOSED');
  await failure(await inventory('/movements', { type: 'egreso_obra', warehouseId: warehouse.id, jobId: work.id,
    occurredAt: '2026-01-01T12:00:00Z', lines: [{ itemId: entry.id, quantity: '1' }] }), 409, 'JOB_CLOSED');
  // A real D5 reversal remains allowed after closure; only current costs change.
  const reversal = await success(await reversalRequest(original), 201);
  await success(await reversalDecision(reversal.id, 'authorize'));
  const current = await costs(work);
  assert.equal(current.materials.amount, '0.00000');
  assert.equal(current.status, 'finalizada');
  assert.deepEqual(current.closure, closure);
});

test('closure captures the approved budget while later collections stay live and separate from margin', async () => {
  const { work } = await closeable();
  const approved = { budgetKey: 'B1', versionKey: 'v2', amount: '10.25' };
  budgets.set(work.id, available(approved));
  collections.set(work.id, available({ amount: '2.50' }));

  const budget = { status: 'available', ...approved };
  const realCost = { amount: '3.00000', partial: false, knownAmount: '3.00000' };
  const margin = { status: 'available', amount: '7.25000' };
  const before = await costs(work);
  assert.deepEqual(before.budget, budget);
  assert.deepEqual(before.realCost, realCost);
  assert.deepEqual(before.estimatedMargin, margin);
  assert.deepEqual(before.collected, { status: 'available', amount: '2.50' });

  const { jobId, status, ...closure } = await success(await close(work));
  assert.equal(jobId, work.id);
  assert.equal(status, 'finalizada');
  assert.deepEqual(closure.snapshot.budget, budget);
  assert.equal(closure.snapshot.realCost, realCost.amount);
  assert.deepEqual(Object.keys(closure.snapshot).sort(), ['budget', 'labor', 'materials', 'realCost', 'schemaVersion', 'sheetFacts']);

  // Simulate the D10 aggregate at closure, after an additional payment, and after a partial reversal.
  for (const amount of ['2.50', '6.50', '4.50']) {
    collections.set(work.id, available({ amount }));
    const current = await costs(work);
    assert.equal(current.status, 'finalizada');
    assert.deepEqual(current.collected, { status: 'available', amount });
    assert.deepEqual(current.estimatedMargin, margin);
    assert.deepEqual(current.budget, budget);
    assert.deepEqual(current.realCost, realCost);
    assert.deepEqual(current.closure, closure);
  }
});

test('budget/collected zero never block closure, and concurrent double close commits once', async () => {
  const { work } = await closeable();
  budgets.set(work.id, available({ budgetKey: 'B1', versionKey: 'v1', amount: '0' }));
  collections.set(work.id, available({ amount: '0' }));
  const responses = await Promise.all([close(work), close(work)]);
  assert.deepEqual(responses.map(value => value.status).sort(), [200, 409]);
  const closed = await success(responses.find(value => value.status === 200));
  assert.deepEqual(closed.snapshot.budget, { status: 'available', budgetKey: 'B1', versionKey: 'v1', amount: '0.00' });
  await failure(responses.find(value => value.status === 409), 409, 'JOB_ALREADY_CLOSED');
  assert.equal((await db.query('SELECT job_id FROM public.job_closures WHERE job_id=$1', [work.id])).length, 1);
  assert.equal((await db.query("SELECT event_id FROM public.audit_outbox WHERE payload->>'action'='job.close' AND payload->>'recordId'=$1", [String(work.id)])).length, 1);
});

test('failed audit insertion rolls back closure and status, allowing a subsequent close', async () => {
  const { work } = await closeable();
  const outbox = app.get(AuditOutboxService), insert = outbox.insert;
  outbox.insert = async (manager, event) => {
    await insert.call(outbox, manager, event);
    if (event.action === 'job.close') throw new Error('private outbox failure');
  };
  try {
    assert.deepEqual(await failure(await close(work), 500, 'INTERNAL_ERROR'), { code: 'INTERNAL_ERROR' });
    await noClosure(work);
  } finally { outbox.insert = insert; }
  await success(await close(work));
});

test('reversal request winning the job lock blocks closure until its pending request commits', async () => {
  const { work, original } = await closeable();
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const outbox = app.get(AuditOutboxService), insert = outbox.insert;
  let requesting, closing;
  outbox.insert = async (manager, event) => {
    if (event.action === 'reversal.request') {
      const [{ pid }] = await manager.query('SELECT pg_backend_pid() AS pid');
      entered.resolve(pid); await resume.promise;
    }
    return insert.call(outbox, manager, event);
  };
  try {
    requesting = reversalRequest(original);
    const pid = await reached(entered.promise);
    closing = close(work);
    await waitBlocked(pid);
    resume.resolve();
    await success(await requesting, 201);
    await conditionsResponse(await closing, ['PENDING_INVENTORY_REVERSALS']);
    await noClosure(work);
  } finally {
    resume.resolve(); await Promise.allSettled([requesting, closing]); outbox.insert = insert;
  }
});
async function conditionsResponse(response, expected) {
  assert.deepEqual(await failure(response, 409, 'JOB_CLOSE_CONDITIONS'), { code: 'JOB_CLOSE_CONDITIONS', conditions: expected });
}

test('closure winning the job lock serializes a later reversal request without forbidding it', async () => {
  const { work, original } = await closeable();
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  let requesting, closing;
  observeManager = async (method, manager) => {
    if (method === 'facts') {
      const [{ pid }] = await manager.query('SELECT pg_backend_pid() AS pid');
      entered.resolve(pid); await resume.promise;
    }
  };
  try {
    closing = close(work);
    const pid = await reached(entered.promise);
    requesting = reversalRequest(original);
    await waitBlocked(pid);
    resume.resolve();
    await success(await closing);
    await success(await requesting, 201);
    assert.equal((await db.manager.findOneByOrFail(Job, { id: work.id })).status, 'finalizada');
  } finally {
    resume.resolve(); await Promise.allSettled([requesting, closing]); observeManager = undefined;
  }
});

test('reversal rejection holds the job lock until its decision commits before closure', async () => {
  const { work, original } = await closeable();
  const requested = await success(await reversalRequest(original), 201);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const outbox = app.get(AuditOutboxService), insert = outbox.insert;
  let deciding, closing;
  outbox.insert = async (manager, event) => {
    if (event.action === 'reversal.reject') {
      const [{ pid }] = await manager.query('SELECT pg_backend_pid() AS pid');
      entered.resolve(pid); await resume.promise;
    }
    return insert.call(outbox, manager, event);
  };
  try {
    deciding = reversalDecision(requested.id, 'reject');
    const pid = await reached(entered.promise);
    closing = close(work); await waitBlocked(pid); resume.resolve();
    await success(await deciding); await success(await closing);
  } finally {
    resume.resolve(); await Promise.allSettled([deciding, closing]); outbox.insert = insert;
  }
});

test('close rejects invalid provider facts without a partial closure or private error', async () => {
  const { work } = await closeable();
  for (const facts of [{ ...goodFacts, pendingCount: -1 }, { ...goodFacts, approvedSignedCount: '1' }, { ...goodFacts, private: true }]) {
    sheetFacts.set(work.id, available(facts));
    assert.deepEqual(await failure(await close(work), 500, 'INTERNAL_ERROR'), { code: 'INTERNAL_ERROR' });
    await noClosure(work);
  }
});

test('close role matrix, malformed/missing ids and historical finalized jobs', async () => {
  const work = await job(), historical = await job('finalizada');
  for (const role of roles) {
    for (const id of [work.id, 'bad', '0', '2147483647', '2147483648']) {
      const response = await request('POST', `/jobs/${id}/close`, {}, { role });
      if (role !== 'management') await failure(response, 403, 'FORBIDDEN');
      else if (id === work.id) await conditionsResponse(response, ['SHEET_FACTS_UNAVAILABLE', 'LABOR_UNAVAILABLE', 'NON_POSITIVE_MATERIAL_COST']);
      else await failure(response, 404, 'NOT_FOUND');
    }
  }
  for (const cookie of [null, '__Host-omega_session=invalid']) {
    await failure(await request('POST', '/jobs/bad/close', {}, { cookie }), 401, 'SESSION_REQUIRED');
  }
  await failure(await close(historical), 409, 'JOB_ALREADY_CLOSED');
  assert.equal((await costs(historical)).closure, null);
});

test('close enforces strict empty JSON, transport guards and no-store', async () => {
  const path = `/jobs/${(await job()).id}/close`;
  for (const headers of [{ origin: '' }, { origin: 'https://other.example.test' }, { 'x-omega-request': '' }, { 'x-omega-request': '2' }]) {
    await failure(await request('POST', path, {}, { headers }), 403, 'REQUEST_ORIGIN_REJECTED');
  }
  await failure(await request('POST', path, {}, { headers: { 'content-type': 'text/plain' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
  await failure(await request('POST', path + '?extra=private', {}), 400, 'VALIDATION_FAILED');
  for (const body of [null, [], '', 1, { status: 'finalizada' }, { snapshot: {} }]) {
    await failure(await request('POST', path, body), 400, 'VALIDATION_FAILED');
  }
  // Express parses an empty JSON request as {}, so a body-less close is evaluated like {}.
  await failure(await request('POST', path, undefined), 409, 'JOB_CLOSE_CONDITIONS');
  await failure(await request('POST', path, '{"bad":', { raw: true }), 400, 'BAD_REQUEST');
  await failure(await request('POST', path, { extra: 'x'.repeat(102400) }), 413, 'PAYLOAD_TOO_LARGE');
});

test('session expiry during a job lock wait rejects closure and does not extend activity', async t => {
  const { work } = await closeable();
  const sessionId = decodeJwt(cookies.management.split('=')[1]).jti;
  const session = await db.manager.findOneByOrFail(AuthSession, { id: sessionId });
  const runner = db.createQueryRunner();
  await runner.connect();
  const query = EntityManager.prototype.query;
  let elapsed = false, closing;
  const time = t.mock.method(EntityManager.prototype, 'query', async function (sql, ...args) {
    const result = await query.call(this, sql, ...args);
    return elapsed && sql === 'SELECT clock_timestamp() AS now' ? [{ now: new Date(Date.now() + 31 * 60000) }] : result;
  });
  try {
    await runner.startTransaction();
    await runner.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [work.id]);
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    closing = close(work); await waitBlocked(pid);
    elapsed = true; await runner.commitTransaction();
    await failure(await closing, 401, 'SESSION_REQUIRED');
    await noClosure(work);
    assert.deepEqual((await db.manager.findOneByOrFail(AuthSession, { id: sessionId })).lastActivityAt, session.lastActivityAt);
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    if (closing) await closing;
    time.mock.restore();
  }
  await success(await close(work));
  assert.deepEqual((await db.manager.findOneByOrFail(AuthSession, { id: sessionId })).lastActivityAt, session.lastActivityAt);
});

for (const method of ['PATCH', 'PUT']) {
  const mutate = work => method === 'PATCH'
    ? request('PATCH', `/jobs/${work.id}`, { version: 1, name: 'D3 edición concurrente' })
    : request('PUT', `/jobs/${work.id}/assignments`, { version: 1, supervisorId: accounts.supervisor.id, technicianIds: [accounts.technician.id] });
  test(`D12 closure winning lock rejects D3 ${method}, preserving D3 version/timestamp and exposing closedAt`, async () => {
    const { work } = await closeable();
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    let closing, updating;
    observeManager = async (operation, manager) => {
      if (operation === 'facts') {
        const [{ pid }] = await manager.query('SELECT pg_backend_pid() AS pid'); entered.resolve(pid); await resume.promise;
      }
    };
    try {
      closing = close(work); const pid = await reached(entered.promise);
      updating = mutate(work); await waitBlocked(pid); resume.resolve();
      const result = await success(await closing);
      await failure(await updating, 409, 'JOB_CLOSED');
      const saved = await db.manager.findOneByOrFail(Job, { id: work.id });
      assert.equal(saved.version, work.version); assert.deepEqual(saved.updatedAt, work.updatedAt);
      for (const role of ['management', 'finance', 'reader']) {
        const detail = await success(await request('GET', `/jobs/${work.id}`, undefined, { role }));
        assert.equal(detail.closedAt, result.closedAt); assert.equal(detail.version, work.version);
      }
    } finally { resume.resolve(); await Promise.allSettled([closing, updating]); observeManager = undefined; }
  });
  test(`D3 ${method} winning lock commits its version before D12 closes without bumping it`, async () => {
    const { work } = await closeable();
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    const outbox = app.get(AuditOutboxService), insert = outbox.insert;
    let updating, closing;
    outbox.insert = async (manager, event) => {
      if (event.action === (method === 'PATCH' ? 'job.update' : 'job.assign')) {
        const [{ pid }] = await manager.query('SELECT pg_backend_pid() AS pid'); entered.resolve(pid); await resume.promise;
      }
      return insert.call(outbox, manager, event);
    };
    try {
      updating = mutate(work); const pid = await reached(entered.promise);
      closing = close(work); await waitBlocked(pid); resume.resolve();
      const changed = await success(await updating); assert.equal(changed.version, 2);
      const result = await success(await closing);
      const saved = await db.manager.findOneByOrFail(Job, { id: work.id });
      assert.equal(saved.version, changed.version); assert.equal(saved.updatedAt.toISOString(), changed.updatedAt);
      const detail = await success(await request('GET', `/jobs/${work.id}`));
      assert.equal(detail.closedAt, result.closedAt);
      if (method === 'PUT') for (const role of ['supervisor', 'technician']) {
        assert.equal((await success(await request('GET', `/jobs/${work.id}`, undefined, { role }))).closedAt, result.closedAt);
      }
      await failure(await mutate(work), 409, 'JOB_CLOSED');
    } finally { resume.resolve(); await Promise.allSettled([closing, updating]); outbox.insert = insert; }
  });
}

test('D14 export enforces management permissions, validates query params, and matches live D12 values even after closure', async () => {
  const work = await job();
  const stockItem = await item('UN');
  const activeRate = await rate({ hourlyRate: '18000.00' });
  await movement(work, 'egreso_obra', [{ itemId: stockItem.id, unit: 'UN', quantity: '2.000', unitCost: '15000.00000' }]);
  labor.set(work.id, available([{
    sheetKey: 'S-EXP-1',
    versionKey: 'V-EXP-1',
    approvedAt: new Date(Date.parse(activeRate.effectiveFrom) + 1000).toISOString(),
    hours: '3.000',
  }]));
  budgets.set(work.id, available({ budgetKey: '88', versionKey: '101', amount: '70000.00' }));
  collections.set(work.id, available({ amount: '0.00' }));

  for (const role of roles) {
    for (const path of [`/jobs/${work.id}/costs/export?format=xlsx`, `/jobs/bad/costs/export?format=csv`]) {
      const response = await request('GET', path, undefined, { role });
      if (role !== 'management') await failure(response, 403, 'FORBIDDEN');
    }
  }
  for (const cookie of [null, '__Host-omega_session=invalid']) {
    await failure(await request('GET', `/jobs/${work.id}/costs/export?format=xlsx`, undefined, { cookie }), 401, 'SESSION_REQUIRED');
  }
  await failure(await request('GET', '/jobs/bad/costs/export?format=xlsx'), 404, 'NOT_FOUND');
  await failure(await request('GET', `/jobs/${work.id}/costs/export`), 400, 'VALIDATION_FAILED');
  await failure(await request('GET', `/jobs/${work.id}/costs/export?format=csv`), 400, 'VALIDATION_FAILED');
  await failure(await request('GET', `/jobs/${work.id}/costs/export?format=xlsx&extra=1`), 400, 'VALIDATION_FAILED');
  await failure(await request('GET', `/jobs/${work.id}/costs/export?format=PDF`), 400, 'VALIDATION_FAILED');

  // Materials = 30000, Labor = 54000, RealCost = 84000, Budget = 70000 -> Negative Margin = -14000, Collected = 0.
  const currentJson = await costs(work);
  assert.equal(currentJson.estimatedMargin.amount, '-14000.00000');
  const xlsxRes = await request('GET', `/jobs/${work.id}/costs/export?format=xlsx`);
  assert.equal(xlsxRes.status, 200);
  assert.equal(xlsxRes.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(xlsxRes.headers.get('x-content-type-options'), 'nosniff');
  assert.match(xlsxRes.headers.get('content-disposition') ?? '', new RegExp(`^attachment; filename="costos-${work.jobCode}\\.xlsx"$`));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await xlsxRes.arrayBuffer()));
  const row = wb.getWorksheet('Costos de obra').getRow(2).values.slice(1);
  assert.equal(row[0], work.jobCode);
  assert.equal(row[2], 30000);
  assert.equal(row[3], 3);
  assert.equal(row[4], 54000);
  assert.equal(row[5], 84000);
  assert.equal(row[6], 'Completo');
  assert.equal(row[7], 70000);
  assert.equal(row[8], -14000);
  assert.equal(row[9], 0);

  const pdfRes = await request('GET', `/jobs/${work.id}/costs/export?format=pdf`);
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
  assert.equal(pdfRes.headers.get('x-content-type-options'), 'nosniff');
  assert.match(pdfRes.headers.get('content-disposition') ?? '', new RegExp(`^attachment; filename="costos-${work.jobCode}\\.pdf"$`));
  const pdfBuffer = Buffer.from(await pdfRes.arrayBuffer());
  assert.equal(pdfBuffer.subarray(0, 5).toString('ascii'), '%PDF-');

  // Verify export stays identical to live D12 current costs even after closure.
  sheetFacts.set(work.id, available({ approvedSignedCount: 1, pendingCount: 0, observedCount: 0 }));
  await success(await request('POST', `/jobs/${work.id}/close`, {}));
  const afterCloseJson = await costs(work);
  const afterCloseXlsx = await request('GET', `/jobs/${work.id}/costs/export?format=xlsx`);
  assert.equal(afterCloseXlsx.status, 200);
  const wbClosed = new ExcelJS.Workbook();
  await wbClosed.xlsx.load(Buffer.from(await afterCloseXlsx.arrayBuffer()));
  assert.equal(wbClosed.getWorksheet('Costos de obra').getRow(2).getCell(6).value, Number(afterCloseJson.realCost.amount));
});

