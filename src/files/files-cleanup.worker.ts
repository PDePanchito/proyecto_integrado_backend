import { Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type { AuditOutboxService } from '../audit/audit-outbox.service';
import { Account } from '../auth/account.entity';
import type { DatabaseService } from '../database/database.service';
import { Job } from '../jobs/job.entity';
import { File } from './file.entity';
import { lockFileKey } from './files-idempotency';
import { assertFileStorageKey, FilesStorage, FilesStorageError } from './storage/files-storage';
import { UnconfiguredFilesStorage } from './storage/unconfigured-files-storage';

export const FILES_CLEANUP_OPTIONS = Symbol('FILES_CLEANUP_OPTIONS');
export interface FilesCleanupWorkerOptions {
  enabled?: boolean;
  intervalMs?: number;
  now?: () => Date;
}
const retentionMs = 24 * 60 * 60 * 1000;
type Candidate = { id: number; uploaded_by: number; job_id: number | null; storage_key: string };

export class FilesCleanupWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FilesCleanupWorker.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly now: () => Date;
  private timer?: ReturnType<typeof setInterval>;
  private inFlight?: Promise<void>;
  private stopped = false;

  constructor(private readonly database: Pick<DatabaseService, 'get'>,
    private readonly storage: FilesStorage, private readonly outbox: Pick<AuditOutboxService, 'insert'>,
    options: FilesCleanupWorkerOptions = {}) {
    this.enabled = options.enabled ?? Boolean(process.env.DATABASE_URL?.trim());
    this.intervalMs = options.intervalMs ?? 60 * 60 * 1000;
    this.now = options.now ?? (() => new Date());
  }

  onModuleInit(): void {
    if (!this.enabled || this.stopped || this.timer) return;
    void this.sweep();
    this.timer = setInterval(() => { void this.sweep(); }, this.intervalMs);
    this.timer.unref();
  }

  sweep(): Promise<void> {
    if (!this.enabled || this.stopped) return Promise.resolve();
    this.inFlight ??= this.clean().catch(() => {
      this.logger.error({ code: 'INTERNAL_ERROR' });
    }).finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  private async attempt(action: () => Promise<void>): Promise<void> {
    try { await action(); }
    catch { this.logger.warn({ code: 'FILES_CLEANUP_DEFERRED' }); }
  }

  private async objectOperation<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = AbortSignal.timeout(30000);
    let abort: (() => void) | undefined;
    try {
      return await Promise.race([action(signal), new Promise<never>((_, reject) => {
        abort = () => reject(new FilesStorageError('STORAGE_UNAVAILABLE'));
        signal.addEventListener('abort', abort, { once: true });
      })]);
    } finally { if (abort) signal.removeEventListener('abort', abort); }
  }

  // Publication, attachment and cleanup share account -> job -> key -> file lock order.
  private async lockedFile(manager: EntityManager, candidate: Candidate): Promise<File | null> {
    await manager.query("SET LOCAL lock_timeout = '10s'");
    await manager.findOne(Account, { where: { id: candidate.uploaded_by }, lock: { mode: 'pessimistic_write' } });
    if (candidate.job_id !== null) await manager.findOne(Job, {
      where: { id: candidate.job_id }, lock: { mode: 'pessimistic_write' },
    });
    await lockFileKey(manager, candidate.storage_key);
    return manager.findOne(File, { where: { id: candidate.id }, lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' } });
  }

  private async clean(): Promise<void> {
    const db = await this.database.get();
    const cutoff = new Date(this.now().getTime() - retentionMs);
    // Scan in bounded pages; each failed item is retried on a later sweep.
    for (const phase of ['expire', 'remove'] as const) {
      if (phase === 'remove' && this.storage instanceof UnconfiguredFilesStorage) break;
      let afterId = 0;
      while (!this.stopped) {
        const candidates: Candidate[] = await db.query(`SELECT id, uploaded_by, job_id, storage_key FROM public.files
          WHERE id > $1 AND ${phase === 'expire'
    ? `deleted_at IS NULL AND job_id IS NULL AND sheet_id IS NULL AND immutable_at IS NULL
            AND created_at <= $2 AND NOT EXISTS (SELECT 1 FROM public.inventory_evidence_links WHERE attachment_id=files.id)`
    : `deleted_at IS NOT NULL AND storage_deleted_at IS NULL
            AND (deletion_reason='orphan_expired' OR deleted_at <= $2)`}
          ORDER BY id LIMIT 100`, [afterId, cutoff]);
        if (!candidates.length) break;
        for (const candidate of candidates) {
          if (this.stopped) return;
          afterId = candidate.id;
          await this.attempt(() => db.transaction(async manager => {
            const row = await this.lockedFile(manager, candidate);
            if (!row || row.immutableAt) return;
            if (phase === 'expire') {
              if (row.deletedAt || row.jobId !== null || row.sheetId !== null || row.createdAt > cutoff) return;
              const [used] = await manager.query('SELECT 1 FROM public.inventory_evidence_links WHERE attachment_id=$1 LIMIT 1', [row.id]);
              if (used) return;
              const deletedAt = this.now();
              await manager.update(File, row.id, { deletedAt, deletionReason: 'orphan_expired' });
              await this.outbox.insert(manager, {
                eventId: randomUUID(), occurredAt: deletedAt, actor: { kind: 'system' },
                module: 'files', entity: 'file', action: 'file.delete', recordId: row.id, outcome: 'success',
                details: { jobId: null, sheetId: null, reason: 'orphan_expired' },
              });
            } else {
              if (!row.deletedAt || row.storageDeletedAt
                || (row.deletionReason !== 'orphan_expired' && row.deletedAt > cutoff)) return;
              // Logical deletion has committed in an earlier transaction. A storage failure
              // leaves this row pending; acknowledging only after delete also survives crashes.
              await this.objectOperation(signal => this.storage.delete(row.storageKey, { signal }));
              await manager.update(File, row.id, { storageDeletedAt: this.now() });
            }
          }));
        }
      }
    }
    if (this.storage instanceof UnconfiguredFilesStorage || this.stopped) return;
    let cursor: string | undefined;
    do {
      const page = await this.objectOperation(signal => this.storage.listPrefix({ cursor, limit: 1000, signal }));
      for (const object of page.objects) {
        if (this.stopped) return;
        if (!(object.lastModified <= cutoff)) continue;
        await this.attempt(() => db.transaction(async manager => {
          assertFileStorageKey(object.key);
          await manager.query("SET LOCAL lock_timeout = '10s'");
          await lockFileKey(manager, object.key);
          // Query errors propagate: absence is only established by a successful query.
          if (await manager.existsBy(File, { storageKey: object.key })) return;
          const head = await this.objectOperation(signal => this.storage.head(object.key, { signal }));
          if (head && head.lastModified <= cutoff) {
            await this.objectOperation(signal => this.storage.delete(object.key, { signal }));
          }
        }));
      }
      cursor = page.cursor;
    } while (cursor && !this.stopped);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.inFlight;
  }
}
