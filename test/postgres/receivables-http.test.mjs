import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { harness, roles } from '../helpers/jobs-http.mjs';

const base = '/receivables';
const finance = { role: 'finance' };
const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' });
let h;
before(async () => { h = await harness(); });
after(async () => {
  if (!h) return;
  try {
    await h.db.transaction(async m => {
      for (const table of ['receivable_receipts', 'receivable_payments']) {
        await m.query(`DELETE FROM public.${table} WHERE document_id IN (
          SELECT id FROM public.receivable_documents WHERE client_id=ANY($1::int[]))`, [h.clientIds]);
      }
      await m.query('DELETE FROM public.receivable_documents WHERE client_id=ANY($1::int[])', [h.clientIds]);
    });
  } finally {
    await h.cleanup();
  }
});

function day(offset = 0) {
  const parts = Object.fromEntries(calendar.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + offset)).toISOString().slice(0, 10);
}

const documentBody = extra => ({ clientId: h.customer.id, documentNumber: `D10-${randomUUID()}`,
  dueOn: day(-2), amount: '100000.00', ...extra });
const paymentBody = extra => ({ paidOn: day(-2), amount: '30000.00', reference: 'TRANSF-DEMO-11', ...extra });
const send = (path, body, key) => h.request('POST', path, body, { ...finance, key });
const get = path => h.request('GET', path, undefined, finance).then(h.success);
const create = body => send(base, body).then(r => h.success(r, 201));
const detail = id => get(`${base}/${id}`);
const history = (id, query = '') => get(`${base}/${id}/payments${query}`);
const pay = (id, body, key) => send(`${base}/${id}/payments`, body, key);
const collected = job => h.request('GET', `/jobs/${job.id}/costs`).then(h.success).then(c => c.collected);

async function audit(documentId) {
  return h.db.query(`SELECT payload FROM public.audit_outbox
    WHERE payload->>'module'='receivables' AND payload->>'recordId'=$1`, [String(documentId)]);
}

// Hold the row that both real HTTP transactions must lock. Count indirect waiters too,
// since a second tuple-lock request can queue behind the first waiting transaction.
async function raceLocked(table, id, actions) {
  const runner = h.db.createQueryRunner();
  let settled;
  try {
    await runner.startTransaction();
    await runner.query(`SELECT id FROM public.${table} WHERE id=$1 FOR UPDATE`, [id]);
    const [{ pid }] = await runner.query('SELECT pg_backend_pid() AS pid');
    const requests = actions.map(action => action());
    settled = Promise.allSettled(requests);
    for (let attempt = 0; attempt < 200; attempt++) {
      const [{ count }] = await h.db.query(`WITH RECURSIVE blocked(pid) AS (
        SELECT $1::int UNION
        SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid=ANY(pg_blocking_pids(a.pid))
      ) SELECT count(*)::int-1 AS count FROM blocked`, [pid]);
      if (count === requests.length) {
        await runner.commitTransaction();
        return await Promise.all(requests);
      }
      await setTimeout(15);
    }
    assert.fail('Expected both HTTP transactions to wait on the held PostgreSQL row');
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    await settled;
  }
}

