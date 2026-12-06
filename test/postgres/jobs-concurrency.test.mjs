import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { before, after, test } from 'node:test';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthSession } from '../../dist/auth/session.entity.js';
import { AuditOutboxService } from '../../dist/audit/audit-outbox.service.js';
import { image } from '../helpers/files.mjs';
import { harness } from '../helpers/jobs-http.mjs';
let h;
before(async () => { h = await harness(); });
after(async () => { if (h) await h.cleanup(); });
export async function waitBlocked(db, pid, count = 1) {
  for (let i = 0; i < 200; i++) {
    const [row] = await db.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid]);
    if (row.n >= count) return;
    await setTimeout(10);
  }
  assert.fail('Expected a real PostgreSQL lock wait');
}
async function barrierRun(action, first, second, check) {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const outbox = h.app.get(AuditOutboxService), insert = outbox.insert;
  let a, b;
  outbox.insert = async (manager, event) => {
    await insert.call(outbox, manager, event);
    if (event.action === action) {
      const [{ pid }] = await manager.query('SELECT pg_backend_pid() AS pid');
      entered.resolve(pid); await resume.promise;
    }
  };
  try {
    a = first(); const pid = await Promise.race([entered.promise, setTimeout(5000).then(() => { throw Error('Barrier timeout'); })]);
    b = second(); await waitBlocked(h.db, pid); resume.resolve();
    await check(await a, await b);
  } finally { resume.resolve(); await Promise.allSettled([a, b]); outbox.insert = insert; }
}

