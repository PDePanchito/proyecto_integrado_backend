import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { hash } from 'argon2';
import { decodeJwt, SignJWT } from 'jose';
import { EntityManager } from 'typeorm';
import { AuthService } from '../../dist/auth/auth.service.js';
import { AccountReactivationEvents1796860800000 } from '../../dist/database/migrations/1796860800000-account-reactivation-events.js';
import { createApp } from '../../dist/app.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthSession } from '../../dist/auth/session.entity.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';

const roles = ['management', 'finance', 'warehouse', 'supervisor', 'technician', 'reader'];
const origin = 'https://omega.example.test';
const password = randomBytes(24).toString('base64url');
const actors = {}, targets = {}, cookies = {}, ids = [];
let app, db, base, passwordHash;
async function fixture(role) {
  const account = await db.getRepository(Account).save({ username: randomUUID(), displayName: 'QA', passwordHash, role });
  ids.push(account.id);
  return account;
}
async function post(path, cookie, options = {}) {
  const response = await fetch(base + path, { method: 'POST', headers: {
    origin, 'x-omega-request': '1', ...(cookie && { cookie }), ...options.headers,
  }, body: options.body, signal: AbortSignal.timeout(5000) });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response;
}
async function login(account) {
  const res = await post('/login', null, { headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: account.username, password }) });
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie').split(';')[0];
}
const deactivate = (id, cookie, options) => post('/accounts/' + id + '/deactivate', cookie, options);
const reactivate = (id, cookie, options) => post('/accounts/' + id + '/reactivate', cookie, options);
const open = async user => '__Host-omega_session=' + (await app.get(AuthService).login(user.username, password, null)).token;
const statusOf = async (cookie) => (await fetch(base + '/session', { headers: { cookie } })).status;
const isActive = async id => (await db.getRepository(Account).findOneByOrFail({ id })).isActive;
const setAccount = (id, change) => db.getRepository(Account).update(id, change);
const history = (id, outcome) => db.query(
  'SELECT target_id FROM public.account_deactivation_events WHERE actor_id=$1 AND outcome=$2', [id, outcome]);

