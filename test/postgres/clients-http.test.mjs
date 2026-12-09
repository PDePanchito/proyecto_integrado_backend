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
import { Client } from '../../dist/clients/client.entity.js';
import { requireActiveClient } from '../../dist/clients/client-relations.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { Party } from '../../dist/parties/party.entity.js';

const roles = ['finance', 'management', 'warehouse', 'supervisor', 'technician', 'reader'];
const origin = 'https://omega.example.test';
const password = randomBytes(24).toString('base64url');
const namespace = `clients-http-${randomUUID()}`;
const accounts = {}, cookies = {}, accountIds = [], partyIds = [];
let app, db, base, passwordHash;

function rut(number = randomInt(10000000, 100000000)) {
  let sum = 0, weight = 2;
  for (const digit of [...String(number)].reverse()) {
    sum += Number(digit) * weight;
    weight = weight === 7 ? 2 : weight + 1;
  }
  const dv = 11 - sum % 11;
  return `${number}-${dv === 11 ? '0' : dv === 10 ? 'K' : dv}`;
}
const fixture = (overrides = {}) => ({
  rut: rut(), legalName: `${namespace} Empresa Demo`, businessLine: 'Servicios ficticios',
  address: { line: ' Camino Demo 123 ', commune: 'Chillán', region: 'Ñuble' },
  contact: { name: ' Contacto Demo ', email: 'contacto@demo.example', phone: '+56 9 0000 0001' },
  ...overrides,
});
async function actor(role) {
  const account = await db.getRepository(Account).save({ username: randomUUID(), displayName: 'QA', passwordHash, role });
  accountIds.push(account.id);
  return account;
}
async function login(account) {
  const { token } = await app.get(AuthService).login(account.username, password, null);
  return '__Host-omega_session=' + token;
}
async function request(method, path = '', body, options = {}) {
  const cookie = Object.hasOwn(options, 'cookie') ? options.cookie : cookies.finance;
  const response = await fetch(base + path, {
    method, headers: { origin, 'x-omega-request': '1', 'content-type': 'application/json',
      ...(cookie && { cookie }), ...options.headers },
    ...(body !== undefined && { body: options.raw ? body : JSON.stringify(body) }),
  });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response;
}
async function error(response, status, code, detail) {
  assert.equal(response.status, status);
  const value = await response.json();
  assert.equal(value.code, code);
  assert.equal(Object.hasOwn(value, 'message'), false);
  assert.deepEqual(Object.keys(value).sort(), detail ? ['code', 'details'] : ['code']);
  if (detail) assert.ok(value.details.some(item => item.field === detail.field && item.code === detail.code), JSON.stringify(value));
  return value;
}
async function create(input = fixture(), options) {
  const response = await request('POST', '', input, options);
  assert.equal(response.status, 201);
  const value = await response.json();
  partyIds.push(value.partyId);
  assert.equal(response.headers.get('location'), `/api/clients/${value.id}`);
  return value;
}
const detail = async id => (await request('GET', '/' + id)).json();
const sessionId = cookie => decodeJwt(cookie.split('=')[1]).jti;
const duplicate = response => error(response, 400, 'VALIDATION_FAILED', { field: 'rut', code: 'DUPLICATE' });

before(async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Use a disposable local TEST_DATABASE_URL.');
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  // Keep outbox assertions deterministic in this PostgreSQL-only suite.
  delete process.env.MONGODB_URI;
  process.env.FRONTEND_ORIGIN = origin;
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  db = await createPostgresDataSource(process.env.TEST_DATABASE_URL).initialize();
  await db.runMigrations();
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl() + '/api/clients';
  passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  for (const role of roles) {
    accounts[role] = await actor(role);
    cookies[role] = await login(accounts[role]);
  }
});

