import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { before, after, test } from 'node:test';
import { harness } from '../helpers/jobs-http.mjs';
import { image } from '../helpers/files.mjs';
import { AuditOutboxService } from '../../dist/audit/audit-outbox.service.js';
import { Item } from '../../dist/items/item.entity.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';
import { InventoryMovement } from '../../dist/inventory/inventory-movement.entity.js';
import { InventoryMovementLine } from '../../dist/inventory/inventory-movement-line.entity.js';
import { ServiceSheetsRepository } from '../../dist/service-sheets/service-sheets.repository.js';

const catalogModule = createRequire(import.meta.url)('../../dist/service-sheets/service-sheet-catalog.js');
const catalog = catalogModule.serviceSheetCatalog;
const unavailable = { status: 'unavailable', reason: 'NOT_INTEGRATED', amount: null };
const goodFacts = { approvedSignedCount: 1, pendingCount: 0, observedCount: 0 };
let h, item, warehouse;
before(async () => {
  h = await harness(); // Production costing registration, without any port overrides.
  catalogModule.serviceSheetCatalog = { ...catalog, serviceTypes: catalog.serviceTypes.map(t => ({ ...t, enabledInProduction: true })) };
  item = await h.db.manager.save(Item, { itemCode: randomUUID().toUpperCase(), name: 'C1 ficticio', unit: 'UN', currentListPrice: '2.50' });
  warehouse = await h.db.manager.save(Warehouse, { name: 'C1 ' + randomUUID() });
});
after(async () => {
  catalogModule.serviceSheetCatalog = catalog;
  if (!h) return;
  await h.db.transaction(async m => {
    const ids = Object.values(h.accounts).map(a => a.id);
    // Teardown only this suite's disposable histories; restore every guard before commit.
    for (const table of ['labor_rates', 'job_closures', 'inventory_movements', 'inventory_movement_lines']) {
      await m.query(`ALTER TABLE public.${table} DISABLE TRIGGER ${table}_immutable`);
    }
    await m.query('ALTER TABLE public.service_sheet_versions DISABLE TRIGGER service_sheet_versions_history');
    await m.query('ALTER TABLE public.service_sheet_photos DISABLE TRIGGER service_sheet_photos_history');
    await m.query(`DELETE FROM public.audit_outbox WHERE payload->>'action'='service_sheet.approve'
      AND payload #>> '{details,jobId}' IN (SELECT job_id::text FROM public.service_sheets WHERE author_id=ANY($1::int[]))`, [ids]);
    await m.query('DELETE FROM public.job_closures WHERE closed_by=ANY($1::int[])', [ids]);
    await m.query('DELETE FROM public.labor_rates WHERE created_by=ANY($1::int[])', [ids]);
    await m.query('DELETE FROM public.inventory_movement_lines WHERE movement_id IN (SELECT id FROM public.inventory_movements WHERE author_id=ANY($1::int[]))', [ids]);
    await m.query('DELETE FROM public.inventory_movements WHERE author_id=ANY($1::int[])', [ids]);
    await m.query('DELETE FROM public.inventory_job_balances WHERE item_id=$1', [item.id]);
    await m.query('DELETE FROM public.inventory_balances WHERE item_id=$1', [item.id]);
    await m.query('DELETE FROM public.service_sheet_photos WHERE version_id IN (SELECT id FROM public.service_sheet_versions WHERE job_id IN (SELECT job_id FROM public.service_sheets WHERE author_id=ANY($1::int[])))', [ids]);
    await m.query('UPDATE public.service_sheet_versions SET signature_file_id=NULL WHERE sheet_id IN (SELECT id FROM public.service_sheets WHERE author_id=ANY($1::int[]))', [ids]);
    await m.query('SET CONSTRAINTS ALL IMMEDIATE');
    for (const table of ['labor_rates', 'job_closures', 'inventory_movements', 'inventory_movement_lines']) {
      await m.query(`ALTER TABLE public.${table} ENABLE TRIGGER ${table}_immutable`);
    }
    await m.query('ALTER TABLE public.service_sheet_versions ENABLE TRIGGER service_sheet_versions_history');
    await m.query('ALTER TABLE public.service_sheet_photos ENABLE TRIGGER service_sheet_photos_history');
    await m.delete(Item, item.id); await m.delete(Warehouse, warehouse.id);
  });
  await h.cleanup();
});
const tech = { role: 'technician' };
const draft = job => h.request('POST', `/jobs/${job.id}/service-sheets`, {}, tech).then(r => h.success(r, 201));
const patch = (sheet, body) => h.request('PATCH', `/service-sheets/${sheet.id}`, { expectedVersion: sheet.version, ...body }, tech);
const submit = sheet => h.request('POST', `/service-sheets/${sheet.id}/submit`, { expectedVersion: sheet.version }, tech);
const correct = sheet => h.request('POST', `/service-sheets/${sheet.id}/corrections`, { expectedVersion: sheet.version }, tech);
const close = job => h.request('POST', `/jobs/${job.id}/close`, {});
const costs = job => h.request('GET', `/jobs/${job.id}/costs`).then(r => h.success(r));
const rate = hourlyRate => h.request('POST', '/costing/labor-rates', { hourlyRate, reason: 'C1 ficticia' }).then(r => h.success(r, 201));
async function conditions(response, expected) {
  assert.equal(response.status, 409, await response.clone().text());
  assert.deepEqual(await response.json(), { code: 'JOB_CLOSE_CONDITIONS', conditions: expected });
}
async function upload(jobId, slot) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ uploadId: randomUUID(), jobId, slot })) form.append(key, String(value));
  form.append('file', new Blob([await image(slot === 'signature' ? 'png' : 'jpeg')]), 'demo');
  return h.success(await fetch(await h.app.getUrl() + '/api/files', { method: 'POST', headers: {
    cookie: h.cookies.technician, origin: process.env.FRONTEND_ORIGIN, 'x-omega-request': '1' }, body: form }), 201);
}
async function ready(sheet) {
  sheet ??= await draft(await h.create());
  const photos = [];
  for (const slot of ['before', 'during', 'after']) photos.push((await upload(sheet.jobId, slot)).id);
  const signature = await upload(sheet.jobId, 'signature');
  return h.success(await patch(sheet, { serviceTypeId: catalog.serviceTypes[0].id, checklistVersion: 1,
    answers: catalog.serviceTypes[0].checklist.map(i => ({ itemId: i.id, checked: true })),
    description: 'Servicio ficticio', hours: '3.125', photoFileIds: photos, signatureFileId: signature.id }));
}
async function approved() { return h.success(await submit(await ready())); }
// Real D4 ledger fixture with deferred integrity checks; no costing/material port fake.
async function materials(job) {
  await h.db.transaction(async m => {
    const movement = await m.save(InventoryMovement, { type: 'egreso_obra', warehouseId: warehouse.id, jobId: job.id,
      authorId: h.accounts.warehouse.id, occurredAt: new Date(), lineCount: 1 });
    await m.save(InventoryMovementLine, { movementId: movement.id, lineNumber: 1, itemId: item.id, unit: 'UN',
      quantity: '2.000', unitCost: '2.50', stockSign: -1, deliveredSign: 1 });
  });
}
const jobOf = sheet => ({ id: sheet.jobId });
function contribution(sheet, appliedRate, hours, amount) {
  assert.match(sheet.currentVersion.approvedAt, /\.\d{6}Z$/);
  return { sheetKey: String(sheet.id), versionKey: String(sheet.currentVersionId), approvedAt: sheet.currentVersion.approvedAt,
    hours, rateId: appliedRate.id, hourlyRate: appliedRate.hourlyRate, amount };
}

