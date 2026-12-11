import { type EntityManager, IsNull } from 'typeorm';
import type { AuditOutboxService } from '../audit/audit-outbox.service';
import { recordAccountChange } from './access-audit';
import { Account } from './account.entity';
import { activeSession } from './active-session';
import { AuthSession } from './session.entity';
import type { SessionIdentity } from './session-token';

export async function reactivateAccount(manager: EntityManager, outbox: AuditOutboxService, identity: SessionIdentity, rawId: string) {
  const snapshot = await manager.findOne(AuthSession, {
    select: { roleAtLogin: true }, where: { ...identity, revokedAt: IsNull() },
  });
  const targetId = Number(rawId);
  const validId = /^[1-9]\d{0,9}$/.test(rawId) && targetId <= 2147483647;
  const where = [{ id: identity.accountId }];
  if (validId && snapshot?.roleAtLogin === 'management') where.push({ id: targetId });
  // Match deactivation's account lock order, then recheck the actor's live session.
  const rows = await manager.find(Account, { where, order: { id: 'ASC' }, lock: { mode: 'for_no_key_update' } });
  const { user } = await activeSession(manager, identity, rows.find(row => row.id === identity.accountId), false);
  const target = rows.find(row => row.id === targetId);
  const failure = user.role !== 'management' ? 'FORBIDDEN'
    : !validId || !target || snapshot?.roleAtLogin !== user.role ? 'NOT_FOUND' : undefined;
  if (failure) {
    await recordAccountChange(manager, outbox, 'reactivate', user.id, { reason: failure });
    return failure;
  }
  if (target && !target.isActive) {
    // Preserve the temporary lock and all session revocations; a fresh login is required.
    await manager.update(Account, targetId, { isActive: true });
    await recordAccountChange(manager, outbox, 'reactivate', user.id, { targetId });
  }
}
