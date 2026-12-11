import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, test } from 'node:test';
import { EntityManager } from 'typeorm';
import { AuditOutboxService } from '../../dist/audit/audit-outbox.service.js';
import { AuditError } from '../../dist/audit/audit.error.js';
import { auditEventSchema } from '../../dist/audit/audit-event.js';
import { harness } from '../helpers/jobs-http.mjs';
import { worker } from './helpers/audit-outbox.mjs';
let h, existing;
before(async () => {
  h = await harness();
  existing = h.db.createQueryRunner(); await existing.startTransaction();
  await existing.query('SELECT event_id FROM public.audit_outbox FOR UPDATE');
});
after(async () => {
  if (existing) { await existing.rollbackTransaction(); await existing.release(); }
  if (h) await h.cleanup();
});
async function rows(jobId) { return h.db.query("SELECT * FROM public.audit_outbox WHERE payload->>'module'='jobs' AND payload->>'recordId'=$1 ORDER BY created_at,event_id", [String(jobId)]); }
async function clear() { await h.db.query("DELETE FROM public.audit_outbox WHERE payload->>'module'='jobs' AND payload #>> '{actor,userId}'=$1", [String(h.accounts.management.id)]); }

test('D3 effective writes emit exactly one strict minimized event; reads/no-ops/replays/conflicts emit none', async () => {
  const key = randomUUID(), body = h.body();
  const job = await h.success(await h.request('POST', '/jobs', body, { key }), 201);
  await h.success(await h.request('POST', '/jobs', body, { key }), 201);
  await h.success(await h.request('GET', `/jobs/${job.id}`));
  await h.success(await h.request('PATCH', `/jobs/${job.id}`, { version: 1, name: job.name }));
  await h.success(await h.request('PATCH', `/jobs/${job.id}`, { version: 1, name: 'Nombre editado' }));
  await h.error(await h.request('PATCH', `/jobs/${job.id}`, { version: 1, name: 'Stale' }), 409, 'VERSION_CONFLICT');
  await h.success(await h.request('PUT', `/jobs/${job.id}/assignments`, { version: 2, supervisorId: h.accounts.supervisor2.id, technicianIds: [h.accounts.technician2.id] }));
  const events = await rows(job.id);
  assert.deepEqual(events.map(row => row.payload.action), ['job.create', 'job.update', 'job.assign']);
  assert.deepEqual(events[0].payload.details, { clientId: job.client.id, supervisorId: h.accounts.supervisor.id, technicianIds: [h.accounts.technician.id] });
  assert.deepEqual(events[1].payload.details, { clientIdBefore: job.client.id, clientIdAfter: job.client.id });
  assert.deepEqual(events[2].payload.details, { supervisorIdBefore: h.accounts.supervisor.id, supervisorIdAfter: h.accounts.supervisor2.id,
    addedTechnicianIds: [h.accounts.technician2.id], removedTechnicianIds: [h.accounts.technician.id] });
  for (const { payload } of events) assert.equal(auditEventSchema.safeParse({ ...payload, occurredAt: new Date(payload.occurredAt) }).success, true);
});
test('outbox insertion failure rolls back create, metadata, assignments, receipt and version', async () => {
  const job = await h.create(), body = h.body(), key = randomUUID();
  const outbox = h.app.get(AuditOutboxService), insert = outbox.insert;
  const before = await h.success(await h.request('GET', `/jobs/${job.id}`));
  const assignments = await h.db.query('SELECT * FROM public.job_assignments WHERE job_id=$1 ORDER BY id', [job.id]);
  outbox.insert = async (manager, event) => { await insert.call(outbox, manager, event); throw Error('synthetic fault'); };
  try {
    await h.error(await h.request('POST', '/jobs', body, { key }), 500, 'INTERNAL_ERROR');
    await h.error(await h.request('PATCH', `/jobs/${job.id}`, { version: 1, name: 'No guardar' }), 500, 'INTERNAL_ERROR');
    await h.error(await h.request('PUT', `/jobs/${job.id}/assignments`, { version: 1, supervisorId: h.accounts.supervisor2.id, technicianIds: [] }), 500, 'INTERNAL_ERROR');
  } finally { outbox.insert = insert; }
  assert.deepEqual(await h.success(await h.request('GET', `/jobs/${job.id}`)), before);
  assert.deepEqual(await h.db.query('SELECT * FROM public.job_assignments WHERE job_id=$1 ORDER BY id', [job.id]), assignments);
  assert.equal((await rows(job.id)).length, 1);
  assert.deepEqual(await h.db.query('SELECT job_id FROM public.job_create_receipts WHERE key=$1', [key]), []);
  await h.success(await h.request('POST', '/jobs', body, { key }), 201);
});
test('receipt insertion failure rolls back job, initial assignments and outbox; key remains reusable', async () => {
  const body = h.body(), key = randomUUID();
  const query = EntityManager.prototype.query;
  EntityManager.prototype.query = function(sql, args) {
    if (sql.includes('INSERT INTO public.job_create_receipts')) return query.call(this, 'SELECT 1/0');
    return query.call(this, sql, args);
  };
  try { await h.error(await h.request('POST', '/jobs', body, { key }), 500, 'INTERNAL_ERROR'); }
  finally { EntityManager.prototype.query = query; }
  assert.deepEqual(await h.db.query('SELECT id FROM public.jobs WHERE job_code=$1', [body.jobCode]), []);
  assert.deepEqual(await h.db.query('SELECT job_id FROM public.job_create_receipts WHERE key=$1', [key]), []);
  await h.success(await h.request('POST', '/jobs', body, { key }), 201);
});
test('D3 events survive audit outage and worker restart and recover without new writes', async t => {
  await clear(); const job = await h.create();
  const [row] = await rows(job.id);
  const failed = worker(t, h.db, async () => { throw new AuditError('AUDIT_STORAGE_UNAVAILABLE'); });
  await failed.drain(); await failed.onModuleDestroy();
  const [retained] = await rows(job.id);
  assert.deepEqual(retained.payload, row.payload); assert.equal(retained.attempts, 1); assert.equal(retained.last_error_code, 'AUDIT_STORAGE_UNAVAILABLE');
  const delivered = [];
  const restarted = worker(t, h.db, async event => { delivered.push(event); }, { now: () => new Date(Date.now() + 10000) });
  await restarted.drain(); assert.equal(delivered.length, 1); assert.equal(delivered[0].eventId, row.event_id); assert.deepEqual(await rows(job.id), []);
});
test('D3 crash after append retries identical event ID and deduplicates on recovery', async t => {
  await clear(); const job = await h.create(); const [row] = await rows(job.id);
  const now = () => new Date(row.next_attempt_at.getTime() + 1);
  const stored = new Map(); let calls = 0;
  const append = async event => { calls++; const previous = stored.get(event.eventId); if (previous) assert.deepEqual(previous, event); stored.set(event.eventId, event); };
  const query = EntityManager.prototype.query;
  let fail = true;
  EntityManager.prototype.query = function(sql, args) {
    if (fail && sql.startsWith('DELETE FROM public.audit_outbox')) { fail = false; return query.call(this, 'SELECT 1/0'); }
    return query.call(this, sql, args);
  };
  const crashed = worker(t, h.db, append, { now });
  try { await crashed.drain(); } finally { EntityManager.prototype.query = query; await crashed.onModuleDestroy(); }
  assert.equal((await rows(job.id))[0].event_id, row.event_id);
  await worker(t, h.db, append, { now }).drain();
  assert.equal(calls, 2); assert.equal(stored.size, 1); assert.deepEqual(await rows(job.id), []);
});
