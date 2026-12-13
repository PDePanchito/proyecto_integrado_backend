import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { hash } from 'argon2';
import { MongoClient } from 'mongodb';
import { createApp } from '../../dist/app.js';
import { AuditError } from '../../dist/audit/audit.error.js';
import { AuditOutboxWorker } from '../../dist/audit/audit-outbox.worker.js';
import { AuditService } from '../../dist/audit/audit.service.js';
import { Account } from '../../dist/auth/account.entity.js';
import { AuthService } from '../../dist/auth/auth.service.js';
import { createPostgresDataSource } from '../../dist/database/data-source.js';
import { Item } from '../../dist/items/item.entity.js';
import { Party } from '../../dist/parties/party.entity.js';
import { Supplier } from '../../dist/suppliers/supplier.entity.js';
import { Warehouse } from '../../dist/warehouses/warehouse.entity.js';
import { ServiceSheetsRepository } from '../../dist/service-sheets/service-sheets.repository.js';
import { completeJob, removeJobs } from '../helpers/jobs.mjs';

const origin = 'https://audit.example.test';
const password = randomBytes(24).toString('base64url');
const namespace = `audit-history-${randomUUID()}`;
const people = { management: 'Gerente Prueba', warehouse: 'Encargado Bodega Prueba', finance: 'Finanzas Prueba', technician: 'Técnica Prueba',
  supervisor: 'Supervisor Prueba' };
const accounts = {}, cookies = {}, accountIds = [], eventIds = [], movementIds = [], jobIds = [], payableIds = [];
let db, app, base, inspect, events, existing, warehouse, supplier, party, item, job;
const code = () => randomUUID().toUpperCase();

async function call(method, path, body, role = 'management', key = randomUUID()) {
  const response = await fetch(base + path, { method,
    headers: { origin, 'x-omega-request': '1', 'content-type': 'application/json', 'idempotency-key': key, cookie: cookies[role] },
    ...(body !== undefined && { body: JSON.stringify(body) }) });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response;
}
async function success(response, status = 200) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  return { value: JSON.parse(text), text };
}
const history = (query, role) => call('GET', '/api/audit/events?' + new URLSearchParams(query), undefined, role).then(success);
const detail = id => call('GET', '/api/audit/events/' + id).then(success).then(result => result.value);
const ids = result => result.value.items.map(event => event.id);
// The application's own worker delivers the outbox in the background; drain until this suite's rows reach MongoDB.
async function delivered(query, count) {
  for (let attempt = 0; attempt < 100; attempt++) {
    await app.get(AuditOutboxWorker).drain();
    const result = await history(query);
    if (result.value.total >= count) return result;
    await setTimeout(100);
  }
  assert.fail(`Expected ${count} delivered audit events.`);
}

before(async () => {
  const mongo = process.env.TEST_MONGODB_URI, postgres = process.env.TEST_DATABASE_URL;
  assert.ok(mongo && postgres, 'Set TEST_MONGODB_URI and TEST_DATABASE_URL to disposable local test databases.');
  assert.match(new URL(mongo).pathname, /^\/[^/]+_test$/, 'Use an audit database ending in _test.');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(postgres).hostname), 'Only local databases are permitted.');
  process.env.DATABASE_URL = postgres;
  process.env.MONGODB_URI = mongo;
  process.env.FRONTEND_ORIGIN = origin;
  process.env.SESSION_SIGNING_KEY = randomBytes(32).toString('base64url');
  inspect = new MongoClient(mongo, { serverSelectionTimeoutMS: 10000 });
  events = inspect.db().collection('audit_events');
  db = await createPostgresDataSource(postgres).initialize();
  await db.runMigrations();
  // Keep unrelated queued events where they are: the worker skips locked rows and delivers only this suite's.
  existing = db.createQueryRunner();
  await existing.startTransaction();
  await existing.query('SELECT event_id FROM public.audit_outbox FOR UPDATE');
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  const passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  for (const [role, displayName] of Object.entries(people)) {
    accounts[role] = await db.getRepository(Account).save({ username: randomUUID(), displayName, passwordHash, role });
    accountIds.push(accounts[role].id);
    cookies[role] = '__Host-omega_session=' + (await app.get(AuthService).login(accounts[role].username, password, null)).token;
  }
  warehouse = await db.getRepository(Warehouse).save({ name: 'Bodega Prueba ' + namespace });
  party = await db.getRepository(Party).save({ rut: `${randomInt(10000000, 100000000)}-K`,
    legalName: 'Proveedor ficticio ' + namespace, businessLine: 'Materiales demo' });
  supplier = await db.getRepository(Supplier).save({ supplierCode: code(), partyId: party.id,
    contactName: 'Contacto Demo', contactPhone: '+56900000001', paymentDays: 30 });
  item = await db.getRepository(Item).save({ itemCode: code(), name: 'Artículo ficticio', unit: 'UN', currentListPrice: '125.50' });
  job = await completeJob(db.manager, {}, { supervisorId: accounts.supervisor.id, technicianIds: [accounts.technician.id] });
  jobIds.push(job.id);
});