before(async () => {
  assert.ok(process.env.TEST_DATABASE_URL);
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  // PostgreSQL-only suite: never start the audit worker against the MongoDB configured in .env.
  delete process.env.MONGODB_URI;
  process.env.FRONTEND_ORIGIN = origin;
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  db = await createPostgresDataSource(process.env.TEST_DATABASE_URL).initialize();
  await db.runMigrations();
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl() + '/api/auth';
  passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  for (const role of roles) {
    actors[role] = await fixture(role);
    targets[role] = await fixture(role);
    cookies[role] = await login(actors[role]);
  }
});
after(async () => {
  await app?.close();
  if (!db?.isInitialized) return;
  try {
    for (const [table, column] of [['account_deactivation_events', 'actor_id'], ['auth_events', 'account_id'],
      ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
      await db.query(`DELETE FROM public.${table} WHERE ${column} = ANY($1::integer[])`, [ids]);
    }
  } finally { await db.destroy(); }
});

test('only management can list active and inactive accounts with directory fields', async () => {
  const directory = (cookie, query = '') => fetch(base + '/accounts' + query, {
    headers: cookie ? { cookie } : {}, signal: AbortSignal.timeout(5000),
  });
  const target = targets.technician.id;
  await setAccount(target, { isActive: false });
  try {
    assert.equal((await directory()).status, 401);
    assert.equal((await directory(cookies.finance)).status, 403);
    const response = await directory(cookies.management, '?limit=100');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { items, total, limit, offset } = await response.json();
    assert.equal(limit, 100);
    assert.equal(offset, 0);
    assert.ok(total >= items.length);
    assert.deepEqual(items.find(item => item.id === target),
      { id: target, username: targets.technician.username, displayName: 'QA', role: 'technician',
        isActive: false, recoveryAvailable: false });
    assert.equal(items.find(item => item.id === actors.management.id)?.isActive, true);
    const next = await directory(cookies.management, '?limit=1&offset=1');
    assert.deepEqual((await next.json()).items, items.slice(1, 2));
    assert.equal((await directory(cookies.management, '?limit=101')).status, 400);
  } finally {
    await setAccount(target, { isActive: true });
  }
});

test('direct POST enforces all 36 actor/target role combinations and all six self targets', async () => {
  for (const actor of roles) {
    for (const target of roles) {
      const id = targets[target].id;
      await setAccount(id, { isActive: true });
      const allowed = actor === 'management' || (actor === 'finance' && target !== 'management');
      const response = await deactivate(id, cookies[actor]);
      assert.equal(response.status, allowed ? 204 : actor === 'finance' ? 404 : 403, actor + ' -> ' + target);
      if (allowed) assert.equal(await response.text(), '');
      else assert.equal((await response.json()).code, actor === 'finance' ? 'NOT_FOUND' : 'FORBIDDEN');
      assert.equal(await isActive(id), !allowed);
    }
    const self = await fixture(actor);
    const selfCookie = await login(self);
    const res = await deactivate(self.id, selfCookie);
    assert.equal(res.status, actor === 'management' ? 204 : actor === 'finance' ? 404 : 403);
    assert.equal(await isActive(self.id), actor !== 'management');
    assert.equal(await statusOf(selfCookie), actor === 'management' ? 401 : 200);
    const denied = await history(actors[actor].id, 'denied');
    assert.equal(denied.length, actor === 'management' ? 0 : actor === 'finance' ? 1 : 6);
    assert.ok(denied.every(row => row.target_id === null));
  }
});

test('swapped, unknown and malformed IDs cannot reveal protected accounts or affect sessions', async () => {
  const id = targets.management.id;
  await setAccount(id, { isActive: true });
  const victimCookie = await login(targets.management);
  for (const target of [id, actors.finance.id, 2147483647, '0', '-1', '0' + id, id + '.0',
    id + 'e0', '%20' + id, '2147483648', '1%20OR%201%3D1']) {
    const response = await deactivate(target, cookies.finance);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { code: 'NOT_FOUND', message: 'The resource was not found.' });
    assert.equal((await deactivate(target, cookies.technician)).status, 403);
  }
  assert.equal(await statusOf(victimCookie), 200);
  assert.equal(await isActive(id), true);
  assert.equal((await deactivate(id, cookies.reader, { headers: { 'x-role': 'management', 'x-account-id': String(actors.management.id) } })).status, 403);
  for (const options of [{ headers: { origin: 'https://elsewhere.test' } }, { headers: { 'x-omega-request': '' } },
    { body: JSON.stringify({ role: 'management' }), headers: { 'content-type': 'application/json' } }]) {
    const response = await deactivate(id, cookies.management, options);
    assert.equal(response.status, options.body ? 400 : 403);
  }
  assert.equal((await post('/accounts/' + id + '/deactivate?role=management', cookies.finance)).status, 400);
  assert.equal(await isActive(id), true);
  assert.equal(await statusOf(victimCookie), 200);
});

test('a live session is required before operation and record decisions', async () => {
  const id = targets.reader.id;
  await setAccount(id, { isActive: true });
  const invalid = [undefined, '__Host-omega_session=bad', cookies.management + '; ' + cookies.management];
  const claims = decodeJwt(cookies.management.split('=')[1]);
  for (const [payload, key] of [[{ ...claims, exp: 0 }, Buffer.from(process.env.SESSION_SIGNING_KEY, 'base64url')],
    [{ ...claims, sub: String(actors.reader.id) }, Buffer.from(process.env.SESSION_SIGNING_KEY, 'base64url')],
    [claims, randomBytes(32)]]) {
    const jwt = await new SignJWT(payload).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).sign(key);
    invalid.push('__Host-omega_session=' + jwt);
  }
  for (const change of [{ revokedAt: new Date() }, { lastActivityAt: new Date(Date.now() - 31 * 60000) },
    { startedAt: new Date(Date.now() - 9 * 3600000) }]) {
    const cookie = await login(actors.management);
    const sessionId = decodeJwt(cookie.split('=')[1]).jti;
    await db.getRepository(AuthSession).update(sessionId, { startedAt: new Date(Date.now() - 2 * 3600000), ...change });
    invalid.push(cookie);
  }
  const disabled = await fixture('finance');
  invalid.push(await login(disabled));
  await setAccount(disabled.id, { isActive: false });
  const before = await history(actors.management.id, 'deactivated');
  for (const cookie of invalid) {
    for (const value of [id, 'bad-id']) {
      for (const operation of [deactivate, reactivate]) {
        const res = await operation(value, cookie);
        assert.equal(res.status, 401);
        assert.equal((await res.json()).code, 'SESSION_REQUIRED');
      }
    }
  }
  assert.equal(await isActive(id), true);
  assert.equal((await history(actors.management.id, 'deactivated')).length, before.length);
});

