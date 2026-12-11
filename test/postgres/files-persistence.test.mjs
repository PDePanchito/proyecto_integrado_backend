import { CreateServiceSheetReceipts1796774400000 } from '../../dist/database/migrations/1796774400000-create-service-sheet-receipts.js';
import { CreateServiceSheets1796688000000 } from '../../dist/database/migrations/1796688000000-create-service-sheets.js';
import { AddJobsAssignmentsAgenda1796428800000 } from '../../dist/database/migrations/1796428800000-add-jobs-assignments-agenda.js';
import { completeJob } from '../helpers/jobs.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Account } from '../../dist/auth/account.entity.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { FileDeletionReason1795996800000 } from '../../dist/database/migrations/1795996800000-file-deletion-reason.js';
import { CreateFiles1795910400000 } from '../../dist/database/migrations/1795910400000-create-files.js';
import { File } from '../../dist/files/file.entity.js';
import { FileUploadReceipt } from '../../dist/files/file-upload-receipt.entity.js';
import { InventoryCount } from '../../dist/inventory/inventory-count.entity.js';
import { InventoryEvidenceLink } from '../../dist/inventory/inventory-evidence-link.entity.js';
import { Item } from '../../dist/items/item.entity.js';
import { Job } from '../../dist/jobs/job.entity.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';