after(async () => {
  await app?.close();
  try {
    if (inspect) {
      await events.deleteMany({ _id: { $in: eventIds } });
      await events.deleteMany({ entity: 'payable', recordId: { $in: payableIds }, 'actor.userId': { $in: accountIds } });
      await events.deleteMany({ entity: 'movement', recordId: { $in: movementIds }, 'actor.userId': { $in: accountIds } });
    }
  } finally { await inspect?.close(); }
  if (!db?.isInitialized) return;
  try {
    if (existing?.isTransactionActive) await existing.rollbackTransaction();
    await existing?.release();
    // The production ledger deliberately forbids deletion. Suspend only the named immutability
    // triggers inside one cleanup transaction, deleting exclusively this suite's fixtures.
    await db.transaction(async manager => {
      await manager.query(`DELETE FROM public.audit_outbox WHERE payload #>> '{actor,userId}' = ANY($1::text[])`, [accountIds.map(String)]);
      for (const table of ['payable_receipts', 'payable_payments']) {
        await manager.query(`DELETE FROM public.${table} WHERE document_id=ANY($1::int[])`, [payableIds]);
      }
      await manager.query('DELETE FROM public.payable_documents WHERE id=ANY($1::int[])', [payableIds]);
      for (const toggle of ['DISABLE', 'ENABLE']) {
        if (toggle === 'ENABLE') {
          await manager.query('DELETE FROM public.inventory_idempotency WHERE actor_id = ANY($1::int[])', [accountIds]);
          await manager.query(`DELETE FROM public.inventory_movement_lines WHERE movement_id IN
            (SELECT id FROM public.inventory_movements WHERE author_id = ANY($1::int[]))`, [accountIds]);
          await manager.query('DELETE FROM public.inventory_movements WHERE author_id = ANY($1::int[])', [accountIds]);
        }
        for (const [table, trigger] of [['inventory_movements', 'inventory_movements_immutable'],
          ['inventory_movement_lines', 'inventory_movement_lines_immutable']]) {
          await manager.query(`ALTER TABLE public.${table} ${toggle} TRIGGER ${trigger}`);
        }
      }
      if (item) {
        await manager.query('DELETE FROM public.inventory_job_balances WHERE item_id = $1', [item.id]);
        await manager.query('DELETE FROM public.inventory_balances WHERE item_id = $1', [item.id]);
        await manager.delete(Item, item.id);
      }
      await removeJobs(manager, jobIds);
      if (supplier) await manager.delete(Supplier, supplier.id);
      if (party) await manager.delete(Party, party.id);
      if (warehouse) await manager.delete(Warehouse, warehouse.id);
      for (const [table, column] of [['auth_events', 'account_id'], ['auth_sessions', 'account_id'], ['accounts', 'id']]) {
        await manager.query(`DELETE FROM public.${table} WHERE ${column} = ANY($1::int[])`, [accountIds]);
      }
    });
  } finally { await db.destroy(); }
});