async function waitsFor(pid) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const [waiting] = await db.query('SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid]);
    if (waiting) return waiting.pid;
    await setTimeout(20);
  }
}

test('management issues a one-time link for a verified phone and recovery revokes old sessions', async () => {
  const target = await fixture('technician');
  const phone = '+56955550123';
  const prior = await open(target);
  const issue = (actor, id = target.id) => post(`/accounts/${id}/password-recovery`, actor);
  const complete = (token, newPassword) => post('/password-recovery/complete', null, {
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, newPassword }),
  });
  assert.equal((await issue(cookies.finance)).status, 403);
  assert.equal((await issue(cookies.management, actors.management.id)).status, 403);
  assert.equal((await issue(cookies.management)).status, 409);
  await setAccount(target.id, { verifiedWorkPhone: phone });
  const first = await issue(cookies.management);
  assert.equal(first.status, 201);
  const outdated = await first.json();
  assert.equal(outdated.workPhone, phone);
  assert.ok(Date.parse(outdated.expiresAt) > Date.now());
  const second = await issue(cookies.management);
  assert.equal(second.status, 201);
  const { token } = await second.json();
  const nextPassword = randomBytes(24).toString('base64url');
  assert.equal((await complete(outdated.token, nextPassword)).status, 400);
  assert.equal(await statusOf(prior), 200);

  const responses = await Promise.all([complete(token, nextPassword), complete(token, nextPassword)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [204, 400]);
  assert.equal(await statusOf(prior), 401);
  await assert.rejects(app.get(AuthService).login(target.username, password, null), { code: 'INVALID_CREDENTIALS' });
  assert.ok((await app.get(AuthService).login(target.username, nextPassword, null)).token);

  const fresh = await issue(cookies.management);
  assert.equal(fresh.status, 201);
  await db.query(`UPDATE public.account_password_recovery SET expires_at=clock_timestamp() - interval '1 minute'
    WHERE account_id=$1`, [target.id]);
  assert.equal((await complete((await fresh.json()).token, nextPassword)).status, 400);
  const audit = await db.query(`SELECT payload FROM public.audit_outbox
    WHERE payload->>'module' = 'auth' AND payload->>'recordId' = $1
      AND payload->>'action' IN ('auth.password_recovery_issued', 'auth.password_recovery_completed')`, [String(target.id)]);
  assert.equal(audit.filter(row => row.payload.action === 'auth.password_recovery_issued').length, 3);
  assert.equal(audit.filter(row => row.payload.action === 'auth.password_recovery_completed').length, 1);
  const stored = JSON.stringify(audit);
  for (const secret of [phone, token, outdated.token, nextPassword]) assert.ok(!stored.includes(secret));
});