after(async () => {
  await app?.close();
  if (!db?.isInitialized) return;
  try {
    const ownParties = await db.query('SELECT id FROM public.parties WHERE legal_name LIKE $1', [namespace + '%']);
    const ids = [...partyIds, ...ownParties.map(row => row.id)];
    await db.query('DELETE FROM public.clients WHERE party_id = ANY($1::int[])', [ids]);
    await db.query('DELETE FROM public.parties WHERE id = ANY($1::int[])', [ids]);
    // Queued events would otherwise be delivered by the next suite whose worker reaches a MongoDB.
    await db.query(`DELETE FROM public.audit_outbox WHERE payload #>> '{actor,userId}' = ANY($1::text[])`, [accountIds.map(String)]);
    for (const [table, column] of [['auth_events', 'account_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
      await db.query(`DELETE FROM public.${table} WHERE ${column} = ANY($1::int[])`, [accountIds]);
    }
  } finally { await db.destroy(); }
});

test('create/detail contract normalizes identity and contact and includes every nullable', async () => {
  const input = fixture({ paymentTerms: ' 30 días ' });
  input.rut = input.rut.replace(/(\d)(?=(\d{3})+-)/g, '$1.').toLowerCase();
  const value = await create(input);
  assert.deepEqual(value, {
    id: value.id, partyId: value.partyId, rut: input.rut.replaceAll('.', '').toUpperCase(),
    legalName: input.legalName, businessLine: input.businessLine,
    address: { line: 'Camino Demo 123', commune: 'Chillán', region: 'Ñuble', postalCode: null },
    contact: { name: 'Contacto Demo', email: 'contacto@demo.example', phone: '+56900000001' },
    representative: null, paymentTerms: '30 días', version: 1, createdAt: value.createdAt, updatedAt: value.updatedAt,
  });
  assert.ok(Number.isInteger(value.id) && Number.isInteger(value.partyId));
  assert.equal(new Date(value.createdAt).toISOString(), value.createdAt);
  assert.ok(value.updatedAt >= value.createdAt);
  assert.deepEqual(await detail(value.id), value);
  assert.deepEqual(await (await request('GET', '/' + value.id, undefined, { cookie: cookies.management })).json(), value);
});

test('list uses legal_name ASC then id ASC; pagination has exact total even past the end', async () => {
  const name = namespace + ' Pagination';
  const b = await create(fixture({ legalName: name + ' B' }));
  const a1 = await create(fixture({ legalName: name + ' A' }));
  const a2 = await create(fixture({ legalName: name + ' A' }));
  const [expected] = await db.query(`SELECT count(*)::int AS total FROM public.clients WHERE deleted_at IS NULL`);
  const first = await (await request('GET')).json();
  assert.equal(first.limit, 20);
  assert.equal(first.offset, 0);
  assert.equal(first.total, expected.total);
  const ordered = await db.query(`SELECT c.id FROM public.clients c JOIN public.parties p ON p.id=c.party_id
    WHERE c.deleted_at IS NULL ORDER BY p.legal_name ASC, c.id ASC`);
  const start = ordered.findIndex(row => row.id === a1.id);
  assert.deepEqual(ordered.slice(start, start + 3).map(row => row.id), [a1.id, a2.id, b.id]);
  const page = await (await request('GET', `?limit=2&offset=${start}`)).json();
  assert.deepEqual(page.items.map(row => row.id), [a1.id, a2.id]);
  assert.equal(page.total, expected.total);
  assert.equal(page.limit, 2);
  assert.equal(page.offset, start);
  const empty = await (await request('GET', '?limit=100&offset=2147483647')).json();
  assert.deepEqual(empty, { items: [], total: expected.total, limit: 100, offset: 2147483647 });
});

function dottedRut(value) {
  return value.replace(/(\d)(?=(\d{3})+-)/g, '$1.');
}

test('list normalizes complete dotted RUT queries only for rut_key and preserves filtered totals', async () => {
  const numeric = await create();
  let withK = randomInt(10000000, 100000000);
  while (!rut(withK).endsWith('-K')) withK++;
  const lowerK = await create(fixture({ rut: rut(withK).toLowerCase() }));
  const dottedNumeric = dottedRut(numeric.rut);
  const dottedK = dottedRut(lowerK.rut);
  const dottedName = await create(fixture({ legalName: namespace + ' ' + dottedNumeric }));
  const undottedName = await create(fixture({ legalName: namespace + ' ' + numeric.rut }));
  assert.equal((await db.getRepository(Party).findOneByOrFail({ id: numeric.partyId })).rutKey, numeric.rut);
  assert.equal((await db.getRepository(Party).findOneByOrFail({ id: lowerK.partyId })).rutKey, lowerK.rut);
  for (const [q, expected] of [
    [' ' + dottedNumeric + ' ', [numeric.id, dottedName.id]],
    [dottedK.toLowerCase(), [lowerK.id]], [lowerK.rut.toLowerCase(), [lowerK.id]],
    [numeric.rut, [numeric.id, undottedName.id]],
    [dottedNumeric.split('-')[0].split('.').slice(0, 2).join('.'), [dottedName.id]],
    [dottedNumeric.split('-')[0], [dottedName.id]],
  ]) {
    const path = '?q=' + encodeURIComponent(q);
    const response = await request('GET', path);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.total, expected.length);
    assert.deepEqual(result.items.map(item => item.id).sort((a, b) => a - b), expected.toSorted((a, b) => a - b));
    const empty = await (await request('GET', path + '&offset=100')).json();
    assert.deepEqual(empty, { items: [], total: expected.length, limit: 20, offset: 100 });
  }
});

test('list keeps dotted legal names and SQL wildcard characters literal', async () => {
  const frio = await create(fixture({ legalName: namespace + ' Frío S.A.' }));
  const thousand = await create(fixture({ legalName: namespace + ' 1.000' }));
  const literal = await create(fixture({ legalName: namespace + ' Literal %_\\' }));
  for (const suffix of ['Frío SA', '1000', 'Literal XXX']) await create(fixture({ legalName: namespace + ' ' + suffix }));
  for (const [q, id] of [
    ['Frío S.A.', frio.id], ['1.000', thousand.id],
    ['%', literal.id], ['_', literal.id], ['\\', literal.id], ['%_\\', literal.id],
  ]) {
    const response = await request('GET', '?q=' + encodeURIComponent(q));
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.total, 1);
    assert.deepEqual(result.items.map(item => item.id), [id]);
  }
});

