import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { after, afterEach, before, test } from 'node:test';
import { hash } from 'argon2';
import { EntityManager } from 'typeorm';
import { createApp } from '../../dist/app.js';
import { auditEventSchema } from '../../dist/audit/audit-event.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';

const origin = 'https://omega.example.test';
const password = randomBytes(24).toString('base64url');
const accountIds = [], partyIds = [], cookies = {};
const bank = { bank: 'Banco Auditoría Demo', accountType: 'corriente', accountNumber: 'AUDIT-0000-0001' };
const secrets = ['Banco Auditoría Demo', 'AUDIT-0000-0001', 'Otro Banco Demo', '9876-5432', 'corriente', 'vista'];
let db, app, base, financeId, managementId;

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
  supplierCode: 'A' + randomUUID().replaceAll('-', '').slice(0, 15).toUpperCase(), rut: rut(),
  legalName: 'Proveedor Audit Demo', businessLine: 'Insumos ficticios',
  contact: { name: 'Contacto Demo', email: 'old@demo.example', phone: '+56 9 0000 0001' },
  paymentDays: 30, bankAccount: bank,
});
async function request(method, id = '', body, role = 'finance') {
  return fetch(base + (id === '' ? '' : '/' + id), {
    method, headers: { origin, 'x-omega-request': '1', 'content-type': 'application/json', cookie: cookies[role] },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}
async function create(input = fixture()) {
  const response = await request('POST', '', input);
  assert.equal(response.status, 201);
  const view = await response.json();
  partyIds.push(view.partyId);
  return view;
}
async function patch(id, body, role = 'finance') {
  const response = await request('PATCH', id, body, role);
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
async function rows(id) {
  return db.query(`SELECT * FROM public.audit_outbox WHERE payload ->> 'module' = 'suppliers' AND payload ->> 'recordId' = $1
    AND payload #>> '{actor,userId}' = ANY($2::text[])
    ORDER BY (payload #>> '{details,versionAfter}')::int NULLS FIRST`, [String(id), accountIds.map(String)]);
}
async function clearQueue() {
  await db.query(`DELETE FROM public.audit_outbox WHERE payload #>> '{actor,userId}' = ANY($1::text[])`, [accountIds.map(String)]);
}

before(async () => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url, 'Use a disposable local TEST_DATABASE_URL.');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Only local databases are permitted.');
  process.env.DATABASE_URL = url;
  delete process.env.MONGODB_URI;
  process.env.FRONTEND_ORIGIN = origin;
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  process.env.SUPPLIER_BANK_DATA_KEY = randomBytes(32).toString('base64url');
  db = await createPostgresDataSource(url).initialize();
  await db.runMigrations();
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl() + '/api/suppliers';
  const passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  for (const role of ['finance', 'management']) {
    const account = await db.getRepository(Account).save({ username: randomUUID(), displayName: 'QA', passwordHash, role });
    accountIds.push(account.id);
    if (role === 'finance') financeId = account.id;
    else managementId = account.id;
    const { token } = await app.get(AuthService).login(account.username, password, null);
    cookies[role] = '__Host-omega_session=' + token;
  }
});

afterEach(async () => { if (db?.isInitialized) await clearQueue(); });
after(async () => {
  await app?.close();
  if (!db?.isInitialized) return;
  try {
    await clearQueue();
    await db.query('DELETE FROM public.suppliers WHERE party_id = ANY($1::int[])', [partyIds]);
    await db.query('DELETE FROM public.parties WHERE id = ANY($1::int[])', [partyIds]);
    for (const [table, column] of [['auth_events', 'account_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
      await db.query(`DELETE FROM public.${table} WHERE ${column} = ANY($1::int[])`, [accountIds]);
    }
  } finally { await db.destroy(); }
});

test('each effective edit inserts one minimal event; bank changes are flagged but never recorded', async () => {
  const view = await create();
  let events = await rows(view.id);
  assert.equal(events.length, 1);
  assert.equal(events[0].payload.action, 'supplier.create');
  assert.deepEqual(events[0].payload.details, { partyId: view.partyId, version: 1 });
  assert.deepEqual(events[0].payload.actor, { kind: 'user', userId: financeId });
  assert.equal(events[0].event_id, events[0].payload.eventId);

  const steps = [
    [{ version: 1, contact: { email: ' new@demo.example ' } }, 'finance', 'supplier.contact.update',
      [{ field: 'contact.email', before: 'old@demo.example', after: 'new@demo.example' }]],
    [{ version: 2, contact: { name: 'Contacto Gerencia Demo' } }, 'management', 'supplier.contact.update',
      [{ field: 'contact.name', before: 'Contacto Demo', after: 'Contacto Gerencia Demo' }]],
    [{ version: 3, legalName: 'Proveedor Audit Nuevo', paymentDays: 45, paymentTerms: '45 días', contact: { phone: null } },
      'finance', 'supplier.update', [
        { field: 'legalName', before: 'Proveedor Audit Demo', after: 'Proveedor Audit Nuevo' },
        { field: 'contact.phone', before: '+56900000001', after: null },
        { field: 'paymentTerms', before: null, after: '45 días' },
        { field: 'paymentDays', before: 30, after: 45 },
      ], false],
    [{ version: 4, bankAccount: { bank: 'Otro Banco Demo', accountType: 'vista', accountNumber: '9876-5432' } },
      'finance', 'supplier.update', [], true],
    [{ version: 5, contact: { name: 'Contacto Final' }, bankAccount: bank }, 'finance', 'supplier.update',
      [{ field: 'contact.name', before: 'Contacto Gerencia Demo', after: 'Contacto Final' }], true],
    [{ version: 6, bankAccount: null }, 'finance', 'supplier.update', [], true],
    [{ version: 7, isActive: false }, 'finance', 'supplier.update', [{ field: 'isActive', before: true, after: false }], false],
  ];
  for (const [body, role, action, changes, bankAccountChanged] of steps) {
    const before = (await rows(view.id)).length;
    const next = await patch(view.id, body, role);
    events = await rows(view.id);
    assert.equal(events.length, before + 1, action);
    const { payload } = events.at(-1);
    assert.equal(payload.action, action);
    assert.deepEqual(payload.actor, { kind: 'user', userId: role === 'finance' ? financeId : managementId });
    assert.deepEqual(payload.details, { partyId: view.partyId, versionBefore: body.version, versionAfter: next.version, changes,
      ...(action === 'supplier.update' && { bankAccountChanged }) });
  }

  for (const body of [{ version: 8, isActive: false, bankAccount: null }, { version: 8, contact: { email: 'new@demo.example' } }]) {
    assert.equal((await patch(view.id, body)).version, 8);
  }
  events = await rows(view.id);
  assert.equal(events.length, steps.length + 1, 'Normalized no-ops add no events');
  for (const { payload } of events) {
    assert.deepEqual(Object.keys(payload).sort(), ['action', 'actor', 'details', 'entity', 'eventId', 'module', 'occurredAt', 'outcome', 'recordId']);
    assert.equal(payload.module, 'suppliers');
    assert.equal(payload.entity, 'supplier');
    assert.equal(payload.recordId, view.id);
    assert.equal(payload.outcome, 'success');
    assert.equal(auditEventSchema.safeParse({ ...payload, occurredAt: new Date(payload.occurredAt) }).success, true, payload.action);
    const serialized = JSON.stringify(payload);
    for (const secret of secrets) assert.equal(serialized.includes(secret), false, `${payload.action} leaks ${secret}`);
  }
});

test('an actual PostgreSQL outbox insert failure rolls back create and patch and yields 500', async t => {
  const view = await create();
  const query = EntityManager.prototype.query;
  t.mock.method(EntityManager.prototype, 'query', function (sql, ...args) {
    if (sql.startsWith('INSERT INTO public.audit_outbox')) {
      return query.call(this, "INSERT INTO public.audit_outbox (event_id, payload) VALUES ($1, '{}'::jsonb)", args[0].slice(0, 1));
    }
    return query.call(this, sql, ...args);
  });
  const input = fixture();
  for (const [method, id, body] of [['POST', '', input],
    ['PATCH', view.id, { version: 1, legalName: 'Must Roll Back', bankAccount: null, contact: { name: 'Rollback' } }]]) {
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