test('same-key concurrent identical creates wait and replay the single response and Location', async () => {
  const body = h.body(), key = randomUUID();
  await barrierRun('job.create', () => h.request('POST', '/jobs', body, { key }), () => h.request('POST', '/jobs', body, { key }), async (a, b) => {
    const first = await h.success(a, 201), replay = await h.success(b, 201);
    assert.deepEqual(replay, first); assert.equal(a.headers.get('location'), `/api/jobs/${first.id}`); assert.equal(b.headers.get('location'), `/api/jobs/${first.id}`);
    assert.equal((await h.db.query('SELECT id FROM public.jobs WHERE job_code=$1', [body.jobCode])).length, 1);
    assert.equal((await h.db.query("SELECT event_id FROM public.audit_outbox WHERE payload->>'action'='job.create' AND payload->>'recordId'=$1", [String(first.id)])).length, 1);
  });
});
test('same-key concurrent changed payload conflicts without creating a second job', async () => {
  const body = h.body(), key = randomUUID();
  await barrierRun('job.create', () => h.request('POST', '/jobs', body, { key }), () => h.request('POST', '/jobs', { ...body, name: 'Cambio' }, { key }), async (a, b) => {
    await h.success(a, 201); await h.error(b, 409, 'IDEMPOTENCY_KEY_REUSED');
  });
});
test('different keys concurrently creating the same code return JOB_CODE_TAKEN', async () => {
  const body = h.body();
  await barrierRun('job.create', () => h.request('POST', '/jobs', body), () => h.request('POST', '/jobs', body), async (a, b) => {
    await h.success(a, 201); await h.error(b, 409, 'JOB_CODE_TAKEN');
  });
});
test('PATCH and PUT racing on one version advance exactly once and stale no-ops fail', async () => {
  const job = await h.create();
  await barrierRun('job.update', () => h.request('PATCH', `/jobs/${job.id}`, { version: 1, name: 'Cambio ganador' }),
    () => h.request('PUT', `/jobs/${job.id}/assignments`, { version: 1, supervisorId: h.accounts.supervisor.id, technicianIds: [] }), async (a, b) => {
      assert.equal((await h.success(a)).version, 2); await h.error(b, 409, 'VERSION_CONFLICT');
    });
  await h.error(await h.request('PATCH', `/jobs/${job.id}`, { version: 1, name: 'Cambio ganador' }), 409, 'VERSION_CONFLICT');
});
test('account deactivation committed first invalidates create/PUT final member eligibility', async () => {
  const job = await h.create();
  for (const operation of ['create', 'assign']) {
    const runner = h.db.createQueryRunner(); await runner.startTransaction();
    let pending;
    try {
      await runner.manager.update(Account, h.accounts.technician2.id, { isActive: false });
      const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
      pending = operation === 'create' ? h.request('POST', '/jobs', h.body({ technicianIds: [h.accounts.technician2.id] }))
        : h.request('PUT', `/jobs/${job.id}/assignments`, { version: 1, supervisorId: h.accounts.supervisor.id, technicianIds: [h.accounts.technician2.id] });
      await waitBlocked(h.db, pid); await runner.commitTransaction();
      await h.error(await pending, 400, 'VALIDATION_FAILED', 'technicianIds.0');
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); await Promise.allSettled([pending]);
      await h.db.manager.update(Account, h.accounts.technician2.id, { isActive: true });
    }
  }
});
test('create holding target account lock commits before a concurrent deactivation', async () => {
  const body = h.body({ technicianIds: [h.accounts.technician2.id] });
  await barrierRun('job.create', () => h.request('POST', '/jobs', body),
    () => h.db.manager.update(Account, h.accounts.technician2.id, { isActive: false }), async (a) => {
      await h.success(a, 201);
    });
  await h.db.manager.update(Account, h.accounts.technician2.id, { isActive: true });
});
test('client deletion first blocks a new FK and job reference first blocks deletion', async () => {
  const customer = await h.client();
  const runner = h.db.createQueryRunner(); await runner.startTransaction();
  let pending;
  try {
    await runner.query('UPDATE public.clients SET deleted_at=statement_timestamp(), updated_at=statement_timestamp() WHERE id=$1', [customer.id]);
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    pending = h.request('POST', '/jobs', h.body({ clientId: customer.id }));
    await waitBlocked(h.db, pid); await runner.commitTransaction();
    await h.error(await pending, 400, 'VALIDATION_FAILED', 'clientId');
  } finally { if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); await Promise.allSettled([pending]); }
  const other = await h.client();
  await barrierRun('job.create', () => h.request('POST', '/jobs', h.body({ clientId: other.id })),
    () => h.request('DELETE', `/clients/${other.id}`, { version: 1 }, { role: 'finance' }), async (a, b) => {
      await h.success(a, 201); await h.error(b, 409, 'CLIENT_IN_USE');
    });
});
async function upload(job) {
  const form = new FormData(); form.append('uploadId', randomUUID()); form.append('slot', 'before'); form.append('jobId', String(job.id));
  form.append('file', new Blob([await image()]), 'demo.jpg');
  return fetch((await h.app.getUrl()) + '/api/files', { method: 'POST', headers: { origin: process.env.FRONTEND_ORIGIN, 'x-omega-request': '1', cookie: h.cookies.technician }, body: form });
}
test('first associated file wins job lock and blocks reassignment, including after soft delete', async () => {
  const job = await h.create(), other = await h.client();
  let file;
  await barrierRun('file.upload', () => upload(job), () => h.request('PATCH', `/jobs/${job.id}`, { version: 1, clientId: other.id }), async (a, b) => {
    file = await h.success(a, 201); await h.error(b, 409, 'JOB_CLIENT_LOCKED');
  });
  const deleted = await h.request('DELETE', `/files/${file.id}`, {}, { role: 'technician' }); assert.equal(deleted.status, 204);
  await h.error(await h.request('PATCH', `/jobs/${job.id}`, { version: 1, clientId: other.id }), 409, 'JOB_CLIENT_LOCKED');
  await h.success(await h.request('PATCH', `/jobs/${job.id}`, { version: 1, clientId: h.customer.id, name: 'Mismo cliente permitido' }));
});
test('client reassignment holding job lock commits before the first associated file', async () => {
  const job = await h.create(), other = await h.client();
  await barrierRun('job.update', () => h.request('PATCH', `/jobs/${job.id}`, { version: 1, clientId: other.id }), () => upload(job), async (a, b) => {
    assert.equal((await h.success(a)).client.id, other.id); await h.success(b, 201);
  });
});
test('session expiring during a job lock wait rejects the pending write without audit or version bump', async () => {
  const job = await h.create();
  const runner = h.db.createQueryRunner(); await runner.startTransaction();
  let pending;
  try {
    await h.db.manager.update(AuthSession, { accountId: h.accounts.management.id }, { startedAt: new Date(Date.now() - 60 * 60000), lastActivityAt: new Date(Date.now() - 30 * 60000 + 1000) });
    await runner.query('SELECT id FROM public.jobs WHERE id=$1 FOR UPDATE', [job.id]);
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    pending = h.request('PATCH', `/jobs/${job.id}`, { version: 1, name: 'No debe guardarse' });
    await waitBlocked(h.db, pid); await setTimeout(1100); await runner.commitTransaction();
    await h.error(await pending, 401, 'SESSION_REQUIRED');
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); await Promise.allSettled([pending]);
    await h.db.manager.update(AuthSession, { accountId: h.accounts.management.id }, { lastActivityAt: new Date() });
  }
  assert.equal((await h.success(await h.request('GET', `/jobs/${job.id}`))).version, 1);
});

test('a job without its supervisor is rejected at actual transaction commit', async () => {
  const body = h.body();
  await assert.rejects(h.db.transaction(manager => manager.query(`INSERT INTO public.jobs(job_code,name,location,client_id,start_date,end_date)
    VALUES($1,$2,$3,$4,$5,$6)`, [body.jobCode, body.name, body.location, body.clientId, body.startDate, body.endDate])),
  error => error.driverError?.code === '23514');
  assert.deepEqual(await h.db.query('SELECT id FROM public.jobs WHERE job_code=$1', [body.jobCode]), []);
});
