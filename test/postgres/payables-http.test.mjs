import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { Item } from '../../dist/items/item.entity.js';
import { Party } from '../../dist/parties/party.entity.js';
import { Supplier } from '../../dist/suppliers/supplier.entity.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';
import { harness, roles } from '../helpers/jobs-http.mjs';

const base = '/payables';
const finance = { role: 'finance' };
const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' });
const supplierIds = [], partyIds = [], itemIds = [];
let h, supplier, warehouse, item;
const code = () => randomUUID().toUpperCase();

async function supplierFixture() {
  const party = await h.db.manager.save(Party, { rut: `${randomInt(10000000, 100000000)}-K`,
    legalName: 'Proveedor ficticio D11', businessLine: 'Materiales demo' });
  partyIds.push(party.id);
  const row = await h.db.manager.save(Supplier, { partyId: party.id, supplierCode: code(),
    contactName: 'Contacto Demo', contactPhone: '+56900000001', paymentDays: 30 });
  supplierIds.push(row.id);
  return { id: row.id, name: party.legalName };
}

before(async () => {
  h = await harness();
  supplier = await supplierFixture();
  warehouse = await h.db.manager.save(Warehouse, { name: 'Bodega D11 ' + randomUUID() });
  item = await h.db.manager.save(Item, { itemCode: code(), name: 'Artículo D11', unit: 'UN', currentListPrice: '200.00' });
  itemIds.push(item.id);
});

after(async () => {
  if (!h) return;
  try {
    await h.db.transaction(async m => {
      for (const table of ['payable_receipts', 'payable_payments']) {
        await m.query(`DELETE FROM public.${table} WHERE document_id IN (
          SELECT id FROM public.payable_documents WHERE supplier_id=ANY($1::int[]))`, [supplierIds]);
      }
      await m.query('DELETE FROM public.payable_documents WHERE supplier_id=ANY($1::int[])', [supplierIds]);

      // Remove only fixtures from the append-only inventory ledger.
      const warehouseActor = h.accounts.warehouse.id, managementActor = h.accounts.management.id;
      const triggers = [['inventory_movements', 'inventory_movements_immutable'],
        ['inventory_movement_lines', 'inventory_movement_lines_immutable'],
        ['inventory_reversal_requests', 'inventory_reversal_requests_decision_only']];
      for (const [table, trigger] of triggers) await m.query(`ALTER TABLE public.${table} DISABLE TRIGGER ${trigger}`);
      const actors = [warehouseActor, managementActor];
      await m.query('DELETE FROM public.inventory_idempotency WHERE actor_id=ANY($1::int[])', [actors]);
      await m.query('DELETE FROM public.inventory_reversal_requests WHERE requested_by=$1', [warehouseActor]);
      // Both movements and lines have self-references with ON DELETE RESTRICT.
      for (const isReversal of [true, false]) {
        await m.query(`DELETE FROM public.inventory_movement_lines WHERE movement_id IN
          (SELECT id FROM public.inventory_movements WHERE author_id=ANY($1::int[]) AND (type='reversa')=$2)`, [actors, isReversal]);
        await m.query(`DELETE FROM public.inventory_movements WHERE author_id=ANY($1::int[]) AND (type='reversa')=$2`, [actors, isReversal]);
      }
      for (const [table, trigger] of triggers) await m.query(`ALTER TABLE public.${table} ENABLE TRIGGER ${trigger}`);
      await m.query('DELETE FROM public.inventory_balances WHERE item_id=ANY($1::int[])', [itemIds]);
      await m.query('DELETE FROM public.items WHERE id=ANY($1::int[])', [itemIds]);
      await m.query('DELETE FROM public.suppliers WHERE id=ANY($1::int[])', [supplierIds]);
      await m.query('DELETE FROM public.parties WHERE id=ANY($1::int[])', [partyIds]);
      if (warehouse) await m.delete(Warehouse, warehouse.id);
    });
  } finally {
    await h.cleanup();
  }
});

function day(offset = 0) {
  const parts = Object.fromEntries(calendar.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + offset)).toISOString().slice(0, 10);
}

const documentBody = extra => ({ supplierId: supplier.id, documentNumber: `FAC-D11-${randomUUID()}`,
  dueOn: day(-2), amount: '80000.00', ...extra });
