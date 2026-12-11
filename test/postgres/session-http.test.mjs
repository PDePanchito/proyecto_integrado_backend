import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { hash } from 'argon2';
import { decodeJwt, SignJWT } from 'jose';
import { createApp } from '../../dist/app.js';
import { AuditOutboxService } from '../../dist/audit/audit-outbox.service.js';
import { Account } from '../../dist/auth/account.entity.js';
import tokens from '../../dist/auth/session-token.js';
import { AuthSession } from '../../dist/auth/session.entity.js';
import { SessionExpiryWorker } from '../../dist/auth/session-expiry.worker.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { DatabaseService } from '../../dist/database/database.service.js';

const password = '  Synthetic technician passphrase  ';
const username = 'QA.' + randomUUID();
const origin = 'https://omega.example.test';
const key = randomBytes(32);
const credentials = { username: ' ' + username.toUpperCase() + ' ', password };
const credentialError = { code: 'INVALID_CREDENTIALS', message: 'Invalid username or password.' };
let app, db, base, account;

before(async () => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url, 'Set TEST_DATABASE_URL to a dedicated PostgreSQL test database.');
  process.env.DATABASE_URL = url;
  // PostgreSQL-only suite: never start the audit worker against the MongoDB configured in .env.
  delete process.env.MONGODB_URI;
  process.env.SESSION_SIGNING_KEY = key.toString('base64url');
  process.env.FRONTEND_ORIGIN = origin;
  db = await createPostgresDataSource(url).initialize();
  await db.runMigrations();
  account = await db.getRepository(Account).save({
    username, displayName: 'QA technician', role: 'technician',
    passwordHash: await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 }),
  });
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl() + '/api/auth/';
});

after(async () => {
  await app?.close();
  if (!db?.isInitialized) return;
  try {
    if (account) {
      await db.query("DELETE FROM public.audit_outbox WHERE payload->>'module'='auth' AND payload->>'recordId'=$1", [String(account.id)]);
      await db.query('DELETE FROM public.auth_events WHERE account_id = $1', [account.id]);
      await db.getRepository(AuthSession).delete({ accountId: account.id });
      await db.getRepository(Account).delete(account.id);
    }
  } finally { await db.destroy(); }
});

