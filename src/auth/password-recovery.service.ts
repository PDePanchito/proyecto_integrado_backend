import { Injectable } from '@nestjs/common';
import { hash } from 'argon2';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { IsNull } from 'typeorm';
import { z } from 'zod';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { DatabaseService } from '../database/database.service';
import { RequestValidationError } from '../http/request-validation.error';
import { Account } from './account.entity';
import { activeSession, databaseTime } from './active-session';
import { AuthError } from './auth.error';
import { AuthSession } from './session.entity';
import type { SessionIdentity } from './session-token';

const minutes = 15;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const passwordInput = z.strictObject({
  token: z.string().regex(tokenPattern),
  newPassword: z.string().min(15).max(128).refine(value => Boolean(value.trim()) && !value.includes('\u0000')),
});
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

@Injectable()
export class PasswordRecoveryService {
  constructor(private readonly database: DatabaseService, private readonly outbox: AuditOutboxService) {}

  async issue(identity: SessionIdentity | null, rawId: string) {
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    const targetId = Number(rawId);
    const validId = /^[1-9]\d{0,9}$/.test(rawId) && targetId <= 2147483647;
    const db = await this.database.get();
    return db.transaction(async manager => {
      const session = await manager.findOne(AuthSession, {
        select: { roleAtLogin: true }, where: { ...identity, revokedAt: IsNull() },
      });
      const where = [{ id: identity.accountId }];
      if (validId && targetId !== identity.accountId && session?.roleAtLogin === 'management') where.push({ id: targetId });
      // Status changes and recovery lock accounts before touching the session or a recovery grant.
      const accounts = await manager.find(Account, {
        where, order: { id: 'ASC' }, lock: { mode: 'for_no_key_update' },
        select: { id: true, role: true, displayName: true, isActive: true, verifiedWorkPhone: true },
      });
      const actor = accounts.find(account => account.id === identity.accountId);
      const { user } = await activeSession(manager, identity, actor, false);
      if (user.role !== 'management' || actor?.role !== 'management' || targetId === user.id) {
        throw new AuthError('FORBIDDEN');
      }
      const target = accounts.find(account => account.id === targetId);
      if (!validId || !target?.isActive) throw new AuthError('NOT_FOUND');
      if (!target.verifiedWorkPhone) throw new AuthError('RECOVERY_CONTACT_MISSING');
      const token = randomBytes(32).toString('base64url');
      const now = await databaseTime(manager);
      const expiresAt = new Date(now.getTime() + minutes * 60_000);
      await manager.query(`INSERT INTO public.account_password_recovery (account_id, token_hash, expires_at)
        VALUES ($1, $2, $3) ON CONFLICT (account_id)
        DO UPDATE SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at`,
      [target.id, digest(token), expiresAt]);
      await this.outbox.insert(manager, {
        eventId: randomUUID(), occurredAt: now, module: 'auth', entity: 'account',
        action: 'auth.password_recovery_issued', actor: { kind: 'user', userId: user.id },
        recordId: target.id, outcome: 'success', details: {},
      });
      return { token, expiresAt, workPhone: target.verifiedWorkPhone };
    });
  }

  async complete(body: unknown) {
    const input = passwordInput.safeParse(body);
    if (!input.success) {
      if (input.error.issues.some(issue => issue.path[0] === 'token')) throw new AuthError('RECOVERY_LINK_INVALID');
      throw new RequestValidationError(input.error.issues.map(issue => ({
        field: issue.path[0] === 'newPassword' ? 'body.newPassword' : 'body',
        code: issue.code === 'unrecognized_keys' ? 'UNEXPECTED_PARAMETER' : 'INVALID_FORMAT',
      })));
    }
    const tokenHash = digest(input.data.token);
    const db = await this.database.get();
    const [grant]: { account_id: number }[] = await db.query(`SELECT account_id
      FROM public.account_password_recovery WHERE token_hash=$1 AND expires_at > clock_timestamp()`, [tokenHash]);
    if (!grant) throw new AuthError('RECOVERY_LINK_INVALID');
    // Match the cost used for Omega passwords and the sign-in dummy hash.
    const passwordHash = await hash(input.data.newPassword, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
    await db.transaction(async manager => {
      const account = await manager.findOne(Account, {
        where: { id: grant.account_id }, lock: { mode: 'for_no_key_update' },
      });
      if (!account?.isActive) throw new AuthError('RECOVERY_LINK_INVALID');
      const [consumed]: { account_id: number }[] = await manager.query(`WITH consumed AS (
        DELETE FROM public.account_password_recovery
        WHERE account_id=$1 AND token_hash=$2 AND expires_at > clock_timestamp() RETURNING account_id
      ) SELECT account_id FROM consumed`, [account.id, tokenHash]);
      if (!consumed) throw new AuthError('RECOVERY_LINK_INVALID');
      const now = await databaseTime(manager);
      await manager.update(Account, account.id, { passwordHash, failedAttempts: 0, lockedUntil: null });
      await manager.update(AuthSession, { accountId: account.id, revokedAt: IsNull() }, { revokedAt: now });
      await this.outbox.insert(manager, {
        eventId: randomUUID(), occurredAt: now, module: 'auth', entity: 'account',
        action: 'auth.password_recovery_completed', actor: { kind: 'system' },
        recordId: account.id, outcome: 'success', details: {},
      });
    });
  }
}