const paymentBody = extra => ({ paidOn: day(-2), amount: '20000.00', reference: 'TRANSF-DEMO-21', ...extra });
const send = (path, body, key) => h.request('POST', path, body, { ...finance, key });
const get = path => h.request('GET', path, undefined, finance).then(h.success);
const create = body => send(base, body).then(r => h.success(r, 201));
const detail = id => get(`${base}/${id}`);
const history = (id, query = '') => get(`${base}/${id}/payments${query}`);
const pay = (id, body, key) => send(`${base}/${id}/payments`, body, key);

async function purchase({ supplierId, documentNumber }, extra = {}) {
  return h.success(await h.request('POST', '/inventory/movements', { type: 'ingreso_compra', warehouseId: warehouse.id,
    supplierId, documentNumber, occurredAt: '2026-01-01T10:00:00-03:00',
    lines: [{ itemId: item.id, quantity: '10', unitCost: '200.00' }], ...extra }, { role: 'warehouse' }), 201);
}

async function withPurchase(extra) {
  const body = documentBody(extra);
  await purchase(body);
  return create(body);
}

test('CP-54, CP-55 and CP-56: a partial supplier payment, concurrent replay and invalid requests', async () => {
  const body = documentBody({ documentNumber: 'FAC-DEMO-2001-' + randomUUID() });
  await purchase({ ...body, documentNumber: body.documentNumber.toUpperCase() },
    { lines: [{ itemId: item.id, quantity: '50', unitCost: '1600.00' }] });

  const createKey = randomUUID();
  const doc = await h.success(await send(base, { ...body, documentNumber: `  ${body.documentNumber} `, amount: '80000' }, createKey), 201);
  assert.deepEqual(doc, { id: doc.id, ...body, supplierName: supplier.name, currency: 'CLP', paidAmount: '0.00',
    balance: '80000.00', paymentCount: 0, status: 'overdue' });
  assert.deepEqual(await h.success(await send(base, body, createKey), 201), doc);
  await h.error(await send(base, { ...body, documentNumber: ` ${body.documentNumber.toLowerCase()} ` }), 409, 'DOCUMENT_NUMBER_DUPLICATE');
  await h.error(await send(base, { ...body, amount: '80000.01' }, createKey), 409, 'IDEMPOTENCY_KEY_REUSED');

  const payment = paymentBody(), paymentKey = randomUUID();
  await h.error(await pay(doc.id, payment, createKey), 409, 'IDEMPOTENCY_KEY_REUSED');
  const receipts = await Promise.all([
    pay(doc.id, { ...payment, amount: '20000', reference: ` ${payment.reference} ` }, paymentKey),
    pay(doc.id, payment, paymentKey),
  ]);
  const receipt = await h.success(receipts[0], 201);
  const { id, username, displayName } = h.accounts.finance;
  assert.deepEqual(receipt, { balance: '60000.00', payment: { id: receipt.payment.id, documentId: doc.id, ...payment,
    registeredAt: receipt.payment.registeredAt, registeredBy: { id, username, displayName } } });
  assert.match(receipt.payment.registeredAt, /^\d{4}-\d{2}-\d{2}T.*Z$/);
  assert.deepEqual(await h.success(receipts[1], 201), receipt);
  await h.error(await pay(doc.id, { ...payment, amount: '20000.01' }, paymentKey), 409, 'IDEMPOTENCY_KEY_REUSED');

  for (const [amount, code] of [['-20000.00', 'INVALID_FORMAT'], ['0.00', 'OUT_OF_RANGE'], ['1.001', 'OUT_OF_RANGE'], [1, 'OUT_OF_RANGE']]) {
    await h.error(await pay(doc.id, { ...payment, amount }), 400, 'VALIDATION_FAILED', 'amount', code);
  }
  await h.error(await pay(2147483647, payment), 404, 'NOT_FOUND');
  await h.error(await pay(doc.id, { ...payment, amount: '60000.01' }), 409, 'PAYMENT_EXCEEDS_BALANCE');
  const current = { ...doc, paidAmount: '20000.00', balance: '60000.00', paymentCount: 1 };
  assert.deepEqual(await detail(doc.id), current);
  assert.deepEqual(await history(doc.id), { items: [receipt.payment], total: 1, limit: 20, offset: 0 });
  const listed = await get(base);
  assert.deepEqual(listed.items.filter(row => row.documentNumber === body.documentNumber), [current]);

  const events = await h.db.query(`SELECT payload FROM public.audit_outbox WHERE payload->>'module'='payables'
    AND payload->>'recordId'=$1 ORDER BY payload->>'action'`, [String(doc.id)]);
  assert.deepEqual(events.map(({ payload }) => [payload.action, payload.entity, payload.actor, payload.outcome, payload.details]), [
    ['payable.create', 'payable', { kind: 'user', userId: id }, 'success', { supplierId: supplier.id }],
    ['payable.payment', 'payable', { kind: 'user', userId: id }, 'success', { supplierId: supplier.id, paymentId: receipt.payment.id }],
  ]);
});

