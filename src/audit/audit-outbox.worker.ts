import { Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { DatabaseService } from '../database/database.service';
import { auditEventSchema } from './audit-event';
import { AuditError, auditErrorCodes } from './audit.error';
import type { AuditService } from './audit.service';

export interface AuditOutboxWorkerOptions {
  enabled?: boolean;
  intervalMs?: number;
  now?: () => Date;
}

type OutboxRow = { event_id: string; payload: Record<string, unknown>; attempts: number };

export class AuditOutboxWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuditOutboxWorker.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly now: () => Date;
  private timer?: ReturnType<typeof setInterval>;
  private inFlight?: Promise<void>;
  private stopped = false;

  constructor(private readonly database: Pick<DatabaseService, 'get'>,
    private readonly audit: Pick<AuditService, 'append'>, options: AuditOutboxWorkerOptions = {}) {
    this.enabled = options.enabled ?? Boolean(process.env.DATABASE_URL?.trim() && process.env.MONGODB_URI?.trim());
    this.intervalMs = options.intervalMs ?? 5000;
    this.now = options.now ?? (() => new Date());
  }

  onModuleInit(): void {
    if (!this.enabled || this.stopped || this.timer) return;
    void this.drain();
    this.timer = setInterval(() => { void this.drain(); }, this.intervalMs);
    this.timer.unref();
  }

  // All background failures are handled here, including connection/transaction failures.
  drain(): Promise<void> {
    if (!this.enabled || this.stopped) return Promise.resolve();
    this.inFlight ??= this.deliverDue().catch(() => {
      this.logger.error({ code: 'INTERNAL_ERROR' });
    }).finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  private async deliverDue(): Promise<void> {
    const db = await this.database.get();
    while (!this.stopped) {
      const found = await db.transaction(async manager => {
        const [row]: OutboxRow[] = await manager.query(`SELECT event_id, payload, attempts FROM public.audit_outbox
          WHERE next_attempt_at <= $1 ORDER BY next_attempt_at, event_id LIMIT 1 FOR UPDATE SKIP LOCKED`, [this.now()]);
        if (!row) return false;
        try {
          const event = auditEventSchema.safeParse({ ...row.payload,
            occurredAt: typeof row.payload.occurredAt === 'string' ? new Date(row.payload.occurredAt) : null });
          if (!event.success || event.data.eventId !== row.event_id) throw new AuditError('AUDIT_INVALID_EVENT');
          await this.audit.append(event.data);
        } catch (error) {
          const code = error instanceof AuditError && auditErrorCodes.includes(error.code) ? error.code : 'INTERNAL_ERROR';
          const attempts = row.attempts + 1;
          const delayMs = Math.min(300000, 5000 * 2 ** Math.min(row.attempts, 6));
          await manager.query(`UPDATE public.audit_outbox SET attempts = attempts + 1,
            next_attempt_at = $2, last_error_code = $3 WHERE event_id = $1`,
          [row.event_id, new Date(this.now().getTime() + delayMs), code]);
          this.logger.warn({ eventId: row.event_id, attempts, code });
          return true;
        }
        // A failure here rolls back the claim. Replaying append is safe after a crash.
        await manager.query('DELETE FROM public.audit_outbox WHERE event_id = $1', [row.event_id]);
        return true;
      });
      if (!found) return;
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.inFlight;
  }
}