test('CP-50–52: partial receipt, normalized replay, safe audit, and failed amounts preserve balance and history', async () => {
  const job = await h.create();
  const body = documentBody({ jobId: job.id });
  const createKey = randomUUID();
  const first = await h.success(await send(base, { ...body, documentNumber: ` ${body.documentNumber} `, amount: '100000' }, createKey), 201);
  assert.deepEqual(first, { id: first.id, documentNumber: body.documentNumber, clientId: h.customer.id, clientName: h.customer.legalName,
    jobId: job.id, jobName: job.name, currency: 'CLP', amount: '100000.00', paidAmount: '0.00', balance: '100000.00',
    paymentCount: 0, dueOn: body.dueOn, status: 'overdue' });
  assert.deepEqual(await h.success(await send(base, body, createKey), 201), first);
  await h.error(await send(base, { ...body, documentNumber: ` ${body.documentNumber.toLowerCase()} ` }), 409, 'DOCUMENT_NUMBER_DUPLICATE');
  await h.error(await send(base, { ...body, amount: '100001.00' }, createKey), 409, 'IDEMPOTENCY_KEY_REUSED');

  const payment = paymentBody();
  const paymentKey = randomUUID();
  await h.error(await pay(first.id, payment, createKey), 409, 'IDEMPOTENCY_KEY_REUSED');
  const receipt = await h.success(await pay(first.id, { ...payment, amount: '30000', reference: ` ${payment.reference} ` }, paymentKey), 201);
  const account = h.accounts.finance;
  assert.deepEqual(receipt, { balance: '70000.00', payment: { id: receipt.payment.id, documentId: first.id, ...payment,
    registeredAt: receipt.payment.registeredAt, registeredBy: { id: account.id, username: account.username, displayName: account.displayName } } });
  assert.match(receipt.payment.registeredAt, /^\d{4}-\d{2}-\d{2}T.*Z$/);
  assert.deepEqual(await h.success(await pay(first.id, payment, paymentKey), 201), receipt);
  await h.error(await pay(first.id, { ...payment, amount: '30000.01' }, paymentKey), 409, 'IDEMPOTENCY_KEY_REUSED');

  for (const [amount, code] of [['0.00', 'OUT_OF_RANGE'], ['-5000.00', 'INVALID_FORMAT'], ['1.001', 'OUT_OF_RANGE'], [1, 'OUT_OF_RANGE']]) {
    await h.error(await pay(first.id, { ...payment, amount }), 400, 'VALIDATION_FAILED', 'amount', code);
  }
  const payoffKey = randomUUID();
  await h.error(await pay(first.id, { ...payment, amount: '70000.01' }, payoffKey), 409, 'PAYMENT_EXCEEDS_BALANCE');
  assert.deepEqual(await detail(first.id), { ...first, paidAmount: '30000.00', balance: '70000.00', paymentCount: 1 });
  assert.deepEqual(await history(first.id), { items: [receipt.payment], total: 1, limit: 20, offset: 0 });

  const full = await h.success(await pay(first.id, paymentBody({ amount: '70000.00', paidOn: day(-4), reference: 'TRANSF-DEMO-FINAL' }), payoffKey), 201);
  assert.equal(full.balance, '0.00');
  assert.equal((await detail(first.id)).status, 'paid');
  const otherClient = await h.client('D10 cambio de cliente bloqueado');
  await h.error(await h.request('PATCH', `/jobs/${job.id}`, { version: job.version, clientId: otherClient.id }), 409, 'JOB_CLIENT_LOCKED');
  assert.deepEqual(await h.success(await pay(first.id, payment, paymentKey), 201), receipt);
  assert.deepEqual(await h.success(await send(base, body, createKey), 201), first);
  assert.deepEqual(await history(first.id, '?limit=1&offset=1'), { items: [full.payment], total: 2, limit: 1, offset: 1 });
  assert.deepEqual((await history(first.id)).items, [receipt.payment, full.payment]);
  const events = (await audit(first.id)).map(({ payload }) => [payload.action, payload.entity, payload.actor.userId, payload.details]);
  assert.deepEqual(events.sort((a, b) => (a[3].paymentId ?? 0) - (b[3].paymentId ?? 0)), [
    ['receivable.create', 'receivable', account.id, { jobId: job.id }],
    ['receivable.payment', 'receivable', account.id, { jobId: job.id, paymentId: receipt.payment.id }],
    ['receivable.payment', 'receivable', account.id, { jobId: job.id, paymentId: full.payment.id }],
  ]);
});

