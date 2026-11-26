import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { after, afterEach, before, test } from 'node:test';
import { hash } from 'argon2';
import { Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { createApp } from '../../dist/app.js';
import { AuditError } from '../../dist/audit/audit.error.js';
import { auditEventSchema } from '../../dist/audit/audit-event.js';
import { AuditOutboxWorker } from '../../dist/audit/audit-outbox.worker.js';
import { AuditService } from '../../dist/audit/audit.service.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';

const origin = 'https://omega.example.test';
const password = randomBytes(24).toString('base64url');
const accountIds = [], partyIds = [], cookies = {};
let db, app, base, existing, financeId;

function rut() {
  const number = String(randomInt(10000000, 100000000));
  let sum = 0, weight = 2;
  for (const digit of [...number].reverse()) {
    sum += Number(digit) * weight;
    weight = weight === 7 ? 2 : weight + 1;
  }
  const dv = 11 - sum % 11;
  return `${number}-${dv === 11 ? '0' : dv === 10 ? 'K' : dv}`;
}
const fixture = () => ({
  rut: rut(), legalName: 'Empresa Audit Demo', businessLine: 'Servicios ficticios',
  address: { line: 'Camino Demo 123', commune: 'Chillán', region: 'Ñuble' },
  contact: { name: 'Contacto Demo', email: 'old@demo.example', phone: '+56 9 0000 0001' },
});
async function request(method, id = '', body, role = 'finance') {
  return fetch(base + (id === '' ? '' : '/' + id), {
    method, headers: { origin, 'x-omega-request': '1', 'content-type': 'application/json', cookie: cookies[role] },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}
async function create() {
  const response = await request('POST', '', fixture());
  assert.equal(response.status, 201);
  const view = await response.json();
  partyIds.push(view.partyId);
  return view;
}
async function rows(id) {
  return db.query(`SELECT * FROM public.audit_outbox WHERE payload ->> 'recordId' = $1
    AND payload #>> '{actor,userId}' = ANY($2::text[])
    ORDER BY (payload #>> '{details,versionAfter}')::int NULLS FIRST`, [String(id), accountIds.map(String)]);
}
async function clearQueue() {
  await db.query(`DELETE FROM public.audit_outbox WHERE payload #>> '{actor,userId}' = ANY($1::text[])`,
    [accountIds.map(String)]);
}
function worker(t, append, options = {}) {
  const instance = new AuditOutboxWorker({ get: async () => db }, { append }, { enabled: true, ...options });
  t.after(() => instance.onModuleDestroy());
  return instance;
}
function event(overrides = {}) {
  return {
    eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: financeId },
    module: 'clients', entity: 'client', recordId: 123, outcome: 'success', action: 'client.create',
    details: { partyId: 456, version: 1 }, ...overrides,
  };
}
async function enqueue(value) {
  // Make worker fixtures due explicitly: PostgreSQL's default has finer precision than the JS clock.
  await db.query('INSERT INTO public.audit_outbox (event_id, payload, next_attempt_at) VALUES ($1, $2, $3)',
    [value.eventId, JSON.stringify(value), new Date(0)]);
}

before(async () => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url, 'Use a disposable local TEST_DATABASE_URL.');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Only local databases are permitted.');
  process.env.DATABASE_URL = url;
  // No Mongo connection is used in this PostgreSQL-only suite. Workers receive a stub explicitly.
  delete process.env.MONGODB_URI;
  process.env.FRONTEND_ORIGIN = origin;
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  db = await createPostgresDataSource(url).initialize();
  await db.runMigrations();
  // Preserve unrelated persisted events: workers must skip these locks throughout the suite.
  existing = db.createQueryRunner();
  await existing.startTransaction();
  await existing.query('SELECT event_id FROM public.audit_outbox FOR UPDATE');
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl() + '/api/clients';
  const passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  for (const role of ['finance', 'management']) {
    const account = await db.getRepository(Account).save({ username: randomUUID(), displayName: 'QA', passwordHash, role });
    accountIds.push(account.id);
    if (role === 'finance') financeId = account.id;
    const { token } = await app.get(AuthService).login(account.username, password, null);
    cookies[role] = '__Host-omega_session=' + token;
  }
});