test('the directory reads the live session after a concurrent activity update or logout', async () => {
  const cases = [
    { change: { lastActivityAt: () => 'clock_timestamp()' }, status: 200 },
    { change: { revokedAt: () => 'clock_timestamp()' }, status: 401 },
  ];
  for (const { change, status } of cases) {
    const cookie = await open(actors.management);
    const id = decodeJwt(cookie.split('=')[1]).jti;
    const runner = db.createQueryRunner();
    await runner.connect();
    try {
      await runner.startTransaction();
      await runner.manager.update(AuthSession, id, change);
      const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
      const pending = fetch(base + '/accounts', { headers: { cookie }, signal: AbortSignal.timeout(7000) });
      const blocked = await waitsFor(pid);
      await runner.commitTransaction();
      const response = await pending;
      assert.ok(blocked, 'the directory waited for the concurrent session update');
      assert.equal(response.status, status);
      if (status === 401) assert.equal((await response.json()).code, 'SESSION_REQUIRED');
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.release();
    }
  }
});

test('caller role is fixed at login and target role is checked at the write', async () => {
  const actor = await fixture('reader');
  const before = await login(actor);
  await setAccount(actor.id, { role: 'finance' });
  const finance = await login(actor);
  const target = await fixture('technician');
  assert.equal((await deactivate(target.id, before)).status, 403);
  await setAccount(actor.id, { role: 'reader' });
  assert.equal((await deactivate(target.id, await login(actor))).status, 403);

  const runner = db.createQueryRunner();
  await runner.connect();
  try {
    await runner.startTransaction();
    await runner.manager.update(Account, target.id, { role: 'management' });
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    const pending = deactivate(target.id, finance);
    const blocked = await waitsFor(pid);
    await runner.commitTransaction();
    assert.equal((await pending).status, 404);
    assert.ok(blocked, 'the HTTP writer actually waited for the role change');
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
  }
  assert.equal(await isActive(target.id), true);
  await setAccount(target.id, { role: 'technician' });
  assert.equal((await deactivate(target.id, finance)).status, 204);
});

test('revocation or idle expiry while waiting for the target prevents either account transition', async () => {
  const target = await fixture('reader');
  for (const operation of [deactivate, reactivate]) for (const change of [{ revokedAt: new Date() }, { startedAt: new Date(Date.now() - 3600000),
    lastActivityAt: new Date(Date.now() - 31 * 60000) }]) {
    const cookie = await open(actors.management);
    await setAccount(target.id, { isActive: operation === deactivate });
    const id = decodeJwt(cookie.split('=')[1]).jti;
    const runner = db.createQueryRunner();
    await runner.connect();
    try {
      await runner.startTransaction();
      await runner.manager.findOneOrFail(Account, { where: { id: target.id }, lock: { mode: 'pessimistic_write' } });
      const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
      const pending = operation(target.id, cookie);
      const blocked = await waitsFor(pid);
      // Use the current time after issuing this session.
      if (change.revokedAt) change.revokedAt = new Date();
      await db.getRepository(AuthSession).update(id, change);
      await runner.commitTransaction();
      assert.equal((await pending).status, 401);
      assert.ok(blocked);
      assert.equal(await isActive(target.id), operation === deactivate);
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.release();
    }
  }
});

test('logout completes while account deactivation waits on the same session', async () => {
  const actor = await fixture('finance');
  const target = await fixture('technician');
  const cookie = await login(actor);
  let logout, deactivation;
  try {
    await db.transaction(async manager => {
      // Pause logout at its audit insert, after it has locked the session row.
      await manager.query('LOCK TABLE public.auth_events IN SHARE MODE');
      const [{ pid }] = await manager.query('SELECT pg_backend_pid() AS pid');
      logout = post('/logout', cookie);
      const logoutPid = await waitsFor(pid);
      assert.ok(logoutPid, 'logout must reach its audit insert');
      deactivation = deactivate(target.id, cookie);
      assert.ok(await waitsFor(logoutPid), 'deactivation must be waiting on logout');
      // Committing releases the audit insert while both requests hold their row locks.
    });
  } finally {
    await Promise.allSettled([logout, deactivation]);
  }
  assert.equal((await logout).status, 204);
  const response = await deactivation;
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, 'SESSION_REQUIRED');
  assert.equal(await statusOf(cookie), 401);
  assert.equal(await isActive(target.id), true);
  assert.deepEqual(await history(actor.id, 'deactivated'), []);
  const events = await db.query("SELECT kind FROM public.auth_events WHERE kind='logout' AND account_id=$1", [actor.id]);
  assert.equal(events.length, 1);
});

