import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { type EntityManager, In, IsNull } from 'typeorm';
import { Account } from '../auth/account.entity';
import { activeSession } from '../auth/active-session';
import { AuthError } from '../auth/auth.error';
import { AuthService } from '../auth/auth.service';
import type { SessionIdentity } from '../auth/session-token';
import { DatabaseService } from '../database/database.service';
import { Job } from '../jobs/job.entity';
import { WORK_ACCESS_PORT, type WorkAccessPort, type WorkActor } from '../jobs/work-access.port';
import { File } from './file.entity';
import { FileUploadReceipt } from './file-upload-receipt.entity';
import { checksum, MAX_FILE_BYTES, processFile } from './file-processing';
import { FilesError } from './files.error';
import * as input from './files-input';
import { lockFileKey, lockUpload } from './files-idempotency';
import { fileView } from './files-view';
import { FilesStorage, FilesStorageError, newFileStorageKey } from './storage/files-storage';
import { UnconfiguredFilesStorage } from './storage/unconfigured-files-storage';

type Operation = 'read' | 'write';
function permissions(role: string, operation: Operation) {
  if (!['technician', 'supervisor', 'management'].includes(role)) throw new AuthError('NOT_FOUND');
  if (operation === 'write' && role !== 'technician') throw new AuthError('FORBIDDEN');
}

