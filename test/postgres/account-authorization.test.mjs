import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { hash } from 'argon2';
import { decodeJwt, SignJWT } from 'jose';
import { EntityManager } from 'typeorm';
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
  }, body: options.body });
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
      const res = await deactivate(value, cookie);
      assert.equal(res.status, 401);
      assert.equal((await res.json()).code, 'SESSION_REQUIRED');
    }
  }
  assert.equal(await isActive(id), true);
  assert.equal((await history(actors.management.id, 'deactivated')).length, before.length);
});

async function waitsFor(pid) {
  for (let i = 0; i < 100; i++) {
    const [waiting] = await db.query('SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid]);
    if (waiting) return waiting.pid;
    await setTimeout(20);
  }
}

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

test('revocation or idle expiry while waiting for the target prevents the write', async () => {
  const target = await fixture('reader');
  for (const change of [{ revokedAt: new Date() }, { startedAt: new Date(Date.now() - 3600000),
    lastActivityAt: new Date(Date.now() - 31 * 60000) }]) {
    const cookie = await login(actors.management);
    const id = decodeJwt(cookie.split('=')[1]).jti;
    const runner = db.createQueryRunner();
    await runner.connect();
    try {
      await runner.startTransaction();
      await runner.manager.findOneOrFail(Account, { where: { id: target.id }, lock: { mode: 'pessimistic_write' } });
      const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
      const pending = deactivate(target.id, cookie);
      const blocked = await waitsFor(pid);
      // Use the current time after issuing this session.
      if (change.revokedAt) change.revokedAt = new Date();
      await db.getRepository(AuthSession).update(id, change);
      await runner.commitTransaction();
      assert.equal((await pending).status, 401);
      assert.ok(blocked);
      assert.equal(await isActive(target.id), true);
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
  const response = await deactivate(target.id, cookies.management);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { code: 'INTERNAL_ERROR', message: 'The server could not complete the request.' });
  assert.equal(await isActive(target.id), true);
  assert.equal(await statusOf(cookie), 200);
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