test('a warehouse exit to a job reaches the management history with author, date and references', async () => {
  const from = new Date();
  const purchase = (await success(await call('POST', '/api/inventory/movements', { type: 'ingreso_compra', warehouseId: warehouse.id,
    supplierId: supplier.id, documentNumber: 'FACTURA FICTICIA PRIVADA', occurredAt: '2026-01-01T10:00:00-03:00',
    lines: [{ itemId: item.id, quantity: '10', unitCost: '987.65' }] }, 'warehouse'), 201)).value;
  movementIds.push(purchase.id);
  const exit = (await success(await call('POST', '/api/inventory/movements', { type: 'egreso_obra', warehouseId: warehouse.id,
    jobId: job.id, occurredAt: '2026-01-02T10:00:00-03:00', lines: [{ itemId: item.id, quantity: '2' }] }, 'warehouse'), 201)).value;
  movementIds.push(exit.id);
  const window = { from: from.toISOString(), to: new Date(Date.now() + 60000).toISOString() };

  const own = await delivered({ ...window, actor: accounts.warehouse.id }, 2);
  eventIds.push(...ids(own));
  assert.equal(own.value.total, 2);
  assert.deepEqual(own.value.items.map(event => event.record.id), [exit.id, purchase.id], 'Newest first');

  const filtered = await history({ ...window, action: 'movement.create', movementType: 'egreso_obra' });
  assert.equal(filtered.value.total, 1);
  const [event] = filtered.value.items;
  assert.deepEqual(event, {
    id: event.id, occurredAt: event.occurredAt,
    actor: { kind: 'user', id: accounts.warehouse.id, displayName: people.warehouse },
    module: 'inventory', action: 'movement.create', entity: 'movement', outcome: 'success',
    record: { kind: 'movement', id: exit.id, label: exit.folio },
    related: [{ kind: 'warehouse', id: warehouse.id, label: warehouse.name }, { kind: 'job', id: job.id, label: job.jobCode },
      { kind: 'item', id: item.id, label: item.itemCode }],
    details: { type: 'egreso_obra', warehouseId: warehouse.id, jobId: job.id, reversesId: null, countId: null, lineCount: 1 },
  });
  assert.ok(new Date(event.occurredAt) >= from && event.occurredAt < window.to);
  assert.deepEqual(await detail(event.id), event);
  const responses = own.text + filtered.text;
  for (const secret of ['password', 'token', 'omega_session', cookies.warehouse.split('=')[1], cookies.management.split('=')[1],
    process.env.SESSION_SIGNING_KEY, 'unitCost', '987.65', 'FACTURA']) {
    assert.ok(!responses.includes(secret), 'The history must not expose private values.');
  }
  const denied = await call('GET', '/api/audit/events?' + new URLSearchParams(window), undefined, 'technician');
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { code: 'FORBIDDEN' });
});