// Metadata only: objects in file tests belong exclusively to FakeFilesStorage.
test('files migration, entity mappings, receipts and history invariants', async (t) => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Set TEST_DATABASE_URL to a dedicated PostgreSQL test database.');
  const db = await createPostgresDataSource(process.env.TEST_DATABASE_URL).initialize();
  const runner = db.createQueryRunner();
  const migration = new CreateFiles1795910400000();
  try {
    await db.runMigrations();
    assert.deepEqual(await db.runMigrations(), []);
    await runner.startTransaction();
    await new CreateServiceSheetReceipts1796774400000().down(runner);
    await new CreateServiceSheets1796688000000().down(runner);
    // Leftover committed inventory links from earlier suites would look like
    // orphans after this transaction drops the files FK and tables.
    await runner.query('UPDATE public.inventory_evidence_links SET attachment_id=NULL');
    await new AddJobsAssignmentsAgenda1796428800000().down(runner);
    await migration.down(runner);
    await migration.up(runner);
    await new FileDeletionReason1795996800000().up(runner);
    await new AddJobsAssignmentsAgenda1796428800000().up(runner);
    const repo = entity => runner.manager.getRepository(entity);
    const account = await repo(Account).save({
      username: `files-demo-${randomUUID()}`, displayName: 'Archivos Demo', role: 'technician',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$ZGVtb25vbmNl$ZGVtb3RhZw',
    });
    const job = await completeJob(runner.manager, { jobCode: `OBR-${randomUUID().toUpperCase()}`, name: 'Obra Ficticia' });
    const otherJob = await completeJob(runner.manager, { jobCode: `OBR-${randomUUID().toUpperCase()}`, name: 'Otra Obra Ficticia' });
    const warehouse = await repo(Warehouse).save({ name: `Archivos Demo ${randomUUID()}` });
    const item = await repo(Item).save({ itemCode: `ART-${randomUUID().toUpperCase()}`, name: 'Artículo Demo', unit: 'UN', currentListPrice: '1.00' });
    const count = await repo(InventoryCount).save({
      warehouseId: warehouse.id, itemId: item.id, unit: 'UN', expectedQuantity: '1.000',
      countedQuantity: '1.000', expectedVersion: '0', recordedBy: account.id, status: 'closed',
    });
    const fields = () => ({ uploadedBy: account.id, createdAt: new Date('2026-01-01T00:00:00Z'),
      kind: 'photo', slot: 'before', contentType: 'image/jpeg', byteSize: 100,
      checksumSha256: 'a'.repeat(64), storageKey: `b5/${randomUUID().replaceAll('-', '')}` });
    const file = (changes = {}) => repo(File).save({ ...fields(), ...changes });
    const receipt = fileId => ({ actorId: account.id, uploadId: randomUUID(), fileId,
      inputChecksumSha256: 'b'.repeat(64), httpStatus: 201, responseBody: { id: fileId, kind: 'photo' },
      location: `/api/files/${fileId}` });
    async function rejectsConstraint(operation, codes = '23514', message) {
      await runner.query('SAVEPOINT expected_violation');
      try {
        await assert.rejects(operation, error => [codes].flat().includes(error.driverError?.code)
          && (!message || message.test(error.driverError.message)));
      } finally {
        await runner.query('ROLLBACK TO SAVEPOINT expected_violation');
        await runner.query('RELEASE SAVEPOINT expected_violation');
      }
    }
    t.beforeEach(() => runner.query('SAVEPOINT files_subtest'));
    t.afterEach(async () => {
      await runner.query('ROLLBACK TO SAVEPOINT files_subtest');
      await runner.query('RELEASE SAVEPOINT files_subtest');
    });

    await t.test('all columns and relations round trip through TypeORM; identity and defaults come from SQL', async () => {
      for (const entity of [File, FileUploadReceipt]) {
        const meta = db.getMetadata(entity);
        const columns = await runner.query(`SELECT column_name FROM information_schema.columns
          WHERE table_schema='public' AND table_name=$1`, [meta.tableName]);
        assert.deepEqual(meta.columns.map(c => c.databaseName).sort(), columns.map(c => c.column_name).sort());
      }
      const saved = await file({ jobId: job.id, sheetId: 17 });
      assert.ok(Number.isInteger(saved.id) && saved.id > 0);
      const read = await repo(File).findOneOrFail({ where: { id: saved.id }, relations: { uploader: true, job: true } });
      for (const key of ['uploadedBy', 'kind', 'slot', 'contentType', 'byteSize', 'checksumSha256', 'storageKey', 'createdAt']) {
        assert.deepEqual(read[key], saved[key]);
      }
      assert.equal(read.sheetId, 17);
      assert.equal(read.uploader.id, account.id);
      assert.equal(read.job.id, job.id);
      for (const key of ['deletedAt', 'immutableAt', 'storageDeletedAt']) assert.equal(read[key], null);
      const defaults = fields(); delete defaults.createdAt;
      const generated = await repo(File).save(defaults);
      assert.ok(generated.createdAt instanceof Date);
      assert.equal(generated.jobId, null);
      assert.equal(generated.sheetId, null);
      await rejectsConstraint(() => runner.query(`INSERT INTO public.files
        (id,uploaded_by,kind,slot,content_type,byte_size,checksum_sha256,storage_key)
        VALUES (1,$1,'photo','before','image/jpeg',1,$2,$3)`, [account.id, 'a'.repeat(64), randomUUID()]), '428C9');
      const initial = receipt(saved.id);
      await repo(FileUploadReceipt).insert(initial);
      const readReceipt = await repo(FileUploadReceipt).findOneOrFail({
        where: { actorId: account.id, uploadId: initial.uploadId }, relations: { actor: true, file: true },
      });
      for (const [key, value] of Object.entries(initial)) assert.deepEqual(readReceipt[key], value);
      assert.ok(readReceipt.createdAt instanceof Date);
      assert.equal(readReceipt.actor.id, account.id);
      assert.equal(readReceipt.file.storageKey, saved.storageKey);
    });

    await t.test('required metadata, sizes, checksums, keys and references are constrained on insert', async () => {
      for (const key of ['uploadedBy', 'createdAt', 'kind', 'slot', 'contentType', 'byteSize', 'checksumSha256', 'storageKey']) {
        await rejectsConstraint(() => file({ [key]: null }), '23502');
      }
      for (const change of [
        { byteSize: 0 }, { byteSize: -1 }, { byteSize: 8388609 }, { sheetId: 0 }, { jobId: job.id, sheetId: -1 },
        { checksumSha256: 'A'.repeat(64) }, { checksumSha256: 'f'.repeat(63) }, { checksumSha256: 'g'.repeat(64) },
        { storageKey: '' }, { storageKey: 'x'.repeat(201) }, { kind: 'video' }, { slot: 'unknown' }, { contentType: 'text/plain' },
      ]) await rejectsConstraint(() => file(change));
      for (const byteSize of [1, 8388608]) await file({ byteSize });
      await file({ storageKey: 'x'.repeat(200) });
      const first = await file();
      await rejectsConstraint(() => file({ storageKey: first.storageKey }), '23505');
      await rejectsConstraint(() => file({ uploadedBy: 2147483647 }), '23503');
      await rejectsConstraint(() => file({ jobId: 2147483647 }), '23503');
      await rejectsConstraint(() => repo(Account).delete(account.id), ['23503', '23001']);
      await file({ jobId: job.id });
      await rejectsConstraint(() => repo(Job).delete(job.id), ['23503', '23001']);
    });

    await t.test('kind, slot and MIME combinations follow the allowlist exactly', async () => {
      for (const kind of ['photo', 'signature', 'document']) {
        for (const slot of ['before', 'during', 'after', 'signature', 'document']) {
          for (const contentType of ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']) {
            const valid = (kind === 'photo' && ['before', 'during', 'after'].includes(slot) && contentType !== 'application/pdf')
              || (kind === 'signature' && slot === 'signature' && ['image/png', 'image/webp'].includes(contentType))
              || (kind === 'document' && slot === 'document' && contentType === 'application/pdf');
            const insert = () => file({ kind, slot, contentType });
            if (valid) await insert(); else await rejectsConstraint(insert);
          }
        }
      }
    });

    await t.test('context and lifecycle checks reject inconsistent or backwards timestamps', async () => {
      const later = new Date('2026-01-02T00:00:00Z');
      for (const change of [
        { sheetId: 1 }, { immutableAt: later }, { jobId: job.id, immutableAt: later },
        { jobId: job.id, sheetId: 1, immutableAt: later, deletedAt: later }, { storageDeletedAt: later },
        { deletedAt: new Date(0) }, { jobId: job.id, sheetId: 1, immutableAt: new Date(0) },
        { deletedAt: later, storageDeletedAt: new Date('2026-01-01T12:00:00Z') },
      ]) await rejectsConstraint(() => file(change));
      await file({ jobId: job.id, sheetId: 1, immutableAt: later });
      await file({ deletedAt: later, storageDeletedAt: later });
    });

    await t.test('content cannot change and context only advances from loose to job to sheet', async () => {
      const saved = await file();
      for (const change of [
        { uploadedBy: 2147483647 }, { createdAt: new Date() }, { kind: 'document' }, { slot: 'during' },
        { contentType: 'image/png' }, { byteSize: 101 }, { checksumSha256: 'b'.repeat(64) }, { storageKey: randomUUID() },
      ]) await rejectsConstraint(() => repo(File).update(saved.id, change), '23514', /immutable/);
      await rejectsConstraint(() => runner.query('UPDATE public.files SET id=id+1000000 WHERE id=$1', [saved.id]), ['23514', '428C9']);
      await repo(File).update(saved.id, { jobId: job.id });
      await rejectsConstraint(() => repo(File).update(saved.id, { jobId: null }));
      await rejectsConstraint(() => repo(File).update(saved.id, { jobId: otherJob.id }));
      await repo(File).update(saved.id, { sheetId: 1 });
      await rejectsConstraint(() => repo(File).update(saved.id, { sheetId: 2 }));
      await rejectsConstraint(() => repo(File).update(saved.id, { sheetId: null }));
      await rejectsConstraint(() => repo(File).delete(saved.id), '23514', /physically deleted/);
    });

    await t.test('approval is permanent and prevents deletion, context changes and other edits', async () => {
      const saved = await file({ jobId: job.id, sheetId: 1 });
      const approved = new Date('2026-01-02T00:00:00Z');
      await repo(File).update(saved.id, { immutableAt: approved });
      for (const change of [
        { immutableAt: null }, { immutableAt: new Date('2026-01-03T00:00:00Z') },
        { deletedAt: approved }, { jobId: otherJob.id }, { sheetId: 2 }, { byteSize: 2 },
      ]) await rejectsConstraint(() => repo(File).update(saved.id, change));
      await rejectsConstraint(() => repo(File).delete(saved.id));
      await repo(File).update(saved.id, { immutableAt: approved });
    });

    await t.test('soft deletion is permanent; only physical storage confirmation may follow it', async () => {
      const saved = await file();
      const deleted = new Date('2026-01-02T00:00:00Z');
      await repo(File).update(saved.id, { deletedAt: deleted });
      for (const change of [{ deletedAt: null }, { deletedAt: new Date() }, { jobId: job.id }, { byteSize: 1 }]) {
        await rejectsConstraint(() => repo(File).update(saved.id, change));
      }
      const removed = new Date('2026-01-03T00:00:00Z');
      await repo(File).update(saved.id, { storageDeletedAt: removed });
      const read = await repo(File).findOneByOrFail({ id: saved.id });
      assert.deepEqual(read.deletedAt, deleted);
      assert.deepEqual(read.storageDeletedAt, removed);
      await rejectsConstraint(() => repo(File).update(saved.id, { storageDeletedAt: null }));
      await rejectsConstraint(() => repo(File).update(saved.id, { storageDeletedAt: new Date() }));
      await rejectsConstraint(() => repo(File).delete(saved.id));
    });

    await t.test('cleanup reason migration supports down/up and preserves deletion history invariants', async () => {
      const reasonMigration = new FileDeletionReason1795996800000();
      const saved = await file();
      const deletedAt = new Date('2026-01-02T00:00:00Z');
      await rejectsConstraint(() => repo(File).update(saved.id, { deletionReason: 'author' }));
      await rejectsConstraint(() => repo(File).update(saved.id, { deletedAt, deletionReason: 'other' }));
      await repo(File).update(saved.id, { deletedAt, deletionReason: 'orphan_expired' });
      assert.equal((await repo(File).findOneByOrFail({ id: saved.id })).deletionReason, 'orphan_expired');
      await rejectsConstraint(() => repo(File).update(saved.id, { deletionReason: 'author' }));
      await rejectsConstraint(() => repo(File).update(saved.id, { deletionReason: null }));
      const attached = await file({ jobId: job.id });
      await rejectsConstraint(() => repo(File).update(attached.id, { deletedAt, deletionReason: 'orphan_expired' }));
      await reasonMigration.down(runner);
      // Previously deployed author deletions have no reason; they keep the conservative retention.
      await runner.query('UPDATE public.files SET deleted_at=$2 WHERE id=$1', [attached.id, deletedAt]);
      await reasonMigration.up(runner);
      assert.equal((await repo(File).findOneByOrFail({ id: attached.id })).deletionReason, null);
      await rejectsConstraint(() => repo(File).update(attached.id, { deletedAt: null }));
    });

    await t.test('receipts enforce their composite key, unique file, successful status and JSON object snapshot', async () => {
      const saved = await file();
      const initial = receipt(saved.id);
      await repo(FileUploadReceipt).insert(initial);
      await rejectsConstraint(() => repo(FileUploadReceipt).insert(initial), '23505');
      await rejectsConstraint(() => repo(FileUploadReceipt).insert({ ...initial, uploadId: randomUUID() }), '23505');
      const another = await file();
      await rejectsConstraint(() => repo(FileUploadReceipt).insert({ ...initial, fileId: another.id }), '23505');
      const base = receipt(another.id);
      for (const key of Object.keys(base)) {
        await rejectsConstraint(() => repo(FileUploadReceipt).insert({ ...base, [key]: null }), '23502');
      }
      for (const change of [{ httpStatus: 200 }, { inputChecksumSha256: 'bad' }, { inputChecksumSha256: 'A'.repeat(64) },
        { responseBody: [] }, { responseBody: 'text' }, { responseBody: 1 }, { location: 'https://example.invalid/file' },
        { location: '//example.invalid/file' }]) {
        await rejectsConstraint(() => repo(FileUploadReceipt).insert({ ...base, ...change }));
      }
      await rejectsConstraint(() => repo(FileUploadReceipt).insert({ ...base, actorId: 2147483647 }), '23503');
      await rejectsConstraint(() => repo(FileUploadReceipt).insert({ ...base, fileId: 2147483647 }), '23503');
      await repo(FileUploadReceipt).insert(base);
    });

    await t.test('inventory attachments use a real nullable RESTRICT foreign key', async () => {
      const saved = await file();
      const evidence = await repo(InventoryEvidenceLink).save({ countId: count.id, attachmentId: saved.id });
      const read = await repo(InventoryEvidenceLink).findOneOrFail({ where: { id: evidence.id }, relations: { attachment: true } });
      assert.equal(read.attachment.id, saved.id);
      await repo(InventoryEvidenceLink).insert({ countId: count.id, attachmentId: null });
      await rejectsConstraint(() => repo(InventoryEvidenceLink).insert({ countId: count.id, attachmentId: 2147483647 }), '23503');
      await rejectsConstraint(() => repo(InventoryEvidenceLink).update(evidence.id, { attachmentId: 2147483647 }), '23503');
      const [fk] = await runner.query(`SELECT confdeltype FROM pg_constraint
        WHERE conrelid='public.inventory_evidence_links'::regclass AND conname='inventory_evidence_links_attachment_id_fkey'`);
      assert.equal(fk.confdeltype, 'r');
    });

    await t.test('partial indexes support active context, loose author, orphan and deletion scans', async () => {
      const rows = await runner.query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public'
        AND (tablename IN ('files','file_upload_receipts') OR indexname='inventory_evidence_links_attachment_idx')`);
      const indexes = Object.fromEntries(rows.map(row => [row.indexname, row.indexdef]));
      assert.match(indexes.files_active_context_idx, /\(job_id, sheet_id, created_at DESC, id DESC\) WHERE \(deleted_at IS NULL\)/);
      assert.match(indexes.files_active_unattached_author_idx, /\(uploaded_by, created_at, id\) WHERE .*deleted_at IS NULL.*job_id IS NULL/);
      assert.match(indexes.files_orphans_created_idx, /\(created_at\) WHERE .*deleted_at IS NULL.*job_id IS NULL.*sheet_id IS NULL/);
      assert.match(indexes.files_pending_storage_delete_idx, /\(deleted_at\) WHERE .*deleted_at IS NOT NULL.*storage_deleted_at IS NULL/);
      assert.match(indexes.inventory_evidence_links_attachment_idx, /\(attachment_id\)/);
      assert.match(indexes.files_storage_key_key, /UNIQUE.*\(storage_key\)/);
      assert.match(indexes.file_upload_receipts_file_id_key, /UNIQUE.*\(file_id\)/);
      assert.match(indexes.file_upload_receipts_pkey, /UNIQUE.*\(actor_id, upload_id\)/);
    });

    await t.test('down removes populated B5 structures and up diagnoses legacy orphan inventory attachments', async () => {
      const saved = await file();
      await repo(FileUploadReceipt).insert(receipt(saved.id));
      const evidence = await repo(InventoryEvidenceLink).save({ countId: count.id, attachmentId: saved.id });
      await migration.down(runner);
      const [removed] = await runner.query(`SELECT to_regclass('public.files') AS files,
        to_regclass('public.file_upload_receipts') AS receipts,
        to_regclass('public.inventory_evidence_links_attachment_idx') AS attachment_index,
        to_regprocedure('public.files_protect_history()') AS trigger_function`);
      assert.deepEqual(removed, { files: null, receipts: null, attachment_index: null, trigger_function: null });
      await rejectsConstraint(() => migration.up(runner), '23503', /orphan attachment_id references.*reconcile/);
      // The failed up leaves neither tables nor invented files after rollback to its savepoint.
      assert.equal((await runner.query("SELECT to_regclass('public.files') AS files"))[0].files, null);
      await repo(InventoryEvidenceLink).update(evidence.id, { attachmentId: null });
      await migration.up(runner);
      await new FileDeletionReason1795996800000().up(runner);
      assert.equal(await repo(File).count(), 0);
      assert.equal(await repo(FileUploadReceipt).count(), 0);
      await rejectsConstraint(() => repo(InventoryEvidenceLink).update(evidence.id, { attachmentId: saved.id }), '23503');
    });
  } finally {
    try { if (runner.isTransactionActive) await runner.rollbackTransaction(); }
    finally { await runner.release(); await db.destroy(); }
  }
});