test('query and path parsers reject malformed, repeated, nested and unexpected parameters', async () => {
  for (const [query, field, code] of [
    ['limit=0', 'query.limit', 'OUT_OF_RANGE'], ['limit=101', 'query.limit', 'OUT_OF_RANGE'],
    ['offset=2147483648', 'query.offset', 'OUT_OF_RANGE'], ['limit=1.5', 'query.limit', 'INVALID_FORMAT'],
    ['offset=' + '9'.repeat(400), 'query.offset', 'OUT_OF_RANGE'],
    ['offset=-1', 'query.offset', 'INVALID_FORMAT'], ['limit=1e1', 'query.limit', 'INVALID_FORMAT'],
    ['limit=', 'query.limit', 'INVALID_FORMAT'], ['limit=1&limit=2', 'query.limit', 'INVALID_TYPE'],
    ['limit[x]=2', 'query', 'UNEXPECTED_PARAMETER'], ['other=1', 'query', 'UNEXPECTED_PARAMETER'],
  ]) await error(await request('GET', '?' + query), 400, 'VALIDATION_FAILED', { field, code });
  const value = await create();
  for (const path of [`/${value.id}?extra=1`, `/${value.id}?limit=1`]) {
    await error(await request('GET', path), 400, 'VALIDATION_FAILED', { field: 'query', code: 'UNEXPECTED_PARAMETER' });
  }
  for (const id of ['0', '-1', '01', '1.0', '1e0', '2147483647', '2147483648', 'bad', '%201']) {
    for (const [method, body] of [['GET', undefined], ['PATCH', { version: 1, contact: {} }], ['DELETE', { version: 1 }]]) {
      await error(await request(method, '/' + id, body), 404, 'NOT_FOUND');
      await error(await request(method, '/' + id, body, { cookie: cookies.reader }), 403, 'FORBIDDEN');
    }
  }
});

test('strict create validation covers requiredness, types, bounds, formats and every object level', async () => {
  for (const [change, field, code] of [
    [{ rut: undefined }, 'rut', 'REQUIRED'], [{ legalName: ' ' }, 'legalName', 'REQUIRED'],
    [{ businessLine: 8 }, 'businessLine', 'INVALID_TYPE'], [{ legalName: 'x'.repeat(201) }, 'legalName', 'OUT_OF_RANGE'],
    [{ legalName: 'Demo\u0000' }, 'legalName', 'INVALID_FORMAT'],
    [{ address: { line: 'Demo', commune: 'Demo' } }, 'address.region', 'REQUIRED'],
    [{ address: null }, 'address', 'INVALID_TYPE'],
    [{ address: { line: 'Demo', commune: 'Demo', region: 'Demo', extra: 1 } }, 'address', 'UNEXPECTED_PARAMETER'],
    [{ contact: { name: 'Demo' } }, 'contact', 'REQUIRED'],
    [{ contact: { name: 'Demo', email: null, phone: null } }, 'contact', 'REQUIRED'],
    [{ contact: { name: 'Demo', email: 'bad' } }, 'contact.email', 'INVALID_FORMAT'],
    [{ contact: { name: 'Demo', phone: '56900000001' } }, 'contact.phone', 'INVALID_FORMAT'],
    [{ contact: { name: 'Demo', phone: '+01234567' } }, 'contact.phone', 'INVALID_FORMAT'],
    [{ contact: { name: 'Demo', email: 'demo@example.test', extra: 1 } }, 'contact', 'UNEXPECTED_PARAMETER'],
    [{ representative: { rut: rut() } }, 'representative.name', 'REQUIRED'],
    [{ representative: { name: 'Demo', extra: 1 } }, 'representative', 'UNEXPECTED_PARAMETER'],
    [{ paymentTerms: '' }, 'paymentTerms', 'REQUIRED'],
    [{ paymentTerms: 'x'.repeat(501) }, 'paymentTerms', 'OUT_OF_RANGE'],
    [{ partyId: 1 }, 'body', 'UNEXPECTED_PARAMETER'], [{ deletedAt: null }, 'body', 'UNEXPECTED_PARAMETER'],
  ]) await error(await request('POST', '', fixture(change)), 400, 'VALIDATION_FAILED', { field, code });
  for (const body of [null, [], 1, 'text']) {
    await error(await request('POST', '', body), 400, 'VALIDATION_FAILED', { field: 'body', code: 'INVALID_TYPE' });
  }
});

