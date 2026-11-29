const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { createLaborRateInput, laborRatesQueryInput } = require('../dist/costing/costing-input');
const { RequestValidationError } = require('../dist/http/request-validation.error');
const { auditEventSchema } = require('../dist/audit/audit-event');
const defaults = require('../dist/costing/default-costing-ports');
const { ApiErrorFilter } = require('../dist/http/api-error.filter');
const { CostingError } = require('../dist/costing/costing.error');
const { approvedLaborSourceInput, approvedBudgetSourceInput, collectedAmountSourceInput } = require('../dist/costing/costing-input');
const { CostingAccessService } = require('../dist/costing/costing-access.service');
const { JobCostsService } = require('../dist/costing/job-costs.service');
const { LaborRatesService } = require('../dist/costing/labor-rates.service');
const { AuthError } = require('../dist/auth/auth.error');

test('labor rates validate decimal strings, strict bodies, ISO instants and required reasons', () => {
  const valid = { hourlyRate: '18000.00', reason: ' Tarifa autorizada ' };
  assert.deepEqual(createLaborRateInput(valid), { hourlyRate: '18000.00', reason: 'Tarifa autorizada' });
  for (const hourlyRate of ['1', '0.01', '9999999999999999.99', '0001.50']) {
    assert.equal(createLaborRateInput({ ...valid, hourlyRate }).hourlyRate, hourlyRate);
  }
  for (const effectiveFrom of ['2026-11-29T15:00:00Z', '2026-11-29T12:00:00-03:00']) {
    assert.equal(createLaborRateInput({ ...valid, effectiveFrom }).effectiveFrom, effectiveFrom);
  }
  for (const [field, values] of [
    ['hourlyRate', [undefined, null, 18000, '0', '0.00', '-1', '1e3', 'NaN', 'Infinity', ' 1', '.50', '1.', '1.001', '10000000000000000']],
    ['reason', [undefined, null, 1, '', '   ', 'x'.repeat(1001), 'dato\nprivado', 'dato\u007f']],
    ['effectiveFrom', [null, 1, '', '2026-01-01', '2026-02-30T00:00:00Z', 'infinity', '2026-11-29T10:00:00']],
  ]) {
    for (const value of values) assert.throws(() => createLaborRateInput({ ...valid, [field]: value }), RequestValidationError);
  }
  for (const value of [null, [], 'private', { ...valid, unknown: 'private' }]) {
    assert.throws(() => createLaborRateInput(value), RequestValidationError);
  }
});

test('labor rate pagination shares bounded strict pagination rules', () => {
  assert.deepEqual(laborRatesQueryInput({}), { limit: 20, offset: 0 });
  assert.deepEqual(laborRatesQueryInput({ limit: '100', offset: '2147483647' }), { limit: 100, offset: 2147483647 });
  for (const query of [{ limit: '0' }, { limit: '101' }, { limit: ['1', '2'] }, { offset: '-1' },
    { offset: '2147483648' }, { offset: '1.5' }, { unknown: 'private' }]) {
    assert.throws(() => laborRatesQueryInput(query), RequestValidationError);
  }
});

test('all four default ports explicitly report NOT_INTEGRATED rather than a zero', async () => {
  for (const [port, method] of [[defaults.defaultApprovedLabor, 'currentApproved'], [defaults.defaultSheetClosureFacts, 'facts'],
    [defaults.defaultApprovedBudget, 'total'], [defaults.defaultCollectedAmount, 'total']]) {
    assert.deepEqual(await port[method](1, {}), { status: 'unavailable', reason: 'NOT_INTEGRATED' });
  }
});

