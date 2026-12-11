import { Injectable } from '@nestjs/common';
import { verify } from 'argon2';
import { randomUUID } from 'node:crypto';
import { type EntityManager, IsNull } from 'typeorm';
import { DatabaseService } from '../database/database.service';
import { Account } from './account.entity';
import { activeSession, databaseTime } from './active-session';
import { deactivateAccount } from './deactivate-account';
import { reactivateAccount } from './reactivate-account';
import { AuthError } from './auth.error';
import { AuthSession } from './session.entity';
import { type SessionIdentity, signSession } from './session-token';
import { sessionView } from './session-view';

// A valid PHC record with the same cost as the synthetic account fixtures.
const dummyHash = '$argon2id$v=19$m=19456,t=2,p=1$c3ludGhldGljc2FsdDEyMw$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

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
export class AuthService {
  constructor(private readonly connection: DatabaseService) {}
  private database() { return this.connection.get(); }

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
      return activeSession(manager, identity, account, activity);
    });
  }

  async deactivateAccount(identity: SessionIdentity | null, targetId: string) {
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    const db = await this.database();
    const failure = await db.transaction(manager => deactivateAccount(manager, identity, targetId));
    if (failure) throw new AuthError(failure);
  }

  async logout(identity: SessionIdentity | null) {
    if (identity) await (await this.database()).transaction(manager => revoke(manager, identity));
  }

  async reactivateAccount(identity: SessionIdentity | null, targetId: string) {
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    const db = await this.database();
    const failure = await db.transaction(manager => reactivateAccount(manager, identity, targetId));
    if (failure) throw new AuthError(failure);
  }
}
