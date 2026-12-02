import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { Account } from '../auth/account.entity';
import { activeSession } from '../auth/active-session';
import { AuthError } from '../auth/auth.error';
import { AuthService } from '../auth/auth.service';
import type { SessionIdentity } from '../auth/session-token';

function management(role: string) {
  if (role !== 'management') throw new AuthError('FORBIDDEN');
}
@Injectable()
export class CostingAccessService {
  constructor(private readonly auth: AuthService) {}

  async authorize(identity: SessionIdentity | null) {
    const { user } = await this.auth.session(identity, false);
    management(user.role);
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    return identity;
  }

  async revalidate(manager: EntityManager, identity: SessionIdentity) {
    const account = await manager.findOne(Account, { where: { id: identity.accountId }, lock: { mode: 'pessimistic_read' } });
    const { user } = await activeSession(manager, identity, account, false);
    management(user.role);
  }
}
