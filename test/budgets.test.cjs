const assert = require('node:assert/strict');
const test = require('node:test');
const { budgetDecisionInput, createBudgetInput, priceBudget } = require('../dist/budgets/budget-input');
const { RequestValidationError } = require('../dist/http/request-validation.error');

const quote = { jobId: 1, clientId: 2, lines: [
  { kind: 'material', description: ' Material ', quantity: '2.500', unitPrice: '12000.01' },
  { kind: 'labor', description: 'Labor', quantity: '3', unitPrice: '18000' },
] };

test('D8 adds rounded net lines and computes discount and VAT in decimal cents', () => {
  const { lines, ...totals } = priceBudget(createBudgetInput(quote));
  assert.deepEqual(lines.map(({ description, quantity, unitPrice, lineSubtotal }) => [description, quantity, unitPrice, lineSubtotal]),
    [['Material', '2.500', '12000.01', '30000.03'], ['Labor', '3.000', '18000.00', '54000.00']]);
  assert.deepEqual(totals, { subtotal: '84000.03', discountRate: '0.0000', discountAmount: '0.00',
    netSubtotal: '84000.03', vatRate: '0.1900', vatAmount: '15960.01', total: '99960.04' });

  const half = { kind: 'material', description: 'Half cent', quantity: '0.500', unitPrice: '0.01' };
  assert.deepEqual(priceBudget(createBudgetInput({ ...quote, lines: [half, half], discountRate: '0.25' })), {
    lines: [{ ...half, lineSubtotal: '0.01' }, { ...half, lineSubtotal: '0.01' }],
    subtotal: '0.02', discountRate: '0.2500', discountAmount: '0.01',
    netSubtotal: '0.01', vatRate: '0.1900', vatAmount: '0.00', total: '0.01',
  });
});

test('D8 rejects supplied totals, invalid decimal strings and monetary overflow', () => {
  assert.throws(() => createBudgetInput({ ...quote, subtotal: '1.23' }), RequestValidationError);
  for (const quantity of ['0.000', '0.0001', '1,250', '1e3', 1.25]) {
    assert.throws(() => createBudgetInput({ ...quote, lines: [{ ...quote.lines[0], quantity }] }), RequestValidationError);
  }
  const large = { ...quote.lines[0], quantity: '2', unitPrice: '9999999999999999.99' };
  assert.throws(() => priceBudget(createBudgetInput({ ...quote, lines: [large] })), RequestValidationError);
});

test('D8 accepts approval without a reason and requires one for rejection', () => {
  assert.deepEqual(budgetDecisionInput({ version: 2, decision: 'approve' }), { version: 2, decision: 'approve' });
  assert.throws(() => budgetDecisionInput({ version: 2, decision: 'reject' }), error =>
    error instanceof RequestValidationError && error.details.some(({ field, code }) => field === 'reason' && code === 'REQUIRED'));
  assert.equal(budgetDecisionInput({ version: 2, decision: 'reject', reason: ' Declined ' }).reason, 'Declined');
});

test('D3 jobs list builds a schema-qualified budget join while the agenda omits it', async () => {
  const { createPostgresDataSource } = require('../dist/database/data-source');
  const { JobsService } = require('../dist/jobs/jobs.service');
  const ds = createPostgresDataSource('postgres://offline:offline@localhost/offline');
  await ds.buildMetadatas();
  const sql = [];
  const manager = {
    createQueryBuilder(...args) {
      const qb = ds.manager.createQueryBuilder(...args);
      qb.getCount = async () => 0;
      qb.getRawMany = async () => {
        sql.push(qb.getSql());
        return [];
      };
      return qb;
    },
  };
  const database = { get: async () => ({ transaction: async (_isolation, run) => run(manager) }) };
  const access = { authorize: async () => ({ role: 'management' }), revalidate: async () => {} };
  const jobs = new JobsService(database, access);
  await jobs.list(null, {});
  await jobs.list(null, { status: 'en_proceso' }, true);
  assert.match(sql[0], /LEFT JOIN \(SELECT id,job_id FROM public\.job_budgets WHERE linked_version_id IS NOT NULL\)/);
  assert.match(sql[0], /b\.id AS "budgetId"/);
  assert.doesNotMatch(sql[1], /job_budgets|budgetId/);
});
