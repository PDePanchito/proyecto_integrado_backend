import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { after, before, test } from 'node:test';
import { AuthSession } from '../../dist/auth/session.entity.js';
import { Account } from '../../dist/auth/account.entity.js';
import { defaultWorkAccess } from '../../dist/jobs/default-work-access.js';
import { image } from '../helpers/files.mjs';
import { harness, roles } from '../helpers/jobs-http.mjs';
let h;
before(async () => { h = await harness(); });
after(async () => { if (h) await h.cleanup(); });

test('create and replay return exactly 201 and relative /api/jobs/<id> Location', async () => {
  const body = h.body(), key = randomUUID();
  const first = await h.request('POST', '/jobs', body, { key });
  const view = await h.success(first, 201);
  assert.equal(first.headers.get('location'), `/api/jobs/${view.id}`);
  await h.login('management');
  const replay = await h.request('POST', '/jobs', body, { key });
  assert.equal(replay.headers.get('location'), `/api/jobs/${view.id}`);
  assert.deepEqual(await h.success(replay, 201), view);
  assert.equal(view.version, 1); assert.equal(view.closedAt, null); assert.equal(view.budget, null);
  assert.deepEqual(view.client, { id: h.customer.id, name: h.customer.legalName });
  assert.deepEqual(view.supervisor, { id: h.accounts.supervisor.id, displayName: h.accounts.supervisor.displayName, role: 'supervisor', isActive: true });
  assert.deepEqual(await h.success(await h.request('GET', `/jobs/${view.id}`)), view);
  await h.success(await h.request('PATCH', `/jobs/${view.id}`, { version: 1, name: 'Editada' }));
  await h.db.manager.update(Account, h.accounts.technician.id, { role: 'reader' });
  try {
    assert.deepEqual(await h.success(await h.request('POST', '/jobs', body, { key }), 201), view, 'replay ignores current eligibility and edits');
  } finally { await h.db.manager.update(Account, h.accounts.technician.id, { role: 'technician' }); }
  await h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [view.id]);
  assert.deepEqual(await h.success(await h.request('POST', '/jobs', body, { key }), 201), view);
  await h.error(await h.request('POST', '/jobs', { ...body, name: ' ' + body.name }, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
  await h.create({}, { key, role: 'management2' });

});

test('seven endpoints enforce all six role permissions and scoped 404', async () => {
  const job = await h.create();
  for (const role of roles) {
    for (const path of ['/jobs', `/jobs/${job.id}`]) {
      const response = await h.request('GET', path, undefined, { role });
      if (role === 'warehouse') await h.error(response, 403, 'FORBIDDEN');
      else {
        const data = await h.success(response);
        const item = path === '/jobs' ? data.items.find(a => a.id === job.id) : data;
        assert.ok(item);
        if (path !== '/jobs') assert.equal(Object.hasOwn(item, 'technicians'), ['management', 'supervisor', 'technician'].includes(role));
        else assert.equal(Object.hasOwn(item, 'supervisor'), ['management', 'supervisor'].includes(role));
      }
    }
    for (const [method, path, body] of [['POST', '/jobs', h.body()], ['PATCH', `/jobs/${job.id}`, { version: 1, name: job.name }],
      ['PUT', `/jobs/${job.id}/assignments`, { version: 1, supervisorId: h.accounts.supervisor.id, technicianIds: [h.accounts.technician.id] }],
      ['GET', '/jobs/assignable-accounts?role=supervisor']]) {
      const response = await h.request(method, path, body, { role });
      if (role === 'management') await h.success(response, method === 'POST' ? 201 : 200);
      else await h.error(response, 403, 'FORBIDDEN');
    }
    const agenda = await h.request('GET', '/agenda?status=en_proceso', undefined, { role });
    if (['management', 'supervisor', 'technician'].includes(role)) await h.success(agenda);
    else await h.error(agenda, 403, 'FORBIDDEN');
    await h.error(await h.request('PATCH', '/jobs/bad', { nonsense: true }, { role }), role === 'management' ? 400 : 403,
      role === 'management' ? 'VALIDATION_FAILED' : 'FORBIDDEN', role === 'management' ? 'version' : undefined, 'REQUIRED');
  }
  for (const role of ['supervisor2', 'technician2']) await h.error(await h.request('GET', `/jobs/${job.id}`, undefined, { role }), 404, 'NOT_FOUND');
  for (const id of ['bad', '01', '0', '-1', '2147483648', '2147483647']) await h.error(await h.request('GET', '/jobs/' + id), 404, 'NOT_FOUND');
});

test('filter permission precedes validation and account resolution; agenda requires status', async () => {
  for (const role of ['finance', 'reader', 'supervisor', 'technician']) for (const param of ['supervisorId', 'technicianId']) {
    await h.error(await h.request('GET', '/jobs?' + param + '=bad', undefined, { role }), 403, 'FORBIDDEN');
  }
  for (const role of ['supervisor', 'technician']) await h.error(await h.request('GET', '/agenda?accountId=bad', undefined, { role }), 403, 'FORBIDDEN');
  await h.error(await h.request('GET', '/agenda'), 400, 'VALIDATION_FAILED', 'query.status', 'REQUIRED');
  await h.error(await h.request('GET', '/agenda?status=en_proceso&accountId=' + h.accounts.reader.id), 400, 'VALIDATION_FAILED', 'query.accountId');
});

test('PATCH and PUT share versions, preserve normalized no-ops, and validate merged intervals', async () => {
  const job = await h.create();
  const patch = await h.success(await h.request('PATCH', `/jobs/${job.id}`, { version: 1, name: ' ' + job.name + ' ', description: 'Descripción demo' }));
  assert.deepEqual(patch, job);
  await h.error(await h.request('PATCH', `/jobs/${job.id}`, { version: 1, endDate: '2026-11-30' }), 400, 'VALIDATION_FAILED', 'endDate');
  const changed = await h.success(await h.request('PATCH', `/jobs/${job.id}`, { version: 1, description: '  ' }));
  assert.equal(changed.version, 2); assert.equal(changed.description, null);
  await h.error(await h.request('PUT', `/jobs/${job.id}/assignments`, { version: 1, supervisorId: h.accounts.supervisor.id, technicianIds: [] }), 409, 'VERSION_CONFLICT');
  const team = { supervisorId: h.accounts.supervisor2.id, technicianIds: [h.accounts.technician2.id, h.accounts.technician.id] };
  const assigned = await h.success(await h.request('PUT', `/jobs/${job.id}/assignments`, { version: 2, ...team }));
  assert.equal(assigned.version, 3);
  assert.deepEqual(assigned.technicians.map(t => t.id), [h.accounts.technician.id, h.accounts.technician2.id].sort((a, b) => a - b));
  const originalRows = await h.db.query('SELECT * FROM public.job_assignments WHERE job_id=$1 ORDER BY id', [job.id]);
  assert.deepEqual(await h.success(await h.request('PUT', `/jobs/${job.id}/assignments`, { version: 3, ...team, technicianIds: team.technicianIds.toReversed() })), assigned);
  assert.deepEqual(await h.db.query('SELECT * FROM public.job_assignments WHERE job_id=$1 ORDER BY id', [job.id]), originalRows);
  await h.error(await h.request('PATCH', `/jobs/${job.id}`, { version: 2, name: assigned.name }), 409, 'VERSION_CONFLICT');
  await h.error(await h.request('GET', `/jobs/${job.id}`, undefined, { role: 'supervisor' }), 404, 'NOT_FOUND');
  await h.success(await h.request('GET', `/jobs/${job.id}`, undefined, { role: 'supervisor2' }));
});

test('target current role, inactive retained members and active client validation', async () => {
  const job = await h.create();
  await h.error(await h.request('POST', '/jobs', h.body({ supervisorId: h.accounts.technician.id })), 400, 'VALIDATION_FAILED', 'supervisorId');
  await h.error(await h.request('POST', '/jobs', h.body({ technicianIds: [h.accounts.reader.id] })), 400, 'VALIDATION_FAILED', 'technicianIds.0');
  await h.error(await h.request('POST', '/jobs', h.body({ clientId: 2147483647 })), 400, 'VALIDATION_FAILED', 'clientId');
  const customer = await h.client();
  await h.db.query('UPDATE public.clients SET deleted_at=statement_timestamp(), updated_at=statement_timestamp() WHERE id=$1', [customer.id]);
  await h.error(await h.request('PATCH', `/jobs/${job.id}`, { version: 1, clientId: customer.id }), 400, 'VALIDATION_FAILED', 'clientId');
  await h.db.manager.update(Account, h.accounts.technician.id, { isActive: false });
  try {
    const detail = await h.success(await h.request('GET', `/jobs/${job.id}`));
    assert.equal(detail.technicians[0].isActive, false);
    const edited = await h.success(await h.request('PATCH', `/jobs/${job.id}`, { version: 1, name: 'Inactiva retenida' }));
    assert.equal(edited.version, 2);
    await h.error(await h.request('PUT', `/jobs/${job.id}/assignments`, { version: 2, supervisorId: h.accounts.supervisor.id, technicianIds: [h.accounts.technician.id] }), 400, 'VALIDATION_FAILED', 'technicianIds.0');
    await h.error(await h.request('GET', '/jobs', undefined, { role: 'technician' }), 401, 'SESSION_REQUIRED');
    await h.success(await h.request('PUT', `/jobs/${job.id}/assignments`, { version: 2, supervisorId: h.accounts.supervisor.id, technicianIds: [] }));
  } finally { await h.db.manager.update(Account, h.accounts.technician.id, { isActive: true }); await h.login('technician'); }
});

test('job, client and assignable q are literal, trimmed and case insensitive with filtered totals', async () => {
  const marker = randomUUID(), customer = await h.client('Buscar %_\\ ' + marker);
  const job = await h.create({ clientId: customer.id, name: 'Buscar ' + marker });
  const [digits, dv] = customer.rut.split('-');
  await h.db.query('UPDATE public.parties SET rut=$1 WHERE id=$2', [`${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5)}-${dv}`, customer.partyId]);
  for (const q of [marker.toUpperCase(), '  ' + marker + '  ', job.jobCode.toLowerCase(), '%_\\']) {
    const results = await h.success(await h.request('GET', '/jobs?q=' + encodeURIComponent(q) + '&clientId=' + customer.id));
    assert.equal(results.total, 1); assert.equal(results.items[0].id, job.id);
  }
  for (const q of [marker.toUpperCase(), customer.rut.toLowerCase(), 'Buscar %_\\ ' + marker]) {
    const results = await h.success(await h.request('GET', '/clients?q=' + encodeURIComponent(q)));
    assert.equal(results.total, 1); assert.equal(results.items[0].id, customer.id); assert.equal(Object.hasOwn(results.items[0], 'contact'), true);
    const empty = await h.success(await h.request('GET', '/clients?q=' + encodeURIComponent(q) + '&offset=100'));
    assert.equal(empty.total, 1); assert.deepEqual(empty.items, []);
  }
  await h.db.manager.update(Account, h.accounts.supervisor2.id, { displayName: 'Buscar %_\\ ' + marker });
  for (const q of ['%_\\', marker.toUpperCase()]) {
    const results = await h.success(await h.request('GET', '/jobs/assignable-accounts?role=supervisor&q=' + encodeURIComponent(q)));
    assert.equal(results.total, 1); assert.equal(results.items[0].id, h.accounts.supervisor2.id);
  }
  const username = await h.success(await h.request('GET', '/jobs/assignable-accounts?role=supervisor&q=' + h.accounts.supervisor2.username));
  assert.equal(username.total, 0, 'username is not searchable');
  for (const root of ['/jobs?', '/clients?', '/jobs/assignable-accounts?role=supervisor&']) for (const query of ['q=', 'q=%20', 'q=' + 'a'.repeat(101), 'q=a&q=b', 'q[x]=a', 'limit=-1', 'other=1']) {
    const response = await h.request('GET', root + query); assert.equal(response.status, 400); assert.equal((await response.json()).code, 'VALIDATION_FAILED');
  }
});

test('open-first then civil start date/id ordering, overlap, scope and count before pagination', async () => {
  const customer = await h.client();
  const oldClosed = await h.create({ clientId: customer.id, startDate: '0001-01-01' });
  await h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [oldClosed.id]);
  const late = await h.create({ clientId: customer.id, startDate: '2026-12-15' });
  const early = await h.create({ clientId: customer.id, startDate: '2026-01-01' });
  const tied = await h.create({ clientId: customer.id, startDate: '2026-01-01' });
  const query = '/jobs?clientId=' + customer.id;
  assert.deepEqual((await h.success(await h.request('GET', query))).items.map(j => j.id), [early.id, tied.id, late.id, oldClosed.id]);
  assert.equal((await h.success(await h.request('GET', query + '&from=2026-12-31&to=2026-12-31'))).total, 4);
  assert.equal((await h.success(await h.request('GET', query + '&from=2027-01-01'))).total, 0);
  const page = await h.success(await h.request('GET', query + '&limit=1&offset=99'));
  assert.equal(page.total, 4); assert.deepEqual(page.items, []);
  const personal = await h.success(await h.request('GET', '/agenda?status=en_proceso&accountId=' + h.accounts.supervisor2.id));
  assert.ok(personal.items.every(j => !Object.hasOwn(j, 'supervisor') && !Object.hasOwn(j, 'budget') && !Object.hasOwn(j, 'description') && !Object.hasOwn(j, 'closedAt')));
  const scope = await h.success(await h.request('GET', '/jobs?clientId=' + customer.id, undefined, { role: 'supervisor2' }));
  assert.equal(scope.total, 0);
});

