import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { Account } from '../auth/account.entity';
import { activeSession } from '../auth/active-session';
import { AuthError } from '../auth/auth.error';
import { AuthService } from '../auth/auth.service';
import type { SessionIdentity } from '../auth/session-token';

type Operation = 'read' | 'write' | 'agenda';
function permit(role: string, operation: Operation, query: unknown = {}) {
  const keys = query && typeof query === 'object' ? Object.keys(query) : [];
  if (role !== 'management' && keys.some(k => ['supervisorId', 'technicianId', 'accountId'].includes(k))) throw new AuthError('FORBIDDEN');
  const allowed = operation === 'write' ? ['management'] : operation === 'agenda'
    ? ['management', 'supervisor', 'technician'] : ['management', 'finance', 'reader', 'supervisor', 'technician'];
  if (!allowed.includes(role)) throw new AuthError('FORBIDDEN');
}
@Injectable()
export class JobsAccessService {
  constructor(private readonly auth: AuthService) {}
  async authorize(identity: SessionIdentity | null, operation: Operation, query?: unknown) {
    const { user } = await this.auth.session(identity, false);
    permit(user.role, operation, query);
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    return { identity, role: user.role, id: user.id };
  }
  async lockAccounts(manager: EntityManager, actorId: number, targets: number[] = []) {
    // All requested accounts precede session/job/client locks, in a stable order.
    return manager.createQueryBuilder(Account, 'a').where('a.id IN (:...ids)', { ids: [...new Set([actorId, ...targets])].sort((a, b) => a - b) })
      .orderBy('a.id', 'ASC').setLock('pessimistic_read').getMany();
  }
  async revalidate(manager: EntityManager, identity: SessionIdentity, operation: Operation, query?: unknown) {
    const account = await manager.findOne(Account, { where: { id: identity.accountId }, lock: { mode: 'pessimistic_read' } });
    const { user } = await activeSession(manager, identity, account, false);
    permit(user.role, operation, query);
    return user;
  }
}
