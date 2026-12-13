const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { auditEventSchema } = require('../dist/audit/audit-event');
const { RequestValidationError } = require('../dist/http/request-validation.error');
const { createPurchaseOrderInput, itemOptionsQueryInput, purchaseOrdersQueryInput } = require('../dist/purchase-orders/purchase-order-input');

const details = run => {
  try { run(); } catch (error) {
    assert.ok(error instanceof RequestValidationError);
    return error.details.map(d => `${d.field}:${d.code}`).sort();
  }
  assert.fail('expected a validation error');
};

test('D9 normalizes the order number, notes and decimals to their stored scales', () => {
  const order = createPurchaseOrderInput({ orderNumber: ' oc-demo-0001 ', supplierId: 21, orderDate: '2028-02-29',
    lines: [{ itemId: 101, quantity: '0024', unitPrice: '85000' }, { itemId: 102, quantity: '2.5', unitPrice: '0' }] });
  assert.deepEqual(order, { orderNumber: 'OC-DEMO-0001', supplierId: 21, orderDate: '2028-02-29', notes: null,
    lines: [{ itemId: 101, quantity: '24.000', unitPrice: '85000.00' }, { itemId: 102, quantity: '2.500', unitPrice: '0.00' }] });
  assert.equal(createPurchaseOrderInput({ ...order, notes: '  Entrega parcial  ' }).notes, 'Entrega parcial');
  assert.equal(createPurchaseOrderInput({ ...order, notes: null }).notes, null);
  const largest = createPurchaseOrderInput({ ...order, lines: [{ itemId: 1, quantity: '999999999999999.999', unitPrice: '9999999999999999.99' }] });
  assert.deepEqual(largest.lines[0], { itemId: 1, quantity: '999999999999999.999', unitPrice: '9999999999999999.99' });
});

test('D9 reports duplicate items together with every structural error', () => {
  const lines = [{ itemId: 5, quantity: '1', unitPrice: '1' }, { itemId: 6, quantity: '0.000', unitPrice: '1' },
    { itemId: 5, quantity: '1', unitPrice: '1e2' }, { itemId: 6, quantity: '-1', unitPrice: '1' }];
  assert.deepEqual(details(() => createPurchaseOrderInput({ orderNumber: 'OC-1', supplierId: 1, orderDate: '2026-11-20', lines })), [
    'lines.1.quantity:OUT_OF_RANGE', 'lines.2.itemId:DUPLICATE', 'lines.2.unitPrice:INVALID_FORMAT',
    'lines.3.itemId:DUPLICATE', 'lines.3.quantity:OUT_OF_RANGE',
  ]);
  assert.deepEqual(details(() => createPurchaseOrderInput({ orderNumber: 'OC-1', supplierId: 1, orderDate: '2026-11-20',
    lines: [{ itemId: 5, quantity: '1', unitPrice: '1', lineAmount: '1' }], totalAmount: '1' })), ['body:UNEXPECTED_PARAMETER', 'lines.0:UNEXPECTED_PARAMETER']);
});

test('D9 exact lookup excludes search, supplier and later pages', () => {
  assert.deepEqual(purchaseOrdersQueryInput({}), { limit: 20, offset: 0 });
  assert.deepEqual(purchaseOrdersQueryInput({ orderNumber: ' oc-demo-0001 ', limit: '5' }), { orderNumber: 'OC-DEMO-0001', limit: 5, offset: 0 });
  assert.deepEqual(purchaseOrdersQueryInput({ q: ' sur ', supplierId: '21', offset: '40' }), { q: 'sur', supplierId: 21, limit: 20, offset: 40 });
  assert.deepEqual(details(() => purchaseOrdersQueryInput({ orderNumber: 'A', q: 'x', supplierId: '1', offset: '20' })),
    ['query.offset:OUT_OF_RANGE', 'query.q:UNEXPECTED_PARAMETER', 'query.supplierId:UNEXPECTED_PARAMETER']);
  for (const orderNumber of ['', ' ', 'OC 1', 'P'.repeat(41), 'OC\u0000']) {
    assert.deepEqual(details(() => purchaseOrdersQueryInput({ orderNumber })), ['query.orderNumber:INVALID_FORMAT']);
  }
  assert.deepEqual(details(() => purchaseOrdersQueryInput({ orderNumber: ['A', 'B'] })), ['query.orderNumber:INVALID_TYPE']);
  assert.deepEqual(details(() => itemOptionsQueryInput({ supplierId: '1' })), ['query:UNEXPECTED_PARAMETER']);
});

test('D9 audit accepts identifiers and line count but rejects order contents', () => {
  const event = { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: 3 }, module: 'purchase_orders',
    entity: 'purchase_order', action: 'purchase_order.create', recordId: 31, outcome: 'success', details: { supplierId: 21, lineCount: 2 } };
  assert.equal(auditEventSchema.safeParse(event).success, true);
  for (const extra of [{ orderNumber: 'OC-DEMO-0001' }, { totalAmount: '2079000.00000' }, { notes: 'x' }]) {
    assert.equal(auditEventSchema.safeParse({ ...event, details: { ...event.details, ...extra } }).success, false);
  }
  assert.equal(auditEventSchema.safeParse({ ...event, details: { supplierId: 21, lineCount: 0 } }).success, false);
  assert.equal(auditEventSchema.safeParse({ ...event, actor: { kind: 'system' } }).success, false);
});