test('closed jobs reject stale and no-op writes before version and historical closedAt is null', async () => {
  const job = await h.create();
  await h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [job.id]);
  for (const version of [1, 99]) {
    await h.error(await h.request('PATCH', `/jobs/${job.id}`, { version, name: job.name }), 409, 'JOB_CLOSED');
    await h.error(await h.request('PUT', `/jobs/${job.id}/assignments`, { version, supervisorId: h.accounts.supervisor.id, technicianIds: [] }), 409, 'JOB_CLOSED');
  }
  const detail = await h.success(await h.request('GET', `/jobs/${job.id}`));
  assert.equal(detail.closedAt, null); assert.equal(detail.version, job.version); assert.equal(detail.updatedAt, job.updatedAt);
});

test('B5 production provider grants actual assignment scope, revokes it and keeps closed reads', async () => {
  const job = await h.create();
  const form = new FormData();
  form.append('uploadId', randomUUID()); form.append('slot', 'before'); form.append('jobId', String(job.id));
  form.append('file', new Blob([await image()]), 'demo.jpg');
  const response = await fetch((await h.app.getUrl()) + '/api/files', { method: 'POST', headers: {
    origin: process.env.FRONTEND_ORIGIN, 'x-omega-request': '1', cookie: h.cookies.technician }, body: form });
  const file = await h.success(response, 201);
  for (const role of ['management', 'supervisor', 'technician']) {
    assert.equal(await defaultWorkAccess.canAccessWork({ id: h.accounts[role].id, role }, job.id, h.db.manager), true);
    await h.success(await h.request('GET', '/files/' + file.id, undefined, { role }));
    assert.equal((await h.request('GET', '/files/' + file.id + '/content', undefined, { role })).status, 200);
  }
  await h.error(await h.request('GET', '/files/' + file.id, undefined, { role: 'technician2' }), 404, 'NOT_FOUND');
  await h.success(await h.request('PUT', `/jobs/${job.id}/assignments`, { version: 1, supervisorId: h.accounts.supervisor2.id, technicianIds: [] }));
  for (const role of ['technician', 'supervisor']) await h.error(await h.request('GET', '/files/' + file.id, undefined, { role }), 404, 'NOT_FOUND');
  await h.db.query("UPDATE public.jobs SET status='finalizada' WHERE id=$1", [job.id]);
  await h.success(await h.request('GET', '/files/' + file.id, undefined, { role: 'supervisor2' }));
  const customer = await h.client();
  // An associated (even deleted) file blocks reassignment, with status precedence for closed work.
  await h.error(await h.request('PATCH', `/jobs/${job.id}`, { version: 2, clientId: customer.id }), 409, 'JOB_CLOSED');
});