test('CP-15 equivalent RUTs collide; CP-16 invalid modulo-11 and representative RUTs are rejected', async () => {
  const input = fixture({ rut: '77.777.777-7' });
  await create(input);
  for (const value of ['77777777-7', '77 777 777-7', ' 77.777.777-7 ']) {
    await duplicate(await request('POST', '', { ...input, rut: value }));
  }
  for (const value of ['77777777-8', '077777777-7', '777777777', '77777777-X']) {
    await error(await request('POST', '', fixture({ rut: value })), 400, 'VALIDATION_FAILED', { field: 'rut', code: 'INVALID_FORMAT' });
  }
  await error(await request('POST', '', fixture({ representative: { name: 'Demo', rut: '77777777-8' } })),
    400, 'VALIDATION_FAILED', { field: 'representative.rut', code: 'INVALID_FORMAT' });
  let withK = 10000000;
  while (!rut(withK).endsWith('-K')) withK++;
  const value = await create(fixture({ rut: rut(withK).toLowerCase(), representative: { name: ' Demo ', rut: rut(withK).toLowerCase() } }));
  assert.equal(value.rut, rut(withK));
  assert.deepEqual(value.representative, { name: 'Demo', rut: rut(withK) });
});

test('same-RUT concurrent creates produce one party and ficha; reuse preserves third-party identity', async () => {
  const input = fixture();
  const pair = await Promise.all([request('POST', '', input), request('POST', '', input)]);
  assert.deepEqual(pair.map(response => response.status).sort(), [201, 400]);
  const created = await pair.find(response => response.status === 201).json();
  partyIds.push(created.partyId);
  await duplicate(pair.find(response => response.status === 400));
  assert.equal(await db.getRepository(Party).countBy({ rutKey: input.rut }), 1);
  assert.equal(await db.getRepository(Client).countBy({ partyId: created.partyId }), 1);
  const events = await db.query(`SELECT payload FROM public.audit_outbox
    WHERE payload ->> 'recordId' = $1 AND payload #>> '{actor,userId}' = $2`,
  [String(created.id), String(accounts.finance.id)]);
  assert.equal(events.length, 1, 'The losing concurrent create must not emit an event');
  assert.equal(events[0].payload.action, 'client.create');
  assert.deepEqual(events[0].payload.details, { partyId: created.partyId, version: 1 });
  // V1 TER-05 can acquire a client ficha without replacing its shared party identity.
  const party = await db.getRepository(Party).save({ rut: '99.999.999-9',
    legalName: 'Servicios Térmicos Demo SpA', businessLine: 'Servicios de climatización (ficticio)' });
  partyIds.push(party.id);
  const before = await db.getRepository(Party).findOneByOrFail({ id: party.id });
  const reused = await create(fixture({ rut: party.rut, legalName: namespace + ' Ignored identity', businessLine: 'Ignored' }));
  assert.equal(reused.partyId, party.id);
  assert.equal(reused.legalName, before.legalName);
  assert.equal(reused.businessLine, before.businessLine);
  assert.deepEqual(await db.getRepository(Party).findOneByOrFail({ id: party.id }), before);
  await duplicate(await request('PATCH', '/' + created.id, { version: 1, rut: party.rut }));
  assert.equal((await detail(created.id)).version, 1);
});

test('PATCH merges leaves, replaces or clears representative, keeps IDs and increments once per effective edit', async () => {
  const value = await create();
  const unchanged = await request('PATCH', '/' + value.id, {
    version: 1, rut: value.rut, legalName: ' ' + value.legalName + ' ', contact: { phone: '+56 9 0000 0001' },
  });
  assert.equal(unchanged.status, 200);
  assert.deepEqual(await unchanged.json(), value);
  const patch = async body => {
    const response = await request('PATCH', '/' + value.id, body);
    assert.equal(response.status, 200);
    const next = await response.json();
    assert.equal(next.id, value.id);
    assert.equal(next.partyId, value.partyId);
    assert.equal(next.createdAt, value.createdAt);
    return next;
  };
  let next = await patch({ version: 1, address: { postalCode: '3780000' }, contact: { email: null },
    representative: { name: 'Rep', rut: rut() }, paymentTerms: '30 días' });
  assert.equal(next.version, 2);
  assert.deepEqual(next.address, { ...value.address, postalCode: '3780000' });
  assert.deepEqual(next.contact, { ...value.contact, email: null });
  next = await patch({ version: 2, representative: { name: 'Other' } });
  assert.equal(next.version, 3);
  assert.deepEqual(next.representative, { name: 'Other', rut: null });
  next = await patch({ version: 3, representative: null, paymentTerms: null, address: { postalCode: null } });
  assert.equal(next.version, 4);
  assert.equal(next.representative, null);
  assert.equal(next.paymentTerms, null);
  assert.equal(next.address.postalCode, null);
  await error(await request('PATCH', '/' + value.id, { version: 4, contact: { phone: null } }),
    400, 'VALIDATION_FAILED', { field: 'contact', code: 'REQUIRED' });
  assert.deepEqual(await detail(value.id), next);
  next = await patch({ version: 4, legalName: namespace + ' New identity' });
  assert.equal(next.version, 5);
  assert.ok(next.updatedAt >= value.updatedAt);
});