test('real sheets expose available zero sources; no rate prevents approval and consumes no closure', async () => {
  const job = await h.create(), sheet = await ready(await draft(job));
  const current = await costs(job);
  assert.deepEqual(current.labor, { status: 'available', hours: '0.000', amount: '0.00000', contributions: [] });
  assert.deepEqual(current.realCost, { amount: '0.00000', knownAmount: '0.00000', partial: false });
  assert.deepEqual(current.budget, unavailable); assert.deepEqual(current.collected, unavailable);
  await h.error(await submit(sheet), 409, 'LABOR_RATE_NOT_CONFIGURED');
  await conditions(await close(job), ['NO_APPROVED_SIGNED_SHEET', 'PENDING_SHEETS', 'NON_POSITIVE_LABOR_COST', 'NON_POSITIVE_MATERIAL_COST']);
  assert.deepEqual(await h.db.query('SELECT job_id FROM public.job_closures WHERE job_id=$1', [job.id]), []);
  await rate('10.00');
});

test('closure reports exact conditions for no sheets, a pending sheet, zero hours and zero materials', async () => {
  const empty = await h.create(); await materials(empty);
  await conditions(await close(empty), ['NO_APPROVED_SIGNED_SHEET', 'NON_POSITIVE_LABOR_COST']);
  await draft(empty);
  await conditions(await close(empty), ['NO_APPROVED_SIGNED_SHEET', 'PENDING_SHEETS', 'NON_POSITIVE_LABOR_COST']);
  const sheet = await approved();
  await conditions(await close(jobOf(sheet)), ['NON_POSITIVE_MATERIAL_COST']);
  const zero = await ready(), edited = await h.success(await patch(zero, { hours: '0' }));
  await h.success(await submit(edited)); await materials(jobOf(zero));
  await conditions(await close(jobOf(zero)), ['NON_POSITIVE_LABOR_COST']);
});