test('system and user actors are filtered apart, newest first, with stable pagination and exclusive end dates', async () => {
  // A random past day keeps these events apart from every other suite and run.
  const day = Date.UTC(2001, 0, 1) + randomInt(0, 15 * 365) * 86400000;
  const at = minutes => new Date(day + minutes * 60000);
  const window = { from: at(0).toISOString(), to: at(60).toISOString() };
  const shared = randomInt(1000000, 2000000);
  const envelope = (minutes, actor, fields) => ({ eventId: randomUUID(), occurredAt: at(minutes), actor, outcome: 'success', ...fields });
  const user = role => ({ kind: 'user', userId: accounts[role].id });
  const systemFailure = envelope(1, { kind: 'system' }, { module: 'inventory', action: 'warehouse.create', entity: 'warehouse',
    outcome: 'failure', recordId: null, details: { reason: 'validation_failed' } });
  const systemSuccess = envelope(2, { kind: 'system' }, { module: 'inventory', action: 'warehouse.create', entity: 'warehouse',
    recordId: warehouse.id, details: {} });
  const clientUpdate = envelope(3, user('finance'), { module: 'clients', action: 'client.update', entity: 'client', recordId: shared,
    details: { partyId: 7, versionBefore: 1, versionAfter: 2, changes: [
      { field: 'address.line', before: 'Camino Privado 1', after: 'Camino Privado 2' },
      { field: 'representative.rut', before: null, after: '11.111.111-1' }] } });
  const countAuthorize = envelope(3, user('management'), { module: 'inventory', action: 'count.authorize', entity: 'count', recordId: shared,
    details: { warehouseId: warehouse.id, itemId: item.id, status: 'authorized', adjustmentMovementId: 2147483000 } });
  const reversalReject = envelope(4, { kind: 'user', userId: 2147483001 }, { module: 'inventory', action: 'reversal.reject',
    entity: 'reversal_request', recordId: shared, details: { movementId: 2147483002, status: 'rejected' } });
  const injected = [systemFailure, systemSuccess, clientUpdate, countAuthorize, reversalReject];
  eventIds.push(...injected.map(event => event.eventId));
  for (const event of injected) await app.get(AuditService).append(event);

  const tied = [clientUpdate, countAuthorize].sort((a, b) => (a.eventId < b.eventId ? 1 : -1));
  const expected = [reversalReject, ...tied, systemSuccess, systemFailure].map(event => event.eventId);
  const paged = [];
  for (const offset of [0, 2, 4]) {
    const { value } = await history({ ...window, limit: 2, offset });
    assert.deepEqual({ total: value.total, limit: value.limit, offset: value.offset }, { total: 5, limit: 2, offset });
    paged.push(...value.items.map(event => event.id));
  }
  assert.deepEqual(paged, expected);
  assert.deepEqual((await history({ ...window, offset: 5 })).value, { items: [], total: 5, limit: 20, offset: 5 });
  const indexes = (await events.indexes()).map(index => index.name);
  for (const name of ['occurred_at_desc', 'actor_occurred_at', 'module_occurred_at', 'action_occurred_at', 'entity_record_occurred_at']) {
    assert.ok(indexes.includes(name), name);
  }

  const system = await history({ ...window, actor: 'system' });
  assert.deepEqual(ids(system), [systemSuccess.eventId, systemFailure.eventId]);
  assert.deepEqual(system.value.items.map(event => event.actor), [{ kind: 'system' }, { kind: 'system' }]);
  assert.deepEqual(system.value.items[0].record, { kind: 'warehouse', id: warehouse.id, label: warehouse.name });
  assert.deepEqual({ ...system.value.items[1], id: undefined, occurredAt: undefined }, { id: undefined, occurredAt: undefined,
    actor: { kind: 'system' }, module: 'inventory', action: 'warehouse.create', entity: 'warehouse', outcome: 'failure',
    record: null, related: [], details: { reason: 'validation_failed' } });

  for (const [query, wanted] of [
    [{ actor: accounts.management.id }, [countAuthorize]], [{ actor: accounts.finance.id }, [clientUpdate]],
    [{ actor: accounts.technician.id }, []], [{ module: 'clients' }, [clientUpdate]], [{ action: 'reversal.reject' }, [reversalReject]],
    [{ entity: 'client', recordId: shared }, [clientUpdate]], [{ entity: 'count', recordId: shared }, [countAuthorize]],
    [{ entity: 'warehouse' }, [systemSuccess, systemFailure]], [{ action: 'movement.create', movementType: 'egreso_obra' }, []],
  ]) assert.deepEqual(ids(await history({ ...window, ...query })), wanted.map(event => event.eventId), JSON.stringify(query));
  assert.deepEqual(ids(await history({ from: window.from, to: at(1).toISOString() })), [], '`to` is exclusive');
  assert.deepEqual(ids(await history({ from: at(1).toISOString(), to: new Date(at(1).getTime() + 1).toISOString() })),
    [systemFailure.eventId], '`from` is inclusive');

  const update = await history({ ...window, module: 'clients' });
  assert.deepEqual(update.value.items[0].actor, { kind: 'user', id: accounts.finance.id, displayName: people.finance });
  assert.deepEqual(update.value.items[0].record, { kind: 'client', id: shared, label: null });
  assert.deepEqual(update.value.items[0].details, { partyId: 7, versionBefore: 1, versionAfter: 2,
    changedFields: ['address.line', 'representative.rut'] });
  for (const value of ['Camino Privado', '11.111.111-1', '"before"', '"after"', '"changes"']) assert.ok(!update.text.includes(value), value);
  const [rejected] = (await history({ ...window, action: 'reversal.reject' })).value.items;
  assert.deepEqual(rejected.actor, { kind: 'user', id: 2147483001, displayName: null });
  assert.deepEqual(rejected.related, [{ kind: 'movement', id: 2147483002, label: null }]);
  const [authorized] = (await history({ ...window, action: 'count.authorize' })).value.items;
  assert.deepEqual(authorized.related, [{ kind: 'warehouse', id: warehouse.id, label: warehouse.name },
    { kind: 'item', id: item.id, label: item.itemCode }, { kind: 'movement', id: 2147483000, label: null }]);

  assert.deepEqual(await detail(systemFailure.eventId.toUpperCase()), system.value.items[1]);
  const missing = await call('GET', '/api/audit/events/' + randomUUID());
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { code: 'NOT_FOUND' });
});

