import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { InventoryMovement } from '../../dist/inventory/inventory-movement.entity.js';
import { InventoryMovementLine } from '../../dist/inventory/inventory-movement-line.entity.js';
import { Item } from '../../dist/items/item.entity.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';
import { harness, roles } from '../helpers/jobs-http.mjs';

const finance = { role: 'finance' };
const lines = [
  { kind: 'material', description: 'Filtro de prueba', quantity: '2.5', unitPrice: '12000.01' },
  { kind: 'labor', description: 'Instalación de prueba', quantity: '3', unitPrice: '18000' },
];
let h, item, warehouse;

before(async () => { h = await harness(); });
after(async () => {
  if (!h) return;
  try {
    await h.db.transaction(async m => {
      const clients = [h.clientIds];
      await m.query('UPDATE public.job_budgets SET linked_version_id=NULL WHERE client_id=ANY($1::int[])', clients);
      await m.query('ALTER TABLE public.job_budget_versions DISABLE TRIGGER job_budget_versions_history');
      await m.query(`DELETE FROM public.job_budget_versions WHERE budget_id IN (
        SELECT id FROM public.job_budgets WHERE client_id=ANY($1::int[]))`, clients);
      await m.query('DELETE FROM public.job_budgets WHERE client_id=ANY($1::int[])', clients);
      await m.query('ALTER TABLE public.job_budget_versions ENABLE TRIGGER job_budget_versions_history');
      if (item && warehouse) {
        await m.query('ALTER TABLE public.inventory_movement_lines DISABLE TRIGGER inventory_movement_lines_immutable');
        await m.query('ALTER TABLE public.inventory_movements DISABLE TRIGGER inventory_movements_immutable');
        await m.query('DELETE FROM public.inventory_movement_lines WHERE item_id=$1', [item.id]);
        await m.query('DELETE FROM public.inventory_movements WHERE warehouse_id=$1', [warehouse.id]);
        await m.query('SET CONSTRAINTS ALL IMMEDIATE');
        await m.query('ALTER TABLE public.inventory_movements ENABLE TRIGGER inventory_movements_immutable');
        await m.query('ALTER TABLE public.inventory_movement_lines ENABLE TRIGGER inventory_movement_lines_immutable');
      }
      if (item) await m.delete(Item, item.id);
      if (warehouse) await m.delete(Warehouse, warehouse.id);
    });
  } finally {
    await h.cleanup();
  }
});

const draftBody = job => ({ jobId: job.id, clientId: job.client.id, lines, discountRate: '0.10' });
const call = (method, path, body) => h.request(method, `/budgets${path}`, body, finance);
const createBudget = job => call('POST', '', draftBody(job)).then(response => h.success(response, 201));
const getBudget = id => call('GET', `/${id}`).then(h.success);
const getVersion = row => call('GET', `/${row.budgetId}/versions/${row.id}`).then(h.success);
const editVersion = (row, discountRate) => call('PUT', `/${row.budgetId}/versions/${row.id}`, { version: row.version, lines, discountRate });
const postVersion = (row, action, extra) => call('POST', `/${row.budgetId}/versions/${row.id}/${action}`, { version: row.version, ...extra });
const costs = job => h.request('GET', `/jobs/${job.id}/costs`).then(h.success);
const nextDraft = (row, changes) => call('POST', `/${row.budgetId}/versions`, { baseVersionId: row.id, lines, ...changes })
  .then(response => h.success(response, 201));

// Use D4's persisted ledger, with zero approved labor, to exercise a nonzero D12 cost without replacing a port.
async function recordMaterialCost(job) {
  item = await h.db.manager.save(Item, { itemCode: randomUUID().toUpperCase(), name: 'D8 filtro ficticio', unit: 'UN', currentListPrice: '2.50' });
  warehouse = await h.db.manager.save(Warehouse, { name: 'D8 ' + randomUUID() });
  await h.db.transaction(async m => {
    const movement = await m.save(InventoryMovement, { type: 'egreso_obra', warehouseId: warehouse.id, jobId: job.id,
      authorId: h.accounts.warehouse.id, occurredAt: new Date(), lineCount: 1 });
    await m.save(InventoryMovementLine, { movementId: movement.id, lineNumber: 1, itemId: item.id, unit: 'UN',
      quantity: '2.000', unitCost: '2.50', stockSign: -1, deliveredSign: 1 });
  });
}