@Injectable()
export class FilesService {
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService,
    private readonly storage: FilesStorage, @Inject(WORK_ACCESS_PORT) private readonly work: WorkAccessPort,
    private readonly outbox: AuditOutboxService) {}

  private auditEvent(actorId: number, recordId: number) {
    return { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user' as const, userId: actorId },
      module: 'files' as const, entity: 'file' as const, recordId, outcome: 'success' as const };
  }

  // Called by HTTP middleware before invoking any body parser, including Multer.
  async authorize(identity: SessionIdentity | null, operation: Operation) {
    const { user } = await this.auth.session(identity, false);
    permissions(user.role, operation);
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    return identity;
  }
  private async revalidate(manager: EntityManager, identity: SessionIdentity, operation: Operation) {
    const account = await manager.findOne(Account, { where: { id: identity.accountId },
      lock: { mode: operation === 'write' ? 'pessimistic_write' : 'pessimistic_read' } });
    const { user } = await activeSession(manager, identity, account, false);
    permissions(user.role, operation);
    return user;
  }
  private configured() {
    if (this.storage instanceof UnconfiguredFilesStorage) throw new FilesError('STORAGE_NOT_CONFIGURED');
  }
  private async objectOperation<T>(operation: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const deadline = AbortSignal.timeout(30000);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let abort: (() => void) | undefined;
    try {
      combined.throwIfAborted();
      const cancelled = new Promise<never>((_, reject) => {
        abort = () => reject(new FilesError('STORAGE_UNAVAILABLE'));
        combined.addEventListener('abort', abort, { once: true });
      });
      return await Promise.race([operation(combined), cancelled]);
    } catch (error) {
      throw new FilesError(error instanceof FilesStorageError ? error.code : 'STORAGE_UNAVAILABLE');
    } finally { if (abort) combined.removeEventListener('abort', abort); }
  }
  private async transaction<T>(identity: SessionIdentity, operation: Operation,
    action: (manager: EntityManager, actor: WorkActor) => Promise<T>) {
    const db = await this.database.get();
    return db.transaction(operation === 'read' ? 'REPEATABLE READ' : 'READ COMMITTED', async manager => {
      await manager.query("SET LOCAL lock_timeout = '10s'");
      const actor = await this.revalidate(manager, identity, operation);
      const result = await action(manager, actor);
      // Business locks, processing and storage may take long enough to expire the session.
      await this.revalidate(manager, identity, operation);
      return result;
    });
  }
  private async job(manager: EntityManager, actor: WorkActor, jobId: number, write = false) {
    const row = await manager.findOne(Job, { where: { id: jobId }, ...(write && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!row || !await this.work.canAccessWork(actor, jobId, manager)) throw new AuthError('NOT_FOUND');
    return row;
  }
  private open(row: Job) { if (row.status === 'finalizada') throw new FilesError('JOB_CLOSED'); }
  private async accessible(manager: EntityManager, actor: WorkActor, row: File | null, author = false) {
    if (!row || row.deletedAt || (author && row.uploadedBy !== actor.id)) throw new AuthError('NOT_FOUND');
    if (row.jobId === null) {
      if (row.uploadedBy !== actor.id) throw new AuthError('NOT_FOUND');
    } else await this.job(manager, actor, row.jobId);
    if (row.sheetId !== null) {
      const [sheet] = await manager.query(`SELECT 1 FROM public.service_sheet_versions v JOIN public.service_sheets s ON s.id=v.sheet_id
        WHERE v.id=$1 AND s.job_id=$2 AND ($3::text<>'technician' OR s.author_id=$4)`, [row.sheetId, row.jobId, actor.role, actor.id]);
      if (!sheet) throw new AuthError('NOT_FOUND');
    }
    return row;
  }
  private async evidenceRows(manager: EntityManager, fileIds: number[], validate?: (row: File) => void) {
    if (!manager.queryRunner?.isTransactionActive) throw new Error('Evidence hooks require the caller transaction');
    if (!fileIds.length) return [];
    const snapshots = await manager.findBy(File, { id: In(fileIds) });
    snapshots.forEach(row => validate?.(row));
    for (const key of snapshots.map(f => f.storageKey).sort()) await lockFileKey(manager, key);
    const rows = await manager.find(File, { where: { id: In(fileIds) }, order: { id: 'ASC' }, lock: { mode: 'pessimistic_write' } });
    for (const id of fileIds) if (!rows.some(row => row.id === id)) input.invalidFile(`fileIds.${fileIds.indexOf(id)}`, 'OUT_OF_RANGE');
    return rows;
  }
  // Caller holds authorization -> job -> sheet/version -> item locks; no new transaction/account locks here.
  async requireUsableFiles(manager: EntityManager, actor: WorkActor, jobId: number, fileIds: number[]) {
    const invalid = (id: number): never => input.invalidFile(`fileIds.${fileIds.indexOf(id)}`, 'OUT_OF_RANGE');
    const rows = await this.evidenceRows(manager, fileIds, row => {
      if (row.deletedAt || row.uploadedBy !== actor.id || row.jobId !== jobId) invalid(row.id);
    });
    if (!rows.length) return rows;
    this.configured();
    for (const row of rows) {
      if (row.deletedAt || row.uploadedBy !== actor.id || row.jobId !== jobId
        || !((row.kind === 'photo' && ['before', 'during', 'after'].includes(row.slot))
          || (row.kind === 'signature' && row.slot === 'signature'))) invalid(row.id);
      try { await this.accessible(manager, actor, row); } catch (error) {
        if (error instanceof AuthError && error.code === 'NOT_FOUND') invalid(row.id);
        throw error;
      }
      if (row.immutableAt) throw new FilesError('FILE_IMMUTABLE');
      await this.objectOperation(async signal => {
        const object = await this.storage.get(row.storageKey, { signal });
        if (!object || object.byteSize !== row.byteSize || object.contentType !== row.contentType) {
          object?.body.destroy(); throw new FilesError('STORAGE_UNAVAILABLE');
        }
        const abort = () => object.body.destroy();
        signal.addEventListener('abort', abort, { once: true });
        try {
          signal.throwIfAborted();
          const chunks: Buffer[] = []; let size = 0;
          for await (const chunk of object.body) {
            const bytes = Buffer.from(chunk); size += bytes.length;
            if (size > MAX_FILE_BYTES) throw new FilesError('STORAGE_UNAVAILABLE');
            chunks.push(bytes);
          }
          const bytes = Buffer.concat(chunks), processed = await processFile(bytes, row.slot);
          if (bytes.length !== row.byteSize || checksum(bytes) !== row.checksumSha256 || processed.kind !== row.kind
            || processed.contentType !== row.contentType || !processed.bytes.equals(bytes)) throw new FilesError('STORAGE_UNAVAILABLE');
        } finally { signal.removeEventListener('abort', abort); object.body.destroy(); }
      });
    }
    return rows;
  }
  // D5 passes only the selected, validated and version-bound evidence, before approving the version.
  // Keep the database instant as text: JS Date would discard PostgreSQL microseconds.
  async markFilesImmutable(manager: EntityManager, fileIds: number[], approvedAt: string) {
    const rows = await this.evidenceRows(manager, fileIds);
    for (const row of rows) {
      if (row.deletedAt || row.sheetId === null || !['photo', 'signature'].includes(row.kind)) {
        input.invalidFile(`fileIds.${fileIds.indexOf(row.id)}`, 'OUT_OF_RANGE');
      }
    }
    const [conflict] = await manager.query(`SELECT 1 FROM public.files WHERE id=ANY($1::int[])
      AND immutable_at IS NOT NULL AND immutable_at<>$2::timestamptz LIMIT 1`, [fileIds, approvedAt]);
    if (conflict) throw new FilesError('FILE_IMMUTABLE');
    await manager.query('UPDATE public.files SET immutable_at=$2::timestamptz WHERE id=ANY($1::int[]) AND immutable_at IS NULL', [fileIds, approvedAt]);
  }
  private async capacity(manager: EntityManager, actorId: number, jobId: number | null) {
    const total = await manager.countBy(File, { deletedAt: IsNull(), sheetId: IsNull(),
      ...(jobId === null ? { uploadedBy: actorId, jobId: IsNull() } : { jobId }) });
    if (total >= 10) throw new FilesError('FILE_LIMIT_REACHED');
  }
  async list(identity: SessionIdentity | null, query: unknown) {
    const session = await this.authorize(identity, 'read');
    const { jobId, limit, offset } = input.filesQueryInput(query);
    return this.transaction(session, 'read', async (manager, actor) => {
      await this.job(manager, actor, jobId);
      const qb = manager.createQueryBuilder(File, 'f').where('f.job_id=:jobId AND f.deleted_at IS NULL', { jobId });
      if (actor.role === 'technician') qb.andWhere(`(f.sheet_id IS NULL OR EXISTS(SELECT 1 FROM public.service_sheet_versions v
        JOIN public.service_sheets s ON s.id=v.sheet_id WHERE v.id=f.sheet_id AND s.author_id=:authorId))`, { authorId: actor.id });
      const [rows, total] = await qb.orderBy('f.created_at', 'DESC').addOrderBy('f.id', 'DESC').take(limit).skip(offset).getManyAndCount();
      return { items: rows.map(fileView), total, limit, offset };
    });
  }
  async get(identity: SessionIdentity | null, rawId: string, query: unknown) {
    const session = await this.authorize(identity, 'read');
    input.emptyFilesQuery(query);
    const id = input.fileId(rawId);
    return this.transaction(session, 'read', async (manager, actor) =>
      fileView(await this.accessible(manager, actor, await manager.findOneBy(File, { id }))));
  }
  async content(identity: SessionIdentity | null, rawId: string, query: unknown, signal: AbortSignal) {
    const session = await this.authorize(identity, 'read');
    input.emptyFilesQuery(query);
    const id = input.fileId(rawId);
    let opened: Readable | undefined;
    try {
      return await this.transaction(session, 'read', async (manager, actor) => {
        const row = await this.accessible(manager, actor, await manager.findOneBy(File, { id }));
        const object = await this.objectOperation(s => this.storage.get(row.storageKey, { signal: s }), signal);
        opened = object?.body;
        // A stream may fail while authorization or commit is still pending. Never let an
        // unobserved error escape, and close the object on every failed preflight path.
        opened?.on('error', () => {});
        if (!object || object.body.destroyed || object.byteSize !== row.byteSize || object.contentType !== row.contentType) {
          throw new FilesError('STORAGE_UNAVAILABLE');
        }
        return { row: fileView(row), body: object.body };
      });
    } catch (error) { opened?.destroy(); throw error; }
  }
  async upload(identity: SessionIdentity | null, body: unknown, file: Express.Multer.File | undefined,
    query: unknown, signal?: AbortSignal) {
    const session = await this.authorize(identity, 'write');
    input.emptyFilesQuery(query);
    const fields = input.uploadInput(body);
    if (!file) input.invalidFile('file', 'REQUIRED');
    const inputChecksum = checksum(file.buffer);
    const storageKey = newFileStorageKey();
    let publicationStarted = false;
    const db = await this.database.get();
    try {
      return await this.transaction(session, 'write', async (manager, actor) => {
        await lockUpload(manager, actor.id, fields.uploadId);
        const receipt = await manager.findOneBy(FileUploadReceipt, { actorId: actor.id, uploadId: fields.uploadId });
        if (receipt) {
          await this.accessible(manager, actor, await manager.findOneBy(File, { id: receipt.fileId }));
          if (receipt.inputChecksumSha256 !== inputChecksum) throw new FilesError('IDEMPOTENCY_KEY_REUSED');
          return { body: receipt.responseBody, location: receipt.location };
        }
        const jobId = fields.jobId ?? null;
        if (jobId !== null) this.open(await this.job(manager, actor, jobId, true));
        this.configured();
        await this.capacity(manager, actor.id, jobId);
        const processed = await processFile(file.buffer, fields.slot);
        await lockFileKey(manager, storageKey);
        publicationStarted = true;
        await this.objectOperation(s => this.storage.put(storageKey, processed.bytes, processed.contentType, { signal: s }), signal);
        await this.revalidate(manager, session, 'write');
        if (jobId !== null) this.open(await this.job(manager, actor, jobId, true));
        signal?.throwIfAborted();
        const row = await manager.save(File, manager.create(File, { uploadedBy: actor.id, jobId, sheetId: null,
          kind: processed.kind, slot: fields.slot, contentType: processed.contentType,
          byteSize: processed.bytes.length, checksumSha256: checksum(processed.bytes), storageKey, immutableAt: null }));
        const view = fileView(row), location = `/api/files/${row.id}`;
        await manager.save(FileUploadReceipt, manager.create(FileUploadReceipt, { actorId: actor.id, uploadId: fields.uploadId, fileId: row.id,
          inputChecksumSha256: inputChecksum, httpStatus: 201, responseBody: view, location }));
        await this.outbox.insert(manager, { ...this.auditEvent(actor.id, row.id), action: 'file.upload', details: {
          kind: row.kind, slot: row.slot, contentType: row.contentType, byteSize: row.byteSize, jobId, sheetId: null,
        } });
        if (jobId !== null) await this.outbox.insert(manager, { ...this.auditEvent(actor.id, row.id),
          action: 'file.attach', details: { jobId, sheetId: null, slot: row.slot } });
        return { body: view, location };
      });
    } catch (error) {
      if (publicationStarted) {
        try {
          // A commit acknowledgement can be lost. Wait for the original publication and inspect
          // its receipt on a fresh transaction before compensating; an unavailable DB never deletes.
          await db.transaction(async manager => {
            await manager.query("SET LOCAL lock_timeout = '10s'");
            await lockUpload(manager, session.accountId, fields.uploadId);
            await lockFileKey(manager, storageKey);
            const receipt = await manager.findOneBy(FileUploadReceipt, { actorId: session.accountId, uploadId: fields.uploadId });
            if (receipt && await manager.existsBy(File, { id: receipt.fileId, storageKey })) return;
            const committed = await manager.existsBy(File, { storageKey });
            if (!committed) await this.objectOperation(s => this.storage.delete(storageKey, { signal: s }));
          });
        } catch { Logger.warn('File publication compensation deferred.', 'Files'); }
      }
      throw error;
    }
  }
  private async lockFile(manager: EntityManager, actor: WorkActor, id: number, targetJobId?: number) {
    const snapshot = await manager.findOneBy(File, { id });
    // Check scope before inspecting invariants or acquiring locks for an unrelated target.
    await this.accessible(manager, actor, snapshot, true);
    const jobIds = [...new Set([snapshot!.jobId, targetJobId].filter((value): value is number => value != null))].sort((a, b) => a - b);
    for (const jobId of jobIds) await this.job(manager, actor, jobId, true);
    await lockFileKey(manager, snapshot!.storageKey);
    const row = await manager.findOne(File, { where: { id }, lock: { mode: 'pessimistic_write' } });
    return this.accessible(manager, actor, row, true);
  }
  async attach(identity: SessionIdentity | null, rawId: string, body: unknown, query: unknown) {
    const session = await this.authorize(identity, 'write');
    const id = input.fileId(rawId);
    input.emptyFilesQuery(query);
    const { jobId } = input.linkInput(body);
    return this.transaction(session, 'write', async (manager, actor) => {
      const row = await this.lockFile(manager, actor, id, jobId);
      if (row.immutableAt) throw new FilesError('FILE_IMMUTABLE');
      if (row.jobId === jobId) return fileView(row);
      if (row.jobId !== null) throw new FilesError('FILE_ALREADY_ATTACHED');
      this.open(await this.job(manager, actor, jobId, true));
      this.configured();
      await this.capacity(manager, actor.id, jobId);
      const object = await this.objectOperation(s => this.storage.head(row.storageKey, { signal: s }));
      if (!object || object.byteSize !== row.byteSize || object.contentType !== row.contentType) throw new FilesError('STORAGE_UNAVAILABLE');
      this.open(await this.job(manager, actor, jobId, true));
      await manager.update(File, id, { jobId });
      await this.outbox.insert(manager, { ...this.auditEvent(actor.id, row.id), action: 'file.attach',
        details: { jobId, sheetId: row.sheetId, slot: row.slot } });
      return fileView({ ...row, jobId });
    });
  }
  async delete(identity: SessionIdentity | null, rawId: string, body: unknown, query: unknown) {
    const session = await this.authorize(identity, 'write');
    const id = input.fileId(rawId);
    input.emptyFilesQuery(query);
    input.deleteFileInput(body);
    await this.transaction(session, 'write', async (manager, actor) => {
      const row = await this.lockFile(manager, actor, id);
      if (row.immutableAt) throw new FilesError('FILE_IMMUTABLE');
      const [used] = await manager.query('SELECT 1 FROM public.inventory_evidence_links WHERE attachment_id=$1 LIMIT 1', [id]);
      if (used) throw new FilesError('FILE_IN_USE');
      this.configured();
      await manager.update(File, id, { deletedAt: () => 'clock_timestamp()', deletionReason: 'author' });
      await this.outbox.insert(manager, { ...this.auditEvent(actor.id, row.id), action: 'file.delete',
        details: { jobId: row.jobId, sheetId: row.sheetId, reason: 'author' } });
    });
  }
}
