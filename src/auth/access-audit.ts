import type { EntityManager } from 'typeorm';
import type { AuditOutboxService } from '../audit/audit-outbox.service';

type EventRow = { id: string; occurred_at: Date };
type Authentication = { kind: 'login_failed'; accountId: number | null }
  | { kind: 'login_succeeded' | 'logout' | 'account_locked'; accountId: number };
type AccountChange = { targetId: number } | { reason: 'FORBIDDEN' | 'NOT_FOUND' | 'LAST_ACTIVE_MANAGER' };

export async function recordAuthentication(manager: EntityManager, outbox: AuditOutboxService, event: Authentication) {
  const [row]: EventRow[] = await manager.query(`INSERT INTO public.auth_events (kind, account_id)
    VALUES ($1, $2) RETURNING id, occurred_at`, [event.kind, event.accountId]);
  const record = { eventId: row.id, occurredAt: row.occurred_at, module: 'auth', entity: 'account', recordId: event.accountId } as const;
  if (event.kind === 'login_failed') {
    await outbox.insert(manager, { ...record, action: 'auth.login_failed', actor: { kind: 'system' },
      outcome: 'failure', details: { reason: 'invalid_credentials' } });
  } else if (event.kind === 'account_locked') {
    await outbox.insert(manager, { ...record, recordId: event.accountId, action: 'auth.account_locked',
      actor: { kind: 'system' }, outcome: 'success', details: {} });
  } else {
    await outbox.insert(manager, { ...record, recordId: event.accountId, action: `auth.${event.kind}`,
      actor: { kind: 'user', userId: event.accountId }, outcome: 'success', details: {} });
  }
}

export async function recordAccountChange(manager: EntityManager, outbox: AuditOutboxService,
  operation: 'deactivate' | 'reactivate', actorId: number, change: AccountChange) {
  const succeeded = 'targetId' in change;
  const [row]: EventRow[] = await manager.query(`INSERT INTO public.account_deactivation_events (actor_id, target_id, outcome)
    VALUES ($1, $2, $3) RETURNING id, occurred_at`, [actorId, succeeded ? change.targetId : null,
    succeeded ? `${operation}d` : 'denied']);
  const record = { eventId: row.id, occurredAt: row.occurred_at, module: 'auth', entity: 'account',
    actor: { kind: 'user', userId: actorId } } as const;
  if (succeeded) {
    await outbox.insert(manager, { ...record, action: `auth.account_${operation}`, recordId: change.targetId,
      outcome: 'success', details: {} });
  } else {
    await outbox.insert(manager, { ...record, action: 'auth.account_change_denied', recordId: null,
      outcome: 'failure', details: { operation, reason: change.reason } });
  }
}
