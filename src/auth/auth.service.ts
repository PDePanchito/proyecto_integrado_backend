import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { verify } from 'argon2';
import { randomUUID } from 'node:crypto';
import { type DataSource, type EntityManager, IsNull } from 'typeorm';
import { createPostgresDataSource } from '../database/data-source';
import { Account } from './account.entity';
import { AuthError } from './auth.error';
import { AuthSession } from './session.entity';
import { type SessionIdentity, signSession } from './session-token';
import { sessionView } from './session-view';

// A valid PHC record with the same cost as the synthetic account fixtures.
const dummyHash = '$argon2id$v=19$m=19456,t=2,p=1$c3ludGhldGljc2FsdDEyMw$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

async function databaseTime(manager: EntityManager): Promise<Date> {
  const [row] = await manager.query('SELECT clock_timestamp() AS now');
  return row.now;
}

async function record(manager: EntityManager, kind: string, accountId: number | null) {
  await manager.query('INSERT INTO public.auth_events (kind, account_id) VALUES ($1, $2)', [kind, accountId]);
}

async function revoke(manager: EntityManager, identity: SessionIdentity | null) {
  if (!identity) return;
  const result = await manager.update(AuthSession, { ...identity, revokedAt: IsNull() },
    { revokedAt: () => 'clock_timestamp()' });
  if (result.affected) await record(manager, 'logout', identity.accountId);
}

@Injectable()
export class AuthService implements OnModuleDestroy {
  private connection?: Promise<DataSource>;
  private database() {
    this.connection ??= createPostgresDataSource(process.env.DATABASE_URL ?? '').initialize().catch(error => {
      this.connection = undefined;
      throw error;
    });
    return this.connection;
  }

  async onModuleDestroy() { await (await this.connection)?.destroy(); }

  async login(username: string, password: string, previous: SessionIdentity | null) {
    const db = await this.database();
    const result = await db.transaction(async manager => {
      const account = username.includes('\0') ? null : await manager.createQueryBuilder(Account, 'a').addSelect('a.passwordHash')
        .where('a.username_key = lower(:username)', { username }).setLock('pessimistic_write').getOne();
      const matches = await verify(account?.passwordHash ?? dummyHash, password);
      const now = await databaseTime(manager);
      const locked = account?.lockedUntil && account.lockedUntil > now;
      if (!account?.isActive || locked) {
        await record(manager, 'login_failed', account?.id ?? null);
        return null;
      }
      const failures = account.lockedUntil ? 0 : account.failedAttempts;
      if (failures === 5 || !matches) {
        const startsLock = failures === 5;
        await manager.update(Account, account.id, {
          failedAttempts: startsLock ? 5 : failures + 1,
          lockedUntil: startsLock ? new Date(now.getTime() + 15 * 60_000) : null,
        });
        await record(manager, 'login_failed', account.id);
        if (startsLock) await record(manager, 'account_locked', account.id);
        return null;
      }
      await manager.update(Account, account.id, { failedAttempts: 0, lockedUntil: null });
      await revoke(manager, previous);
      const session = manager.create(AuthSession, {
        id: randomUUID(), accountId: account.id, roleAtLogin: account.role, startedAt: now, lastActivityAt: now,
      });
      await manager.insert(AuthSession, session);
      await record(manager, 'login_succeeded', account.id);
      const view = sessionView(account, session);
      return { view, token: await signSession(session, view.expiresAt) };
    });
    if (!result) throw new AuthError('INVALID_CREDENTIALS');
    return result;
  }

  async session(identity: SessionIdentity | null, activity: boolean) {
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    const db = await this.database();
    return db.transaction(async manager => {
      const account = await manager.findOne(Account, {
        where: { id: identity.accountId, isActive: true }, lock: { mode: 'pessimistic_read' },
      });
      if (!account) throw new AuthError('SESSION_REQUIRED');
      const session = await manager.findOne(AuthSession, {
        where: { ...identity, revokedAt: IsNull() }, lock: { mode: activity ? 'pessimistic_write' : 'pessimistic_read' },
      });
      if (!session) throw new AuthError('SESSION_REQUIRED');
      const now = await databaseTime(manager);
      const view = sessionView(account, session);
      if (now >= view.idleExpiresAt) throw new AuthError('SESSION_REQUIRED');
      if (activity && now > session.lastActivityAt) {
        await manager.update(AuthSession, session.id, { lastActivityAt: now });
        session.lastActivityAt = now;
      }
      return sessionView(account, session);
    });
  }

  async logout(identity: SessionIdentity | null) {
    if (identity) await (await this.database()).transaction(manager => revoke(manager, identity));
  }
}