test('supplier history filters and detail reads expose field names without private or bank data', async () => {
  const day = Date.UTC(2001, 0, 1) + randomInt(0, 15 * 365) * 86400000;
  const at = minutes => new Date(day + minutes * 60000);
  const window = { from: at(0).toISOString(), to: at(60).toISOString(), module: 'suppliers', entity: 'supplier', recordId: supplier.id };
  const transition = { partyId: party.id, versionBefore: 1, versionAfter: 2 };
  const event = (minutes, action, details) => ({ eventId: randomUUID(), occurredAt: at(minutes),
    actor: { kind: 'user', userId: accounts.finance.id }, module: 'suppliers', entity: 'supplier', recordId: supplier.id,
    outcome: 'success', action, details });
  const injected = [
    event(1, 'supplier.create', { partyId: party.id, version: 1 }),
    event(2, 'supplier.update', { ...transition, bankAccountChanged: true, changes: [
      { field: 'legalName', before: 'Proveedor privado anterior', after: 'Proveedor privado nuevo' },
      { field: 'paymentDays', before: 15, after: 30 }, { field: 'isActive', before: true, after: false },
    ] }),
    event(3, 'supplier.contact.update', { ...transition, changes: [
      { field: 'contact.email', before: null, after: 'privado@demo.example' },
      { field: 'contact.phone', before: null, after: '+56911112222' },
    ] }),
  ];
  eventIds.push(...injected.map(entry => entry.eventId));
  for (const entry of injected) await app.get(AuditService).append(entry);
  const listed = await history(window);
  assert.equal(listed.value.total, 3);
  assert.deepEqual(ids(listed), injected.toReversed().map(entry => entry.eventId));
  const expected = [
    { partyId: party.id, version: 1 },
    { ...transition, bankAccountChanged: true, changedFields: ['legalName', 'paymentDays', 'isActive'] },
    { ...transition, changedFields: ['contact.email', 'contact.phone'] },
  ];
  for (const [index, entry] of injected.entries()) {
    const filtered = await history({ ...window, action: entry.action });
    assert.equal(filtered.value.total, 1);
    const [view] = filtered.value.items;
    assert.deepEqual(view, { id: entry.eventId, occurredAt: entry.occurredAt.toISOString(),
      actor: { kind: 'user', id: accounts.finance.id, displayName: people.finance }, module: 'suppliers', action: entry.action,
      entity: 'supplier', outcome: 'success', record: { kind: 'supplier', id: supplier.id, label: null },
      related: [], details: expected[index] });
    assert.deepEqual(await detail(entry.eventId), view);
  }
  for (const value of ['Proveedor privado', 'privado@demo.example', '+56911112222', party.legalName,
    '"before"', '"after"', '"changes"', '"bankAccount"', 'accountNumber', 'ciphertext']) assert.ok(!listed.text.includes(value), value);
});