test('concurrent retries revoke every device and record one transition; opposing requests serialize', async () => {
  const target = await fixture('technician');
  const devices = [await login(target), await login(target)];
  const result = await Promise.all([deactivate(target.id, cookies.finance), deactivate(target.id, cookies.finance)]);
  assert.deepEqual(result.map(r => r.status), [204, 204]);
  assert.equal((await history(actors.finance.id, 'deactivated')).filter(row => row.target_id === target.id).length, 1);
  for (const cookie of devices) assert.equal(await statusOf(cookie), 401);
  await setAccount(target.id, { isActive: true });
  for (const cookie of devices) assert.equal(await statusOf(cookie), 401);

  const a = await fixture('finance'), b = await fixture('finance');
  const ca = await login(a), cb = await login(b);
  const responses = await Promise.all([deactivate(b.id, ca), deactivate(a.id, cb)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [204, 401]);
  assert.notEqual(await isActive(a.id), await isActive(b.id));
});

test('audit persistence failure rolls back the account change and revocation', async (t) => {
  const target = await fixture('technician');
  const cookie = await login(target);
  const query = EntityManager.prototype.query;
  t.mock.method(EntityManager.prototype, 'query', function (sql, ...args) {
    if (sql.includes('INSERT INTO public.account_deactivation_events')) return query.call(this, 'SELECT 1/0');
    return query.call(this, sql, ...args);
  });
  for (const operation of [deactivate, reactivate]) {
    await setAccount(target.id, { isActive: operation === deactivate });
    const response = await operation(target.id, cookies.management);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { code: 'INTERNAL_ERROR', message: 'The server could not complete the request.' });
    assert.equal(await isActive(target.id), operation === deactivate);
    assert.equal(await statusOf(cookie), operation === deactivate ? 200 : 401);
  }
});

test('reactivation allows only management, validates IDs/transport and audits denials without submitted data', async () => {
  const target = await fixture('reader');
  await setAccount(target.id, { isActive: false });
  for (const role of roles) {
    const before = (await history(actors[role].id, 'denied')).length;
    for (const id of [target.id, 'bad-id']) {
      const response = await reactivate(id, cookies[role]);
      assert.equal(response.status, role === 'management' ? id === target.id ? 204 : 404 : 403);
      if (response.status !== 204) assert.equal((await response.json()).code, role === 'management' ? 'NOT_FOUND' : 'FORBIDDEN');
    }
    const denied = await history(actors[role].id, 'denied');
    assert.equal(denied.length - before, role === 'management' ? 1 : 2);
    assert.ok(denied.every(row => row.target_id === null));
  }
  for (const id of [2147483647, '0', '-1', '01', '1.0', '1e0', '%201', '2147483648', '1%20OR%201%3D1']) {
    assert.equal((await reactivate(id, cookies.management)).status, 404);
  }
  for (const options of [{ headers: { origin: origin + '.evil' } }, { headers: { origin: '' } },
    { headers: { 'x-omega-request': '' } }, { body: '{}' }]) {
    assert.equal((await reactivate(target.id, cookies.management, options)).status, options.body ? 400 : 403);
  }
  assert.equal((await post('/accounts/' + target.id + '/reactivate?secret=hidden', cookies.management)).status, 400);
  const [event] = await db.query("SELECT * FROM public.account_deactivation_events WHERE target_id=$1 AND outcome='reactivated'", [target.id]);
  assert.deepEqual(Object.keys(event).sort(), ['actor_id', 'id', 'occurred_at', 'outcome', 'target_id']);
  assert.equal(event.actor_id, actors.management.id);
  assert.equal((await reactivate(target.id, cookies.management)).status, 204);
  assert.equal((await history(actors.management.id, 'reactivated')).filter(row => row.target_id === target.id).length, 1);
});

