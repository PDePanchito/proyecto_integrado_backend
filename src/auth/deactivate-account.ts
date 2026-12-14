import { type EntityManager, type FindOptionsWhere, In, IsNull } from 'typeorm';
import type { AuditOutboxService } from '../audit/audit-outbox.service';
import { recordAccountChange } from './access-audit';
import { Account } from './account.entity';
import type { AccountRole } from './account-role';
import { activeSession } from './active-session';
import { AuthSession } from './session.entity';
import type { SessionIdentity } from './session-token';

function targetScope(role: AccountRole | undefined, actor: number, target: number): FindOptionsWhere<Account> | undefined {
  if (role === 'management') return { id: target };
  if (role === 'finance' && actor !== target) {
    return { id: target, role: In<AccountRole>(['finance', 'warehouse', 'supervisor', 'technician', 'reader']) };
  }
}

export async function deactivateAccount(manager: EntityManager, outbox: AuditOutboxService, identity: SessionIdentity, rawId: string) {
  // Use the snapshot to narrow candidate rows. Check the live session after acquiring locks.
  const snapshot = await manager.findOne(AuthSession, {
    select: { roleAtLogin: true }, where: { ...identity, revokedAt: IsNull() },
  });
  const targetId = Number(rawId);
  const validId = /^[1-9]\d{0,9}$/.test(rawId) && targetId <= 2147483647;
  const scope = validId && targetScope(snapshot?.roleAtLogin, identity.accountId, targetId);
  const where: FindOptionsWhere<Account>[] = [{ id: identity.accountId }];
  if (scope) where.push(scope);
  // Lock possible survivors with the actor and target in one consistent order.
  // A manager counted here cannot be demoted or disabled before this transaction commits.
  if (scope && snapshot?.roleAtLogin === 'management') where.push({ role: 'management', isActive: true });
  // Serialize account changes while allowing logout to check its audit foreign key.
  const rows = await manager.find(Account, { where, order: { id: 'ASC' }, lock: { mode: 'for_no_key_update' } });
  const actor = rows.find(row => row.id === identity.accountId);
  const { user } = await activeSession(manager, identity, actor, false);
  const target = rows.find(row => row.id === targetId);
  async function deny(code: 'FORBIDDEN' | 'NOT_FOUND' | 'LAST_ACTIVE_MANAGER') {
    await recordAccountChange(manager, outbox, 'deactivate', user.id, { reason: code });
    return code;
  }
  if (user.role !== 'management' && user.role !== 'finance') return deny('FORBIDDEN');
  if (!scope || !target || snapshot?.roleAtLogin !== user.role) return deny('NOT_FOUND');
  if (target.isActive) {
    if (user.role === 'management' && (target.role === 'management' || user.id === target.id)) {
      const survivor = rows.some(row => row.id !== target.id && row.role === 'management' && row.isActive);
      if (!survivor) return deny('LAST_ACTIVE_MANAGER');
    }
    await manager.update(Account, target.id, { isActive: false });
    await manager.query('DELETE FROM public.account_password_recovery WHERE account_id = $1', [target.id]);
    await recordAccountChange(manager, outbox, 'deactivate', user.id, { targetId: target.id });
  }
}
