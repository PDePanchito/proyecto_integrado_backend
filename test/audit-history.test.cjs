const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { request } = require('node:http');
const test = require('node:test');
const { createApp } = require('../dist/app.js');
const { auditEventSchema } = require('../dist/audit/audit-event');
const { auditViews } = require('../dist/audit/audit-history-view');
const { auditActions, auditEntities, auditEventsQuery, auditModules, auditMovementTypes } = require('../dist/audit/audit-input');
const { AuditService } = require('../dist/audit/audit.service');

function details(parse) {
  try {
    parse();
  } catch (error) {
    return error.details;
  }
  assert.fail('Expected a validation error.');
}

test('history filters accept only documented, typed query parameters', () => {
  assert.deepEqual(auditEventsQuery({}), { limit: 20, offset: 0 });
  assert.deepEqual(auditEventsQuery({
    limit: '100', offset: '40', from: '2026-12-01T00:00:00-03:00', to: '2026-12-02T00:00:00-03:00',
    actor: '4', module: 'inventory', action: 'movement.create', entity: 'movement', recordId: '12',
  }), {
    limit: 100, offset: 40, from: new Date('2026-12-01T03:00:00Z'), to: new Date('2026-12-02T03:00:00Z'),
    actor: 4, module: 'inventory', action: 'movement.create', entity: 'movement', recordId: 12,
  });
  assert.deepEqual(auditEventsQuery({ actor: 'system' }), { limit: 20, offset: 0, actor: 'system' });
  assert.deepEqual(auditEventsQuery({ action: 'movement.create', movementType: 'egreso_obra' }),
    { limit: 20, offset: 0, action: 'movement.create', movementType: 'egreso_obra' });
  for (const [query, field, code] of [
    [{ password: 'private' }, 'query', 'UNEXPECTED_PARAMETER'],
    [{ from: '2026-12-01' }, 'query.from', 'INVALID_FORMAT'],
    [{ to: '2026-12-01T00:00:00' }, 'query.to', 'INVALID_FORMAT'],
    [{ from: '2026-12-02T00:00:00Z', to: '2026-12-02T00:00:00Z' }, 'query.to', 'OUT_OF_RANGE'],
    [{ from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' }, 'query.to', 'OUT_OF_RANGE'],
    [{ actor: 'Sistema' }, 'query.actor', 'INVALID_FORMAT'],
    [{ actor: '0' }, 'query.actor', 'INVALID_FORMAT'],
    [{ actor: '2147483648' }, 'query.actor', 'OUT_OF_RANGE'],
    [{ module: 'billing' }, 'query.module', 'INVALID_FORMAT'],
    [{ action: 'movement.delete' }, 'query.action', 'INVALID_FORMAT'],
    [{ action: ['movement.create', 'count.create'] }, 'query.action', 'INVALID_TYPE'],
    [{ entity: 'account' }, 'query.entity', 'INVALID_FORMAT'],
    [{ recordId: '7' }, 'query.entity', 'REQUIRED'],
    [{ entity: 'movement', recordId: '0' }, 'query.recordId', 'OUT_OF_RANGE'],
    [{ movementType: 'egreso_obra' }, 'query.action', 'REQUIRED'],
    [{ action: 'count.create', movementType: 'egreso_obra' }, 'query.movementType', 'UNEXPECTED_PARAMETER'],
    [{ action: 'movement.create', movementType: 'salida' }, 'query.movementType', 'INVALID_FORMAT'],
    [{ limit: '101' }, 'query.limit', 'OUT_OF_RANGE'],
    [{ limit: '-1' }, 'query.limit', 'INVALID_FORMAT'],
  ]) assert.deepEqual(details(() => auditEventsQuery(query)), [{ field, code }], JSON.stringify(query));
});

test('history filter values cover exactly the events the audit schema accepts', () => {
  const options = auditEventSchema.options.flatMap(option => option.options ?? [option]);
  const values = key => [...new Set(options.map(option => option.shape[key].value))].sort();
  assert.deepEqual(values('action'), [...auditActions].sort());
  assert.deepEqual(values('module'), [...auditModules].sort());
  assert.deepEqual(values('entity'), [...auditEntities].sort());
  const movement = options.find(option => option.shape.action.value === 'movement.create');
  assert.deepEqual([...movement.shape.details.shape.type.options].sort(), [...auditMovementTypes].sort());
});

test('history views name their references and keep private values out', async () => {
  const occurredAt = new Date('2026-12-03T14:05:00.000Z');
  const exit = {
    eventId: randomUUID(), occurredAt, actor: { kind: 'user', userId: 4 }, module: 'inventory', outcome: 'success',
    action: 'movement.create', entity: 'movement', recordId: 12,
    details: { type: 'egreso_obra', warehouseId: 3, jobId: 5, reversesId: null, countId: null, lineCount: 4 },
  };
  const contact = {
    eventId: randomUUID(), occurredAt, actor: { kind: 'user', userId: 99 }, module: 'clients', outcome: 'success',
    action: 'client.contact.update', entity: 'client', recordId: 8, details: { partyId: 2, versionBefore: 1, versionAfter: 2, changes: [
      { field: 'contact.email', before: 'privado@demo.example', after: 'nuevo.privado@demo.example' },
      { field: 'contact.phone', before: null, after: '+56911112222' },
    ] },
  };
  const rejected = {
    eventId: randomUUID(), occurredAt, actor: { kind: 'system' }, module: 'inventory', action: 'warehouse.create',
    entity: 'warehouse', outcome: 'failure', recordId: null, details: { reason: 'validation_failed' },
  };
  const adjusted = {
    eventId: randomUUID(), occurredAt, actor: { kind: 'user', userId: 1 }, module: 'inventory', outcome: 'success',
    action: 'count.authorize', entity: 'count', recordId: 6,
    details: { warehouseId: 3, itemId: 21, status: 'authorized', adjustmentMovementId: 13 },
  };
  for (const event of [exit, contact, rejected, adjusted]) assert.equal(auditEventSchema.safeParse(event).success, true);

  const rows = {
    inventory_movement_lines: [{ movementId: 12, itemId: 21 }, { movementId: 12, itemId: 22 }, { movementId: 12, itemId: 23 }],
    accounts: [{ id: 4, label: 'Encargado Bodega Demo' }, { id: 1, label: 'Gerente Demo' }],
    warehouses: [{ id: 3, label: 'Bodega Central Demo' }],
    jobs: [{ id: 5, label: 'OBR-001' }],
    inventory_movements: [{ id: 12, label: 'MOV-12' }, { id: 13, label: 'MOV-13' }],
    items: [{ id: 21, label: 'ART-001' }, { id: 22, label: 'ART-002' }, { id: 23, label: 'ART-003' }],
  };
  const queries = [];
  const manager = {
    async query(sql, params) {
      queries.push(sql);
      const table = Object.keys(rows).find(name => sql.includes(`FROM public.${name} WHERE`));
      const key = table === 'inventory_movement_lines' ? 'movementId' : 'id';
      return rows[table].filter(row => params[0].includes(row[key]));
    },
  };
  const views = await auditViews(manager, [exit, contact, rejected, adjusted]);
  assert.deepEqual(views[0], {
    id: exit.eventId, occurredAt: '2026-12-03T14:05:00.000Z',
    actor: { kind: 'user', id: 4, displayName: 'Encargado Bodega Demo' },
    module: 'inventory', action: 'movement.create', entity: 'movement', outcome: 'success',
    record: { kind: 'movement', id: 12, label: 'MOV-12' },
    related: [
      { kind: 'warehouse', id: 3, label: 'Bodega Central Demo' }, { kind: 'job', id: 5, label: 'OBR-001' },
      { kind: 'item', id: 21, label: 'ART-001' }, { kind: 'item', id: 22, label: 'ART-002' }, { kind: 'item', id: 23, label: 'ART-003' },
    ],
    details: exit.details,
  });
  assert.deepEqual(views[1].actor, { kind: 'user', id: 99, displayName: null });
  assert.deepEqual(views[1].record, { kind: 'client', id: 8, label: null });
  assert.deepEqual(views[1].details, { partyId: 2, versionBefore: 1, versionAfter: 2, changedFields: ['contact.email', 'contact.phone'] });
  assert.deepEqual({ actor: views[2].actor, record: views[2].record, related: views[2].related, details: views[2].details },
    { actor: { kind: 'system' }, record: null, related: [], details: { reason: 'validation_failed' } });
  assert.deepEqual(views[3].related, [
    { kind: 'warehouse', id: 3, label: 'Bodega Central Demo' }, { kind: 'item', id: 21, label: 'ART-001' },
    { kind: 'movement', id: 13, label: 'MOV-13' },
  ]);
  const text = JSON.stringify(views);
  for (const value of ['privado@demo.example', '+56911112222', '"before"', '"after"', '"changes"']) assert.ok(!text.includes(value), value);
  assert.equal(queries.length, 6);
  assert.ok(queries.every(sql => sql.includes('= ANY($1::int[])')));

  queries.length = 0;
  assert.equal((await auditViews(manager, [rejected]))[0].record, null);
  assert.equal(queries.length, 0);
});

test('history reads require an explicit audit database', async () => {
  for (const uri of [undefined, 'mongodb://localhost', 'mongodb://localhost/?retryWrites=true']) {
    const audit = new AuditService(uri);
    await assert.rejects(audit.list({}, { limit: 20, offset: 0 }), { code: 'AUDIT_NOT_CONFIGURED' });
    await audit.onModuleDestroy();
  }
});

test('audit routes require a session, reject foreign writes and GET bodies, and are never cached', async (t) => {
  const app = await createApp();
  await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const origin = await app.getUrl();
  const id = randomUUID();
  for (const path of ['/api/audit/events', `/api/audit/events/${id}`, '/api/audit/actors', '/api/audit/events?password=private']) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 401, path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { code: 'SESSION_REQUIRED' });
  }
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const response = await fetch(origin + `/api/audit/events/${id}`, { method, headers: { origin: 'https://other.example' } });
    assert.equal(response.status, 403, method);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('allow'), null);
    assert.deepEqual(await response.json(), { code: 'REQUEST_ORIGIN_REJECTED' });
  }
  const withBody = await new Promise((resolve, reject) => {
    const req = request(origin + '/api/audit/events', { method: 'GET', headers: { 'content-type': 'application/json', 'content-length': '18' } }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, cache: res.headers['cache-control'], body: JSON.parse(body) }));
    });
    req.on('error', reject);
    req.end('{"actor":"system"}');
  });
  assert.deepEqual(withBody, { status: 400, cache: 'no-store',
    body: { code: 'VALIDATION_FAILED', details: [{ field: 'body', code: 'UNEXPECTED_PARAMETER' }] } });
  const missing = await fetch(origin + '/api/audit/history');
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await missing.json(), { code: 'NOT_FOUND' });
});