test('job, costing and file events reach the history with job codes and account names', async () => {
  const from = new Date();
  const created = (await success(await call('POST', '/api/jobs', { jobCode: code(), name: 'Obra ficticia HTTP',
    location: 'Lugar ficticio privado', clientId: job.clientId, startDate: '2026-12-01', endDate: '2026-12-31',
    supervisorId: accounts.supervisor.id, technicianIds: [accounts.technician.id] }), 201)).value;
  jobIds.push(created.id);
  const window = { from: from.toISOString(), to: new Date(Date.now() + 60000).toISOString() };
  const own = await delivered({ ...window, module: 'jobs', entity: 'job', recordId: created.id }, 1);
  eventIds.push(...ids(own));
  const managementActor = { kind: 'user', id: accounts.management.id, displayName: people.management };
  const team = [{ kind: 'account', id: accounts.supervisor.id, label: people.supervisor },
    { kind: 'account', id: accounts.technician.id, label: people.technician }];
  assert.deepEqual(own.value.items.map(({ actor, module, action, entity, outcome, record, related, details }) =>
    ({ actor, module, action, entity, outcome, record, related, details })), [{
    actor: managementActor, module: 'jobs', action: 'job.create', entity: 'job', outcome: 'success',
    record: { kind: 'job', id: created.id, label: created.jobCode },
    related: [{ kind: 'client', id: job.clientId, label: null }, ...team],
    details: { clientId: job.clientId, supervisorId: accounts.supervisor.id, technicianIds: [accounts.technician.id] },
  }]);
  for (const value of ['Obra ficticia HTTP', 'Lugar ficticio privado', 'Cliente ficticio']) assert.ok(!own.text.includes(value), value);

  // A random past day keeps these injected events apart from every other suite and run.
  const day = Date.UTC(2001, 0, 1) + randomInt(0, 15 * 365) * 86400000;
  const at = minutes => new Date(day + minutes * 60000);
  const past = { from: at(0).toISOString(), to: at(60).toISOString() };
  const envelope = (minutes, actor, fields) => ({ eventId: randomUUID(), occurredAt: at(minutes), actor, outcome: 'success', ...fields });
  const user = role => ({ kind: 'user', userId: accounts[role].id });
  const rateId = randomInt(1000000, 2000000), fileId = rateId + 1;
  const assign = envelope(1, user('management'), { module: 'jobs', action: 'job.assign', entity: 'job', recordId: job.id,
    details: { supervisorIdBefore: accounts.supervisor.id, supervisorIdAfter: accounts.supervisor.id, addedTechnicianIds: [],
      removedTechnicianIds: [accounts.technician.id] } });
  const close = envelope(2, user('management'), { module: 'costing', action: 'job.close', entity: 'job', recordId: job.id,
    details: { status: 'finalizada', snapshotVersion: 1 } });
  const rate = envelope(3, user('management'), { module: 'costing', action: 'labor_rate.create', entity: 'labor_rate',
    recordId: rateId, details: {} });
  const upload = envelope(4, user('technician'), { module: 'files', action: 'file.upload', entity: 'file', recordId: fileId,
    details: { jobId: job.id, sheetId: null, kind: 'signature', slot: 'signature', contentType: 'image/png', byteSize: 2048 } });
  const expired = envelope(5, { kind: 'system' }, { module: 'files', action: 'file.delete', entity: 'file', recordId: fileId + 1,
    details: { jobId: null, sheetId: null, reason: 'orphan_expired' } });
  const injected = [assign, close, rate, upload, expired];
  eventIds.push(...injected.map(event => event.eventId));
  for (const event of injected) await app.get(AuditService).append(event);

  for (const [query, wanted] of [
    [{}, [expired, upload, rate, close, assign]], [{ module: 'jobs' }, [assign]], [{ module: 'costing' }, [rate, close]],
    [{ module: 'files' }, [expired, upload]], [{ entity: 'job', recordId: job.id }, [close, assign]],
    [{ entity: 'labor_rate', recordId: rateId }, [rate]], [{ actor: 'system' }, [expired]],
    [{ actor: accounts.technician.id, action: 'file.upload' }, [upload]],
  ]) assert.deepEqual(ids(await history({ ...past, ...query })), wanted.map(event => event.eventId), JSON.stringify(query));
  const { value } = await history(past);
  const obra = { kind: 'job', id: job.id, label: job.jobCode };
  assert.deepEqual(value.items.map(({ actor, record, related }) => ({ actor, record, related })), [
    { actor: { kind: 'system' }, record: { kind: 'file', id: fileId + 1, label: null }, related: [] },
    { actor: { kind: 'user', id: accounts.technician.id, displayName: people.technician },
      record: { kind: 'file', id: fileId, label: null }, related: [obra] },
    { actor: managementActor, record: { kind: 'labor_rate', id: rateId, label: null }, related: [] },
    { actor: managementActor, record: obra, related: [] },
    { actor: managementActor, record: obra, related: team },
  ]);
  assert.deepEqual(value.items.map(event => event.details), [expired, upload, rate, close, assign].map(event => event.details));
});