test('PATCH and DELETE strictly validate required version, writable fields and nested shapes', async () => {
  const value = await create();
  for (const method of ['PATCH', 'DELETE']) {
    const base = method === 'PATCH' ? { contact: {} } : {};
    for (const [version, code] of [[undefined, 'REQUIRED'], [null, 'INVALID_TYPE'], ['1', 'INVALID_TYPE'],
      [0, 'OUT_OF_RANGE'], [-1, 'OUT_OF_RANGE'], [1.5, 'OUT_OF_RANGE'], [2147483648, 'OUT_OF_RANGE']]) {
      await error(await request(method, '/' + value.id, { ...base, version }), 400, 'VALIDATION_FAILED', { field: 'version', code });
    }
    await error(await request(method, '/' + value.id, { ...base, version: 1, id: value.id }),
      400, 'VALIDATION_FAILED', { field: 'body', code: 'UNEXPECTED_PARAMETER' });
  }
  await error(await request('PATCH', '/' + value.id, { version: 1 }), 400, 'VALIDATION_FAILED', { field: 'body', code: 'REQUIRED' });
  for (const [body, field, code] of [
    [{ address: { unexpected: 'x' } }, 'address', 'UNEXPECTED_PARAMETER'],
    [{ contact: { unexpected: 'x' } }, 'contact', 'UNEXPECTED_PARAMETER'],
    [{ address: { line: null } }, 'address.line', 'INVALID_TYPE'],
    [{ contact: null }, 'contact', 'INVALID_TYPE'],
    [{ representative: { rut: rut() } }, 'representative.name', 'REQUIRED'],
    [{ representative: { name: 'Rep', extra: true } }, 'representative', 'UNEXPECTED_PARAMETER'],
  ]) await error(await request('PATCH', '/' + value.id, { version: 1, ...body }), 400, 'VALIDATION_FAILED', { field, code });
  assert.deepEqual(await detail(value.id), value);
});

test('all six roles enforce every route, with management forbidden keys checked before field validation', async () => {
  for (const role of roles) {
    const value = await create();
    const options = { cookie: cookies[role] };
    const canRead = role === 'finance' || role === 'management';
    for (const path of ['', '/' + value.id]) {
      const response = await request('GET', path, undefined, options);
      if (canRead) assert.equal(response.status, 200);
      else await error(response, 403, 'FORBIDDEN');
    }
    const post = await request('POST', '', fixture(), options);
    if (role === 'finance') {
      assert.equal(post.status, 201);
      partyIds.push((await post.json()).partyId);
    } else await error(post, 403, 'FORBIDDEN');
    const contact = await request('PATCH', '/' + value.id, { version: 1, contact: { name: 'Changed' } }, options);
    if (canRead) assert.equal(contact.status, 200);
    else await error(contact, 403, 'FORBIDDEN');
    const edit = await request('PATCH', '/' + value.id, { version: canRead ? 2 : 1, legalName: namespace + ' Role edit' }, options);
    if (role === 'finance') assert.equal(edit.status, 200);
    else await error(edit, 403, 'FORBIDDEN');
    const removal = await request('DELETE', '/' + value.id, { version: role === 'finance' ? 3 : canRead ? 2 : 1 }, options);
    if (role === 'finance') assert.equal(removal.status, 204);
    else await error(removal, 403, 'FORBIDDEN');
    if (!canRead) assert.deepEqual(await detail(value.id), value);
    if (role !== 'finance') {
      for (const method of ['POST', 'DELETE']) {
        await error(await request(method, method === 'POST' ? '' : '/missing', {}, options), 403, 'FORBIDDEN');
      }
    }
  }
  const value = await create();
  for (const [key, invalid] of [['legalName', value.legalName], ['rut', value.rut], ['address', null],
    ['representative', null], ['paymentTerms', null], ['unexpected', 1]]) {
    await error(await request('PATCH', '/' + value.id, { version: 'bad', contact: 7, [key]: invalid },
      { cookie: cookies.management }), 403, 'FORBIDDEN');
  }
  assert.deepEqual(await detail(value.id), value);
  await error(await request('PATCH', '/' + value.id, { version: 1, contact: { email: 'bad' } },
    { cookie: cookies.management }), 400, 'VALIDATION_FAILED', { field: 'contact.email', code: 'INVALID_FORMAT' });
});

