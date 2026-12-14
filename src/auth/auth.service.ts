import { Injectable } from '@nestjs/common';
import { verify } from 'argon2';
import { randomUUID } from 'node:crypto';
import { type EntityManager, IsNull } from 'typeorm';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { DatabaseService } from '../database/database.service';
import { recordAuthentication } from './access-audit';
import { Account } from './account.entity';
import { accountDirectoryPagination } from './account-directory';
import { activeSession, databaseTime } from './active-session';
import { deactivateAccount } from './deactivate-account';
import { reactivateAccount } from './reactivate-account';
import { AuthError } from './auth.error';
import { AuthSession } from './session.entity';
import { type SessionIdentity, signSession } from './session-token';
import { sessionView } from './session-view';

// A valid PHC record with the same cost as the synthetic account fixtures.
const dummyHash = '$argon2id$v=19$m=19456,t=2,p=1$c3ludGhldGljc2FsdDEyMw$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

async function revoke(manager: EntityManager, outbox: AuditOutboxService, identity: SessionIdentity | null) {
  if (!identity) return;
  const result = await manager.update(AuthSession, { ...identity, revokedAt: IsNull() },
    { revokedAt: () => 'clock_timestamp()' });
  if (result.affected) await recordAuthentication(manager, outbox, { kind: 'logout', accountId: identity.accountId });
}

@Injectable()
export class AuthService {
  constructor(private readonly connection: DatabaseService, private readonly outbox: AuditOutboxService) {}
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
        await recordAuthentication(manager, this.outbox, { kind: 'login_failed', accountId: account?.id ?? null });
        return null;
      }
      const failures = account.lockedUntil ? 0 : account.failedAttempts;
      if (failures === 5 || !matches) {
        const startsLock = failures === 5;
        await manager.update(Account, account.id, {
          failedAttempts: startsLock ? 5 : failures + 1,
          lockedUntil: startsLock ? new Date(now.getTime() + 15 * 60_000) : null,
        });
        await recordAuthentication(manager, this.outbox, { kind: 'login_failed', accountId: account.id });
        if (startsLock) await recordAuthentication(manager, this.outbox, { kind: 'account_locked', accountId: account.id });
        return null;
      }
      await manager.update(Account, account.id, { failedAttempts: 0, lockedUntil: null });
      await revoke(manager, this.outbox, previous);
      const session = manager.create(AuthSession, {
        id: randomUUID(), accountId: account.id, roleAtLogin: account.role, startedAt: now, lastActivityAt: now,
      });
      await manager.insert(AuthSession, session);
      await recordAuthentication(manager, this.outbox, { kind: 'login_succeeded', accountId: account.id });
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

  async listAccounts(identity: SessionIdentity | null, query: unknown) {
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    const db = await this.database();
    // A lock acquired after an activity update or logout must see the current session row.
    return db.transaction('READ COMMITTED', async manager => {
      const account = await manager.findOne(Account, {
        where: { id: identity.accountId, isActive: true }, lock: { mode: 'pessimistic_read' },
      });
      const { user } = await activeSession(manager, identity, account, false);
      if (user.role !== 'management') throw new AuthError('FORBIDDEN');
      const { limit, offset } = accountDirectoryPagination(query);
      const [accounts, total] = await manager.findAndCount(Account, {
        select: { id: true, username: true, displayName: true, role: true, isActive: true, verifiedWorkPhone: true },
        order: { id: 'ASC' }, take: limit, skip: offset,
      });
      const items = accounts.map(({ id, username, displayName, role, isActive, verifiedWorkPhone }) =>
        ({ id, username, displayName, role, isActive, recoveryAvailable: isActive && Boolean(verifiedWorkPhone) }));
      return { items, total, limit, offset };
    });
  }

  async deactivateAccount(identity: SessionIdentity | null, targetId: string) {
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    const db = await this.database();
    const failure = await db.transaction(manager => deactivateAccount(manager, this.outbox, identity, targetId));
    if (failure) throw new AuthError(failure);
  }

  async logout(identity: SessionIdentity | null) {
    if (identity) await (await this.database()).transaction(manager => revoke(manager, this.outbox, identity));
  }

  async reactivateAccount(identity: SessionIdentity | null, targetId: string) {
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    const db = await this.database();
    const failure = await db.transaction(manager => reactivateAccount(manager, this.outbox, identity, targetId));
    if (failure) throw new AuthError(failure);
  }
}