test('session roles govern personal scope, target stored roles govern eligibility, selected management agenda includes all current assignments', async () => {
  const old = await h.create({ supervisorId: h.accounts.supervisor2.id, technicianIds: [] });
  await h.db.manager.update(Account, h.accounts.supervisor2.id, { role: 'technician' });
  try {
    const next = await h.create({ technicianIds: [h.accounts.supervisor2.id] });
    await h.success(await h.request('GET', `/jobs/${old.id}`, undefined, { role: 'supervisor2' }));
    await h.error(await h.request('GET', `/jobs/${next.id}`, undefined, { role: 'supervisor2' }), 404, 'NOT_FOUND');
    await h.error(await h.request('POST', '/jobs', h.body({ supervisorId: h.accounts.supervisor2.id })), 400, 'VALIDATION_FAILED', 'supervisorId');
    const selected = await h.success(await h.request('GET', '/agenda?status=en_proceso&limit=100&accountId=' + h.accounts.supervisor2.id));
    assert.ok(selected.items.some(job => job.id === old.id));
    assert.ok(selected.items.some(job => job.id === next.id));
  } finally { await h.db.manager.update(Account, h.accounts.supervisor2.id, { role: 'supervisor' }); }
});

test('origin, JSON media/encoding, parser limit, query/body and session failures are safe', async () => {
  await h.error(await h.request('POST', '/jobs', h.body(), { headers: { origin: 'https://other.example.test' } }), 403, 'REQUEST_ORIGIN_REJECTED');
  await h.error(await h.request('POST', '/jobs', '{}', { raw: true, headers: { 'content-type': 'application/merge-patch+json' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
  await h.error(await h.request('POST', '/jobs', '{}', { raw: true, headers: { 'content-encoding': 'unsupported' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
  await h.error(await h.request('POST', '/jobs', '{', { raw: true }), 400, 'BAD_REQUEST');
  await h.error(await h.request('POST', '/jobs', 'x'.repeat(102401), { raw: true }), 413, 'PAYLOAD_TOO_LARGE');
  await h.create({}, { headers: { 'content-type': 'application/json; charset=utf-8' } });
  for (const path of ['/jobs', '/jobs/assignable-accounts?role=supervisor', '/jobs/bad', '/agenda?status=en_proceso']) await h.error(await h.request('GET', path, undefined, { cookie: '' }), 401, 'SESSION_REQUIRED');
  await h.error(await h.request('POST', '/jobs', h.body(), { headers: { 'idempotency-key': '' } }), 400, 'VALIDATION_FAILED', 'Idempotency-Key', 'INVALID_FORMAT');
  await h.error(await h.request('GET', '/jobs/bad?extra=1'), 400, 'VALIDATION_FAILED', 'query', 'UNEXPECTED_PARAMETER');
  const target = new URL((await h.app.getUrl()) + '/api/jobs');
  const result = await new Promise((resolve, reject) => {
    const req = httpRequest(target, { method: 'GET', headers: { cookie: h.cookies.management, 'content-length': '2' } }, res => {
      let data = ''; res.on('data', chunk => { data += chunk; }); res.on('end', () => resolve({ status: res.statusCode, cache: res.headers['cache-control'], body: JSON.parse(data) }));
    }); req.on('error', reject); req.end('{}');
  });
  assert.equal(result.status, 400); assert.equal(result.cache, 'no-store'); assert.equal(result.body.code, 'VALIDATION_FAILED');
  await h.db.manager.update(AuthSession, { accountId: h.accounts.reader.id }, { startedAt: new Date(Date.now() - 60 * 60000), lastActivityAt: new Date(Date.now() - 31 * 60000) });
  await h.error(await h.request('GET', '/jobs', undefined, { role: 'reader' }), 401, 'SESSION_REQUIRED');
});

test('B3 account reactivation keeps both old technician sessions out of an assigned job', async () => {
  const technician = h.accounts.technician2;
  const job = await h.create({ technicianIds: [technician.id] });
  const readJob = cookie => h.request('GET', `/jobs/${job.id}`, undefined, { cookie });
  const accountPath = `/auth/accounts/${technician.id}`;
  const first = h.cookies.technician2;
  await h.login('technician2');
  const second = h.cookies.technician2;
  assert.ok(first !== second, 'Device sessions must use distinct cookies');

  const detail = await h.success(await readJob(first));
  assert.equal(detail.id, job.id);
  assert.deepEqual(await h.success(await readJob(second)), detail);

  assert.equal((await h.request('POST', `${accountPath}/deactivate`)).status, 204);
  for (const cookie of [first, second]) await h.error(await readJob(cookie), 401, 'SESSION_REQUIRED');

  assert.equal((await h.request('POST', `${accountPath}/reactivate`)).status, 204);
  for (const cookie of [first, second]) await h.error(await readJob(cookie), 401, 'SESSION_REQUIRED');

  await h.login('technician2');
  const fresh = h.cookies.technician2;
  assert.ok(fresh !== first && fresh !== second, 'Reactivated account must open a new session');
  assert.deepEqual(await h.success(await readJob(fresh)), detail);
  for (const cookie of [first, second]) await h.error(await readJob(cookie), 401, 'SESSION_REQUIRED');
});