test('mutations require exact Origin, request marker and JSON, with safe parser errors', async () => {
  const value = await create();
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    const path = method === 'POST' ? '' : '/' + value.id;
    const body = method === 'POST' ? fixture() : { version: 1, ...(method === 'PATCH' && { contact: {} }) };
    for (const headers of [{ origin: '' }, { origin: origin + '/' }, { origin: 'https://elsewhere.test' },
      { 'x-omega-request': '' }, { 'x-omega-request': 'true' }]) {
      await error(await request(method, path, body, { headers }), 403, 'REQUEST_ORIGIN_REJECTED');
    }
    for (const headers of [{ 'content-type': 'text/plain' }, { 'content-type': 'application/merge-patch+json' }, { 'content-type': '' }]) {
      await error(await request(method, path, body, { headers }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    }
    await error(await request(method, path, '{"private":', { raw: true }), 400, 'BAD_REQUEST');
    await error(await request(method, path, JSON.stringify('x'.repeat(102400)), { raw: true }), 413, 'PAYLOAD_TOO_LARGE');
    await error(await request(method, path, body, { headers: { 'content-encoding': 'unknown' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    await error(await request(method, path + '?extra=1', body), 400, 'VALIDATION_FAILED', { field: 'query', code: 'UNEXPECTED_PARAMETER' });
  }
  assert.deepEqual(await detail(value.id), value);
});

test('list and detail reject request bodies before parsing', async () => {
  const value = await create();
  for (const path of ['', '/' + value.id]) {
    const response = await new Promise((resolve, reject) => {
      const req = httpRequest(base + path, { method: 'GET', headers: {
        cookie: cookies.finance, 'content-type': 'application/json', 'content-length': '2',
      } }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, cache: res.headers['cache-control'],
          body: JSON.parse(Buffer.concat(chunks).toString()) }));
      });
      req.on('error', reject);
      req.end('{}');
    });
    assert.equal(response.status, 400);
    assert.equal(response.cache, 'no-store');
    assert.deepEqual(response.body, { code: 'VALIDATION_FAILED', details: [{ field: 'body', code: 'UNEXPECTED_PARAMETER' }] });
  }
});

test('missing, malformed, forged, expired, revoked and deactivated sessions fail on all routes', async () => {
  const value = await create();
  const invalid = [null, '__Host-omega_session=bad', cookies.finance + '; ' + cookies.finance];
  const claims = decodeJwt(cookies.finance.split('=')[1]);
  for (const [payload, key] of [[{ ...claims, exp: 0 }, Buffer.from(process.env.SESSION_SIGNING_KEY, 'base64url')],
    [{ ...claims, sub: String(accounts.management.id) }, Buffer.from(process.env.SESSION_SIGNING_KEY, 'base64url')],
    [claims, randomBytes(32)]]) {
    const token = await new SignJWT(payload).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).sign(key);
    invalid.push('__Host-omega_session=' + token);
  }
  for (const change of [{ revokedAt: new Date() }, { lastActivityAt: new Date(Date.now() - 31 * 60000) },
    { startedAt: new Date(Date.now() - 9 * 3600000) }]) {
    const cookie = await login(accounts.finance);
    await db.getRepository(AuthSession).update(sessionId(cookie), { startedAt: new Date(Date.now() - 2 * 3600000), ...change });
    invalid.push(cookie);
  }
  const disabled = await actor('finance');
  invalid.push(await login(disabled));
  await db.getRepository(Account).update(disabled.id, { isActive: false });
  for (const cookie of invalid) {
    for (const [method, path, body] of [['GET', '', undefined], ['GET', '/' + value.id, undefined],
      ['POST', '', fixture()], ['PATCH', '/' + value.id, { version: 1, contact: {} }], ['DELETE', '/' + value.id, { version: 1 }]]) {
      await error(await request(method, path, body, { cookie }), 401, 'SESSION_REQUIRED');
    }
  }
  assert.deepEqual(await detail(value.id), value);
});

test('role-at-login is authoritative; reads, writes and no-ops never extend idle expiry', async () => {
  const account = await actor('reader');
  const denied = await login(account);
  await db.getRepository(Account).update(account.id, { role: 'finance' });
  const allowed = await login(account);
  await db.getRepository(Account).update(account.id, { role: 'reader' });
  await error(await request('GET', '', undefined, { cookie: denied }), 403, 'FORBIDDEN');
  const before = await db.getRepository(AuthSession).findOneByOrFail({ id: sessionId(allowed) });
  const value = await create(fixture(), { cookie: allowed });
  assert.equal((await request('GET', '', undefined, { cookie: allowed })).status, 200);
  assert.equal((await request('GET', '/' + value.id, undefined, { cookie: allowed })).status, 200);
  assert.equal((await request('PATCH', '/' + value.id, { version: 1, contact: {} }, { cookie: allowed })).status, 200);
  assert.equal((await request('PATCH', '/' + value.id, { version: 1, contact: { name: 'Changed' } }, { cookie: allowed })).status, 200);
  assert.equal((await request('DELETE', '/' + value.id, { version: 2 }, { cookie: allowed })).status, 204);
  assert.deepEqual((await db.getRepository(AuthSession).findOneByOrFail({ id: before.id })).lastActivityAt, before.lastActivityAt);
});