test('reactivation preserves revoked tokens, cookies, history and temporary lock; only fresh login restores access', async () => {
  const target = await fixture('technician'), old = await open(target);
  const identity = { accountId: target.id, id: decodeJwt(old.split('=')[1]).jti };
  assert.equal((await deactivate(target.id, cookies.management)).status, 204);
  const revoked = await db.getRepository(AuthSession).findOneByOrFail({ id: identity.id });
  const lockedUntil = new Date(Date.now() + 15 * 60000);
  await setAccount(target.id, { failedAttempts: 5, lockedUntil });
  for (let i = 0; i < 2; i++) assert.equal((await reactivate(target.id, cookies.management)).status, 204);
  const account = await db.getRepository(Account).findOneByOrFail({ id: target.id });
  assert.equal(account.failedAttempts, 5); assert.deepEqual(account.lockedUntil, lockedUntil);
  assert.deepEqual(await db.getRepository(AuthSession).findOneByOrFail({ id: identity.id }), revoked);
  await assert.rejects(app.get(AuthService).session(identity, true), { code: 'SESSION_REQUIRED' });
  assert.equal(await statusOf(old), 401);
  assert.equal((await post('/accounts/' + target.id + '/reactivate', old)).status, 401);
  assert.equal((await post('/login', null, { headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: target.username, password }) })).status, 401);
  await setAccount(target.id, { lockedUntil: new Date(Date.now() - 1) });
  const response = await post('/login', old, { headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: target.username, password }) });
  assert.equal(response.status, 200);
  const fresh = response.headers.get('set-cookie').split(';')[0];
  assert.notEqual(decodeJwt(fresh.split('=')[1]).jti, identity.id);
  assert.equal(await statusOf(fresh), 200); assert.equal(await statusOf(old), 401);
  assert.equal((await history(actors.management.id, 'reactivated')).filter(row => row.target_id === target.id).length, 1);
});

test('reactivation races serialize with deactivation, retries, target login and logout at real lock barriers', { timeout: 40000 }, async () => {
  for (const pair of [['reactivate', 'deactivate'], ['deactivate', 'reactivate'], ['reactivate', 'reactivate'],
    ['reactivate', 'login'], ['login', 'reactivate'], ['reactivate', 'logout']]) {
    const target = await fixture('reader'), old = await open(target);
    await setAccount(target.id, { isActive: false });
    const runner = db.createQueryRunner(), pending = [];
    const run = operation => operation === 'login'
      ? post('/login', old, { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: target.username, password }) })
      : operation === 'logout' ? post('/logout', old)
        : ({ reactivate, deactivate })[operation](target.id, cookies.management);
    try {
      await runner.startTransaction();
      await runner.query('SELECT id FROM public.accounts WHERE id=$1 FOR NO KEY UPDATE', [target.id]);
      const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
      pending.push(run(pair[0]));
      const first = await waitsFor(pid); assert.ok(first, pair.join('/') + ': first request blocked');
      pending.push(run(pair[1]));
      if (pair[1] === 'logout') assert.equal((await pending[1]).status, 204, 'target logout can finish while reactivation waits');
      else assert.ok(await waitsFor(first), 'second request blocked on the first');
      await runner.commitTransaction();
      const responses = await Promise.all(pending);
      assert.deepEqual(responses.map(r => r.status), pair[0] === 'login' ? [401, 204] : pair[1] === 'login' ? [204, 200] : [204, 204]);
      assert.equal(await isActive(target.id), pair[1] !== 'deactivate');
      assert.equal(await statusOf(old), 401);
      if (pair[1] === 'login') assert.equal(await statusOf(responses[1].headers.get('set-cookie').split(';')[0]), 200);
      const transitions = await history(actors.management.id, 'reactivated');
      assert.equal(transitions.filter(row => row.target_id === target.id).length, 1);
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await Promise.allSettled(pending); await runner.release();
    }
  }
});

