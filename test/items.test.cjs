const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { createItemInput, patchItemInput, itemsQueryInput, requireStockOrder } = require('../dist/items/item-input');
const { itemView } = require('../dist/items/item-view');
const { auditEventSchema } = require('../dist/audit/audit-event');
const { auditViews } = require('../dist/audit/audit-history-view');
const { auditEventsQuery } = require('../dist/audit/audit-input');
const fixture = (extra = {}) => ({ itemCode: ' art-01 ', name: ' Artículo Demo ', unit: 'UN', currentListPrice: '0001.2', ...extra });
const invalid = (operation, field, code) => assert.throws(operation, error =>
  error.details?.some(detail => detail.field === field && detail.code === code));

test('item inputs normalize codes, nullable texts and exact decimal strings', () => {
  assert.deepEqual(createItemInput(fixture({ location: '  ', description: ' Descripción ' })), {
    itemCode: 'ART-01', name: 'Artículo Demo', unit: 'UN', currentListPrice: '1.20', minimumStock: '0.000',
    criticalStock: '0.000', location: null, description: 'Descripción',
  });
  const maximum = createItemInput(fixture({ currentListPrice: '9999999999999999.99',
    minimumStock: '999999999999999.999', criticalStock: '999999999999999.998' }));
  assert.equal(maximum.currentListPrice, '9999999999999999.99');
  assert.equal(createItemInput(fixture({ currentListPrice: '0' })).currentListPrice, '0.00');
  assert.deepEqual(patchItemInput({ expectedVersion: 2, location: '', description: null }),
    { expectedVersion: 2, location: null, description: null });
});

test('item validation rejects stock edits, unknown fields, malformed decimals and invalid ranges', () => {
  for (const [field, value, code] of [
    ['currentListPrice', -1, 'INVALID_TYPE'], ['currentListPrice', 1, 'INVALID_TYPE'],
    ['currentListPrice', '-1', 'INVALID_FORMAT'], ['currentListPrice', '1.001', 'OUT_OF_RANGE'],
    ['currentListPrice', '10000000000000000', 'OUT_OF_RANGE'], ['currentListPrice', '1e2', 'INVALID_FORMAT'],
    ['currentListPrice', 'NaN', 'INVALID_FORMAT'], ['currentListPrice', 'Infinity', 'INVALID_FORMAT'],
    ['minimumStock', '1.0001', 'OUT_OF_RANGE'], ['criticalStock', '-1', 'INVALID_FORMAT'],
    ['minimumStock', '1000000000000000', 'OUT_OF_RANGE'], ['minimumStock', 2, 'INVALID_TYPE'],
    ['name', '  ', 'REQUIRED'], ['unit', 'KG', 'INVALID_FORMAT'], ['itemCode', 'A B', 'INVALID_FORMAT'],
    ['itemCode', 'A'.repeat(41), 'OUT_OF_RANGE'], ['location', 'a'.repeat(81), 'OUT_OF_RANGE'],
    ['description', 'a'.repeat(501), 'OUT_OF_RANGE'], ['location', 'a\nb', 'INVALID_FORMAT'],
  ]) invalid(() => createItemInput(fixture({ [field]: value })), field, code);
  const { currentListPrice, ...missing } = fixture();
  assert.equal(typeof currentListPrice, 'string');
  invalid(() => createItemInput(missing), 'currentListPrice', 'REQUIRED');
  for (const field of ['stock', 'quantity', 'balance', 'warehouseId', 'balances', 'id', 'isActive']) {
    invalid(() => createItemInput(fixture({ [field]: 1 })), 'body', 'UNEXPECTED_PARAMETER');
  }
  for (const field of ['stock', 'quantity', 'balance', 'warehouseId', 'version']) {
    invalid(() => patchItemInput({ expectedVersion: 1, [field]: 1 }), 'body', 'UNEXPECTED_PARAMETER');
  }
  invalid(() => patchItemInput({ expectedVersion: 1 }), 'body', 'REQUIRED');
  invalid(() => patchItemInput({ name: 'Nuevo' }), 'expectedVersion', 'REQUIRED');
  assert.throws(() => patchItemInput({ expectedVersion: 1, itemCode: 'ART-01' }), { code: 'ITEM_CODE_IMMUTABLE' });
  invalid(() => createItemInput(fixture({ minimumStock: '2', criticalStock: '2.001' })), 'criticalStock', 'OUT_OF_RANGE');
  invalid(() => patchItemInput({ expectedVersion: 1, minimumStock: '2', criticalStock: '3' }), 'criticalStock', 'OUT_OF_RANGE');
  invalid(() => requireStockOrder({ minimumStock: '2.000', criticalStock: '2.001' }), 'criticalStock', 'OUT_OF_RANGE');
});

test('item query uses the suppliers pagination, search and active conventions', () => {
  assert.deepEqual(itemsQueryInput({}), { limit: 20, offset: 0 });
  assert.deepEqual(itemsQueryInput({ q: ' ART_ ', isActive: 'false', limit: '1', offset: '2' }),
    { q: 'ART_', isActive: false, limit: 1, offset: 2 });
  for (const [query, field] of [[{ isActive: '1' }, 'query.isActive'], [{ limit: '101' }, 'query.limit'],
    [{ q: ' ' }, 'query.q'], [{ warehouseId: '1' }, 'query']]) {
    assert.throws(() => itemsQueryInput(query), error => error.details?.some(detail => detail.field === field));
  }
});