async function request(path, { body, cookie, headers, method = 'POST' } = {}) {
  const response = await fetch(base + path, { method, body, headers: {
    origin, 'x-omega-request': '1', ...(body !== undefined && { 'content-type': 'application/json' }),
    ...(cookie && { cookie }), ...headers,
  } });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response;
}
const login = (input = credentials, options) => request('login', { body: JSON.stringify(input), ...options });
const lookup = (cookie) => request('session', { method: 'GET', cookie });
function cookieOf(response) {
  assert.equal(response.status, 200);
  const header = response.headers.get('set-cookie');
  for (const flag of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']) assert.ok(header.includes(flag));
  assert.doesNotMatch(header, /Domain=/i);
  return header.split(';')[0];
}

test('mutations check origin and header before changes, and parser and field errors are safe', async () => {
  for (const headers of [{ origin: 'null' }, { origin: origin + '.evil' }, { 'x-omega-request': '' }]) {
    const res = await login(credentials, { headers });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'REQUEST_ORIGIN_REJECTED');
  }
  for (const [input, field, code] of [[{}, 'username', 'REQUIRED'], [42, 'body', 'INVALID_TYPE'], [{ username, password: '' }, 'password', 'REQUIRED'],
    [{ username: false, password }, 'username', 'INVALID_TYPE'], [{ ...credentials, secret: 'hidden' }, 'body', 'UNEXPECTED_PARAMETER']]) {
    const res = await login(input);
    assert.equal(res.status, 400);
    const error = await res.json();
    assert.equal(error.code, 'VALIDATION_FAILED');
    assert.equal(error.message, 'Check the submitted fields.');
    assert.deepEqual(error.details[0], { field, code });
    assert.ok(!JSON.stringify(error).includes('hidden'));
  }
  assert.equal((await request('login', { body: '{' })).status, 400);
  assert.equal((await login(credentials, { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await db.getRepository(AuthSession).countBy({ accountId: account.id })), 0);
});

test('sixth attempt locks even with the correct password, one event under concurrent retries', async () => {
  for (const [name, pass] of [[username + '.absent', password], [username, password.trim()]]) {
    const denied = await login({ username: name, password: pass });
    assert.equal(denied.status, 401);
    assert.deepEqual(await denied.json(), credentialError);
  }
  const accounts = db.getRepository(Account);
  const incorrect = () => login({ username, password: 'x' });
  const attempts = await Promise.all(Array.from({ length: 4 }, incorrect));
  assert.ok(attempts.every(r => r.status === 401));
  const five = await accounts.findOneByOrFail({ id: account.id });
  assert.equal(five.failedAttempts, 5);
  assert.equal(five.lockedUntil, null);
  const retries = await Promise.all([login(), login(), incorrect()]);
  for (const response of retries) {
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.deepEqual(await response.json(), credentialError);
  }
  const until = (await accounts.findOneByOrFail({ id: account.id })).lockedUntil;
  assert.ok(Math.abs(until.getTime() - Date.now() - 15 * 60_000) < 5000);
  await incorrect();
  assert.deepEqual((await accounts.findOneByOrFail({ id: account.id })).lockedUntil, until);
  const alerts = await db.query("SELECT id FROM public.auth_events WHERE account_id=$1 AND kind='account_locked'", [account.id]);
  assert.equal(alerts.length, 1);
  const [queued] = await db.query('SELECT payload FROM public.audit_outbox WHERE event_id=$1', [alerts[0].id]);
  assert.deepEqual(queued.payload, { eventId: alerts[0].id, occurredAt: queued.payload.occurredAt, module: 'auth',
    action: 'auth.account_locked', entity: 'account', recordId: account.id, actor: { kind: 'system' },
    outcome: 'success', details: {} });
  await accounts.update(account.id, { lockedUntil: new Date(Date.now() - 1) });
  assert.equal((await login()).status, 200);
  assert.equal((await accounts.findOneByOrFail({ id: account.id })).failedAttempts, 0);
});

test('unattended idle and absolute expiry are queued once at the original deadline', async () => {
  const sessions = db.getRepository(AuthSession);
  const now = Date.now();
  const minutes = 60_000;
  const idleActivity = new Date(now - 45 * minutes);
  const absoluteStart = new Date(now - 485 * minutes);
  const revokedActivity = new Date(now - 60 * minutes);
  const fixtures = [{ startedAt: idleActivity, lastActivityAt: idleActivity },
    { startedAt: absoluteStart, lastActivityAt: new Date(now - 10 * minutes), revokedAt: new Date(now - minutes) },
    { startedAt: revokedActivity, lastActivityAt: revokedActivity, revokedAt: new Date(now - 55 * minutes) },
    { startedAt: new Date(now), lastActivityAt: new Date(now) }];
  await sessions.insert(fixtures.map(fixture => ({ ...fixture, id: randomUUID(), accountId: account.id, roleAtLogin: 'technician' })));
  const expected = new Map([
    [new Date(idleActivity.getTime() + 30 * minutes).toISOString(), 'idle'],
    [new Date(absoluteStart.getTime() + 480 * minutes).toISOString(), 'absolute'],
  ]);
  const worker = app.get(SessionExpiryWorker);
  const concurrent = new SessionExpiryWorker(app.get(DatabaseService), app.get(AuditOutboxService));
  await Promise.all([worker.sweep(), concurrent.sweep()]);
  await worker.sweep();
  const rows = await db.query(`SELECT payload FROM public.audit_outbox WHERE payload->>'action'='auth.session_expired'
    AND payload->>'recordId'=$1`, [String(account.id)]);
  for (const { payload } of rows) {
    const reason = expected.get(payload.occurredAt);
    if (!reason) continue;
    assert.deepEqual(payload.actor, { kind: 'system' });
    assert.deepEqual(payload.details, { reason });
    expected.delete(payload.occurredAt);
  }
  const fixtureDeadlines = [idleActivity.getTime() + 30 * minutes, absoluteStart.getTime() + 480 * minutes,
    revokedActivity.getTime() + 30 * minutes, now + 30 * minutes];
  assert.equal(rows.filter(({ payload }) => fixtureDeadlines.includes(Date.parse(payload.occurredAt))).length, 2);
  assert.equal(expected.size, 0);
});

test('independent sessions, passive lookup, role snapshot, explicit activity, replacement and logout', async () => {
  const first = await login();
  const cookie = cookieOf(first);
  const view = await first.json();
  assert.deepEqual(view.user, { id: account.id, displayName: 'QA technician', role: 'technician' });
  assert.equal(Date.parse(view.expiresAt) - Date.parse(view.idleExpiresAt), 7.5 * 3600_000);
  const second = cookieOf(await login());
  await db.getRepository(Account).update(account.id, { role: 'reader' });
  assert.deepEqual(await (await lookup(cookie)).json(), view);
  const active = await (await request('session/activity', { cookie })).json();
  assert.ok(Date.parse(active.idleExpiresAt) > Date.parse(view.idleExpiresAt));
  assert.equal(active.expiresAt, view.expiresAt);
  const replacement = await login(credentials, { cookie });
  const newCookie = cookieOf(replacement);
  assert.equal((await replacement.json()).user.role, 'reader');
  assert.equal((await lookup(cookie)).status, 401);
  assert.equal((await lookup(second)).status, 200);
  for (const provided of [newCookie, newCookie, undefined]) {
    const out = await request('logout', { cookie: provided });
    assert.equal(out.status, 204);
    assert.equal(await out.text(), '');
    assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  }
  assert.equal((await lookup(newCookie)).status, 401);
  const raced = cookieOf(await login());
  const [logout, activity] = await Promise.all([
    request('logout', { cookie: raced }), request('session/activity', { cookie: raced }),
  ]);
  assert.equal(logout.status, 204);
  assert.ok([200, 401].includes(activity.status));
  assert.equal((await lookup(raced)).status, 401);
  await db.getRepository(Account).update(account.id, { isActive: false });
  const disabled = await login();
  assert.equal(disabled.status, 401);
  assert.deepEqual(await disabled.json(), credentialError);
  assert.equal((await lookup(second)).status, 401);
  await db.getRepository(Account).update(account.id, { isActive: true });
  assert.equal((await lookup(second)).status, 401);
});

test('expired or invalid sessions cannot extend deadlines or regain access', async () => {
  const cookie = cookieOf(await login());
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const payload = decodeJwt(token);
  const sessions = db.getRepository(AuthSession);
  const id = payload.jti;
  await sessions.update(id, { startedAt: new Date(Date.now() - 7.9 * 3600_000) });
  const capped = await (await request('session/activity', { cookie })).json();
  assert.equal(capped.idleExpiresAt, capped.expiresAt);
  for (const times of [
    { startedAt: new Date(Date.now() - 8 * 3600_000) },
    { startedAt: new Date(Date.now() - 3600_000), lastActivityAt: new Date(Date.now() - 30 * 60_000) },
  ]) {
    await sessions.update(id, times);
    const stored = await sessions.findOneByOrFail({ id });
    const rejected = await Promise.all([lookup(cookie), request('session/activity', { cookie })]);
    for (const response of rejected) {
      assert.equal(response.status, 401);
      assert.equal((await response.json()).code, 'SESSION_REQUIRED');
    }
    assert.deepEqual((await sessions.findOneByOrFail({ id })).lastActivityAt, stored.lastActivityAt);
  }
  const good = cookieOf(await login());
  const goodClaims = decodeJwt(good.split('=')[1]);
  for (const changes of [{ sub: String(account.id + 1) }, { jti: randomUUID() }, { aud: 'wrong' },
    { iss: 'wrong' }, { exp: 0 }]) {
    const forged = await new SignJWT({ ...goodClaims, ...changes }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).sign(key);
    assert.equal((await lookup('__Host-omega_session=' + forged)).status, 401);
  }
  assert.equal((await lookup(good + '; ' + good)).status, 401);
  assert.equal((await lookup('__Host-omega_session=invalid')).status, 401);
  assert.equal((await lookup()).status, 401);
});

test('wrong signatures and algorithms fail, and failed replacement rolls back revocation', async (t) => {
  const cookie = cookieOf(await login());
  const claims = decodeJwt(cookie.split('=')[1]);
  for (const [alg, secret] of [['HS256', randomBytes(32)], ['HS384', key]]) {
    const other = await new SignJWT(claims).setProtectedHeader({ alg, typ: 'JWT' }).sign(secret);
    assert.equal((await lookup('__Host-omega_session=' + other)).status, 401);
  }
  const sessions = db.getRepository(AuthSession);
  const before = await sessions.countBy({ accountId: account.id });
  t.mock.method(tokens, 'signSession', async () => { throw new Error('synthetic signer failure'); });
  const failed = await login(credentials, { cookie });
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), { code: 'INTERNAL_ERROR', message: 'The server could not complete the request.' });
  assert.equal(failed.headers.get('set-cookie'), null);
  assert.equal(await sessions.countBy({ accountId: account.id }), before);
  assert.equal((await lookup(cookie)).status, 200);
});

test('the IP limit applies independently of username', async () => {
  let response;
  for (let n = 0; n <= 30; n++) {
    response = await login({ username: randomUUID() });
    if (response.status === 429) break;
    assert.equal(response.status, 400);
  }
  assert.equal(response.status, 429);
  assert.equal((await response.json()).code, 'RATE_LIMITED');
  assert.equal((await login()).status, 429);
});