test('idempotent reactivation races with target logout that revokes a live session and records its event', { timeout: 15000 }, async () => {
  const target = await fixture('reader'), cookie = await open(target);
  const sessionId = decodeJwt(cookie.split('=')[1]).jti;
  const runner = db.createQueryRunner(), pending = [];
  assert.equal(await statusOf(cookie), 200);
  assert.equal((await db.getRepository(AuthSession).findOneByOrFail({ id: sessionId })).revokedAt, null);
  try {
    await runner.startTransaction();
    await runner.query('SELECT id FROM public.accounts WHERE id=$1 FOR NO KEY UPDATE', [target.id]);
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    pending.push(reactivate(target.id, cookies.management));
    const blocked = await waitsFor(pid);
    assert.ok(blocked, 'reactivation must wait at the account lock barrier');
    pending.push(post('/logout', cookie));
    assert.equal((await pending[1]).status, 204, 'live target logout completes while reactivation waits');
    assert.ok((await db.getRepository(AuthSession).findOneByOrFail({ id: sessionId })).revokedAt);
    assert.deepEqual(await db.query("SELECT kind FROM public.auth_events WHERE account_id=$1 AND kind='logout'", [target.id]), [{ kind: 'logout' }]);
    assert.ok((await db.query('SELECT pg_blocking_pids($1) AS blockers', [blocked]))[0].blockers.includes(pid),
      'reactivation is still blocked after logout commits');
    await runner.commitTransaction();
    assert.equal((await pending[0]).status, 204);
    assert.equal(await isActive(target.id), true);
    assert.equal(await statusOf(cookie), 401);
    assert.deepEqual(await db.query('SELECT id FROM public.account_deactivation_events WHERE target_id=$1', [target.id]), []);
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await Promise.allSettled(pending); await runner.release();
  }
});

test('reactivation migration preserves original events and IDs across up/down/up and enforces outcome/target constraints', async () => {
  const runner = db.createQueryRunner(), migration = new AccountReactivationEvents1796860800000();
  const actor = actors.management.id, target = targets.reader.id;
  try {
    await runner.startTransaction();
    const insert = (outcome, id) => runner.query('INSERT INTO public.account_deactivation_events (actor_id, target_id, outcome) VALUES ($1,$2,$3) RETURNING id', [actor, id, outcome]);
    const rejects = async (outcome, id) => {
      await runner.query('SAVEPOINT invalid_event');
      try { await assert.rejects(insert(outcome, id), error => error.driverError?.code === '23514'
        && error.driverError.constraint === 'account_deactivation_events_check'); }
      finally { await runner.query('ROLLBACK TO SAVEPOINT invalid_event'); }
    };
    const events = () => runner.query('SELECT * FROM public.account_deactivation_events ORDER BY id');
    const validated = async () => (await runner.query("SELECT convalidated FROM pg_constraint WHERE conrelid='public.account_deactivation_events'::regclass AND conname='account_deactivation_events_check'"))[0].convalidated;
    await insert('deactivated', target); await insert('denied', null); await insert('reactivated', target);
    const original = await events();
    assert.equal(await validated(), true);
    for (const [outcome, id] of [['reactivated', null], ['deactivated', null], ['denied', target], ['unknown', null]]) await rejects(outcome, id);
    await migration.down(runner);
    assert.deepEqual(await events(), original);
    assert.equal(await validated(), false);
    await rejects('reactivated', target);
    await rejects('deactivated', null); await rejects('denied', target);
    await insert('deactivated', target); await insert('denied', null);
    const afterDown = await events();
    await migration.up(runner);
    assert.deepEqual(await events(), afterDown);
    assert.equal(await validated(), true);
    const [fresh] = await insert('reactivated', target);
    const afterUp = await events();
    assert.equal(afterUp.length, afterDown.length + 1);
    assert.deepEqual(afterUp.filter(row => row.id !== fresh.id), afterDown);
    await rejects('reactivated', null); await rejects('denied', target);
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
  }
});