test('real HTTP closure stores exact current labor/rate/material snapshot and forbids subsequent D6 writes and outputs/returns', async () => {
  const applied = await rate('12.34'), sheet = await approved(), job = jobOf(sheet);
  const signed = await h.success(await submit(await ready(await draft(job))));
  await materials(job); await rate('99.99'); // Later rates must not revalue either approval.
  const before = await costs(job);
  const contributions = [sheet, signed].map(s => contribution(s, applied, '3.125', '38.56250'));
  assert.deepEqual(before.labor, { status: 'available', hours: '6.250', amount: '77.12500', contributions });
  assert.equal(before.status, 'en_proceso'); // Automatic approval never closes the job.
  const closed = await h.success(await close(job));
  assert.deepEqual(closed.snapshot, { schemaVersion: 1,
    materials: { amount: '5.00000', movementCount: 1, items: [{ itemId: item.id, unit: 'UN',
      delivered: { quantity: '2.000', amount: '5.00000' }, returned: { quantity: '0.000', amount: '0.00000' },
      reversedDeliveries: { quantityDelta: '0.000', amountDelta: '0.00000' },
      reversedReturns: { quantityDelta: '0.000', amountDelta: '0.00000' }, netQuantity: '2.000', netAmount: '5.00000' }] },
    labor: { hours: '6.250', amount: '77.12500', contributions }, budget: unavailable, realCost: '82.12500',
    sheetFacts: { ...goodFacts, approvedSignedCount: 2 } });
  assert.deepEqual(await h.db.query('SELECT status FROM public.jobs WHERE id=$1', [job.id]), [{ status: 'finalizada' }]);
  assert.deepEqual(await h.db.query('SELECT snapshot FROM public.job_closures WHERE job_id=$1', [job.id]), [{ snapshot: closed.snapshot }]);
  const events = await h.db.query("SELECT payload FROM public.audit_outbox WHERE payload->>'action'='job.close' AND payload->>'recordId'=$1", [String(job.id)]);
  assert.equal(events.length, 1); assert.deepEqual(events[0].payload.details, { status: 'finalizada', snapshotVersion: 1 });
  const current = await costs(job);
  assert.equal(current.status, 'finalizada'); assert.deepEqual(current.closure.snapshot, closed.snapshot);
  for (const response of [await h.request('POST', `/jobs/${job.id}/service-sheets`, {}, tech),
    await correct(sheet), await patch(signed, { hours: '9' }), await submit(signed)]) await h.error(response, 409, 'JOB_CLOSED');
  for (const type of ['egreso_obra', 'devolucion_obra']) await h.error(await h.request('POST', '/inventory/movements', {
    type, jobId: job.id, warehouseId: warehouse.id, occurredAt: new Date().toISOString(),
    lines: [{ itemId: item.id, quantity: '1' }] }, { role: 'warehouse' }), 409, 'JOB_CLOSED');
});

test('HTTP costing follows approval → pending correction → approved correction as 1→0→1 with the new rate', async () => {
  const firstRate = await rate('10.00'), sheet = await approved(), job = jobOf(sheet); await materials(job);
  assert.deepEqual((await costs(job)).labor, { status: 'available', hours: '3.125', amount: '31.25000',
    contributions: [contribution(sheet, firstRate, '3.125', '31.25000')] });
  const correction = await h.success(await correct(sheet), 201);
  assert.deepEqual((await costs(job)).labor, { status: 'available', hours: '0.000', amount: '0.00000', contributions: [] });
  await conditions(await close(job), ['NO_APPROVED_SIGNED_SHEET', 'PENDING_SHEETS', 'NON_POSITIVE_LABOR_COST']);
  const withEvidence = await ready(correction), edited = await h.success(await patch(withEvidence, { hours: '4' }));
  const secondRate = await rate('20.00'), next = await h.success(await submit(edited));
  assert.notEqual(next.currentVersionId, sheet.currentVersionId);
  const labor = { status: 'available', hours: '4.000', amount: '80.00000', contributions: [contribution(next, secondRate, '4.000', '80.00000')] };
  assert.deepEqual((await costs(job)).labor, labor);
  assert.deepEqual(await h.success(await h.request('GET', `/service-sheets/${sheet.id}/versions/${sheet.currentVersionId}`, undefined, tech)), sheet.currentVersion);
  const closed = await h.success(await close(job));
  assert.deepEqual(closed.snapshot.labor, { hours: labor.hours, amount: labor.amount, contributions: labor.contributions });
  assert.equal(closed.snapshot.realCost, '85.00000'); assert.deepEqual(closed.snapshot.sheetFacts, goodFacts);
});