test('finance records versions, D3 retains the client, and D12 uses the explicitly linked net price', async () => {
  const originalJob = await h.create();
  const customer = await h.client('D8 Cliente ficticio');
  const jobPath = `/jobs/${originalJob.id}`;
  const job = await h.success(await h.request('PATCH', jobPath, { version: originalJob.version, clientId: customer.id }));
  assert.equal(job.client.id, customer.id);
  assert.equal(job.budgetId, null);
  await h.error(await call('GET', `?jobId=${job.id}`), 404, 'NOT_FOUND');

  const { budget, version: draft } = await createBudget(job);
  assert.deepEqual(budget, { id: budget.id, referenceJobId: job.id, clientId: customer.id, jobId: null,
    latestVersionId: draft.id, approvedVersionId: null, linkedVersionId: null, versionIds: [draft.id] });
  assert.deepEqual(await h.success(await call('GET', `?jobId=${job.id}`)), budget);
  assert.deepEqual(await getVersion(draft), draft);
  assert.equal(draft.budgetId, budget.id);
  assert.equal(draft.number, 1);
  assert.equal(draft.version, 1);
  assert.equal(draft.status, 'draft');
  assert.equal(draft.currency, 'CLP');
  assert.equal(draft.sentAt, null);
  assert.equal(draft.decision, null);
  assert.deepEqual(draft.lines.map(({ kind, description, quantity, unitPrice, lineSubtotal }) =>
    ({ kind, description, quantity, unitPrice, lineSubtotal })), [
    { ...lines[0], quantity: '2.500', lineSubtotal: '30000.03' },
    { ...lines[1], quantity: '3.000', unitPrice: '18000.00', lineSubtotal: '54000.00' },
  ]);
  const { subtotal, discountRate, discountAmount, netSubtotal, vatRate, vatAmount, total } = draft;
  assert.deepEqual({ subtotal, discountRate, discountAmount, netSubtotal, vatRate, vatAmount, total },
    { subtotal: '84000.03', discountRate: '0.1000', discountAmount: '8400.00', netSubtotal: '75600.03',
      vatRate: '0.1900', vatAmount: '14364.01', total: '89964.04' });

  await h.error(await h.request('PATCH', jobPath, { version: job.version, clientId: originalJob.client.id }), 409, 'JOB_CLIENT_LOCKED');
  assert.equal((await h.success(await h.request('GET', jobPath))).client.id, customer.id);
  const sent = await h.success(await postVersion(draft, 'send'));
  assert.equal(sent.status, 'sent');
  assert.equal(sent.version, draft.version + 1);
  assert.ok(sent.sentAt);
  await h.error(await editVersion(sent, '0.25'), 409, 'BUDGET_STATE_CONFLICT');
  assert.deepEqual(await getVersion(sent), sent);
  const approved = await h.success(await postVersion(sent, 'decision', { decision: 'approve' }));
  assert.equal(approved.status, 'approved');
  assert.equal(approved.version, sent.version + 1);
  assert.deepEqual(approved.lines, draft.lines);
  assert.equal(approved.total, draft.total);
  assert.deepEqual(approved.decision, { actorId: h.accounts.finance.id, decidedAt: approved.decision.decidedAt, outcome: 'approve', reason: null });
  assert.ok(approved.decision.decidedAt);
  assert.deepEqual(await getBudget(budget.id), { ...budget, approvedVersionId: approved.id });
  const unlinked = await costs(job);
  assert.deepEqual(unlinked.budget, { status: 'unavailable', reason: 'NOT_INTEGRATED', amount: null });
  assert.deepEqual(unlinked.estimatedMargin, { status: 'unavailable', amount: null });
  assert.equal((await h.success(await h.request('GET', jobPath))).budgetId, null);

  const linked = await h.success(await postVersion(approved, 'link'));
  assert.deepEqual(linked, { ...budget, jobId: job.id, approvedVersionId: approved.id, linkedVersionId: approved.id });
  await h.error(await postVersion(approved, 'link'), 409, 'BUDGET_STATE_CONFLICT');
  const summary = await h.success(await h.request('GET', `/jobs?clientId=${customer.id}`));
  assert.equal(summary.items.find(entry => entry.id === job.id).budgetId, budget.id);
  const jobView = await h.success(await h.request('GET', jobPath));
  assert.equal(jobView.budgetId, budget.id);
  assert.equal(jobView.budget, null);
  await h.error(await h.request('PATCH', jobPath, { version: jobView.version, clientId: originalJob.client.id }), 409, 'JOB_CLIENT_LOCKED');
  await recordMaterialCost(job);
  const current = await costs(job);
  assert.deepEqual(current.budget, { status: 'available', budgetKey: String(budget.id), versionKey: String(approved.id), amount: '75600.03' });
  assert.deepEqual(current.realCost, { amount: '5.00000', knownAmount: '5.00000', partial: false });
  assert.deepEqual(current.estimatedMargin, { status: 'available', amount: '75595.03000' });

  const { version: revision } = await nextDraft(approved, { discountRate: '0.20' });
  assert.equal(revision.number, 2);
  assert.equal(revision.status, 'draft');
  const revised = await h.success(await postVersion(revision, 'send'));
  await h.error(await postVersion(revised, 'decision', { decision: 'reject' }), 400, 'VALIDATION_FAILED', 'reason', 'REQUIRED');
  assert.deepEqual(await getVersion(revised), revised);
  const reason = 'Cliente solicita revisar el precio de instalación.';
  const rejected = await h.success(await postVersion(revised, 'decision', { decision: 'reject', reason }));
  assert.equal(rejected.status, 'rejected');
  assert.deepEqual(rejected.decision, { actorId: h.accounts.finance.id, decidedAt: rejected.decision.decidedAt, outcome: 'reject', reason });
  assert.ok(rejected.decision.decidedAt);
  await h.error(await postVersion(rejected, 'link'), 409, 'BUDGET_STATE_CONFLICT');
  assert.deepEqual(await getBudget(budget.id), { ...linked, latestVersionId: rejected.id, versionIds: [approved.id, rejected.id] });
  assert.deepEqual(await getVersion(approved), approved);
  assert.deepEqual(await getVersion(rejected), rejected);
  assert.deepEqual((await costs(job)).budget, current.budget);

  const { version: replacement } = await nextDraft(rejected, { discountRate: '0.20' });
  const replacementSent = await h.success(await postVersion(replacement, 'send'));
  const replacementApproved = await h.success(await postVersion(replacementSent, 'decision', { decision: 'approve' }));
  assert.equal((await getBudget(budget.id)).approvedVersionId, replacementApproved.id);
  assert.deepEqual((await costs(job)).budget, current.budget);
  await h.error(await postVersion(approved, 'link'), 409, 'VERSION_CONFLICT');
  assert.equal((await h.success(await postVersion(replacementApproved, 'link'))).linkedVersionId, replacementApproved.id);
  const replacementCosts = await costs(job);
  assert.deepEqual(replacementCosts.budget, { ...current.budget, versionKey: String(replacementApproved.id), amount: '67200.02' });
  assert.deepEqual(replacementCosts.realCost, current.realCost);
  assert.deepEqual(replacementCosts.estimatedMargin, { status: 'available', amount: '67195.02000' });
});