afterEach(async () => { if (db?.isInitialized) await clearQueue(); });
after(async () => {
  await app?.close();
  if (!db?.isInitialized) return;
  try {
    if (existing?.isTransactionActive) await existing.rollbackTransaction();
    await existing?.release();
    await clearQueue();
    await db.query('DELETE FROM public.clients WHERE party_id = ANY($1::int[])', [partyIds]);
    await db.query('DELETE FROM public.parties WHERE id = ANY($1::int[])', [partyIds]);
    for (const [table, column] of [['auth_events', 'account_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
      await db.query(`DELETE FROM public.${table} WHERE ${column} = ANY($1::int[])`, [accountIds]);
    }
  } finally { await db.destroy(); }
});

test('each effective action inserts one minimal event with normalized before/after leaves', async () => {
  const view = await create();
  const [created] = await rows(view.id);
  assert.equal(created.payload.action, 'client.create');
  assert.deepEqual(created.payload.details, { partyId: view.partyId, version: 1 });
  assert.deepEqual(created.payload.actor, { kind: 'user', userId: financeId });
  assert.equal(created.payload.module, 'clients');
  assert.equal(created.payload.entity, 'client');
  assert.equal(created.payload.outcome, 'success');
  assert.equal(created.event_id, created.payload.eventId);
  assert.equal(auditEventSchema.safeParse({ ...created.payload, occurredAt: new Date(created.payload.occurredAt) }).success, true);

  let response = await request('PATCH', view.id, { version: 1, contact: { email: ' new@demo.example ' } });
  assert.equal(response.status, 200);
  let value = await response.json();
  assert.equal(value.version, 2);
  let events = await rows(view.id);
  assert.equal(events.length, 2);
  assert.equal(events[1].payload.action, 'client.contact.update');
  assert.deepEqual(events[1].payload.details, { partyId: view.partyId, versionBefore: 1, versionAfter: 2,
    changes: [{ field: 'contact.email', before: 'old@demo.example', after: 'new@demo.example' }] });

  response = await request('PATCH', view.id, { version: 2, contact: { phone: '+56 9 0000 0001', email: ' new@demo.example ' } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), value);
  assert.equal((await rows(view.id)).length, 2);

  response = await request('PATCH', view.id, { version: 2, contact: { name: 'Contacto Management Demo' } }, 'management');
  assert.equal(response.status, 200);
  events = await rows(view.id);
  assert.equal(events[2].payload.action, 'client.contact.update');
  assert.deepEqual(events[2].payload.actor, { kind: 'user', userId: accountIds[1] });
  assert.deepEqual(events[2].payload.details, { partyId: view.partyId, versionBefore: 2, versionAfter: 3,
    changes: [{ field: 'contact.name', before: 'Contacto Demo', after: 'Contacto Management Demo' }] });

  response = await request('PATCH', view.id, { version: 3, legalName: 'Empresa Nueva Demo',
    address: { postalCode: '3780000' }, contact: { email: null }, representative: { name: 'Representante Demo', rut: '77777777-7' },
    paymentTerms: '30 días' });
  assert.equal(response.status, 200);
  events = await rows(view.id);
  assert.equal(events[3].payload.action, 'client.update');
  assert.deepEqual(events[3].payload.details, { partyId: view.partyId, versionBefore: 3, versionAfter: 4, changes: [
    { field: 'legalName', before: 'Empresa Audit Demo', after: 'Empresa Nueva Demo' },
    { field: 'address.postalCode', before: null, after: '3780000' },
    { field: 'contact.email', before: 'new@demo.example', after: null },
    { field: 'representative.name', before: null, after: 'Representante Demo' },
    { field: 'representative.rut', before: null, after: '77777777-7' },
    { field: 'paymentTerms', before: null, after: '30 días' },
  ] });

  response = await request('PATCH', view.id, { version: 4, representative: null });
  assert.equal(response.status, 200);
  events = await rows(view.id);
  assert.deepEqual(events[4].payload.details.changes, [
    { field: 'representative.name', before: 'Representante Demo', after: null },
    { field: 'representative.rut', before: '77777777-7', after: null },
  ]);
  response = await request('DELETE', view.id, { version: 5 });
  assert.equal(response.status, 204);
  events = await rows(view.id);
  assert.equal(events.length, 6);
  const [stored] = await db.query(`SELECT deleted_at, deleted_at = updated_at AS deletion_matches_update
    FROM public.clients WHERE id=$1`, [view.id]);
  assert.equal(stored.deletion_matches_update, true);
  assert.equal(events[5].payload.action, 'client.delete');
  assert.deepEqual(events[5].payload.details, { partyId: view.partyId, versionBefore: 5, versionAfter: 6,
    deletedAt: stored.deleted_at.toISOString() });
  for (const version of [5, 6]) {
    const retry = await request('DELETE', view.id, { version });
    assert.equal(retry.status, 404);
    assert.deepEqual(await retry.json(), { code: 'NOT_FOUND' });
  }
  assert.deepEqual(await rows(view.id), events, 'Delete retries must not change or add audit events');
  for (const { payload } of events) {
    assert.deepEqual(Object.keys(payload).sort(), ['action', 'actor', 'details', 'entity', 'eventId', 'module', 'occurredAt', 'outcome', 'recordId']);
  }
});

test('an actual PostgreSQL outbox insert failure rolls back create, patch, and delete and yields 500', async t => {
  const view = await create();
  const query = EntityManager.prototype.query;
  t.mock.method(EntityManager.prototype, 'query', function (sql, ...args) {
    if (sql.startsWith('INSERT INTO public.audit_outbox')) {
      // Exercise a real SQL error inside the business transaction, not a mocked HTTP error.
      return query.call(this, "INSERT INTO public.audit_outbox (event_id, payload) VALUES ($1, '{}'::jsonb)", args[0].slice(0, 1));
    }
    return query.call(this, sql, ...args);
  });
  const input = fixture();
  for (const [method, id, body] of [
    ['POST', '', input], ['PATCH', view.id, { version: 1, legalName: 'Must Roll Back', contact: { name: 'Rollback' } }],
    ['DELETE', view.id, { version: 1 }],
  ]) {
    const response = await request(method, id, body);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { code: 'INTERNAL_ERROR' });
  }
  const response = await request('GET', view.id);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), view);
  assert.deepEqual(await db.query('SELECT id FROM public.parties WHERE rut_key=$1', [input.rut]), []);
  assert.equal((await rows(view.id)).length, 1);
});