test('V1: two D4 purchase receipts for one invoice produce one obligation', async () => {
  const body = documentBody({ documentNumber: 'FAC-DEMO-1001-' + randomUUID(), amount: '2079000.00' });
  const purchaseOrderReference = 'OC-DEMO-0001-' + randomUUID();
  const cable = await h.db.manager.save(Item, { itemCode: code(), name: 'Cable ficticio', unit: 'M', currentListPrice: '6500.00' });
  itemIds.push(cable.id);
  await purchase(body, { purchaseOrderReference, lines: [{ itemId: item.id, quantity: '24', unitCost: '85000.00' }] });
  await purchase({ ...body, documentNumber: body.documentNumber.toLowerCase() },
    { purchaseOrderReference, lines: [{ itemId: cable.id, quantity: '6', unitCost: '6500.00' }] });

  const doc = await create(body);
  await h.error(await send(base, { ...body, documentNumber: body.documentNumber.toUpperCase() }), 409, 'DOCUMENT_NUMBER_DUPLICATE');
  await h.error(await send(base, { ...body, documentNumber: purchaseOrderReference }), 404, 'NOT_FOUND');
  assert.equal(doc.balance, '2079000.00');
  assert.deepEqual((await get(base)).items.filter(entry => entry.documentNumber === body.documentNumber), [doc]);
});