test('current active managers determine the last-manager invariant across races and role changes', async () => {
  // This global invariant needs a disposable database. Only adjust this suite's own records.
  await db.query("UPDATE public.accounts SET role='reader' WHERE id=ANY($1::int[]) AND role='management'", [ids]);
  assert.equal(await db.getRepository(Account).countBy({ role: 'management', isActive: true }), 0,
    'Use an empty disposable TEST_DATABASE_URL for the last-manager tests.');
  const a = await fixture('management'), b = await fixture('management'), inactive = await fixture('management');
  await setAccount(inactive.id, { isActive: false });
  // Use the real login service for repeated fixture sessions without consuming the HTTP IP quota.
  const { AuthService } = await import('../../dist/auth/auth.service.js');
  const open = async user => '__Host-omega_session=' + (await app.get(AuthService).login(user.username, password, null)).token;
  const countManagers = () => db.getRepository(Account).countBy({ role: 'management', isActive: true });
  const conflict = async response => {
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { code: 'LAST_ACTIVE_MANAGER', message: 'At least one management account must remain active.' });
  };
  let ca = await open(a), cb = await open(b);
  const pair = await Promise.all([deactivate(a.id, ca), deactivate(b.id, cb)]);
  assert.deepEqual(pair.map(r => r.status).sort(), [204, 409]);
  assert.equal(await countManagers(), 1);
  const survivor = pair[0].status === 409 ? a : b;
  const loser = survivor === a ? b : a;
  const survivorCookie = survivor === a ? ca : cb;
  const otherDevice = await open(survivor);
  const successCount = (await history(survivor.id, 'deactivated')).length;
  await conflict(await deactivate(survivor.id, survivorCookie));
  assert.equal((await history(survivor.id, 'deactivated')).length, successCount);
  assert.equal(await statusOf(otherDevice), 200);
  assert.equal(await statusOf(survivorCookie), 200);
  assert.equal(await isActive(survivor.id), true);
  assert.equal(await statusOf(survivor === a ? cb : ca), 401);

  await setAccount(loser.id, { isActive: true });
  ca = await open(a); cb = await open(b);
  const sameTarget = await Promise.all([deactivate(a.id, ca), deactivate(a.id, cb)]);
  assert.ok([204, 401].includes(sameTarget[0].status));
  assert.equal(sameTarget[1].status, 204);
  assert.equal(await countManagers(), 1);
  assert.equal(await statusOf(cb), 200);
  await setAccount(a.id, { isActive: true });
  ca = await open(a);
  const demoted = await fixture('management');
  const staleManager = await open(demoted);
  await setAccount(demoted.id, { role: 'reader' });
  const mixed = await Promise.all([deactivate(a.id, ca), deactivate(b.id, staleManager)]);
  assert.deepEqual(mixed.map(r => r.status).sort(), [204, 409]);
  assert.equal(await countManagers(), 1);
  const last = await isActive(a.id) ? a : b;
  await conflict(await deactivate(last.id, staleManager));
  assert.equal(await statusOf(last === a ? ca : cb), 200);
  assert.equal(await statusOf(staleManager), 200);

  await setAccount(a.id, { isActive: true }); await setAccount(b.id, { isActive: true });
  ca = await open(a);
  const runner = db.createQueryRunner();
  await runner.connect();
  try {
    await runner.startTransaction();
    await runner.manager.update(Account, b.id, { role: 'reader' });
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    const pending = deactivate(a.id, ca);
    const blocked = await waitsFor(pid);
    await runner.commitTransaction();
    await conflict(await pending);
    assert.ok(blocked);
    assert.equal(await isActive(a.id), true);
    assert.equal(await statusOf(ca), 200);

    await runner.startTransaction();
    await runner.manager.update(Account, b.id, { role: 'management' });
    await conflict(await deactivate(a.id, ca));
    await runner.commitTransaction();
    assert.equal((await deactivate(a.id, ca)).status, 204);
    assert.equal(await countManagers(), 1);
    assert.equal(await statusOf(ca), 401);
    await setAccount(b.id, { role: 'reader' });
    await conflict(await deactivate(demoted.id, staleManager));
    assert.equal(await isActive(demoted.id), true);
    assert.equal(await statusOf(staleManager), 200);
    await setAccount(b.id, { role: 'management' });
    assert.equal((await deactivate(demoted.id, staleManager)).status, 204);
    assert.equal(await countManagers(), 1);
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
  }
});