test('item views omit prices by default and allow only management to opt in', () => {
  const row = { id: 4, itemCode: 'ART-01', name: 'Demo', unit: 'UN', currentListPrice: '9007199254740993.99',
    minimumStock: '1.000', criticalStock: '0.000', location: null, description: null, isActive: true, version: 1,
    privateFutureColumn: 'private' };
  const warehouse = itemView(row);
  assert.equal(Object.hasOwn(warehouse, 'currentListPrice'), false);
  assert.equal(Object.hasOwn(warehouse, 'privateFutureColumn'), false);
  assert.deepEqual(itemView(row, true), { ...warehouse, currentListPrice: row.currentListPrice });
});

test('item audit schema and management history accept only changed field names, never prices or snapshots', async () => {
  const event = { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: 1 }, module: 'items',
    entity: 'item', recordId: 4, outcome: 'success', action: 'item.update',
    details: { versionBefore: 1, versionAfter: 2, changedFields: ['currentListPrice', 'location'] } };
  assert.equal(auditEventSchema.safeParse(event).success, true);
  assert.equal(auditEventSchema.safeParse({ ...event, action: 'item.create', details: { version: 1 } }).success, true);
  for (const details of [
    { ...event.details, currentListPrice: '10.00' }, { ...event.details, changedFields: ['itemCode'] },
    { ...event.details, changedFields: ['currentListPrice', 'currentListPrice'] }, { ...event.details, changedFields: [] },
    { ...event.details, changes: [{ field: 'currentListPrice', before: '10', after: '20' }] },
    { ...event.details, versionAfter: 3 },
  ]) assert.equal(auditEventSchema.safeParse({ ...event, details }).success, false);
  const [view] = await auditViews({ query: async sql => sql.includes('public.items') ? [{ id: 4, label: 'ART-01' }]
    : [{ id: 1, label: 'Gerencia Demo' }] }, [event]);
  assert.deepEqual(view.record, { kind: 'item', id: 4, label: 'ART-01' });
  assert.deepEqual(view.details, event.details);
  assert.deepEqual(auditEventsQuery({ module: 'items', entity: 'item', action: 'item.update' }),
    { limit: 20, offset: 0, module: 'items', entity: 'item', action: 'item.update' });
});

test('catalog services reject every forbidden role before validating inputs or using the item database', async () => {
  const { ItemsService } = require('../dist/items/items.service');
  const { AuthError } = require('../dist/auth/auth.error');
  for (const role of [null, 'warehouse', 'finance', 'supervisor', 'technician', 'reader']) {
    const service = new ItemsService({ get: async () => assert.fail('Forbidden request queried items') }, {
      session: async () => {
        if (!role) throw new AuthError('SESSION_REQUIRED');
        return { user: { role } };
      },
    }, {});
    const identity = role ? { accountId: 1, id: randomUUID() } : null;
    for (const operation of [() => service.create(identity, { currentListPrice: '123.45' }),
      () => service.patch(identity, 'malformed', { itemCode: 'immutable' })]) {
      await assert.rejects(operation, { code: role ? 'FORBIDDEN' : 'SESSION_REQUIRED' });
    }
    if (role !== 'warehouse') {
      await assert.rejects(service.get(identity, 'malformed'), { code: role ? 'FORBIDDEN' : 'SESSION_REQUIRED' });
      await assert.rejects(service.list(identity, { unexpected: true }), { code: role ? 'FORBIDDEN' : 'SESSION_REQUIRED' });
    }
  }
});

test('catalog patch checks the locked result, preserves no-ops and revalidates the session before writing', async () => {
  const { ItemsService } = require('../dist/items/items.service');
  const { Item } = require('../dist/items/item.entity');
  const { Account } = require('../dist/auth/account.entity');
  const identity = { accountId: 1, id: randomUUID() }, now = new Date(), queued = [];
  let active = true, role = 'management';
  let row = { ...createItemInput(fixture({ minimumStock: '10', criticalStock: '2' })),
    id: 4, version: 1, isActive: true, location: null, description: null };
  const manager = {
    findOne: async entity => entity === Item ? { ...row } : entity === Account ? { id: 1, isActive: active, displayName: 'QA' }
      : { ...identity, roleAtLogin: role, startedAt: now, lastActivityAt: now },
    query: async () => [{ now }],
    create: (_entity, value) => ({ ...value }),
    update: async (_entity, _id, changes) => { row = { ...row, ...changes }; },
    findOneByOrFail: async () => ({ ...row }),
  };
  const service = new ItemsService({ get: async () => ({ transaction: operation => operation(manager) }) },
    { session: async () => ({ user: { role: 'management' } }) }, { insert: async (_manager, event) => queued.push(event) });
  await assert.rejects(service.patch(identity, '4', { expectedVersion: 1, minimumStock: '1' }),
    error => error.details?.some(detail => detail.field === 'criticalStock'));
  assert.deepEqual(await service.patch(identity, '4', { expectedVersion: 1, currentListPrice: '01.20' }), itemView(row, true));
  assert.equal(queued.length, 0);
  const next = await service.patch(identity, '4', { expectedVersion: 1, currentListPrice: '9007199254740993.99', isActive: false });
  assert.equal(next.version, 2);
  assert.deepEqual(queued[0].details, { versionBefore: 1, versionAfter: 2, changedFields: ['currentListPrice', 'isActive'] });
  await assert.rejects(service.patch(identity, '4', { expectedVersion: 1, isActive: true }), { code: 'VERSION_CONFLICT' });
  active = false;
  await assert.rejects(service.patch(identity, '4', { expectedVersion: 2, isActive: true }), { code: 'SESSION_REQUIRED' });
  active = true;
  role = 'warehouse';
  await assert.rejects(service.patch(identity, '4', { expectedVersion: 2, isActive: true }), { code: 'FORBIDDEN' });
  assert.equal(row.version, 2);
  assert.equal(queued.length, 1);
});
