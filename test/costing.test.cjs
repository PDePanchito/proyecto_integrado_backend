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
const { closeJobInput, sheetClosureFactsSourceInput, closureSnapshotSchema } = require('../dist/costing/costing-input');
const { JobClosuresService } = require('../dist/costing/job-closures.service');
const { jobCloseConditions } = require('../dist/costing/costing.error');

test('close accepts exactly an empty object; D6 facts require strict nonnegative integer counts', () => {
  assert.deepEqual(closeJobInput({}), {});
  for (const value of [undefined, null, [], '', 1, { status: 'finalizada' }, { idempotencyKey: randomUUID() }]) {
    assert.throws(() => closeJobInput(value), RequestValidationError);
  }
  const data = { approvedSignedCount: 1, pendingCount: 0, observedCount: 0 };
  assert.deepEqual(sheetClosureFactsSourceInput({ status: 'available', data }), { status: 'available', data });
  for (const count of [-1, '1', 1.5, NaN, Infinity, null, undefined]) {
    assert.throws(() => sheetClosureFactsSourceInput({ status: 'available', data: { ...data, pendingCount: count } }));
  }
  assert.throws(() => sheetClosureFactsSourceInput({ status: 'available', data: { ...data, extra: true } }));
});

test('closure snapshots are strict version 1 with exact decimal strings and no private fields', () => {
  const value = { schemaVersion: 1, materials: { amount: '1.00000', movementCount: 0, items: [] },
    labor: { hours: '1.000', amount: '2.00000', contributions: [] }, realCost: '3.00000',
    budget: { status: 'unavailable', reason: 'NOT_INTEGRATED', amount: null },
    sheetFacts: { approvedSignedCount: 1, pendingCount: 0, observedCount: 0 } };
  assert.deepEqual(closureSnapshotSchema.parse(value), value);
  for (const change of [{ schemaVersion: '1' }, { schemaVersion: 2 }, { realCost: 3 }, { realCost: 'NaN' },
    { realCost: '3.00' }, { signature: 'private' }, { materials: { ...value.materials, amount: 1 } },
    { labor: { ...value.labor, displayName: 'private' } }, { budget: { status: 'available', amount: 1 } }]) {
    assert.equal(closureSnapshotSchema.safeParse({ ...value, ...change }).success, false);
  }
});

test('close error filter exposes only allowlisted conditions in fixed order', () => {
  let status, body;
  const response = { locals: {}, status(value) { status = value; return this; }, json(value) { body = value; } };
  const error = new CostingError('JOB_CLOSE_CONDITIONS', [...jobCloseConditions].reverse().concat('private SQL', 'LABOR_UNAVAILABLE'));
  new ApiErrorFilter().catch(error, { switchToHttp: () => ({ getResponse: () => response }) });
  assert.equal(status, 409);
  assert.deepEqual(body, { code: 'JOB_CLOSE_CONDITIONS', conditions: jobCloseConditions });
});

test('job.close audit accepts only status/version metadata', () => {
  const event = { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: 1 },
    module: 'costing', action: 'job.close', entity: 'job', recordId: 1, outcome: 'success',
    details: { status: 'finalizada', snapshotVersion: 1 } };
  assert.equal(auditEventSchema.safeParse(event).success, true);
  for (const change of [{ actor: { kind: 'system' } }, { recordId: null }, { outcome: 'failure' },
    { details: { status: 'en_proceso', snapshotVersion: 1 } }, { details: { status: 'finalizada', snapshotVersion: 2 } },
    ...['amount', 'hours', 'snapshot', 'displayName', 'signature', 'reason'].map(key => ({ details: { ...event.details, [key]: 'private' } }))]) {
    assert.equal(auditEventSchema.safeParse({ ...event, ...change }).success, false);
  }
});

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

test('default sheet ports use the supplied manager and propagate failures', async () => {
  for (const [port, method, rows, data] of [
    [defaults.defaultApprovedLabor, 'currentApproved', [], []],
    [defaults.defaultSheetClosureFacts, 'facts', [{ approvedSignedCount: 0, pendingCount: 0, observedCount: 0 }],
      { approvedSignedCount: 0, pendingCount: 0, observedCount: 0 }],
  ]) {
    const manager = { async query(sql, params) { assert.deepEqual(params, [17]); assert.match(sql, /service_sheets/); return rows; } };
    assert.deepEqual(await port[method](17, manager), { status: 'available', data });
    const failure = new Error('database failure');
    await assert.rejects(port[method](17, { async query() { throw failure; } }), error => error === failure);
  }
});

test('D12 default budget port queries its caller transaction and only accepts the explicitly linked approved net', async () => {
  const { defaultApprovedBudget, defaultCollectedAmount } = defaults;
  const data = { budgetKey: '1', versionKey: '2', amount: '900.00' };
  const manager = (rows) => ({ async query(sql, params) {
    assert.deepEqual(params, [17]);
    assert.match(sql, /v.id=b.linked_version_id AND v.status='approved'/);
    assert.match(sql, /v.net_subtotal::text AS amount/);
    return rows;
  } });
  assert.deepEqual(await defaultApprovedBudget.total(17, manager([data])), { status: 'available', data });
  assert.deepEqual(await defaultApprovedBudget.total(17, manager([])), { status: 'unavailable', reason: 'NOT_INTEGRATED' });
  assert.deepEqual(await defaultCollectedAmount.total(17, {}), { status: 'unavailable', reason: 'NOT_INTEGRATED' });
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
    const closures = new JobClosuresService(database, access);
    for (const operation of [costs.get(identity, 'bad', {}), costs.get(identity, '2147483647', {}),
      rates.list(identity, {}), rates.create(identity, null), closures.close(identity, 'bad', null, {})]) {
      await assert.rejects(operation, { code: 'FORBIDDEN' });
    }
  }
  const access = new CostingAccessService({ async session() { throw new AuthError('SESSION_REQUIRED'); } });
  await assert.rejects(new JobCostsService({}, access).get(null, 'bad', {}), { code: 'SESSION_REQUIRED' });
  await assert.rejects(new JobClosuresService({}, access).close(null, 'bad', null, {}), { code: 'SESSION_REQUIRED' });
});