test('a payable requires a current D4 invoice from the selected active supplier', async () => {
  const body = documentBody();
  const other = await supplierFixture();
  const inactive = await supplierFixture();
  await purchase({ ...body, supplierId: inactive.id });
  await h.db.manager.update(Supplier, inactive.id, { isActive: false });
  const movement = await purchase(body);
  await h.error(await send(base, { ...body, supplierId: other.id }), 404, 'NOT_FOUND');
  await h.error(await send(base, { ...body, supplierId: 2147483647 }), 404, 'NOT_FOUND');
  await h.error(await send(base, { ...body, supplierId: inactive.id }), 409, 'SUPPLIER_INACTIVE');
  await h.error(await send(base, { ...body, jobId: 1 }), 400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');

  const request = await h.success(await h.request('POST', `/inventory/movements/${movement.id}/reversal-requests`,
    { reason: 'Corrección ficticia' }, { role: 'warehouse' }), 201);
  const decision = await h.success(await h.request('POST', `/inventory/reversal-requests/${request.id}/decision`,
    { action: 'authorize', reason: 'Corrección ficticia' }));
  assert.ok(decision.reversalMovementId);
  const key = randomUUID();
  await h.error(await send(base, body, key), 404, 'NOT_FOUND');
  await purchase(body);
  const restored = await h.success(await send(base, body, key), 201);
  assert.equal(restored.supplierId, supplier.id);
  assert.equal(restored.documentNumber, body.documentNumber);
  await purchase({ ...body, supplierId: other.id });
  const separate = await create({ ...body, supplierId: other.id });
  assert.equal(separate.supplierId, other.id);
  assert.notEqual(separate.id, restored.id);
});

test('CP-14: only finance can read or write any payable route', async () => {
  const body = documentBody();
  await purchase(body);
  const doc = await create(body);
  for (const [method, path, payload] of [
    ['GET', base], ['GET', `${base}/${doc.id}`], ['GET', `${base}/${doc.id}/payments`],
    ['POST', base, body], ['POST', `${base}/${doc.id}/payments`, paymentBody()],
  ]) {
    await h.error(await h.request(method, path, payload, { cookie: '' }), 401, 'SESSION_REQUIRED');
    for (const role of roles.filter(role => role !== 'finance')) {
      await h.error(await h.request(method, path, payload, { role }), 403, 'FORBIDDEN');
    }
  }
  await h.error(await h.request('GET', `${base}/bad/payments`), 403, 'FORBIDDEN');
  await h.error(await h.request('GET', `${base}/bad/payments`, undefined, finance), 404, 'NOT_FOUND');
  await h.error(await send(base, body, 'not-a-uuid'), 400, 'VALIDATION_FAILED', 'Idempotency-Key', 'INVALID_FORMAT');
  await h.error(await pay(doc.id, { ...paymentBody(), registeredBy: h.accounts.management.id }),
    400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');
  assert.deepEqual(await detail(doc.id), doc);
  assert.equal((await history(doc.id)).total, 0);
});

test('different payment keys serialize on the balance, with an exact payoff and ordered history', async () => {
  const doc = await withPurchase();
  const partial = await h.success(await pay(doc.id, paymentBody()), 201);
  const runner = h.db.createQueryRunner();
  let requests;
  let responses;
  try {
    await runner.startTransaction();
    await runner.query('SELECT id FROM public.payable_documents WHERE id=$1 FOR UPDATE', [doc.id]);
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    requests = Promise.allSettled(['TRANSFER-A', 'TRANSFER-B'].map(reference =>
      pay(doc.id, paymentBody({ amount: '50000.00', paidOn: day(-4), reference }))));
    // The second transaction can queue behind the first tuple-lock waiter.
    let count = 0;
    for (let attempt = 0; attempt < 200 && count < 2; attempt++) {
      [{ count }] = await h.db.query(`WITH RECURSIVE blocked(pid) AS (
        SELECT $1::int UNION
        SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid=ANY(pg_blocking_pids(a.pid))
      ) SELECT count(*)::int-1 AS count FROM blocked`, [pid]);
      if (count < 2) await setTimeout(15);
    }
    assert.equal(count, 2);
    await runner.commitTransaction();
    responses = (await requests).map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    await requests;
  }

  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
  const winner = await h.success(responses.find(response => response.status === 201), 201);
  assert.equal(winner.balance, '10000.00');
  await h.error(responses.find(response => response.status === 409), 409, 'PAYMENT_EXCEEDS_BALANCE');
  const last = await h.success(await pay(doc.id, paymentBody({ amount: '10000.00', paidOn: partial.payment.paidOn })), 201);
  assert.equal(last.balance, '0.00');
  assert.deepEqual(await detail(doc.id), { ...doc, paidAmount: '80000.00', balance: '0.00', paymentCount: 3, status: 'paid' });
  assert.deepEqual(await history(doc.id, '?limit=1&offset=1'), { items: [partial.payment], total: 3, limit: 1, offset: 1 });
  assert.deepEqual((await history(doc.id)).items, [last.payment, partial.payment, winner.payment]);
});

test('status and Santiago due dates are applied before ordered pagination', async () => {
  const early = await withPurchase({ dueOn: day(-6) });
  const tied = await withPurchase({ dueOn: early.dueOn });
  const pending = await withPurchase({ dueOn: day(3) });
  const paid = await withPurchase({ dueOn: day(-7) });
  await h.success(await pay(paid.id, paymentBody({ amount: paid.amount })), 201);
  for (const [status, ids] of [['overdue', [early.id, tied.id]], ['pending', [pending.id]], ['paid', [paid.id]]]) {
    const found = [];
    for (let offset = 0; ; offset++) {
      const page = await get(`${base}?status=${status}&limit=1&offset=${offset}`);
      assert.equal(page.limit, 1);
      assert.equal(page.offset, offset);
      assert.equal(page.items.length, offset < page.total ? 1 : 0);
      for (const entry of page.items) {
        assert.equal(entry.status, status);
        if ([early.id, tied.id, pending.id, paid.id].includes(entry.id)) found.push(entry.id);
      }
      if (offset + 1 >= page.total) break;
    }
    assert.deepEqual(found, ids);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const dueOn = day();
    const today = await withPurchase({ dueOn });
    const view = await detail(today.id);
    if (day() !== dueOn) continue;
    assert.equal(view.status, 'pending');
    return;
  }
  assert.fail('Santiago business date did not stabilize');
});
