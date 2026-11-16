import { type EntityManager, IsNull } from 'typeorm';
import { Account } from './account.entity';
import { AuthError } from './auth.error';
import { AuthSession } from './session.entity';
import type { SessionIdentity } from './session-token';
import { sessionView } from './session-view';

export async function databaseTime(manager: EntityManager): Promise<Date> {
  const [row] = await manager.query('SELECT clock_timestamp() AS now');
  return row.now;
}

// The caller holds the account row lock until the protected operation finishes.
export async function activeSession(manager: EntityManager, identity: SessionIdentity,
  account: Account | undefined | null, activity: boolean) {
  if (!account?.isActive || account.id !== identity.accountId) throw new AuthError('SESSION_REQUIRED');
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
    return sessionView(account, session);
  }
  return view;
}
