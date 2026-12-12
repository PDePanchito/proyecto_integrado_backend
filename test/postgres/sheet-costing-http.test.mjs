import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { before, after, test } from 'node:test';
import { harness } from '../helpers/jobs-http.mjs';
import { image } from '../helpers/files.mjs';
import { EntityManager } from 'typeorm';
import { Job } from '../../dist/jobs/job.entity.js';
import { AuditOutboxService } from '../../dist/audit/audit-outbox.service.js';
import { Item } from '../../dist/items/item.entity.js';
import { Party } from '../../dist/parties/party.entity.js';
import { Supplier } from '../../dist/suppliers/supplier.entity.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';
import { InventoryMovement } from '../../dist/inventory/inventory-movement.entity.js';
import { InventoryMovementLine } from '../../dist/inventory/inventory-movement-line.entity.js';
import { ServiceSheetsRepository } from '../../dist/service-sheets/service-sheets.repository.js';

const catalogModule = createRequire(import.meta.url)('../../dist/service-sheets/service-sheet-catalog.js');
const catalog = catalogModule.serviceSheetCatalog;
const unavailable = { status: 'unavailable', reason: 'NOT_INTEGRATED', amount: null };
const goodFacts = { approvedSignedCount: 1, pendingCount: 0, observedCount: 0 };
const itemIds = [];
let h, item, warehouse, acceptanceParty, acceptanceSupplier;
before(async () => {
  h = await harness(); // Production costing registration, without any port overrides.
  catalogModule.serviceSheetCatalog = { ...catalog, serviceTypes: catalog.serviceTypes.map(t => ({ ...t, enabledInProduction: true })) };
  item = await h.db.manager.save(Item, { itemCode: randomUUID().toUpperCase(), name: 'C1 ficticio', unit: 'UN', currentListPrice: '2.50' });
  itemIds.push(item.id);
  warehouse = await h.db.manager.save(Warehouse, { name: 'C1 ' + randomUUID() });
});
after(async () => {
  catalogModule.serviceSheetCatalog = catalog;
  if (!h) return;
  await h.db.transaction(async m => {
    const ids = Object.values(h.accounts).map(a => a.id);
    // Teardown only this suite's disposable histories; restore every guard before commit.
    for (const table of ['receivable_receipts', 'receivable_payments']) {
      await m.query(`DELETE FROM public.${table} WHERE document_id IN (
        SELECT id FROM public.receivable_documents WHERE client_id=ANY($1::int[]))`, [h.clientIds]);
    }
    await m.query('DELETE FROM public.receivable_documents WHERE client_id=ANY($1::int[])', [h.clientIds]);
    await m.query('UPDATE public.job_budgets SET linked_version_id=NULL WHERE client_id=ANY($1::int[])', [h.clientIds]);
    await m.query('ALTER TABLE public.job_budget_versions DISABLE TRIGGER job_budget_versions_history');
    await m.query(`DELETE FROM public.job_budget_versions WHERE budget_id IN (
      SELECT id FROM public.job_budgets WHERE client_id=ANY($1::int[]))`, [h.clientIds]);
    await m.query('DELETE FROM public.job_budgets WHERE client_id=ANY($1::int[])', [h.clientIds]);
    await m.query('ALTER TABLE public.job_budget_versions ENABLE TRIGGER job_budget_versions_history');
    for (const table of ['labor_rates', 'job_closures', 'inventory_movements', 'inventory_movement_lines']) {
      await m.query(`ALTER TABLE public.${table} DISABLE TRIGGER ${table}_immutable`);
    }
    await m.query('ALTER TABLE public.service_sheet_versions DISABLE TRIGGER service_sheet_versions_history');
    await m.query('ALTER TABLE public.service_sheet_photos DISABLE TRIGGER service_sheet_photos_history');
    await m.query('ALTER TABLE public.service_sheet_materials DISABLE TRIGGER service_sheet_materials_history');
    await m.query(`DELETE FROM public.audit_outbox WHERE payload->>'action'='service_sheet.approve'
      AND payload #>> '{details,jobId}' IN (SELECT job_id::text FROM public.service_sheets WHERE author_id=ANY($1::int[]))`, [ids]);
    await m.query('DELETE FROM public.job_closures WHERE closed_by=ANY($1::int[])', [ids]);
    await m.query('DELETE FROM public.labor_rates WHERE created_by=ANY($1::int[])', [ids]);
    await m.query('DELETE FROM public.inventory_idempotency WHERE actor_id=ANY($1::int[])', [ids]);
    await m.query('DELETE FROM public.inventory_movement_lines WHERE movement_id IN (SELECT id FROM public.inventory_movements WHERE author_id=ANY($1::int[]))', [ids]);
    await m.query('DELETE FROM public.inventory_movements WHERE author_id=ANY($1::int[])', [ids]);
    await m.query('DELETE FROM public.inventory_job_balances WHERE item_id=ANY($1::int[])', [itemIds]);
    await m.query('DELETE FROM public.inventory_balances WHERE item_id=ANY($1::int[])', [itemIds]);
    await m.query('DELETE FROM public.service_sheet_photos WHERE version_id IN (SELECT id FROM public.service_sheet_versions WHERE job_id IN (SELECT job_id FROM public.service_sheets WHERE author_id=ANY($1::int[])))', [ids]);
    await m.query('DELETE FROM public.service_sheet_materials WHERE version_id IN (SELECT id FROM public.service_sheet_versions WHERE sheet_id IN (SELECT id FROM public.service_sheets WHERE author_id=ANY($1::int[])))', [ids]);
    await m.query('UPDATE public.service_sheet_versions SET signature_file_id=NULL WHERE sheet_id IN (SELECT id FROM public.service_sheets WHERE author_id=ANY($1::int[]))', [ids]);
    await m.query('SET CONSTRAINTS ALL IMMEDIATE');
    for (const table of ['labor_rates', 'job_closures', 'inventory_movements', 'inventory_movement_lines']) {
      await m.query(`ALTER TABLE public.${table} ENABLE TRIGGER ${table}_immutable`);
    }
    await m.query('ALTER TABLE public.service_sheet_versions ENABLE TRIGGER service_sheet_versions_history');
    await m.query('ALTER TABLE public.service_sheet_photos ENABLE TRIGGER service_sheet_photos_history');
    await m.query('ALTER TABLE public.service_sheet_materials ENABLE TRIGGER service_sheet_materials_history');
    if (itemIds.length) await m.delete(Item, itemIds);
    if (warehouse) await m.delete(Warehouse, warehouse.id);
    if (acceptanceSupplier) await m.delete(Supplier, acceptanceSupplier.id);
    if (acceptanceParty) await m.delete(Party, acceptanceParty.id);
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
async function ready(sheet, fields = {}) {
  sheet ??= await draft(await h.create());
  const photos = [];
  for (const slot of ['before', 'during', 'after']) photos.push((await upload(sheet.jobId, slot)).id);
  const signature = await upload(sheet.jobId, 'signature');
  return h.success(await patch(sheet, { serviceTypeId: catalog.serviceTypes[0].id, checklistVersion: 1,
    answers: catalog.serviceTypes[0].checklist.map(i => ({ itemId: i.id, checked: true })),
    description: 'Servicio ficticio', hours: '3.125', photoFileIds: photos, signatureFileId: signature.id, ...fields }));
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
  assert.deepEqual(current.budget, unavailable);
  assert.deepEqual(current.collected, { status: 'available', amount: '0.00' });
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
  const bySheetKey = (a, b) => Number(a.sheetKey) - Number(b.sheetKey);
  assert.deepEqual({ ...before.labor, contributions: [...before.labor.contributions].sort(bySheetKey) },
    { status: 'available', hours: '6.250', amount: '77.12500', contributions: [...contributions].sort(bySheetKey) });
  assert.equal(before.status, 'en_proceso'); // Automatic approval never closes the job.
  const closed = await h.success(await close(job));
  assert.deepEqual(closed.snapshot, { schemaVersion: 1,
    materials: { amount: '5.00000', movementCount: 1, items: [{ itemId: item.id, unit: 'UN',
      delivered: { quantity: '2.000', amount: '5.00000' }, returned: { quantity: '0.000', amount: '0.00000' },
      reversedDeliveries: { quantityDelta: '0.000', amountDelta: '0.00000' },
      reversedReturns: { quantityDelta: '0.000', amountDelta: '0.00000' }, netQuantity: '2.000', netAmount: '5.00000' }] },
    labor: { hours: '6.250', amount: '77.12500', contributions: before.labor.contributions }, budget: unavailable, realCost: '82.12500',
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

test('real closure captures approved net budget and costs while later payments update only live collections', async () => {
  const applied = await rate('12.34'), job = await h.create();
  const sheet = await h.success(await submit(await ready(await draft(job))));
  await materials(job);

  const finance = { role: 'finance' };
  const { budget, version: quote } = await h.success(await h.request('POST', '/budgets', {
    jobId: job.id, clientId: job.client.id, discountRate: '0.10',
    lines: [
      { kind: 'material', description: 'Material ficticio', quantity: '2.500', unitPrice: '12000.01' },
      { kind: 'labor', description: 'Instalación ficticia', quantity: '3.000', unitPrice: '18000.00' },
    ],
  }, finance), 201);
  const budgetPath = `/budgets/${budget.id}`, versionPath = `${budgetPath}/versions/${quote.id}`;
  const sent = await h.success(await h.request('POST', `${versionPath}/send`, { version: quote.version }, finance));
  const approved = await h.success(await h.request('POST', `${versionPath}/decision`, { version: sent.version, decision: 'approve' }, finance));
  assert.equal(approved.status, 'approved');
  assert.equal(approved.netSubtotal, '75600.03');
  assert.equal(approved.total, '89964.04');
  const linked = await h.success(await h.request('POST', `${versionPath}/link`, { version: approved.version }, finance));
  assert.equal(linked.linkedVersionId, approved.id);

  const document = await h.success(await h.request('POST', '/receivables', {
    clientId: job.client.id, jobId: job.id, documentNumber: 'C1-' + randomUUID(), amount: approved.total, dueOn: '2026-12-31',
  }, finance), 201);
  const documentPath = `/receivables/${document.id}`, paymentsPath = `${documentPath}/payments`;
  const pay = (body, key) => h.request('POST', paymentsPath, body, { ...finance, key }).then(r => h.success(r, 201));
  const first = { paidOn: '2026-12-04', amount: '30000.01', reference: 'C1-PARTIAL' }, firstKey = randomUUID();
  const partial = await pay(first, firstKey);
  assert.equal(partial.balance, '59964.03');
  assert.deepEqual(await pay(first, firstKey), partial);

  const before = await costs(job);
  const expectedBudget = { status: 'available', budgetKey: String(budget.id), versionKey: String(approved.id), amount: '75600.03' };
  assert.deepEqual(before.budget, expectedBudget);
  assert.deepEqual(before.labor.contributions, [contribution(sheet, applied, '3.125', '38.56250')]);
  assert.deepEqual(before.realCost, { amount: '43.56250', knownAmount: '43.56250', partial: false });
  assert.deepEqual(before.estimatedMargin, { status: 'available', amount: '75556.46750' });
  assert.deepEqual(before.collected, { status: 'available', amount: '30000.01' });

  const { jobId, status, ...closure } = await h.success(await close(job));
  assert.equal(jobId, job.id);
  assert.equal(status, 'finalizada');
  assert.deepEqual(closure.snapshot.budget, expectedBudget);
  assert.equal(closure.snapshot.realCost, '43.56250');
  assert.deepEqual(closure.snapshot.sheetFacts, goodFacts);
  assert.equal(Object.hasOwn(closure.snapshot, 'collected'), false);
  assert.deepEqual(await costs(job), { ...before, status, closure });

  const final = { paidOn: '2026-12-05', amount: '59964.03', reference: 'C1-FINAL' }, finalKey = randomUUID();
  const settled = await pay(final, finalKey);
  assert.equal(settled.balance, '0.00');
  assert.deepEqual(await pay(final, finalKey), settled);
  assert.deepEqual(await pay(first, firstKey), partial);
  assert.deepEqual(await h.success(await h.request('GET', paymentsPath, undefined, finance)),
    { items: [settled.payment, partial.payment], total: 2, limit: 20, offset: 0 });
  const paid = await h.success(await h.request('GET', documentPath, undefined, finance));
  assert.deepEqual(paid, { ...document, paidAmount: '89964.04', paymentCount: 2, balance: '0.00', status: 'paid' });

  assert.deepEqual(await costs(job), { ...before, status, closure, collected: { status: 'available', amount: '89964.04' } });
  assert.deepEqual(await h.success(await h.request('GET', budgetPath, undefined, finance)), linked);
  assert.deepEqual(await h.success(await h.request('GET', versionPath, undefined, finance)), approved);
  assert.deepEqual(await h.db.query('SELECT snapshot FROM public.job_closures WHERE job_id=$1', [job.id]), [{ snapshot: closure.snapshot }]);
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

// Capture complete persisted rows, retaining PostgreSQL timestamp precision through JSONB.
// With the second request paused just after acquiring its real job lock, afterFirst contains
// the first transaction's committed receipts/events too. A rejected second must leave it exact.
async function state(sheet) {
  const jobId = sheet.jobId, rows = {};
  for (const [name, sql] of Object.entries({
    job: 'SELECT to_jsonb(j) AS row FROM public.jobs j WHERE id=$1',
    sheets: 'SELECT to_jsonb(s) AS row FROM public.service_sheets s WHERE job_id=$1 ORDER BY id',
    versions: 'SELECT to_jsonb(v) AS row FROM public.service_sheet_versions v WHERE job_id=$1 ORDER BY id',
    materials: `SELECT to_jsonb(m) AS row FROM public.service_sheet_materials m
      JOIN public.service_sheet_versions v ON v.id=m.version_id WHERE v.job_id=$1 ORDER BY m.version_id,m.item_id`,
    photos: 'SELECT to_jsonb(p) AS row FROM public.service_sheet_photos p WHERE job_id=$1 ORDER BY version_id,file_id',
    files: 'SELECT to_jsonb(f) AS row FROM public.files f WHERE job_id=$1 ORDER BY id',
    receipts: `SELECT to_jsonb(r) AS row FROM public.service_sheet_receipts r
      JOIN public.service_sheets s ON s.id=r.sheet_id WHERE s.job_id=$1 ORDER BY r.actor_id,r.key`,
    outbox: `SELECT to_jsonb(o) AS row FROM public.audit_outbox o WHERE payload #>> '{details,jobId}'=$1::text
      OR (payload->>'entity'='job' AND payload->>'recordId'=$1::text) ORDER BY event_id`,
    closures: 'SELECT to_jsonb(c) AS row FROM public.job_closures c WHERE job_id=$1',
    movements: 'SELECT to_jsonb(m) AS row FROM public.inventory_movements m WHERE job_id=$1 ORDER BY id',
  })) rows[name] = await h.db.query(sql, [jobId]);
  return rows;
}
async function barrier(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('D7 lock barrier timeout (5s)')), 5000); })]); }
  finally { clearTimeout(timer); }
}
async function waitForLock(pid, statement) {
  let stopped = false;
  try { await barrier((async () => {
    while (!stopped) {
      const rows = await h.db.query(`SELECT a.query,l.locktype FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid
        WHERE NOT l.granted AND $1=ANY(pg_blocking_pids(a.pid))`, [pid]);
      const row = rows.find(r => statement.test(r.query));
      if (row) { assert.ok(['transactionid', 'advisory', 'tuple'].includes(row.locktype)); return; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  })()); } finally { stopped = true; }
}
// Hooks delegate to the real implementation. First holds its real job lock; second must
// demonstrably wait, then pauses before validation/writes so we can isolate either rollback.
async function race(t, sheet, action, first, second, statement = /FROM "public"\."jobs"/) {
  const reached = Promise.withResolvers(), resume = Promise.withResolvers(), secondReached = Promise.withResolvers(),
    secondResume = Promise.withResolvers(), outbox = h.app.get(AuditOutboxService), insert = outbox.insert;
  let a, b, firstManager, secondManager;
  const pause = async m => {
    firstManager = m;
    const [{ pid }] = await m.query('SELECT pg_backend_pid() AS pid'); reached.resolve(pid); await barrier(resume.promise);
  };
  const findOne = EntityManager.prototype.findOne;
  const lockMock = t.mock.method(EntityManager.prototype, 'findOne', async function (target, options) {
    const result = await findOne.call(this, target, options);
    if (target === Job && options.where.id === sheet.jobId && options.lock?.mode === 'pessimistic_write') {
      if (action === 'job.lock' && !firstManager) await pause(this);
      else if (firstManager && this !== firstManager && !secondManager) {
        secondManager = this; secondReached.resolve(); await barrier(secondResume.promise);
      }
    }
    return result;
  });
  const facts = ServiceSheetsRepository.prototype.facts;
  const mock = action === 'sheet.facts' ? t.mock.method(ServiceSheetsRepository.prototype, 'facts', async function (id, m) {
    const result = await facts.call(this, id, m); await pause(m); return result;
  }) : t.mock.method(outbox, 'insert', async function (m, event) {
    await insert.call(this, m, event);
    if (event.action === action) await pause(m);
  });
  try {
    a = first(); const pid = await barrier(reached.promise); b = second(); await waitForLock(pid, statement); resume.resolve();
    const firstResponse = await barrier(a); await barrier(secondReached.promise);
    const afterFirst = await state(sheet); secondResume.resolve();
    return [firstResponse, await barrier(b), afterFirst];
  } finally {
    resume.resolve(); secondResume.resolve(); await Promise.allSettled([a, b]); mock.mock.restore(); lockMock.mock.restore();
  }
}
test('submit wins the job lock: real closure waits and includes its newly approved contribution', async t => {
  const applied = await rate('10.00'), sheet = await ready(), job = jobOf(sheet); await materials(job);
  const [submitted, closing] = await race(t, sheet, 'service_sheet.submit', () => submit(sheet), () => close(job));
  const next = await h.success(submitted), closed = await h.success(closing);
  const current = await costs(job);
  assert.deepEqual(closed.snapshot, { schemaVersion: 1,
    materials: { amount: '5.00000', movementCount: 1, items: current.materials.items },
    labor: { hours: '3.125', amount: '31.25000', contributions: [contribution(next, applied, '3.125', '31.25000')] },
    budget: unavailable, realCost: '36.25000', sheetFacts: goodFacts });
});
test('pending correction wins the job lock: real closure waits then rejects PENDING_SHEETS', async t => {
  const sheet = await approved(), job = jobOf(sheet); await materials(job);
  const before = await state(sheet);
  const [corrected, closing, afterFirst] = await race(t, sheet, 'service_sheet.correct', () => correct(sheet), () => close(job));
  const next = await h.success(corrected, 201);
  assert.equal(next.version, sheet.version + 1);
  assert.deepEqual(afterFirst.versions[0], before.versions[0]);
  assert.deepEqual(afterFirst.files, before.files);
  assert.deepEqual(await state(sheet), afterFirst);
  await conditions(closing, ['NO_APPROVED_SIGNED_SHEET', 'PENDING_SHEETS', 'NON_POSITIVE_LABOR_COST']);
  assert.equal((await costs(job)).closure, null);
});
test('closure reads a pending draft first: it rejects, releases jobs and the waiting submit approves without closing', async t => {
  const sheet = await ready(), job = jobOf(sheet); await materials(job);
  const before = await state(sheet);
  const [closing, submitted, afterFirst] = await race(t, sheet, 'sheet.facts', () => close(job), () => submit(sheet));
  await conditions(closing, ['NO_APPROVED_SIGNED_SHEET', 'PENDING_SHEETS', 'NON_POSITIVE_LABOR_COST']);
  assert.deepEqual(afterFirst, before); // Rejected real closure has no persisted side effects.
  const next = await h.success(submitted), current = await costs(job);
  assert.equal(current.status, 'en_proceso'); assert.equal(current.closure, null);
  assert.equal(current.labor.contributions[0].versionKey, String(next.currentVersionId));
});
for (const operation of ['submit', 'correction']) test(`real closure wins the job lock: waiting ${operation} rejects JOB_CLOSED`, async t => {
  const sheet = await approved(), job = jobOf(sheet); await materials(job);
  const mutate = operation === 'submit' ? submit : correct;
  const [closed, denied, afterFirst] = await race(t, sheet, 'job.close', () => close(job), () => mutate(sheet));
  await h.success(closed); await h.error(denied, 409, 'JOB_CLOSED');
  assert.deepEqual(await state(sheet), afterFirst);
  const current = await h.success(await h.request('GET', `/service-sheets/${sheet.id}`, undefined, tech));
  assert.deepEqual(current, sheet);
});

// Same revision on both requests. Corrections require approved state; PATCH/submit require
// draft state, so also exercise an invalid first participant releasing the lock cleanly.
for (const operation of ['PATCH', 'submit']) for (const isApproved of [true, false]) {
  for (const correctFirst of [true, false]) test(`D7 correction/${operation}: ${isApproved ? 'approved' : 'draft'}, ${correctFirst ? 'correction' : operation} locks first`, async t => {
    let sheet = await ready();
    sheet = await h.success(await patch(sheet, { materials: [{ itemId: item.id, unit: 'UN', quantity: '2' }] }));
    if (isApproved) sheet = await h.success(await submit(sheet));
    const before = await state(sheet);
    const edit = () => operation === 'submit' ? submit(sheet) : patch(sheet, {
      description: 'Cambio concurrente', hours: '9', materials: [{ itemId: item.id, unit: 'UN', quantity: '7' }],
      photoFileIds: [], signatureFileId: null,
    });
    const [a, b, afterFirst] = await race(t, sheet, 'job.lock',
      correctFirst ? () => correct(sheet) : edit, correctFirst ? edit : () => correct(sheet));
    const firstWins = isApproved === correctFirst;
    const winnerIsCorrection = isApproved;
    const winner = await h.success(firstWins ? a : b, winnerIsCorrection ? 201 : 200);
    await h.error(firstWins ? b : a, 409, firstWins ? 'VERSION_CONFLICT'
      : correctFirst ? 'SHEET_NOT_APPROVED' : 'SHEET_IMMUTABLE');
    const after = await state(sheet);
    if (firstWins) assert.deepEqual(after, afterFirst); else assert.deepEqual(afterFirst, before);
    assert.equal(winner.version, sheet.version + 1);
    assert.deepEqual(await h.success(await h.request('GET', `/service-sheets/${sheet.id}`, undefined, tech)), winner);
    assert.equal(winner.versionIds.length, sheet.versionIds.length + (winnerIsCorrection ? 1 : 0));
    assert.equal(after.receipts.length, before.receipts.length + (winnerIsCorrection || operation === 'submit' ? 1 : 0));
    assert.equal(after.outbox.length, before.outbox.length + (!winnerIsCorrection && operation === 'submit' ? 2 : 1));
    assert.deepEqual(after.movements, before.movements); assert.deepEqual(after.closures, []);
    if (isApproved) {
      assert.deepEqual(after.versions[0], before.versions[0]);
      assert.deepEqual(after.files, before.files); assert.deepEqual(winner.currentVersion.photoFileIds, []);
      assert.equal(winner.currentVersion.signatureFileId, null);
      assert.deepEqual(winner.currentVersion.materials, sheet.currentVersion.materials);
    }
  });
}
for (const first of ['submit', 'DELETE']) test(`D7 ${first} vs evidence mutation: real account lock wait and atomic loser`, async t => {
  const sheet = await ready(), before = await state(sheet), fileId = sheet.currentVersion.photoFileIds[0];
  const remove = () => h.request('DELETE', `/files/${fileId}`, {}, tech);
  // Files writes lock the same author account exclusively, before job/key/file locks.
  const [a, b, afterFirst] = await race(t, sheet, first === 'submit' ? 'service_sheet.submit' : 'file.delete',
    first === 'submit' ? () => submit(sheet) : remove, first === 'submit' ? remove : () => submit(sheet), /FROM "public"\."accounts"/);
  if (first === 'submit') {
    const next = await h.success(a); await h.error(b, 409, 'FILE_IMMUTABLE');
    assert.equal(next.version, sheet.version + 1); assert.equal(next.currentVersion.status, 'approved');
    assert.ok(afterFirst.files.every(f => f.row.immutable_at !== null && f.row.deleted_at === null));
    assert.equal(afterFirst.receipts.length, before.receipts.length + 1);
    assert.equal(afterFirst.outbox.length, before.outbox.length + 2);
  } else {
    assert.equal(a.status, 204); await h.error(b, 400, 'VALIDATION_FAILED', 'photoFileIds.0');
    for (const key of ['sheets', 'versions', 'materials', 'photos', 'receipts']) assert.deepEqual(afterFirst[key], before[key]);
    assert.ok(afterFirst.files.find(f => f.row.id === fileId).row.deleted_at);
    assert.equal(afterFirst.outbox.length, before.outbox.length + 1);
  }
  assert.deepEqual(await state(sheet), afterFirst);
});

test('CP-43 and CP-46: declared materials never move stock through approval, correction and closure', async () => {
  const job = await h.create();
  const filter = await h.db.manager.save(Item, { itemCode: randomUUID().toUpperCase(), name: 'Filtro ficticio CP-43',
    unit: 'UN', currentListPrice: '2.50' });
  itemIds.push(filter.id);
  acceptanceParty = await h.db.manager.save(Party, { rut: `${randomInt(10000000, 100000000)}-K`,
    legalName: 'Proveedor ficticio CP-43', businessLine: 'Materiales demo' });
  acceptanceSupplier = await h.db.manager.save(Supplier, { supplierCode: randomUUID().toUpperCase(),
    partyId: acceptanceParty.id, contactName: 'Contacto Demo', contactPhone: '+56900000001', paymentDays: 30 });

  const movement = value => h.request('POST', '/inventory/movements', {
    warehouseId: warehouse.id, occurredAt: '2026-01-01T12:00:00Z', ...value,
  }, { role: 'warehouse' }).then(r => h.success(r, 201));
  const received = await movement({ type: 'ingreso_compra', supplierId: acceptanceSupplier.id, documentNumber: 'FAC-CP-43',
    lines: [{ itemId: filter.id, quantity: '6', unitCost: '6500.00' }] });
  const delivered = await movement({ type: 'egreso_obra', jobId: job.id, lines: [{ itemId: filter.id, quantity: '2' }] });
  const balancePath = `/inventory/balances?warehouseId=${warehouse.id}&itemId=${filter.id}&jobId=${job.id}`;
  async function inventoryState() {
    const balance = await h.success(await h.request('GET', balancePath, undefined, { role: 'warehouse' }));
    const ledger = await h.db.query(`SELECT to_jsonb(m) AS movement, to_jsonb(l) AS line
      FROM public.inventory_movements m JOIN public.inventory_movement_lines l ON l.movement_id=m.id
      WHERE l.item_id=$1 ORDER BY m.id, l.line_number`, [filter.id]);
    return { balance, ledger };
  }
  const inventoryBefore = await inventoryState();
  assert.equal(inventoryBefore.balance.total, 1);
  const { quantity, netDelivered, version } = inventoryBefore.balance.items[0];
  assert.deepEqual({ quantity, netDelivered, version }, { quantity: '4.000', netDelivered: '2.000', version: '2' });
  assert.deepEqual(inventoryBefore.ledger.map(({ movement }) => [movement.id, movement.type]),
    [[received.id, 'ingreso_compra'], [delivered.id, 'egreso_obra']]);

  const applied = await rate('18000.00'), declared = [{ itemId: filter.id, unit: 'UN', quantity: '2.000' }];
  const initialDraft = await ready(await draft(job), { hours: '3', materials: declared });
  const sheet = await h.success(await submit(initialDraft));
  const managementView = await h.success(await h.request('GET', `/service-sheets/${sheet.id}`));
  assert.deepEqual(managementView, sheet);
  assert.equal(managementView.author.id, h.accounts.technician.id);
  const original = managementView.currentVersion;
  assert.equal(original.status, 'approved');
  assert.equal(original.approvalOrigin, 'automatic');
  assert.equal(original.submittedAt, original.approvedAt);
  assert.equal(original.hours, '3.000');
  assert.deepEqual(original.materials, declared);
  const { photos, signature } = await h.success(await h.request('GET', `/service-sheets/${sheet.id}/versions/${original.id}/evidence`));
  assert.deepEqual(photos.map(photo => photo.slot), ['before', 'during', 'after']);
  assert.deepEqual(photos.map(photo => photo.id), original.photoFileIds);
  assert.equal(signature.id, original.signatureFileId);
  assert.deepEqual(await inventoryState(), inventoryBefore);

  const first = await costs(job);
  assert.equal(first.status, 'en_proceso');
  assert.equal(first.materials.amount, '13000.00000');
  assert.equal(first.materials.movementCount, 1);
  assert.deepEqual(first.labor, { status: 'available', hours: '3.000', amount: '54000.00000',
    contributions: [contribution(sheet, applied, '3.000', '54000.00000')] });
  assert.equal(first.realCost.amount, '67000.00000');

  const correction = await h.success(await correct(sheet), 201);
  assert.deepEqual(correction.currentVersion.materials, declared);
  assert.deepEqual(correction.currentVersion.photoFileIds, []);
  assert.equal(correction.currentVersion.signatureFileId, null);
  const pending = await costs(job);
  assert.deepEqual(pending.labor, { status: 'available', hours: '0.000', amount: '0.00000', contributions: [] });
  assert.deepEqual(pending.materials, first.materials);
  const photoFileIds = [];
  for (const slot of ['before', 'during', 'after']) photoFileIds.push((await upload(job.id, slot)).id);
  const unsigned = await h.success(await patch(correction, { hours: '4', photoFileIds }));
  await h.error(await submit(unsigned), 400, 'VALIDATION_FAILED', 'signatureFileId', 'REQUIRED');
  assert.deepEqual(await inventoryState(), inventoryBefore);

  const signatureFileId = (await upload(job.id, 'signature')).id;
  const signed = await h.success(await patch(unsigned, { signatureFileId }));
  const next = await h.success(await submit(signed));
  assert.deepEqual(next.versionIds, [original.id, next.currentVersionId]);
  assert.notEqual(next.currentVersionId, original.id);
  assert.equal(next.currentVersion.replacesVersionId, original.id);
  assert.equal(next.currentVersion.approvalOrigin, 'automatic');
  assert.deepEqual(next.currentVersion.materials, declared);
  assert.deepEqual(next.currentVersion.photoFileIds, photoFileIds);
  assert.equal(next.currentVersion.signatureFileId, signatureFileId);
  assert.notEqual(signatureFileId, original.signatureFileId);
  assert.ok(photoFileIds.every(id => !original.photoFileIds.includes(id)));
  assert.deepEqual(await h.success(await h.request('GET', `/service-sheets/${sheet.id}/versions/${original.id}`)), original);
  assert.deepEqual(await inventoryState(), inventoryBefore);

  const final = await costs(job);
  assert.deepEqual(final.materials, first.materials);
  assert.deepEqual(final.labor, { status: 'available', hours: '4.000', amount: '72000.00000',
    contributions: [contribution(next, applied, '4.000', '72000.00000')] });
  assert.deepEqual(final.realCost, { amount: '85000.00000', knownAmount: '85000.00000', partial: false });
  const closed = await h.success(await close(job));
  const { amount, movementCount, items } = final.materials;
  const { hours, amount: laborAmount, contributions } = final.labor;
  assert.deepEqual(closed.snapshot, { schemaVersion: 1, materials: { amount, movementCount, items },
    labor: { hours, amount: laborAmount, contributions },
    budget: unavailable, realCost: '85000.00000', sheetFacts: goodFacts });
  const afterClose = await costs(job);
  assert.equal(afterClose.status, 'finalizada');
  assert.deepEqual(afterClose.closure.snapshot, closed.snapshot);
  assert.deepEqual(await inventoryState(), inventoryBefore);
});