test('only finance reads or writes budgets and the job client must match', async () => {
  const job = await h.create();
  const anotherClient = await h.client('D8 Otro cliente ficticio');
  await h.error(await h.request('GET', `/budgets?jobId=${job.id}`, undefined, { cookie: '' }), 401, 'SESSION_REQUIRED');
  await h.error(await call('POST', '', { ...draftBody(job), clientId: anotherClient.id }), 400, 'VALIDATION_FAILED', 'clientId');
  await h.error(await call('POST', '', { ...draftBody(job), lines: [{ ...lines[0], quantity: '2.0001' }] }),
    400, 'VALIDATION_FAILED', 'lines.0.quantity', 'INVALID_FORMAT');
  await h.error(await call('POST', '', { ...draftBody(job), total: '0.01' }),
    400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');
  const { budget, version } = await createBudget(job);
  const otherRoles = roles.filter(role => role !== 'finance');
  const versionPath = `/budgets/${budget.id}/versions/${version.id}`;
  for (const role of otherRoles) {
    await h.error(await h.request('GET', `/budgets/${budget.id}`, undefined, { role }), 403, 'FORBIDDEN');
    await h.error(await h.request('POST', '/budgets', draftBody(job), { role }), 403, 'FORBIDDEN');
    await h.error(await h.request('POST', `${versionPath}/send`, { version: version.version }, { role }), 403, 'FORBIDDEN');
  }
  const sent = await h.success(await postVersion(version, 'send'));
  for (const role of otherRoles) {
    await h.error(await h.request('POST', `${versionPath}/decision`, { version: sent.version, decision: 'approve' }, { role }), 403, 'FORBIDDEN');
  }
  const approved = await h.success(await postVersion(sent, 'decision', { decision: 'approve' }));
  for (const role of otherRoles) {
    await h.error(await h.request('POST', `${versionPath}/link`, { version: approved.version }, { role }), 403, 'FORBIDDEN');
  }
  await h.error(await h.request('GET', `/jobs/${job.id}/costs`, undefined, finance), 403, 'FORBIDDEN');
  assert.deepEqual(await getVersion(approved), approved);
  assert.equal((await getBudget(budget.id)).linkedVersionId, null);
});

test('concurrent duplicate creation and competing edits leave a single persisted budget revision', async () => {
  const job = await h.create();
  const creates = await Promise.all([call('POST', '', draftBody(job)), call('POST', '', draftBody(job))]);
  assert.deepEqual(creates.map(r => r.status).sort(), [201, 409]);
  const { budget, version } = await h.success(creates.find(r => r.status === 201), 201);
  await h.error(creates.find(r => r.status === 409), 409, 'BUDGET_ALREADY_EXISTS');
  const edits = await Promise.all(['0.20', '0.30'].map(discountRate => editVersion(version, discountRate)));
  assert.deepEqual(edits.map(r => r.status).sort(), [200, 409]);
  const winner = await h.success(edits.find(r => r.status === 200));
  await h.error(edits.find(r => r.status === 409), 409, 'VERSION_CONFLICT');
  assert.equal(winner.id, version.id);
  assert.equal(winner.version, version.version + 1);
  assert.equal(winner.discountRate, edits[0].status === 200 ? '0.2000' : '0.3000');
  assert.deepEqual(await h.success(await call('GET', `?jobId=${job.id}`)), budget);
  assert.deepEqual(await getVersion(version), winner);
});

test('finalized jobs block budget mutations and preserve finance reads', async () => {
  // D12 closure prerequisites have their own suite. Set only the job status to isolate the D8 guard.
  const finalize = job => h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [job.id]);
  const empty = await h.create();
  await finalize(empty);
  await h.error(await call('POST', '', draftBody(empty)), 409, 'JOB_CLOSED');

  const draftJob = await h.create();
  const { version: draft } = await createBudget(draftJob);
  await finalize(draftJob);
  await h.error(await editVersion(draft, '0.25'), 409, 'JOB_CLOSED');
  await h.error(await postVersion(draft, 'send'), 409, 'JOB_CLOSED');
  assert.deepEqual(await getVersion(draft), draft);

  const sentJob = await h.create();
  const { version } = await createBudget(sentJob);
  const sent = await h.success(await postVersion(version, 'send'));
  await finalize(sentJob);
  await h.error(await postVersion(sent, 'decision', { decision: 'approve' }), 409, 'JOB_CLOSED');
  assert.deepEqual(await getVersion(sent), sent);

  const approvedJob = await h.create();
  const created = await createBudget(approvedJob);
  const sentForApproval = await h.success(await postVersion(created.version, 'send'));
  const approved = await h.success(await postVersion(sentForApproval, 'decision', { decision: 'approve' }));
  await finalize(approvedJob);
  await h.error(await call('POST', `/${approved.budgetId}/versions`, { baseVersionId: approved.id, lines }), 409, 'JOB_CLOSED');
  await h.error(await postVersion(approved, 'link'), 409, 'JOB_CLOSED');
  assert.deepEqual(await getVersion(approved), approved);
});