test('audit storage failures answer 503 and unexpected failures stay generic', async t => {
  const audit = app.get(AuditService);
  const list = t.mock.method(audit, 'list', async () => { throw new AuditError('AUDIT_STORAGE_UNAVAILABLE'); });
  const find = t.mock.method(audit, 'findById', async () => { throw new AuditError('AUDIT_STORAGE_UNAVAILABLE'); });
  for (const path of ['/api/audit/events', '/api/audit/events/' + randomUUID()]) {
    const response = await call('GET', path);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { code: 'AUDIT_UNAVAILABLE' });
  }
  list.mock.mockImplementation(async () => { throw new Error('synthetic private failure'); });
  find.mock.mockImplementation(async () => { throw new Error('synthetic private failure'); });
  for (const path of ['/api/audit/events', '/api/audit/events/' + randomUUID()]) {
    const response = await call('GET', path);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { code: 'INTERNAL_ERROR' });
  }
});

test('item catalog events are filterable in management history without price values', async () => {
  const at = new Date('2000-01-01T00:00:00.000Z');
  const injected = [
    { action: 'item.create', details: { version: 1 } },
    { action: 'item.update', details: { versionBefore: 1, versionAfter: 2, changedFields: ['currentListPrice', 'location'] } },
  ].map((value, index) => ({ ...value, eventId: randomUUID(), occurredAt: new Date(at.getTime() + index * 1000),
    actor: { kind: 'user', userId: accounts.management.id }, module: 'items', entity: 'item', recordId: item.id, outcome: 'success' }));
  eventIds.push(...injected.map(entry => entry.eventId));
  for (const entry of injected) await app.get(AuditService).append(entry);
  const listed = await history({ module: 'items', entity: 'item', recordId: item.id });
  assert.equal(listed.value.total, 2);
  assert.deepEqual(ids(listed), injected.toReversed().map(entry => entry.eventId));
  for (const entry of injected) {
    const filtered = await history({ module: 'items', action: entry.action, entity: 'item', recordId: item.id });
    const [view] = filtered.value.items;
    assert.deepEqual(view.record, { kind: 'item', id: item.id, label: item.itemCode });
    assert.deepEqual(view.details, entry.details);
    assert.deepEqual(await detail(entry.eventId), view);
    assert.equal(Object.hasOwn(view.details, 'currentListPrice'), false);
  }
});