test('CP-53: Santiago due dates and settlement determine status before ordered pagination', async () => {
  const earlier = await create(documentBody({ dueOn: day(-5) }));
  const overdue = await create(documentBody({ dueOn: day(-3) }));
  await h.success(await pay(overdue.id, paymentBody()), 201);
  const tied = await create(documentBody({ dueOn: overdue.dueOn }));
  const pending = await create(documentBody({ dueOn: day(3), amount: '50000.00' }));
  const paid = await create(documentBody({ dueOn: day(-4), amount: '20000.00' }));
  await h.success(await pay(paid.id, paymentBody({ amount: '20000.00' })), 201);

  for (const [status, expected] of [
    ['overdue', [[earlier.id, '100000.00'], [overdue.id, '70000.00'], [tied.id, '100000.00']]],
    ['pending', [[pending.id, '50000.00']]], ['paid', [[paid.id, '0.00']]],
  ]) {
    const scope = [earlier.id, overdue.id, tied.id, pending.id, paid.id];
    const matches = [];
    for (let offset = 0; ; offset++) {
      const page = await get(`${base}?status=${status}&limit=1&offset=${offset}`);
      assert.equal(page.limit, 1);
      assert.equal(page.offset, offset);
      assert.equal(page.items.length, offset < page.total ? 1 : 0);
      assert.ok(page.items.every(item => item.status === status));
      for (const item of page.items) if (scope.includes(item.id)) matches.push([item.id, item.balance]);
      if (offset + 1 >= page.total) break;
    }
    assert.deepEqual(matches, expected);
  }

  // A midnight crossing can change a due-today row to overdue during an HTTP request.
  for (let attempt = 0; attempt < 2; attempt++) {
    const dueOn = day();
    const today = await create(documentBody({ dueOn }));
    const view = await detail(today.id);
    if (day() !== dueOn) continue;
    assert.equal(view.status, 'pending');
    assert.equal(view.balance, '100000.00');
    return;
  }
  assert.fail('Santiago business date did not stabilize');
});

test('finance alone may read or write and invalid submissions reveal no protected records', async () => {
  const body = documentBody();
  const doc = await create(body);
  const operations = [['GET', base], ['GET', `${base}/${doc.id}`], ['GET', `${base}/${doc.id}/payments`],
    ['POST', base, body], ['POST', `${base}/${doc.id}/payments`, paymentBody()]];
  for (const [method, path, payload] of operations) {
    await h.error(await h.request(method, path, payload, { cookie: '' }), 401, 'SESSION_REQUIRED');
    for (const role of roles.filter(role => role !== 'finance')) {
      await h.error(await h.request(method, path, payload, { role }), 403, 'FORBIDDEN');
    }
  }
  await h.error(await h.request('GET', `${base}/bad/payments`, undefined, finance), 404, 'NOT_FOUND');
  await h.error(await h.request('GET', `${base}/bad/payments`), 403, 'FORBIDDEN');
  await h.error(await send(`${base}/${doc.id}/payments`, { ...paymentBody(), registeredBy: h.accounts.management.id }),
    400, 'VALIDATION_FAILED', 'body', 'UNEXPECTED_PARAMETER');
  for (const [method, path, payload] of operations.filter(([method]) => method === 'POST')) {
    const response = await h.request(method, path, payload, { ...finance, key: 'not-a-uuid' });
    await h.error(response, 400, 'VALIDATION_FAILED', 'Idempotency-Key', 'INVALID_FORMAT');
  }
  assert.deepEqual(await detail(doc.id), doc);
  assert.equal((await history(doc.id)).total, 0);
});

test('same-key concurrent replay and different-key payments cannot spend the same balance twice', async () => {
  const doc = await create(documentBody());
  const body = paymentBody(), key = randomUUID();
  const [a, b] = await Promise.all([pay(doc.id, body, key), pay(doc.id, body, key)]);
  assert.deepEqual(await h.success(a, 201), await h.success(b, 201));
  assert.equal((await history(doc.id)).total, 1);
  const responses = await raceLocked('receivable_documents', doc.id, ['TRANSFER-A', 'TRANSFER-B'].map(reference =>
    () => pay(doc.id, paymentBody({ amount: '50000.00', reference }))));
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
  assert.equal((await h.success(responses.find(response => response.status === 201), 201)).balance, '20000.00');
  await h.error(responses.find(response => response.status === 409), 409, 'PAYMENT_EXCEEDS_BALANCE');
  assert.deepEqual(await detail(doc.id), { ...doc, paidAmount: '80000.00', balance: '20000.00', paymentCount: 2 });
  assert.equal((await history(doc.id)).total, 2);
});