test('labor rate audit schema only accepts safe user success metadata', () => {
  const event = { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: 1 },
    module: 'costing', action: 'labor_rate.create', entity: 'labor_rate', recordId: 1, outcome: 'success', details: {} };
  assert.equal(auditEventSchema.safeParse(event).success, true);
  for (const change of [{ actor: { kind: 'system' } }, { recordId: null }, { outcome: 'failure' }, { module: 'inventory' },
    { entity: 'job' }, { body: 'private' }, ...['hourlyRate', 'hours', 'reason', 'token'].map(key => ({ details: { [key]: 'private' } }))]) {
    assert.equal(auditEventSchema.safeParse({ ...event, ...change }).success, false);
  }
});

test('CostingError is filtered to its public code', () => {
  let status, body;
  const response = { locals: {}, status(value) { status = value; return this; }, json(value) { body = value; } };
  new ApiErrorFilter().catch(new CostingError('LABOR_RATE_EFFECTIVE_FROM_CONFLICT'), {
    switchToHttp: () => ({ getResponse: () => response }),
  });
  assert.equal(status, 409);
  assert.deepEqual(body, { code: 'LABOR_RATE_EFFECTIVE_FROM_CONFLICT' });
});

test('D6 contract accepts current versions once and rejects duplicate sheets, invalid dates and coerced hours', () => {
  const contribution = { sheetKey: 'S1', versionKey: 'v2', hours: '999999999999999.999',
    approvedAt: '2190-01-01T00:00:00.123456Z' };
  const source = { status: 'available', data: [contribution] };
  assert.deepEqual(approvedLaborSourceInput(source), source);
  assert.deepEqual(approvedLaborSourceInput({ status: 'available', data: [] }), { status: 'available', data: [] });
  for (const data of [[contribution, { ...contribution, versionKey: 'v1' }], [contribution, contribution],
    ...[null, 2, '-1', '1e3', '1.0001', '1000000000000000'].map(hours => [{ ...contribution, hours }]),
    [{ ...contribution, sheetKey: ' ' }], [{ ...contribution, versionKey: '' }],
    [{ ...contribution, approvedAt: '2026-02-30T00:00:00Z' }], [{ ...contribution, ignored: true }]]) {
    assert.throws(() => approvedLaborSourceInput({ status: 'available', data }), error => !(error instanceof RequestValidationError));
  }
});

test('financial ports distinguish a real zero from missing integration and preserve decimal strings', () => {
  for (const [parse, data] of [[approvedBudgetSourceInput, { budgetKey: 'B1', versionKey: 'v1', amount: '9999999999999999.99' }],
    [collectedAmountSourceInput, { amount: '0' }]]) {
    assert.deepEqual(parse({ status: 'available', data }), { status: 'available', data });
    assert.deepEqual(parse({ status: 'unavailable', reason: 'NOT_INTEGRATED' }), { status: 'unavailable', reason: 'NOT_INTEGRATED' });
    for (const amount of [0, null, 'NaN', '-1', '1.001', '10000000000000000']) {
      assert.throws(() => parse({ status: 'available', data: { ...data, amount } }));
    }
    assert.throws(() => parse({ status: 'unavailable', reason: 'NOT_INTEGRATED', data }));
  }
});

test('costing checks session and management role before identifiers, inputs or database lookup', async () => {
  const identity = { id: randomUUID(), accountId: 1 };
  for (const role of ['finance', 'warehouse', 'supervisor', 'technician', 'reader']) {
    const access = new CostingAccessService({ async session(_identity, activity) {
      assert.equal(activity, false);
      return { user: { role } };
    } });
    const database = { async get() { assert.fail('Unauthorized lookup'); } };
    const costs = new JobCostsService(database, access);
    const rates = new LaborRatesService(database, access);
    for (const operation of [costs.get(identity, 'bad', {}), costs.get(identity, '2147483647', {}),
      rates.list(identity, {}), rates.create(identity, null)]) {
      await assert.rejects(operation, { code: 'FORBIDDEN' });
    }
  }
  const access = new CostingAccessService({ async session() { throw new AuthError('SESSION_REQUIRED'); } });
  await assert.rejects(new JobCostsService({}, access).get(null, 'bad', {}), { code: 'SESSION_REQUIRED' });
});

