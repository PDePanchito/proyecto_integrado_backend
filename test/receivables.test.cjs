const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { auditEventSchema } = require('../dist/audit/audit-event');
const { collectedAmountSourceInput } = require('../dist/costing/costing-input');
const { defaultCollectedAmount } = require('../dist/costing/default-costing-ports');
const { RequestValidationError } = require('../dist/http/request-validation.error');
const { documentInput, documentsQuery, paymentInput, paymentsQuery } = require('../dist/receivables/receivable-input');

test('D10 normalizes document and payment submissions without losing decimal precision', () => {
  const document = documentInput({ clientId: 12, documentNumber: ' FV-1041 ', amount: '000100000.0', dueOn: '2028-02-29' });
  assert.deepEqual(document, { clientId: 12, jobId: null, documentNumber: 'FV-1041', amount: '100000.00', dueOn: '2028-02-29' });
  const payment = paymentInput({ paidOn: '2026-12-04', amount: '9999999999999999.99', reference: ' TR-4012 ' });
  assert.deepEqual(payment, { paidOn: '2026-12-04', amount: '9999999999999999.99', reference: 'TR-4012' });
  for (const amount of [30_000, '0.00', '-1.00', '.50', '1.002', '1e4', '10000000000000000.00']) {
    assert.throws(() => paymentInput({ ...payment, amount }), RequestValidationError);
  }
  assert.throws(() => paymentInput({ ...payment, registeredBy: 1 }), RequestValidationError);
  assert.throws(() => paymentInput({ ...payment, paidOn: '2026-02-29' }), RequestValidationError);
  assert.throws(() => documentInput({ ...document, jobId: '1' }), RequestValidationError);
});

test('D10 list filters and history use the documented bounded query fields', () => {
  assert.deepEqual(documentsQuery({ status: 'overdue' }), { status: 'overdue', limit: 20, offset: 0 });
  assert.deepEqual(paymentsQuery({ offset: '2147483647', limit: '100' }), { limit: 100, offset: 2147483647 });
  for (const query of [{ limit: '0' }, { limit: '101' }, { offset: '2147483648' }, { status: 'open' }]) {
    assert.throws(() => documentsQuery(query), RequestValidationError);
  }
  assert.throws(() => paymentsQuery({ status: 'paid' }), RequestValidationError);
});

test('D10 audit accepts identifiers and rejects commercial values', () => {
  const event = { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: 1 },
    module: 'receivables', entity: 'receivable', action: 'receivable.payment', recordId: 2, outcome: 'success',
    details: { jobId: null, paymentId: 3 } };
  assert.equal(auditEventSchema.safeParse(event).success, true);
  assert.equal(auditEventSchema.safeParse({ ...event, details: { ...event.details, amount: '30000.00', reference: 'TR-4012' } }).success, false);
});

test('D12 default collections use the supplied transaction and allow an exact multi-document aggregate', async () => {
  for (const amount of ['0.00', '19999999999999999.98', '9'.repeat(26) + '.99']) {
    const manager = { async query(sql, params) {
      assert.deepEqual(params, [17]);
      assert.match(sql, /SUM\(p.amount\)/);
      assert.match(sql, /FROM public\.receivable_documents d JOIN public\.receivable_payments p ON p.document_id=d.id WHERE d.job_id=\$1/);
      return [{ amount }];
    } };
    assert.deepEqual(collectedAmountSourceInput(await defaultCollectedAmount.total(17, manager)),
      { status: 'available', data: { amount } });
  }
  assert.throws(() => collectedAmountSourceInput({ status: 'available', data: { amount: '1' + '0'.repeat(26) + '.00' } }));
});