test('D3 creation and client reassignment serialize on the referenced job', async () => {
  const job = await h.create();
  const other = await h.client('D10 otro cliente');
  const body = documentBody({ jobId: job.id });
  const [registration, reassignment] = await raceLocked('jobs', job.id, [
    () => send(base, body),
    () => h.request('PATCH', `/jobs/${job.id}`, { version: job.version, clientId: other.id }),
  ]);
  const current = await h.success(await h.request('GET', `/jobs/${job.id}`));
  if (registration.status === 201) {
    const doc = await h.success(registration, 201);
    await h.error(reassignment, 409, 'JOB_CLIENT_LOCKED');
    assert.equal(doc.clientId, current.client.id);
    assert.equal(current.client.id, body.clientId);
  } else {
    await h.error(registration, 409, 'JOB_CLIENT_MISMATCH');
    await h.success(reassignment);
    assert.equal(current.client.id, other.id);
    const counts = await h.db.query('SELECT id FROM public.receivable_documents WHERE job_id=$1', [job.id]);
    assert.deepEqual(counts, []);
  }
});

test('D12 collects only committed payments for the requested job, including a finalized job', async () => {
  const job = await h.create();
  const otherJob = await h.create();
  const other = await h.client('D10 cliente distinto');
  const inactive = await h.client('D10 cliente inactivo');
  const deleted = await h.request('DELETE', `/clients/${inactive.id}`, { version: inactive.version }, finance);
  assert.equal(deleted.status, 204, await deleted.text());
  const body = documentBody({ jobId: job.id });
  await h.error(await send(base, { ...body, clientId: other.id }), 409, 'JOB_CLIENT_MISMATCH');
  await h.error(await send(base, documentBody({ clientId: inactive.id })), 409, 'CLIENT_INACTIVE');
  await h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [job.id]);
  const linked = await create(body);
  const standalone = await create(documentBody());
  assert.equal(standalone.jobId, null);
  assert.equal(standalone.jobName, null);
  const duplicateOtherClient = await create(documentBody({ clientId: other.id, documentNumber: body.documentNumber }));
  assert.equal(duplicateOtherClient.clientId, other.id);
  await h.error(await h.request('DELETE', `/clients/${other.id}`, { version: other.version }, finance), 409, 'CLIENT_IN_USE');
  const otherLinked = await create(documentBody({ jobId: otherJob.id }));
  const zero = { status: 'available', amount: '0.00' };
  assert.deepEqual(await collected(job), zero);
  assert.deepEqual(await collected(otherJob), zero);

  await h.success(await pay(standalone.id, paymentBody({ amount: '20000.00' })), 201);
  await h.success(await pay(otherLinked.id, paymentBody({ amount: '7000.00' })), 201);
  assert.deepEqual(await collected(job), zero);
  const key = randomUUID(), payment = paymentBody();
  const receipt = await h.success(await pay(linked.id, payment, key), 201);
  assert.deepEqual(await h.success(await pay(linked.id, payment, key), 201), receipt);
  assert.deepEqual(await collected(job), { status: 'available', amount: '30000.00' });
  assert.deepEqual(await collected(otherJob), { status: 'available', amount: '7000.00' });
  assert.equal((await detail(linked.id)).balance, '70000.00');
  await h.error(await h.request('GET', `/jobs/${job.id}/costs`, undefined, finance), 403, 'FORBIDDEN');

  const max = '9999999999999999.99';
  for (let i = 0; i < 2; i++) {
    const large = await create(documentBody({ jobId: otherJob.id, amount: max }));
    await h.success(await pay(large.id, paymentBody({ amount: max })), 201);
  }
  assert.deepEqual(await collected(otherJob), { status: 'available', amount: '20000000000006999.98' });
  assert.deepEqual(await collected(job), { status: 'available', amount: '30000.00' });
});