async function waitsFor(pid) {
  for (let i = 0; i < 100; i++) {
    const [waiting] = await db.query('SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid]);
    if (waiting) return waiting.pid;
    await setTimeout(20);
  }
}

test('mutations revalidate revocation, idle expiry and deactivation after waiting for business locks', async () => {
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    for (const failure of ['revoked', 'expired', 'deactivated']) {
      const account = await actor('finance');
      const cookie = await login(account);
      const value = await create();
      const standalone = await db.getRepository(Party).save({ rut: rut(), legalName: namespace + ' Locked supplier', businessLine: 'Services' });
      partyIds.push(standalone.id);
      const input = method === 'POST' ? fixture({ rut: standalone.rut }) : { version: 1, ...(method === 'PATCH' && { contact: { name: 'Blocked change' } }) };
      const runner = db.createQueryRunner();
      await runner.connect();
      let pending;
      try {
        await runner.startTransaction();
        await runner.manager.findOneOrFail(Party, { where: { id: method === 'POST' ? standalone.id : value.partyId }, lock: { mode: 'pessimistic_write' } });
        const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
        pending = request(method, method === 'POST' ? '' : '/' + value.id, input, { cookie });
        const blocked = await waitsFor(pid);
        if (failure === 'deactivated') await db.getRepository(Account).update(account.id, { isActive: false });
        else await db.getRepository(AuthSession).update(sessionId(cookie), failure === 'revoked' ? { revokedAt: new Date() }
          : { startedAt: new Date(Date.now() - 3600000), lastActivityAt: new Date(Date.now() - 31 * 60000) });
        await runner.commitTransaction();
        await error(await pending, 401, 'SESSION_REQUIRED');
        assert.ok(blocked, 'the request must actually wait on the business lock');
        assert.deepEqual(await detail(value.id), value);
        assert.equal(await db.getRepository(Client).countBy({ partyId: standalone.id }), 0);
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
        if (pending) await pending;
      }
    }
  }
});

test('stale and concurrent writes conflict; soft delete keeps party/ficha and prevents recreation', async () => {
  const input = fixture();
  const value = await create(input);
  const updates = await Promise.all([request('PATCH', '/' + value.id, { version: 1, contact: { name: 'A' } }),
    request('PATCH', '/' + value.id, { version: 1, contact: { name: 'B' } })]);
  assert.deepEqual(updates.map(response => response.status).sort(), [200, 409]);
  await error(updates.find(response => response.status === 409), 409, 'VERSION_CONFLICT');
  for (const method of ['PATCH', 'DELETE']) await error(await request(method, '/' + value.id,
    { version: 1, ...(method === 'PATCH' && { contact: {} }) }), 409, 'VERSION_CONFLICT');
  const race = await Promise.all([request('PATCH', '/' + value.id, { version: 2, legalName: namespace + ' Race' }),
    request('DELETE', '/' + value.id, { version: 2 })]);
  const successful = race.find(response => response.status === 200 || response.status === 204);
  assert.ok(successful);
  if (successful.status === 204) assert.equal(await successful.text(), '');
  const loser = race.find(response => response !== successful);
  await error(loser, successful.status === 204 ? 404 : 409, successful.status === 204 ? 'NOT_FOUND' : 'VERSION_CONFLICT');
  if (successful.status === 200) {
    const pair = await Promise.all([request('DELETE', '/' + value.id, { version: 3 }), request('DELETE', '/' + value.id, { version: 3 })]);
    assert.deepEqual(pair.map(response => response.status).sort(), [204, 404]);
    assert.equal(await pair.find(response => response.status === 204).text(), '');
  }
  for (const [method, body] of [['GET', undefined], ['PATCH', { version: 99, contact: {} }], ['DELETE', { version: 99 }]]) {
    await error(await request(method, '/' + value.id, body), 404, 'NOT_FOUND');
  }
  const row = await db.getRepository(Client).findOneByOrFail({ id: value.id });
  assert.ok(row.deletedAt instanceof Date);
  assert.equal(row.version, successful.status === 204 ? 3 : 4);
  assert.equal(row.partyId, value.partyId);
  assert.equal(await db.getRepository(Party).countBy({ id: value.partyId }), 1);
  const ids = (await (await request('GET', '?limit=100')).json()).items.map(item => item.id);
  assert.equal(ids.includes(value.id), false);
  await duplicate(await request('POST', '', input));
});

