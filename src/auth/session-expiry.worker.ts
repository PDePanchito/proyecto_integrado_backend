import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { DatabaseService } from '../database/database.service';
import { idleMinutes, sessionHours } from './session-view';

const idleDeadline = `(last_activity_at AT TIME ZONE 'UTC') + interval '${idleMinutes} minutes'`;
const absoluteDeadline = `(started_at AT TIME ZONE 'UTC') + interval '${sessionHours} hours'`;
// Keep the predicate and deadline expression aligned with auth_sessions_due_expiry_idx.
const deadline = `LEAST(${idleDeadline}, ${absoluteDeadline})`;
type ExpiredSession = { account_id: number; occurred_at: Date; reason: 'absolute' | 'idle' };

@Injectable()
export class SessionExpiryWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SessionExpiryWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private inFlight?: Promise<void>;
  private stopped = false;

  constructor(private readonly database: DatabaseService, private readonly outbox: AuditOutboxService) {}

  onModuleInit(): void {
    if (!process.env.DATABASE_URL?.trim() || this.stopped || this.timer) return;
    this.timer = setInterval(() => { void this.sweep(); }, 60_000);
    this.timer.unref();
  }

  sweep(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.inFlight ??= this.enqueueExpiredSessions().catch(() => {
      this.logger.error({ code: 'AUTH_SESSION_EXPIRY_DEFERRED' });
    }).finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  private async enqueueExpiredSessions(): Promise<void> {
    const database = await this.database.get();
    await database.transaction(async manager => {
      // The session lock serializes the claim with activity and logout. A revocation after
      // the deadline still represents a session that reached expiry before it was revoked.
      const expired: ExpiredSession[] = await manager.query(`WITH due AS (
        SELECT id, ${deadline} AT TIME ZONE 'UTC' AS occurred_at,
          CASE WHEN ${absoluteDeadline} <= ${idleDeadline} THEN 'absolute' ELSE 'idle' END AS reason
        FROM public.auth_sessions
        WHERE expiry_audited_at IS NULL AND (revoked_at IS NULL OR (revoked_at AT TIME ZONE 'UTC') >= ${deadline})
          AND ${deadline} <= (statement_timestamp() AT TIME ZONE 'UTC')
        ORDER BY ${deadline}, id LIMIT 100 FOR UPDATE SKIP LOCKED
      ), claimed AS (
        UPDATE public.auth_sessions AS sessions SET expiry_audited_at = statement_timestamp()
        FROM due WHERE sessions.id = due.id
        RETURNING sessions.account_id, due.occurred_at, due.reason
      ) SELECT account_id, occurred_at, reason FROM claimed`);
      await this.outbox.insertMany(manager, expired.map(session => ({
        eventId: randomUUID(), occurredAt: session.occurred_at, actor: { kind: 'system' },
        module: 'auth', entity: 'account', action: 'auth.session_expired', recordId: session.account_id,
        outcome: 'success', details: { reason: session.reason },
      })));
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.inFlight;
  }
}
