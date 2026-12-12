import type { Account } from './account.entity';
import type { AuthSession } from './session.entity';

export const idleMinutes = 30;
export const sessionHours = 8;

export function sessionView(account: Account, session: AuthSession) {
  const expiresAt = new Date(session.startedAt.getTime() + sessionHours * 60 * 60_000);
  const idleExpiresAt = new Date(Math.min(session.lastActivityAt.getTime() + idleMinutes * 60_000, expiresAt.getTime()));
  return {
    user: { id: account.id, displayName: account.displayName, role: session.roleAtLogin },
    expiresAt, idleExpiresAt,
  };
}