test('Mongo unavailable leaves HTTP successful and retries unchanged payloads with capped backoff', async t => {
  const append = t.mock.method(app.get(AuditService), 'append', async () => { throw new AuditError('AUDIT_STORAGE_UNAVAILABLE'); });
  const diagnostics = t.mock.method(Logger.prototype, 'warn', () => {});
  const view = await create();
  assert.equal(append.mock.callCount(), 0, 'The HTTP transaction never calls Mongo');
  const [original] = await rows(view.id);
  let now = new Date(Date.now() + 1000);
  const delivery = worker(t, app.get(AuditService).append, { now: () => now });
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
  await enqueue(first);
  await enqueue(second);
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  t.after(() => release());
  const delivered = [];
  const one = worker(t, async value => { delivered.push(value.eventId); entered(); await gate; });
  const two = worker(t, async value => { delivered.push(value.eventId); });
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
  await enqueue(value);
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
  const first = worker(t, append);
  await first.drain();
  await first.onModuleDestroy();
  const [retained] = await rows(value.recordId);
  assert.deepEqual(retained.payload, JSON.parse(JSON.stringify(value)));
  assert.equal(retained.attempts, 0);
  assert.equal(retained.last_error_code, null);
  acknowledgement.mock.restore();
  await worker(t, append).drain();
  assert.deepEqual(calls, [value, value]);
  assert.equal(stored.size, 1);
  assert.deepEqual(await rows(value.recordId), []);
  assert.deepEqual(diagnostics.mock.calls[0].arguments, [{ code: 'INTERNAL_ERROR' }]);
});

test('invalid events and permanent audit errors remain queued with safe diagnostics', async t => {
  const diagnostics = t.mock.method(Logger.prototype, 'warn', () => {});
  const invalid = event({ details: { partyId: 456, version: 1, token: 'synthetic-private' } });
  await enqueue(invalid);
  const append = t.mock.fn();
  await worker(t, append).drain();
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
    await enqueue(value);
    const fail = code === 'INTERNAL_ERROR' ? new Error('synthetic-private') : new AuditError(code);
    await worker(t, async () => { throw fail; }).drain();
    [retained] = await rows(value.recordId);
    assert.deepEqual(retained.payload, JSON.parse(JSON.stringify(value)));
    assert.equal(retained.attempts, 1);
    assert.equal(retained.last_error_code, code);
    assert.deepEqual(diagnostics.mock.calls.at(-1).arguments, [{ eventId: value.eventId, attempts: 1, code }]);
    await clearQueue();
  }
});
