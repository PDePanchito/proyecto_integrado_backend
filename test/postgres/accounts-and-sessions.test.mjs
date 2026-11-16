import assert from 'node:assert/strict';
import { argon2Sync, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthSession } from '../../dist/auth/session.entity.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';

function syntheticPasswordHash() {
  const nonce = randomBytes(16);
  const tag = argon2Sync('argon2id', {
    message: randomBytes(24), nonce, memory: 19456, passes: 2, parallelism: 1, tagLength: 32,
  });
  const encode = (bytes) => bytes.toString('base64').replace(/=+$/, '');
  return `$argon2id$v=19$m=19456,t=2,p=1$${encode(nonce)}$${encode(tag)}`;
}

test('account and per-device session state survives reconnection', async () => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url, 'Set TEST_DATABASE_URL to a dedicated PostgreSQL database.');
  const run = randomUUID();
  const roles = ['management', 'finance', 'warehouse', 'supervisor', 'reader', 'technician', 'technician'];
  const fixtures = roles.map((role, i) => ({
    username: `Demo.${run}.${i}`, displayName: `QA ${role} ${i}`, role, passwordHash: syntheticPasswordHash(),
  }));
  const db = await createPostgresDataSource(url).initialize();
  const accountIds = [];
  const sessions = [randomUUID(), randomUUID()];
  try {
    await db.runMigrations();
    const accounts = db.getRepository(Account);
    const logins = db.getRepository(AuthSession);
    const saved = await accounts.save(fixtures);
    accountIds.push(...saved.map((account) => account.id));
    const technician = saved.at(-1);
    const duplicate = { ...fixtures.at(-1), username: ` \t${technician.username.toUpperCase()}\n`, id: undefined };
    await assert.rejects(accounts.insert(duplicate), (e) => e.driverError?.code === '23505');
    for (const [change, code] of [
      [{ username: ' \t' }, '23514'], [{ passwordHash: 'plain synthetic text' }, '23514'],
      [{ role: 'unrecognized' }, '22P02'], [{ failedAttempts: -1 }, '23514'],
    ]) {
      await assert.rejects(accounts.insert({
        username: randomUUID(), displayName: 'QA', role: 'reader', passwordHash: fixtures[0].passwordHash, ...change,
      }), (e) => e.driverError?.code === code);
    }
    const [first, second] = sessions;
    await logins.insert({ id: first, accountId: technician.id, roleAtLogin: technician.role });
    await accounts.update(technician.id, { role: 'supervisor' });
    await logins.insert({ id: second, accountId: technician.id, roleAtLogin: 'supervisor' });
    await logins.update(first, { revokedAt: () => 'CURRENT_TIMESTAMP' });
    await assert.rejects(accounts.delete(technician.id), (e) =>
      ['23001', '23503'].includes(e.driverError?.code) && e.driverError?.constraint === 'auth_sessions_account_id_fkey');
    await assert.rejects(logins.update(second, { lastActivityAt: new Date(0) }), (e) => e.driverError?.code === '23514');
    await db.destroy();

    await db.initialize();
    const account = await db.getRepository(Account).findOneByOrFail({
      usernameKey: technician.username.toLowerCase(),
    });
    assert.equal(account.id, technician.id);
    assert.equal(account.role, 'supervisor');
    assert.equal(account.isActive, true);
    assert.equal(account.failedAttempts, 0);
    assert.equal(account.lockedUntil, null);
    assert.equal(account.passwordHash, undefined);
    const history = db.getRepository(AuthSession);
    const revoked = await history.findOneByOrFail({ id: first });
    assert.equal(revoked.roleAtLogin, 'technician');
    assert.ok(revoked.revokedAt instanceof Date);
    const active = await history.findOneByOrFail({ id: second });
    assert.equal(active.roleAtLogin, 'supervisor');
    assert.equal(active.accountId, account.id);
    assert.equal(active.revokedAt, null);
    assert.deepEqual(active.lastActivityAt, active.startedAt);
  } finally {
    if (!db.isInitialized) await db.initialize();
    try {
      if (accountIds.length) {
        await db.getRepository(AuthSession).delete(sessions);
        await db.getRepository(Account).delete(accountIds);
      }
    } finally {
      await db.destroy();
    }
  }
});