test('D6 correction outbox reaches Mongo and management history with safe version/job references', async () => {
  const sheet = await db.transaction(async manager => {
    const row = await new ServiceSheetsRepository().createDraft(job.id, accounts.technician.id, manager);
    await manager.query("UPDATE public.service_sheet_versions SET status='approved',hours=3,submitted_at=statement_timestamp(),approved_at=statement_timestamp(),approval_origin='automatic' WHERE id=$1", [row.current_version_id]);
    return row;
  });
  const corrected = (await success(await call('POST', `/api/service-sheets/${sheet.id}/corrections`, { expectedVersion: 1 }, 'technician'), 201)).value;
  const query = { module: 'service_sheets', action: 'service_sheet.correct', entity: 'service_sheet', recordId: sheet.id };
  const result = await delivered(query, 1); eventIds.push(...ids(result));
  assert.equal(result.value.total, 1);
  const [event] = result.value.items;
  assert.deepEqual(event.actor, { kind: 'user', id: accounts.technician.id, displayName: people.technician });
  assert.deepEqual(event.record, { kind: 'service_sheet', id: sheet.id, label: null });
  assert.deepEqual(event.related, [{ kind: 'job', id: job.id, label: job.jobCode }]);
  assert.deepEqual(event.details, { jobId: job.id, versionId: corrected.currentVersionId, replacesVersionId: sheet.current_version_id });
  assert.deepEqual(await detail(event.id), event);
  const denied = await call('GET', '/api/audit/events?' + new URLSearchParams(query), undefined, 'technician');
  assert.equal(denied.status, 403);
});

test('D11 payable registration and payment reach management audit with safe IDs only', async () => {
  const documentNumber = 'FAC-PRIVADA-' + code();
  const purchase = (await success(await call('POST', '/api/inventory/movements', { type: 'ingreso_compra',
    warehouseId: warehouse.id, supplierId: supplier.id, documentNumber, occurredAt: '2026-01-01T10:00:00-03:00',
    lines: [{ itemId: item.id, quantity: '5', unitCost: '987.65' }] }, 'warehouse'), 201)).value;
  movementIds.push(purchase.id);
  const payable = (await success(await call('POST', '/api/payables', {
    supplierId: supplier.id, documentNumber, amount: '80000.00', dueOn: '2026-12-06',
  }, 'finance'), 201)).value;
  payableIds.push(payable.id);
  const paymentBody = { paidOn: '2026-12-04', amount: '20000.00', reference: 'TRANSFERENCIA PRIVADA D11' };
  const key = randomUUID(), path = `/api/payables/${payable.id}/payments`;
  const pay = () => call('POST', path, paymentBody, 'finance', key).then(response => success(response, 201));
  const receipt = (await pay()).value;
  assert.deepEqual((await pay()).value, receipt);

  const query = { module: 'payables', entity: 'payable', recordId: payable.id };
  const listed = await delivered(query, 2);
  assert.equal(listed.value.total, 2);
  const expected = new Map([['payable.create', { supplierId: supplier.id }],
    ['payable.payment', { supplierId: supplier.id, paymentId: receipt.payment.id }]]);
  assert.deepEqual(listed.value.items.map(event => event.action).sort(), [...expected.keys()]);
  for (const event of listed.value.items) {
    assert.deepEqual(event.actor, { kind: 'user', id: accounts.finance.id, displayName: people.finance });
    assert.equal(event.outcome, 'success');
    assert.deepEqual(event.record, { kind: 'payable', id: payable.id, label: null });
    assert.deepEqual(event.related, [{ kind: 'supplier', id: supplier.id, label: null }]);
    assert.deepEqual(event.details, expected.get(event.action));
    assert.deepEqual((await history({ ...query, action: event.action })).value.items, [event]);
    assert.deepEqual(await detail(event.id), event);
    const stored = await events.findOne({ _id: event.id });
    assert.deepEqual(stored.details, expected.get(event.action));
    for (const privateValue of [documentNumber, paymentBody.reference, payable.amount, paymentBody.amount, party.legalName]) {
      assert.ok(!JSON.stringify(stored).includes(privateValue), privateValue);
      assert.ok(!listed.text.includes(privateValue), privateValue);
    }
  }
  const denied = await call('GET', '/api/audit/events?' + new URLSearchParams(query), undefined, 'finance');
  assert.equal(denied.status, 403);
});
