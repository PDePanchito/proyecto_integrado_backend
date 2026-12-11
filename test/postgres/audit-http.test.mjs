import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { hash } from 'argon2';
import { decodeJwt, SignJWT } from 'jose';
import { createApp } from '../../dist/app.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { AuthSession } from '../../dist/auth/session.entity.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';

const roles = ['management', 'finance', 'warehouse', 'supervisor', 'technician', 'reader'];
const origin = 'https://audit.example.test';
const password = randomBytes(24).toString('base64url');
const namespace = `audit-http-${randomUUID()}`;
const accounts = {}, cookies = {}, accountIds = [];
let app, db, base, passwordHash;

async function actor(role) {
  const account = await db.getRepository(Account).save({ username: randomUUID(), displayName: `${namespace} ${role}`, passwordHash, role });
  accountIds.push(account.id);
  return account;
}
async function login(account) {
  return '__Host-omega_session=' + (await app.get(AuthService).login(account.username, password, null)).token;
}
async function request(method, path, options = {}) {
  const cookie = Object.hasOwn(options, 'cookie') ? options.cookie : cookies[options.role ?? 'management'];
  const response = await fetch(base + path, { method,
    headers: { origin, 'x-omega-request': '1', ...(cookie && { cookie }), ...options.headers },
    ...(options.body !== undefined && { body: options.body }) });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response;
}
async function error(response, status, code, details) {
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), details ? { code, details } : { code });
}
async function success(response) {
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
const sessionId = cookie => decodeJwt(cookie.split('=')[1]).jti;

before(async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Use a disposable local TEST_DATABASE_URL.');
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  // Without MongoDB the history store is unavailable; Mongo-backed reads are covered by test:mongo.
  delete process.env.MONGODB_URI;
  process.env.FRONTEND_ORIGIN = origin;
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  db = await createPostgresDataSource(process.env.TEST_DATABASE_URL).initialize();
  await db.runMigrations();
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl() + '/api/audit';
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
    for (const [table, column] of [['auth_events', 'account_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
      await db.query(`DELETE FROM public.${table} WHERE ${column} = ANY($1::int[])`, [accountIds]);
    }
  } finally { await db.destroy(); }
});

test('only management reaches the audit routes; other roles are denied before validation or lookup', async () => {
  const id = randomUUID();
  const reads = ['/events', '/events?actor=system&limit=5', '/events?module=auth&action=auth.account_locked', '/events?password=private', '/events?from=bad', '/events/' + id,
    '/events/bad', `/events/${id}?extra=1`, '/actors', '/actors?limit=0'];
  for (const role of roles.slice(1)) {
    for (const path of reads) await error(await request('GET', path, { role }), 403, 'FORBIDDEN');
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const path of ['/events', '/events/' + id]) {
        const response = await request(method, path, { role, body: '{}', headers: { 'content-type': 'application/json' } });
        await error(response, 403, 'FORBIDDEN');
        assert.equal(response.headers.get('allow'), null);
      }
    }
  }
});

test('management queries are validated first and then report the missing audit store as unavailable', async () => {
  const id = randomUUID();
  for (const path of ['/events', '/events?module=auth&action=auth.account_locked', '/events?actor=system&module=inventory&action=movement.create&movementType=egreso_obra&limit=100&offset=5',
    `/events?from=2026-12-01T00:00:00-03:00&to=2026-12-02T00:00:00-03:00&actor=${accounts.warehouse.id}&entity=movement&recordId=1`,
    ...['supplier.create', 'supplier.update', 'supplier.contact.update'].map(action =>
      `/events?module=suppliers&entity=supplier&recordId=1&action=${action}`),
    '/events/' + id, '/events/' + id.toUpperCase()]) {
    await error(await request('GET', path), 503, 'AUDIT_UNAVAILABLE');
  }
  // Only version 4 UUIDs name audit events, so other ids are missing without asking the store.
  for (const path of ['/events/bad', '/events/6ba7b810-9dad-11d1-80b4-00c04fd430c8', '/events/2147483647']) {
    await error(await request('GET', path), 404, 'NOT_FOUND');
  }
  await error(await request('GET', `/events/${id}?extra=1`), 400, 'VALIDATION_FAILED', [{ field: 'query', code: 'UNEXPECTED_PARAMETER' }]);
  for (const [query, details] of [
    ['password=private', [{ field: 'query', code: 'UNEXPECTED_PARAMETER' }]],
    ['limit[x]=2', [{ field: 'query', code: 'UNEXPECTED_PARAMETER' }]],
    ['from=2026-12-01', [{ field: 'query.from', code: 'INVALID_FORMAT' }]],
    ['to=2026-12-01T00:00:00', [{ field: 'query.to', code: 'INVALID_FORMAT' }]],
    ['from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z', [{ field: 'query.to', code: 'OUT_OF_RANGE' }]],
    ['actor=Sistema', [{ field: 'query.actor', code: 'INVALID_FORMAT' }]],
    ['actor=2147483648', [{ field: 'query.actor', code: 'OUT_OF_RANGE' }]],
    ['module=billing', [{ field: 'query.module', code: 'INVALID_FORMAT' }]],
    ['action=movement.delete', [{ field: 'query.action', code: 'INVALID_FORMAT' }]],
    ['action=movement.create&action=count.create', [{ field: 'query.action', code: 'INVALID_TYPE' }]],
    ['entity=session', [{ field: 'query.entity', code: 'INVALID_FORMAT' }]],
    ['recordId=4', [{ field: 'query.entity', code: 'REQUIRED' }]],
    ['movementType=egreso_obra', [{ field: 'query.action', code: 'REQUIRED' }]],
    ['action=count.create&movementType=egreso_obra', [{ field: 'query.movementType', code: 'UNEXPECTED_PARAMETER' }]],
    ['limit=101', [{ field: 'query.limit', code: 'OUT_OF_RANGE' }]],
    ['offset=-1', [{ field: 'query.offset', code: 'INVALID_FORMAT' }]],
  ]) await error(await request('GET', '/events?' + query), 400, 'VALIDATION_FAILED', details);
});