test('ClientRelations discovers incoming simple/composite FKs regardless of delete action; stale version wins', async () => {
  const value = await create();
  try {
    await db.query('CREATE TABLE public.test_clients_http_refs (client_ref integer REFERENCES public.clients(id) ON DELETE CASCADE)');
    await db.query('INSERT INTO public.test_clients_http_refs (client_ref) VALUES ($1)', [value.id]);
    const response = await request('PATCH', '/' + value.id, { version: 1, legalName: namespace + ' Related' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).version, 2);
    await error(await request('DELETE', '/' + value.id, { version: 1 }), 409, 'VERSION_CONFLICT');
    await error(await request('DELETE', '/' + value.id, { version: 2 }), 409, 'CLIENT_IN_USE');
    assert.equal((await db.getRepository(Client).findOneByOrFail({ id: value.id })).deletedAt, null);
  } finally { await db.query('DROP TABLE IF EXISTS public.test_clients_http_refs'); }
  try {
    await db.query('ALTER TABLE public.clients ADD CONSTRAINT test_clients_http_pair UNIQUE (id, party_id)');
    await db.query(`CREATE TABLE public.test_clients_http_composite ("odd Client" integer, "odd Party" integer,
      FOREIGN KEY ("odd Client", "odd Party") REFERENCES public.clients(id, party_id) ON DELETE SET NULL)`);
    await db.query('INSERT INTO public.test_clients_http_composite VALUES ($1, $2)', [value.id, value.partyId]);
    await error(await request('DELETE', '/' + value.id, { version: 2 }), 409, 'CLIENT_IN_USE');
  } finally {
    await db.query('DROP TABLE IF EXISTS public.test_clients_http_composite');
    await db.query('ALTER TABLE public.clients DROP CONSTRAINT IF EXISTS test_clients_http_pair');
  }
  assert.equal((await request('DELETE', '/' + value.id, { version: 2 })).status, 204);
});

test('requireActiveClient serializes future references with deletion and rejects missing/deleted rows', async () => {
  const value = await create();
  const runner = db.createQueryRunner();
  await runner.connect();
  let deletion;
  try {
    await db.query('CREATE TABLE public.test_clients_http_refs (client_ref integer REFERENCES public.clients(id))');
    await runner.startTransaction();
    assert.equal((await requireActiveClient(runner.manager, value.id)).id, value.id);
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    deletion = request('DELETE', '/' + value.id, { version: 1 });
    const blocked = await waitsFor(pid);
    await runner.query('INSERT INTO public.test_clients_http_refs VALUES ($1)', [value.id]);
    await runner.commitTransaction();
    await error(await deletion, 409, 'CLIENT_IN_USE');
    assert.ok(blocked);
    await db.query('DELETE FROM public.test_clients_http_refs');
    await runner.startTransaction();
    await runner.manager.findOneOrFail(Party, { where: { id: value.partyId }, lock: { mode: 'pessimistic_write' } });
    // Simulate deletion holding the client lock first, then let D3 wait on that lock.
    await requireActiveClient(runner.manager, value.id);
    const reference = assert.rejects(db.transaction(manager => requireActiveClient(manager, value.id)),
      failure => failure.code === 'NOT_FOUND');
    assert.ok(await waitsFor(pid));
    await runner.query('UPDATE public.clients SET deleted_at=statement_timestamp(), updated_at=statement_timestamp(), version=version+1 WHERE id=$1', [value.id]);
    await runner.commitTransaction();
    await reference;
    await assert.rejects(db.transaction(manager => requireActiveClient(manager, 2147483647)), failure => failure.code === 'NOT_FOUND');
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    if (deletion) await deletion;
    await db.query('DROP TABLE IF EXISTS public.test_clients_http_refs');
  }
});

test('only known unique constraints become DUPLICATE; unrelated SQL errors remain INTERNAL_ERROR', async t => {
  const input = fixture();
  const query = EntityManager.prototype.query;
  t.mock.method(EntityManager.prototype, 'query', function (sql, ...args) {
    // An actual PostgreSQL unique violation, from an unrelated named constraint.
    if (sql.includes('INSERT INTO public.parties')) return query.call(this,
      'INSERT INTO public.test_clients_http_unique (value) VALUES (1)');
    return query.call(this, sql, ...args);
  });
  try {
    await db.query('CREATE TABLE public.test_clients_http_unique (value integer CONSTRAINT test_clients_http_unique_constraint UNIQUE)');
    await db.query('INSERT INTO public.test_clients_http_unique VALUES (1)');
    await error(await request('POST', '', input), 500, 'INTERNAL_ERROR');
  } finally { await db.query('DROP TABLE IF EXISTS public.test_clients_http_unique'); }
  assert.equal(await db.getRepository(Party).countBy({ rutKey: input.rut }), 0);
});