async function barrier(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('C1 lock barrier timeout')), 5000); })]); }
  finally { clearTimeout(timer); }
}
async function waitForJobLock(pid) {
  for (let i = 0; i < 150; i++) {
    const rows = await h.db.query(`SELECT query FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))`, [pid]);
    if (rows.some(r => /FROM "public"\."jobs"/.test(r.query))) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('Expected a real jobs lock wait');
}
// Pause after a real domain write, holding its jobs lock; the second request must wait on it.
async function race(t, action, first, second) {
  const reached = Promise.withResolvers(), resume = Promise.withResolvers(), outbox = h.app.get(AuditOutboxService), insert = outbox.insert;
  let a, b;
  const pause = async m => { const [{ pid }] = await m.query('SELECT pg_backend_pid() AS pid'); reached.resolve(pid); await barrier(resume.promise); };
  const facts = ServiceSheetsRepository.prototype.facts;
  const mock = action === 'sheet.facts' ? t.mock.method(ServiceSheetsRepository.prototype, 'facts', async function (id, m) {
    const result = await facts.call(this, id, m); await pause(m); return result;
  }) : t.mock.method(outbox, 'insert', async function (m, event) {
    await insert.call(this, m, event);
    if (event.action === action) await pause(m);
  });
  try {
    a = first(); const pid = await barrier(reached.promise); b = second(); await waitForJobLock(pid); resume.resolve();
    return await barrier(Promise.all([a, b]));
  } finally { resume.resolve(); await Promise.allSettled([a, b]); mock.mock.restore(); }
}
test('submit wins the job lock: real closure waits and includes its newly approved contribution', async t => {
  const applied = await rate('10.00'), sheet = await ready(), job = jobOf(sheet); await materials(job);
  const [submitted, closing] = await race(t, 'service_sheet.submit', () => submit(sheet), () => close(job));
  const next = await h.success(submitted), closed = await h.success(closing);
  assert.deepEqual(closed.snapshot.labor.contributions, [contribution(next, applied, '3.125', '31.25000')]);
});
test('pending correction wins the job lock: real closure waits then rejects PENDING_SHEETS', async t => {
  const sheet = await approved(), job = jobOf(sheet); await materials(job);
  const [corrected, closing] = await race(t, 'service_sheet.correct', () => correct(sheet), () => close(job));
  await h.success(corrected, 201);
  await conditions(closing, ['NO_APPROVED_SIGNED_SHEET', 'PENDING_SHEETS', 'NON_POSITIVE_LABOR_COST']);
  assert.equal((await costs(job)).closure, null);
});
test('closure reads a pending draft first: it rejects, releases jobs and the waiting submit approves without closing', async t => {
  const sheet = await ready(), job = jobOf(sheet); await materials(job);
  const [closing, submitted] = await race(t, 'sheet.facts', () => close(job), () => submit(sheet));
  await conditions(closing, ['NO_APPROVED_SIGNED_SHEET', 'PENDING_SHEETS', 'NON_POSITIVE_LABOR_COST']);
  const next = await h.success(submitted), current = await costs(job);
  assert.equal(current.status, 'en_proceso'); assert.equal(current.closure, null);
  assert.equal(current.labor.contributions[0].versionKey, String(next.currentVersionId));
});
for (const operation of ['submit', 'correction']) test(`real closure wins the job lock: waiting ${operation} rejects JOB_CLOSED`, async t => {
  const sheet = await approved(), job = jobOf(sheet); await materials(job);
  const mutate = operation === 'submit' ? submit : correct;
  const [closed, denied] = await race(t, 'job.close', () => close(job), () => mutate(sheet));
  await h.success(closed); await h.error(denied, 409, 'JOB_CLOSED');
  const current = await h.success(await h.request('GET', `/service-sheets/${sheet.id}`, undefined, tech));
  assert.deepEqual(current, sheet);
});
