import type { Account } from './account.entity';
import type { AuthSession } from './session.entity';

export function sessionView(account: Account, session: AuthSession) {
  const expiresAt = new Date(session.startedAt.getTime() + 8 * 60 * 60_000);
  const idleExpiresAt = new Date(Math.min(session.lastActivityAt.getTime() + 30 * 60_000, expiresAt.getTime()));
  return {
    user: { id: account.id, displayName: account.displayName, role: session.roleAtLogin },
    expiresAt, idleExpiresAt,
  };
}