test('audit events are immutable: management gets 405 with Allow GET and foreign origins are rejected first', async () => {
  const id = randomUUID();
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const path of ['/events', '/events/' + id, '/events/bad']) {
      const response = await request(method, path, { body: '{"actor":"system"}', headers: { 'content-type': 'application/json' } });
      await error(response, 405, 'AUDIT_IMMUTABLE');
      assert.equal(response.headers.get('allow'), 'GET');
      const foreign = await request(method, path, { headers: { origin: 'https://other.example.test' } });
      await error(foreign, 403, 'REQUEST_ORIGIN_REJECTED');
      assert.equal(foreign.headers.get('allow'), null);
    }
  }
  for (const method of ['POST', 'DELETE']) await error(await request(method, '/actors'), 404, 'NOT_FOUND');
});

test('management lists every account as id and display name only, ordered and paginated', async () => {
  const inactive = await actor('technician');
  await db.getRepository(Account).update(inactive.id, { isActive: false });
  const [{ total }] = await db.query('SELECT count(*)::integer AS total FROM public.accounts');
  const listed = [];
  for (let offset = 0; offset < total; offset += 100) {
    const response = await request('GET', `/actors?limit=100&offset=${offset}`);
    const text = await response.clone().text();
    const page = await success(response);
    assert.deepEqual(Object.keys(page).sort(), ['items', 'limit', 'offset', 'total']);
    assert.deepEqual({ total: page.total, limit: page.limit, offset: page.offset }, { total, limit: 100, offset });
    for (const word of ['username', 'password', 'role', 'isActive']) assert.ok(!text.includes(word), word);
    listed.push(...page.items);
  }
  assert.equal(listed.length, total);
  for (const entry of listed) assert.deepEqual(Object.keys(entry).sort(), ['displayName', 'id']);
  const own = listed.filter(entry => accountIds.includes(entry.id));
  const expected = [...roles.map(role => accounts[role]), inactive]
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'en') || a.id - b.id)
    .map(account => ({ id: account.id, displayName: account.displayName }));
  assert.deepEqual(own, expected);
  assert.deepEqual(await success(await request('GET', '/actors?limit=1&offset=' + total)), { items: [], total, limit: 1, offset: total });
  assert.equal((await success(await request('GET', '/actors?limit=1'))).items.length, 1);
  for (const [query, details] of [['limit=0', [{ field: 'query.limit', code: 'OUT_OF_RANGE' }]],
    ['offset=x', [{ field: 'query.offset', code: 'INVALID_FORMAT' }]], ['role=management', [{ field: 'query', code: 'UNEXPECTED_PARAMETER' }]]]) {
    await error(await request('GET', '/actors?' + query), 400, 'VALIDATION_FAILED', details);
  }
});

test('missing, malformed, forged, expired, revoked and deactivated sessions fail on every audit route', async () => {
  const id = randomUUID();
  const key = Buffer.from(process.env.SESSION_SIGNING_KEY, 'base64url');
  const invalid = [null, '__Host-omega_session=bad', cookies.management + '; ' + cookies.management];
  const claims = decodeJwt(cookies.management.split('=')[1]);
  for (const [payload, signingKey] of [[{ ...claims, exp: 0 }, key], [{ ...claims, sub: String(accounts.finance.id) }, key],
    [claims, randomBytes(32)]]) {
    invalid.push('__Host-omega_session=' + await new SignJWT(payload).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).sign(signingKey));
  }
  for (const change of [{ revokedAt: new Date() }, { lastActivityAt: new Date(Date.now() - 31 * 60000) },
    { startedAt: new Date(Date.now() - 9 * 3600000) }]) {
    const cookie = await login(accounts.management);
    await db.getRepository(AuthSession).update(sessionId(cookie), { startedAt: new Date(Date.now() - 2 * 3600000), ...change });
    invalid.push(cookie);
  }
  const disabled = await actor('management');
  invalid.push(await login(disabled));
  await db.getRepository(Account).update(disabled.id, { isActive: false });
  for (const cookie of invalid) {
    for (const [method, path] of [['GET', '/events'], ['GET', '/events?actor=system'], ['GET', '/events/' + id],
      ['GET', '/actors'], ['DELETE', '/events/' + id]]) {
      await error(await request(method, path, { cookie }), 401, 'SESSION_REQUIRED');
    }
  }
});
