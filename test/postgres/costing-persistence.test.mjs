import { completeJob } from '../helpers/jobs.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Account } from '../../dist/auth/account.entity.js';
import { LaborRate } from '../../dist/costing/labor-rate.entity.js';
import { JobClosure } from '../../dist/costing/job-closure.entity.js';
import { Job } from '../../dist/jobs/job.entity.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { CreateJobCosting1796083200000 } from '../../dist/database/migrations/1796083200000-create-job-costing.js';

test('costing migration has no seed, is append-only, enforces constraints and supports populated down/up', async () => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Use a disposable local TEST_DATABASE_URL.');
  const db = await createPostgresDataSource(process.env.TEST_DATABASE_URL).initialize();
  const runner = db.createQueryRunner();
  try {
    await db.runMigrations();
    assert.deepEqual(await db.runMigrations(), []);
    const timestamps = db.migrations.map(migration => Number(migration.constructor.name.slice(-13)));
    assert.equal(Math.max(...timestamps), 1796515200000);
    await runner.startTransaction();
    const migration = new CreateJobCosting1796083200000();
    await migration.down(runner);
    await migration.up(runner);
    assert.equal(await runner.manager.count(LaborRate), 0, 'D12 never seeds a rate');
    const account = await runner.manager.save(Account, { username: randomUUID(), displayName: 'Costing Demo',
      role: 'management', passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$ZGVtb25vbmNl$ZGVtb3RhZw' });
    const rate = await runner.manager.save(LaborRate, { hourlyRate: '9999999999999999.99',
      effectiveFrom: new Date('2090-01-01T00:00:00Z'), createdBy: account.id, reason: 'Tarifa de prueba' });
    const read = await runner.manager.findOneByOrFail(LaborRate, { id: rate.id });
    assert.equal(read.hourlyRate, '9999999999999999.99');
    assert.ok(read.createdAt instanceof Date && read.effectiveFrom >= read.createdAt);
    assert.equal(read.createdBy, account.id);
    assert.equal(read.reason, 'Tarifa de prueba');
    async function violation(operation, codes) {
      await runner.query('SAVEPOINT expected_violation');
      try { await assert.rejects(operation, error => [codes].flat().includes(error.driverError?.code)); }
      finally { await runner.query('ROLLBACK TO SAVEPOINT expected_violation'); }
    }
    for (const change of [{ hourlyRate: '1.00' }, { reason: 'cambio' }, { effectiveFrom: new Date('2091-01-01') }]) {
      await violation(() => runner.manager.update(LaborRate, rate.id, change), '23514');
    }
    await violation(() => runner.manager.delete(LaborRate, rate.id), '23514');
    await violation(() => runner.manager.delete(Account, account.id), ['23503', '23001']);
    const insert = (hourlyRate, effectiveFrom, reason = 'Tarifa de prueba', createdBy = account.id) => runner.query(`
      INSERT INTO public.labor_rates (hourly_rate, effective_from, created_by, reason) VALUES ($1,$2,$3,$4)`,
    [hourlyRate, effectiveFrom, createdBy, reason]);
    await violation(() => insert('1', '2090-01-01T00:00:00Z'), '23505');
    for (const rate of ['0', '-1', 'NaN', 'Infinity', '-Infinity']) {
      // PostgreSQL 17 rejects infinite values for numeric(18,2) as an overflow before the CHECK runs.
      await violation(() => insert(rate, '2091-01-01'), ['23514', '22003']);
    }
    await violation(() => insert('10000000000000000', '2091-01-01'), '22003');
    for (const date of ['2000-01-01', 'infinity', '-infinity']) {
      await violation(() => insert('1', date), '23514');
    }
    for (const reason of ['', '   ', '\t\n', 'x'.repeat(1001)]) {
      await violation(() => insert('1', '2091-01-01', reason), '23514');
    }
    await violation(() => insert('1', '2091-01-01', null), '23502');
    await violation(() => insert('1', '2091-01-01', 'Prueba', 2147483647), '23503');
    const indexes = await runner.query("SELECT indexname FROM pg_indexes WHERE tablename='labor_rates'");
    assert.ok(indexes.some(index => index.indexname === 'labor_rates_created_by_idx'));
    const job = await completeJob(runner.manager, { jobCode: randomUUID().toUpperCase(), name: 'Obra ficticia D12', status: 'finalizada' });
    const snapshot = { schemaVersion: 1,
      materials: { amount: '1.00000', movementCount: 1, items: [] },
      labor: { hours: '1.000', amount: '1.00000', contributions: [] },
      budget: { status: 'unavailable', reason: 'NOT_INTEGRATED', amount: null }, realCost: '2.00000',
      sheetFacts: { approvedSignedCount: 1, pendingCount: 0, observedCount: 0 } };
    await runner.manager.insert(JobClosure, { jobId: job.id, closedBy: account.id, snapshot });
    assert.deepEqual((await runner.manager.findOneByOrFail(JobClosure, { jobId: job.id })).snapshot, snapshot);
    await violation(() => runner.manager.update(JobClosure, job.id, { closedBy: account.id }), '23514');
    await violation(() => runner.manager.delete(JobClosure, job.id), '23514');
    await violation(() => runner.manager.delete(Job, job.id), ['23503', '23001']);
    await violation(() => runner.manager.insert(JobClosure, { jobId: job.id, closedBy: account.id, snapshot }), '23505');
    const another = await completeJob(runner.manager, { jobCode: randomUUID().toUpperCase(), name: 'Otra obra ficticia D12' });
    const closure = (value, jobId = another.id, closedBy = account.id, closedAt = '2026-11-29') => runner.query(`
      INSERT INTO public.job_closures (job_id,closed_by,closed_at,snapshot) VALUES ($1,$2,$3,$4::jsonb)`,
    [jobId, closedBy, closedAt, JSON.stringify(value)]);
    for (const value of [null, [], {}, { ...snapshot, schemaVersion: '1' }, { ...snapshot, schemaVersion: 2 },
      { ...snapshot, realCost: 2 }, { ...snapshot, realCost: 'Infinity' }, { ...snapshot, private: 'secret' },
      { ...snapshot, materials: { ...snapshot.materials, amount: 1 } },
      { ...snapshot, budget: { status: 'available', budgetKey: 'B1', versionKey: 'v1', amount: 0 } }]) {
      await violation(() => closure(value), '23514');
    }
    await violation(() => closure(snapshot, 2147483647), '23503');
    await violation(() => closure(snapshot, another.id, 2147483647), '23503');
    await violation(() => closure(snapshot, another.id, account.id, 'infinity'), '23514');
    const closureIndexes = await runner.query("SELECT indexname FROM pg_indexes WHERE tablename='job_closures'");
    assert.ok(closureIndexes.some(index => index.indexname === 'job_closures_closed_by_idx'));
    await migration.down(runner);
    const [removed] = await runner.query(`SELECT to_regclass('public.labor_rates') AS rates,
      to_regclass('public.job_closures') AS closures,
      to_regprocedure('public.costing_immutable()') AS immutable`);
    assert.deepEqual(removed, { rates: null, closures: null, immutable: null });
    assert.equal((await runner.manager.findOneByOrFail(Job, { id: job.id })).status, 'finalizada', 'schema rollback never reopens jobs');
    await migration.up(runner);
    assert.equal(await runner.manager.count(LaborRate), 0);
    assert.equal(await runner.manager.count(JobClosure), 0);
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    await db.destroy();
  }
});
