import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { CreateServiceSheetReceipts1796774400000 } from '../../dist/database/migrations/1796774400000-create-service-sheet-receipts.js';
import { CreateServiceSheets1796688000000 } from '../../dist/database/migrations/1796688000000-create-service-sheets.js';
import { ServiceSheet, ServiceSheetVersion, ServiceSheetMaterial, ServiceSheetPhoto } from '../../dist/service-sheets/service-sheet.entity.js';
import { ServiceSheetsRepository } from '../../dist/service-sheets/service-sheets.repository.js';
import { requireUnreferencedJob } from '../../dist/jobs/job-relations.js';
import { Account } from '../../dist/auth/account.entity.js';
import { File } from '../../dist/files/file.entity.js';
import { Item } from '../../dist/items/item.entity.js';
import { completeJob, removeJobs } from '../helpers/jobs.mjs';

test('D1 schema, immutable history, caller-manager queries and populated up/down/up', async t => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url); assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname));
  const db = await createPostgresDataSource(url).initialize(), runner = db.createQueryRunner();
  const receipts = new CreateServiceSheetReceipts1796774400000(), migration = new CreateServiceSheets1796688000000(), repo = new ServiceSheetsRepository();
  try {
    await db.runMigrations(); await runner.startTransaction();
    const m = runner.manager, job = await completeJob(m), otherJob = await completeJob(m);
    const author = await m.save(Account, { username: randomUUID(), displayName: 'Técnica ficticia', role: 'technician',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$ZGVtb25vbmNl$ZGVtb3RhZw' });
    const file = (versionId = null, jobId = job.id, signature = false) => m.save(File, { uploadedBy: author.id, jobId, sheetId: versionId,
      kind: signature ? 'signature' : 'photo', slot: signature ? 'signature' : 'before', contentType: 'image/png',
      byteSize: 100, checksumSha256: 'a'.repeat(64), storageKey: randomUUID() });
    const loose = await file();
    await receipts.down(runner); await migration.down(runner); await migration.up(runner); await receipts.up(runner);
    assert.equal((await m.findOneByOrFail(File, { id: loose.id })).sheetId, null);
    const sheet = await repo.createDraft(job.id, author.id, m), v = sheet.current_version_id;
    const second = await repo.createDraft(otherJob.id, author.id, m);
    const other = await repo.createDraft(otherJob.id, author.id, m);
    const item = await m.save(Item, { itemCode: randomUUID().toUpperCase(), name: 'Material ficticio', unit: 'M', currentListPrice: '1.00' });
    await m.insert(ServiceSheetMaterial, { versionId: v, itemId: item.id, unit: 'M', quantity: '2.125' });
    const photo = await file(v), signature = await file(v, job.id, true);
    await m.insert(ServiceSheetPhoto, { versionId: v, jobId: job.id, fileId: photo.id });
    await m.update(ServiceSheetVersion, v, { hours: '3.000', signatureFileId: signature.id });
    const flush = async () => { await runner.query('SET CONSTRAINTS ALL IMMEDIATE'); await runner.query('SET CONSTRAINTS ALL DEFERRED'); };
    await flush();
    async function violation(fn, codes = '23514', message) {
      await runner.query('SAVEPOINT violation');
      try { await assert.rejects(fn, e => [codes].flat().includes(e.driverError?.code) && (!message || message.test(e.message))); }
      finally { await runner.query('ROLLBACK TO SAVEPOINT violation'); await runner.query('RELEASE SAVEPOINT violation'); }
    }
    t.beforeEach(() => runner.query('SAVEPOINT case_start'));
    t.afterEach(async () => { await runner.query('ROLLBACK TO SAVEPOINT case_start'); await runner.query('RELEASE SAVEPOINT case_start'); });
    await t.test('mapped entities, exact decimals, current-only reads and draft client lock', async () => {
      assert.equal((await m.findOneByOrFail(ServiceSheet, { id: sheet.id })).currentVersionId, v);
      assert.equal((await m.findOneByOrFail(ServiceSheetVersion, { id: v })).hours, '3.000');
      assert.equal((await m.findOneByOrFail(ServiceSheetPhoto, { versionId: v, fileId: photo.id })).jobId, job.id);
      const read = await repo.readCurrent(sheet.id, m);
      assert.equal(read.current_version.hours, '3.000'); assert.equal(read.current_version.materials[0].quantity, '2.125');
      assert.deepEqual(read.current_version.photo_file_ids, [photo.id]); assert.equal(await repo.readCurrent(2147483647, m), null);
      await assert.rejects(() => requireUnreferencedJob(m, otherJob.id), e => e.code === 'JOB_CLIENT_LOCKED');
      assert.deepEqual(await repo.currentApproved(otherJob.id, m), []);
      const emptyJob = await completeJob(m);
      assert.deepEqual(await repo.currentApproved(emptyJob.id, m), []);
      assert.deepEqual(await repo.facts(emptyJob.id, m), { approvedSignedCount: 0, pendingCount: 0, observedCount: 0 });
      await m.update(ServiceSheetVersion, v, { hours: '999999999999999.999' });
      assert.equal((await repo.readCurrent(sheet.id, m)).current_version.hours, '999999999999999.999');
    });
    await t.test('mandatory single current pointer, predecessor sequence, job/author FKs and state checks', async () => {
      await violation(() => m.update(ServiceSheet, sheet.id, { currentVersionId: null }), '23502');
      await violation(async () => { await m.update(ServiceSheet, sheet.id, { currentVersionId: second.current_version_id }); await flush(); }, '23503');
      const correction = changes => m.insert(ServiceSheetVersion, { sheetId: sheet.id, jobId: job.id, number: 2, replacesVersionId: v, ...changes });
      await violation(() => correction({ replacesVersionId: other.current_version_id }), '23503');
      await violation(() => correction({ number: 3 }), '23503');
      await violation(() => correction({ jobId: otherJob.id }), '23503');
      await violation(() => correction({ number: 1, replacesVersionId: null }), '23505');
      await violation(() => repo.createDraft(job.id, 2147483647, m), '23503');
      for (const change of [{ status: 'observed' }, { hours: '-0.001' }, { hours: 'NaN' }, { catalogVersion: 0 },
        { approvalOrigin: 'automatic' }, { approvedAt: new Date() }, { status: 'approved' }, { version: 0 }]) {
        await violation(() => m.update(change.version === 0 ? ServiceSheet : ServiceSheetVersion, change.version === 0 ? sheet.id : v, change));
      }
    });
    await t.test('strict answers, item FK/quantities, evidence version/job consistency and duplicates', async () => {
      for (const answers of [{}, [null], [{ itemId: 'unknown', checked: true }], [{ itemId: 'safety', checked: 'true' }],
        [{ itemId: 'safety', checked: true, price: 1 }], [{ itemId: 'safety' }], Array(2).fill({ itemId: 'safety', checked: true })]) {
        await violation(() => m.update(ServiceSheetVersion, v, { serviceTypeId: 'PLACEHOLDER_SERVICE_TYPE_1', checklistVersion: 1, answers }));
      }
      await violation(() => m.update(ServiceSheetVersion, v, { serviceTypeId: 'PLACEHOLDER_SERVICE_TYPE_1' }));
      await violation(() => m.insert(ServiceSheetMaterial, { versionId: v, itemId: 2147483647, unit: 'M', quantity: '1' }), '23503');
      for (const quantity of ['0', '-1', 'NaN']) await violation(() => m.update(ServiceSheetMaterial, { versionId: v, itemId: item.id }, { quantity }));
      await violation(() => file(v, otherJob.id), '23503');
      await violation(() => file(2147483647), '23503');
      await violation(() => m.update(ServiceSheetVersion, second.current_version_id, { signatureFileId: signature.id }), '23503');
      await violation(() => m.insert(ServiceSheetPhoto, { versionId: v, jobId: job.id, fileId: photo.id }), '23505');
      await violation(() => m.insert(ServiceSheetPhoto, { versionId: second.current_version_id, jobId: job.id, fileId: photo.id }), '23503');
    });
    await t.test('approved history and children are immutable; D12 uses current versions 1→0→1 with microseconds', async () => {
      const at = '2090-01-01T00:00:00.123456Z';
      const approve = async id => {
        await runner.query('UPDATE public.files SET immutable_at=$1 WHERE sheet_id=$2', [at, id]);
        await runner.query("UPDATE public.service_sheet_versions SET status='approved',submitted_at=$1,approved_at=$1,approval_origin='automatic' WHERE id=$2", [at, id]);
      };
      await approve(v);
      assert.deepEqual(await repo.currentApproved(job.id, m), [{ sheetKey: String(sheet.id), versionKey: String(v), approvedAt: at, hours: '3.000' }]);
      assert.deepEqual(await repo.facts(job.id, m), { approvedSignedCount: 1, pendingCount: 0, observedCount: 0 });
      for (const change of [{ hours: '4' }, { signatureFileId: null }, { answers: [] }, { catalogVersion: 2 }, { status: 'draft' }]) {
        await violation(() => m.update(ServiceSheetVersion, v, change));
      }
      await violation(() => m.delete(ServiceSheetVersion, v)); await violation(() => m.delete(ServiceSheet, sheet.id));
      await violation(() => m.update(ServiceSheetMaterial, { versionId: v, itemId: item.id }, { quantity: '3' }));
      await violation(() => m.delete(ServiceSheetMaterial, { versionId: v }));
      await violation(() => m.insert(ServiceSheetPhoto, { versionId: v, jobId: job.id, fileId: signature.id }));
      await violation(() => m.delete(ServiceSheetPhoto, { versionId: v }));
      const [next] = await runner.query(`INSERT INTO public.service_sheet_versions(sheet_id,job_id,number,replaces_version_id,hours)
        VALUES($1,$2,2,$3,4) RETURNING id`, [sheet.id, job.id, v]);
      await m.update(ServiceSheet, sheet.id, { currentVersionId: next.id, version: 2 }); await flush();
      assert.deepEqual(await repo.currentApproved(job.id, m), []);
      assert.deepEqual(await repo.facts(job.id, m), { approvedSignedCount: 0, pendingCount: 1, observedCount: 0 });
      const newSignature = await file(next.id, job.id, true);
      await m.update(ServiceSheetVersion, next.id, { signatureFileId: newSignature.id }); await approve(next.id);
      assert.deepEqual(await repo.currentApproved(job.id, m), [{ sheetKey: String(sheet.id), versionKey: String(next.id), approvedAt: at, hours: '4.000' }]);
      assert.deepEqual(await repo.facts(job.id, m), { approvedSignedCount: 1, pendingCount: 0, observedCount: 0 });
      assert.equal((await m.findOneByOrFail(ServiceSheetVersion, { id: v })).hours, '3.000');
    });
    await t.test('D4 invalid signatures never count as approvedSignedCount', async () => {
      const at = '2090-01-01T00:00:00.123456Z';
      for (const reason of ['other-author', 'deleted', 'unfrozen', 'different-instant']) {
        await runner.query('SAVEPOINT invalid_signature');
        try {
          const uploadedBy = reason === 'other-author' ? (await m.save(Account, { username: randomUUID(), displayName: 'Otro técnico',
            role: 'technician', passwordHash: author.passwordHash })).id : author.id;
          const bad = await m.save(File, { uploadedBy, jobId: job.id, sheetId: v, kind: 'signature', slot: 'signature',
            contentType: 'image/png', byteSize: 100, checksumSha256: 'a'.repeat(64), storageKey: randomUUID() });
          if (reason === 'deleted') await m.query("UPDATE public.files SET deleted_at=clock_timestamp(),deletion_reason='author' WHERE id=$1", [bad.id]);
          if (reason === 'other-author' || reason === 'different-instant') await m.query('UPDATE public.files SET immutable_at=$1 WHERE id=$2',
            [reason === 'different-instant' ? '2090-01-01T00:00:00.123457Z' : at, bad.id]);
          await m.query(`UPDATE public.service_sheet_versions SET signature_file_id=$1,status='approved',submitted_at=$2,
            approved_at=$2,approval_origin='automatic' WHERE id=$3`, [bad.id, at, v]);
          assert.deepEqual(await repo.facts(job.id, m), { approvedSignedCount: 0, pendingCount: 0, observedCount: 0 }, reason);
        } finally { await runner.query('ROLLBACK TO SAVEPOINT invalid_signature'); await runner.query('RELEASE SAVEPOINT invalid_signature'); }
      }
    });
    await t.test('teardown removes approved materials and correction history, restoring every guard', async () => {
      const disposable = await completeJob(m), draft = await repo.createDraft(disposable.id, author.id, m);
      await m.insert(ServiceSheetMaterial, { versionId: draft.current_version_id, itemId: item.id, unit: 'M', quantity: '1' });
      await runner.query(`UPDATE public.service_sheet_versions SET status='approved',hours=1,
        submitted_at='2090-01-01Z',approved_at='2090-01-01Z',approval_origin='automatic' WHERE id=$1`, [draft.current_version_id]);
      const [next] = await runner.query(`INSERT INTO public.service_sheet_versions(sheet_id,job_id,number,replaces_version_id)
        VALUES($1,$2,2,$3) RETURNING id`, [draft.id, disposable.id, draft.current_version_id]);
      await m.update(ServiceSheet, draft.id, { currentVersionId: next.id });
      await removeJobs(m, [disposable.id]);
      for (const table of ['jobs', 'service_sheets', 'service_sheet_versions']) {
        assert.deepEqual(await runner.query(`SELECT id FROM public.${table} WHERE ${table === 'jobs' ? 'id' : 'job_id'}=$1`, [disposable.id]), []);
      }
      assert.deepEqual(await runner.query('SELECT version_id FROM public.service_sheet_materials WHERE version_id=$1', [draft.current_version_id]), []);
      assert.deepEqual(await runner.query(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgenabled<>'O'
        AND tgrelid IN ('public.service_sheets'::regclass,'public.service_sheet_versions'::regclass,
          'public.service_sheet_materials'::regclass,'public.service_sheet_photos'::regclass,'public.job_assignments'::regclass)`), []);
    });
    await t.test('populated down drains pending pointers and preserves files; up diagnoses orphan sheet_id', async () => {
      await repo.createDraft(job.id, author.id, m);
      await receipts.down(runner); await migration.down(runner);
      assert.equal((await m.findOneByOrFail(File, { id: loose.id })).sheetId, null);
      await violation(() => migration.up(runner), '23503', /orphan sheet_id.*reconcile/);
      assert.equal((await m.findOneByOrFail(File, { id: photo.id })).sheetId, v);
    });
  } finally { if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); await db.destroy(); }
});
