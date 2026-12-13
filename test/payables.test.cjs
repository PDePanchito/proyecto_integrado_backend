const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { auditEventSchema } = require('../dist/audit/audit-event');
const { auditViews } = require('../dist/audit/audit-history-view');
const { RequestValidationError } = require('../dist/http/request-validation.error');
const { documentInput } = require('../dist/payables/payable-input');

test('D11 requires a supplier and explicit invoice, amount and due date', () => {
  const input = { supplierId: 12, documentNumber: ' Fac-Demo-2001 ', amount: '00080000.0', dueOn: '2026-12-20' };
  assert.deepEqual(documentInput(input), { ...input, documentNumber: 'Fac-Demo-2001', amount: '80000.00' });
  for (const field of Object.keys(input)) {
    assert.throws(() => documentInput({ ...input, [field]: undefined }), RequestValidationError);
  }
  for (const extra of [{ clientId: 1 }, { jobId: 1 }, { purchaseOrderId: 1 }, { purchaseOrderReference: 'OC-1' }, { balance: '80000.00' }]) {
    assert.throws(() => documentInput({ ...input, ...extra }), RequestValidationError);
  }
  assert.throws(() => documentInput({ ...input, supplierId: '12' }), RequestValidationError);
  assert.throws(() => documentInput({ ...input, documentNumber: '   ' }), RequestValidationError);
});

test('D11 audit accepts only safe identifiers and projects supplier references', async () => {
  const base = { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: 1 },
    module: 'payables', entity: 'payable', recordId: 2, outcome: 'success' };
  const created = auditEventSchema.parse({ ...base, action: 'payable.create', details: { supplierId: 4 } });
  const payment = auditEventSchema.parse({ ...base, action: 'payable.payment', details: { supplierId: 4, paymentId: 3 } });
  assert.equal(auditEventSchema.safeParse({ ...payment, details: { supplierId: 4 } }).success, false);
  assert.equal(auditEventSchema.safeParse({ ...payment, details: { ...payment.details, reference: 'transfer', amount: '20000.00' } }).success, false);
  const views = await auditViews({ query: async () => [] }, [created, payment]);
  for (const [index, view] of views.entries()) {
    assert.deepEqual(view.record, { kind: 'payable', id: 2, label: null });
    assert.deepEqual(view.related, [{ kind: 'supplier', id: 4, label: null }]);
    assert.deepEqual(view.details, [created, payment][index].details);
  }
});
