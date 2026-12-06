import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { AddJobsAssignmentsAgenda1796428800000 } from '../../dist/database/migrations/1796428800000-add-jobs-assignments-agenda.js';
import { Job } from '../../dist/jobs/job.entity.js';
import { JobAssignment } from '../../dist/jobs/job-assignment.entity.js';
import { JobCreateReceipt } from '../../dist/jobs/job-create-receipt.entity.js';
import { Account } from '../../dist/auth/account.entity.js';
import { completeJob } from '../helpers/jobs.mjs';

test('D3 schema, deferred supervisor, history, receipts and reversible migration', async t => {
  assert.ok(process.env.TEST_DATABASE_URL);
  const db = await createPostgresDataSource(process.env.TEST_DATABASE_URL).initialize();
  await db.runMigrations();
  const runner = db.createQueryRunner(), migration = new AddJobsAssignmentsAgenda1796428800000();
  await runner.startTransaction();
  try {
    await migration.down(runner); await migration.up(runner);
    assert.equal(await runner.manager.count(JobAssignment), 0); assert.equal(await runner.manager.count(JobCreateReceipt), 0);
    const job = await completeJob(runner.manager);
    const [supervisor] = await runner.manager.findBy(JobAssignment, { jobId: job.id });
    const second = await runner.manager.save(Account, { username: randomUUID(), displayName: 'Supervisor 2 ficticio', role: 'supervisor',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$ZGVtb25vbmNl$ZGVtb3RhZw' });
    const flush = async () => { await runner.query('SET CONSTRAINTS ALL IMMEDIATE'); await runner.query('SET CONSTRAINTS ALL DEFERRED'); };
    await flush();
    async function violation(fn, codes = '23514') {
      await runner.query('SAVEPOINT violation');
      try { await assert.rejects(fn, e => [codes].flat().includes(e.driverError?.code)); }
      finally { await runner.query('ROLLBACK TO SAVEPOINT violation'); await runner.query('RELEASE SAVEPOINT violation'); }
    }
    t.beforeEach(() => runner.query('SAVEPOINT case_start'));
    t.afterEach(async () => { await runner.query('ROLLBACK TO SAVEPOINT case_start'); await runner.query('RELEASE SAVEPOINT case_start'); });

    await t.test('job mappings, FK/checks and all contract indexes', async () => {
      const read = await runner.manager.findOneByOrFail(Job, { id: job.id });
      assert.equal(read.startDate, '2026-01-01'); assert.equal(read.version, 1); assert.equal(read.clientId, job.clientId);
      for (const [field, value] of [['client_id', null], ['location', null], ['start_date', null], ['end_date', null]]) {
        await violation(() => runner.query(`UPDATE public.jobs SET ${field}=$1 WHERE id=$2`, [value, job.id]), '23502');
      }
      for (const [field, value] of [['client_id', 2147483647], ['version', 0], ['location', ' '], ['location', 'x'.repeat(501)],
        ['description', ' '], ['description', 'x'.repeat(501)], ['start_date', '0001-01-01 BC'], ['start_date', 'infinity'],
        ['end_date', '10000-01-01'], ['end_date', '2025-01-01'], ['created_at', 'infinity'], ['updated_at', '2000-01-01']]) {
        await violation(() => runner.query(`UPDATE public.jobs SET ${field}=$1 WHERE id=$2`, [value, job.id]), field === 'client_id' ? '23503' : '23514');
      }
      await runner.query("UPDATE public.jobs SET start_date='0001-01-01',end_date='9999-12-31' WHERE id=$1", [job.id]);
      const civil = await runner.manager.findOneByOrFail(Job, { id: job.id });
      assert.equal(civil.startDate, '0001-01-01'); assert.equal(civil.endDate, '9999-12-31');
      const indexes = (await runner.query("SELECT indexname FROM pg_indexes WHERE schemaname='public'")).map(r => r.indexname);
      for (const index of ['jobs_client_id_idx', 'jobs_start_id_idx', 'jobs_status_start_id_idx', 'files_job_id_idx',
        'job_assignments_current_account_uq', 'job_assignments_current_supervisor_uq', 'job_assignments_account_id_idx',
        'job_assignments_current_scope_idx', 'job_assignments_history_idx', 'job_create_receipts_job_id_idx']) assert.ok(indexes.includes(index), index);
    });
    await t.test('exactly one supervisor is enforced when constraints are flushed', async () => {
      await violation(async () => {
        await runner.manager.insert(Job, { ...job, id: undefined, jobCode: randomUUID().toUpperCase() });
        await flush();
      });
      await violation(async () => {
        await runner.manager.update(JobAssignment, supervisor.id, { unassignedAt: () => 'clock_timestamp()', unassignedBy: second.id });
        await flush();
      });
      await violation(() => runner.manager.insert(JobAssignment, { jobId: job.id, accountId: second.id, role: 'supervisor', assignedBy: second.id }), '23505');
      await runner.manager.update(JobAssignment, supervisor.id, { unassignedAt: () => 'clock_timestamp()', unassignedBy: second.id });
      await runner.manager.insert(JobAssignment, { jobId: job.id, accountId: second.id, role: 'supervisor', assignedBy: second.id });
      await flush();
      assert.equal(await runner.manager.countBy(JobAssignment, { jobId: job.id }), 2);
    });
    await t.test('assignment FK, unassignment pairing/times and immutable original fields', async () => {
      for (const [field, value] of [['job_id', 2147483647], ['account_id', 2147483647], ['assigned_by', 2147483647],
        ['role', 'reader'], ['assigned_at', 'infinity']]) {
        const data = { job_id: job.id, account_id: second.id, assigned_by: second.id, role: 'technician', assigned_at: new Date() };
        data[field] = value;
        await violation(() => runner.query('INSERT INTO public.job_assignments(job_id,account_id,assigned_by,role,assigned_at) VALUES($1,$2,$3,$4,$5)', Object.values(data)), field.endsWith('_id') || field === 'assigned_by' ? '23503' : '23514');
      }
      await violation(() => runner.manager.delete(JobAssignment, supervisor.id));
      for (const change of [{ accountId: second.id }, { role: 'technician' }, { assignedAt: new Date() }, { jobId: 999 }, { assignedBy: second.id }]) {
        await violation(() => runner.manager.update(JobAssignment, supervisor.id, { ...change, unassignedAt: () => 'clock_timestamp()', unassignedBy: second.id }));
      }
      await violation(() => runner.manager.update(JobAssignment, supervisor.id, { unassignedAt: () => 'clock_timestamp()' }));
      await violation(() => runner.manager.update(JobAssignment, supervisor.id, { unassignedAt: new Date('2000-01-01'), unassignedBy: second.id }));
      await runner.manager.update(JobAssignment, supervisor.id, { unassignedAt: () => 'clock_timestamp()', unassignedBy: second.id });
      await runner.manager.insert(JobAssignment, { jobId: job.id, accountId: second.id, role: 'supervisor', assignedBy: second.id });
      await flush();
      for (const change of [{ unassignedAt: null, unassignedBy: null }, { unassignedBy: supervisor.accountId }, { unassignedAt: new Date() }]) {
        await violation(() => runner.manager.update(JobAssignment, supervisor.id, change));
      }
    });
    await t.test('receipt constraints, FK and snake-case mapping', async () => {
      const receipt = { actorId: second.id, key: randomUUID(), jobId: job.id, operation: 'POST /api/jobs', requestHash: 'a'.repeat(64), httpStatus: 201,
        responseBody: { id: job.id }, location: `/api/jobs/${job.id}` };
      await runner.manager.save(JobCreateReceipt, receipt);
      assert.deepEqual((await runner.manager.findOneByOrFail(JobCreateReceipt, { actorId: second.id, key: receipt.key })).responseBody, { id: job.id });
      for (const change of [{ operation: 'POST /jobs' }, { requestHash: 'invalid' }, { httpStatus: 200 }, { responseBody: [] },
        { location: `/jobs/${job.id}` }, { jobId: 2147483647, location: '/api/jobs/2147483647' }, { actorId: 2147483647 }]) {
        await violation(() => runner.manager.save(JobCreateReceipt, { ...receipt, key: randomUUID(), ...change }), change.actorId || change.jobId ? '23503' : '23514');
      }
      await violation(() => runner.query(`INSERT INTO public.job_create_receipts(actor_id,key,job_id,operation,request_hash,http_status,response_body,location,created_at)
        VALUES($1,$2,$3,'POST /api/jobs',$4,201,'{}'::jsonb,$5,'infinity')`,
      [second.id, randomUUID(), job.id, 'a'.repeat(64), `/api/jobs/${job.id}`]));
    });
    await t.test('populated down preserves existing job ID/status and consumer FKs, refuses invented backfill', async () => {
      await flush(); await migration.down(runner);
      const [row] = await runner.query('SELECT id,status FROM public.jobs WHERE id=$1', [job.id]);
      assert.deepEqual(row, { id: job.id, status: 'en_proceso' });
      assert.equal((await runner.query("SELECT to_regclass('public.job_assignments') AS relation"))[0].relation, null);
      assert.ok((await runner.query("SELECT conname FROM pg_constraint WHERE confrelid='public.jobs'::regclass AND contype='f'")).length > 0);
      await runner.query('SAVEPOINT no_backfill');
      await assert.rejects(() => migration.up(runner), /requires an empty jobs table/);
      await runner.query('ROLLBACK TO SAVEPOINT no_backfill');
    });
  } finally { if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); await db.destroy(); }
});
