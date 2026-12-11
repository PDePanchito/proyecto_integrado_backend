import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';
import { MongoClient } from 'mongodb';
import { AppModule } from '../../dist/app.module.js';
import { AuditService } from '../../dist/audit/audit.service.js';

test('stores allowlisted audit events once and reads them back across connections', async (t) => {
  const uri = process.env.TEST_MONGODB_URI;
  assert.ok(uri, 'Set TEST_MONGODB_URI to the dedicated audit test database.');
  assert.match(new URL(uri).pathname, /^\/[^/]+_test$/, 'Use a database ending in _test.');
  process.env.MONGODB_URI = uri;
  // Without PostgreSQL the outbox worker stays off and cannot move another database's queued events here.
  delete process.env.DATABASE_URL;
  const inspect = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  const events = inspect.db().collection('audit_events');
  const created = {
    eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: 12 },
    module: 'inventory', action: 'warehouse.create', entity: 'warehouse',
    outcome: 'success', recordId: 41, details: {},
  };
  const failed = {
    ...created, eventId: randomUUID(), actor: { kind: 'system' },
    outcome: 'failure', recordId: null, details: { reason: 'validation_failed' },
  };
  const invalidId = randomUUID();
  const client = { ...created, module: 'clients', entity: 'client' };
  const transition = { partyId: 15, versionBefore: 1, versionAfter: 2 };
  const clients = [
    { ...client, eventId: randomUUID(), action: 'client.create', details: { partyId: 15, version: 1 } },
    { ...client, eventId: randomUUID(), action: 'client.update', details: { ...transition,
      changes: [{ field: 'address.line', before: 'Camino Demo 1', after: 'Camino Demo 2' },
        { field: 'representative.name', before: null, after: 'Representante Demo' }] } },
    { ...client, eventId: randomUUID(), action: 'client.contact.update', details: { ...transition,
      changes: [{ field: 'contact.email', before: 'old@demo.example', after: 'new@demo.example' }] } },
    { ...client, eventId: randomUUID(), action: 'client.delete', details: { ...transition, deletedAt: new Date().toISOString() } },
  ];
  const ids = [created.eventId, failed.eventId, invalidId, ...clients.map(event => event.eventId)];
  t.after(async () => {
    try {
      await events.deleteMany({ _id: { $in: ids } });
    } finally {
      await inspect.close();
    }
  });

  const app = await NestFactory.createApplicationContext(AppModule.register(), { logger: false });
  try {
    const writer = app.get(AuditService);
    await Promise.all(Array.from({ length: 8 }, () => writer.append(created)));
    await writer.append(failed);
    for (const event of clients) {
      await Promise.all(Array.from({ length: 4 }, () => writer.append(event)));
    }
    await assert.rejects(writer.append({
      ...created, eventId: invalidId, details: { password: 'synthetic' },
    }), { code: 'AUDIT_INVALID_EVENT' });
  } finally {
    await app.close();
  }

  const reader = new AuditService(uri);
  try {
    assert.deepEqual(await reader.findById(created.eventId.toUpperCase()), created);
    await reader.append(created);
    await assert.rejects(reader.append({ ...failed, details: { reason: 'permission_denied' } }),
      { code: 'AUDIT_ID_CONFLICT' });
    assert.deepEqual(await reader.findById(failed.eventId), failed);
    assert.equal(await reader.findById(invalidId), null);
    for (const event of clients) {
      assert.deepEqual(await reader.findById(event.eventId), event);
      await reader.append(event);
      await assert.rejects(reader.append({ ...event, actor: { kind: 'user', userId: 99 } }), { code: 'AUDIT_ID_CONFLICT' });
      const details = event.action === 'client.create' ? { ...event.details, version: 2 }
        : event.action === 'client.delete' ? { ...event.details, deletedAt: new Date(0).toISOString() }
          : { ...event.details, changes: event.details.changes.map((change, index) => index ? change : { ...change, after: 'Changed Demo' }) };
      await assert.rejects(reader.append({ ...event, details }), { code: 'AUDIT_ID_CONFLICT' });
      assert.deepEqual(await reader.findById(event.eventId), event);
    }
    assert.equal(await events.countDocuments({ _id: { $in: ids } }), 2 + clients.length);
  } finally {
    await reader.onModuleDestroy();
  }
});

test('D3 create/update/assignment audit actions round trip with Mongo deduplication and strict privacy', async t => {
  const uri = process.env.TEST_MONGODB_URI;
  assert.ok(uri); assert.match(new URL(uri).pathname, /^\/[^/]+_test$/);
  const inspect = new MongoClient(uri), collection = inspect.db().collection('audit_events');
  const writer = new AuditService(uri);
  const base = { occurredAt: new Date(), actor: { kind: 'user', userId: 12 }, module: 'jobs', entity: 'job', recordId: 41, outcome: 'success' };
  const events = [
    { ...base, eventId: randomUUID(), action: 'job.create', details: { clientId: 4, supervisorId: 5, technicianIds: [6, 7] } },
    { ...base, eventId: randomUUID(), action: 'job.update', details: { clientIdBefore: 4, clientIdAfter: 8 } },
    { ...base, eventId: randomUUID(), action: 'job.assign', details: { supervisorIdBefore: 5, supervisorIdAfter: 9, addedTechnicianIds: [10], removedTechnicianIds: [6, 7] } },
  ];
  const invalidId = randomUUID();
  t.after(async () => { await writer.onModuleDestroy(); await collection.deleteMany({ _id: { $in: [...events.map(e => e.eventId), invalidId] } }); await inspect.close(); });
  for (const event of events) {
    await Promise.all(Array.from({ length: 6 }, () => writer.append(event)));
    await assert.rejects(writer.append({ ...event, actor: { kind: 'user', userId: 99 } }), { code: 'AUDIT_ID_CONFLICT' });
    await assert.rejects(writer.append({ ...event, eventId: invalidId, details: { ...event.details, description: 'private' } }), { code: 'AUDIT_INVALID_EVENT' });
  }
  await writer.onModuleDestroy();
  const reader = new AuditService(uri);
  try {
    for (const event of events) assert.deepEqual(await reader.findById(event.eventId), event);
    assert.equal(await collection.countDocuments({ _id: { $in: events.map(e => e.eventId) } }), 3);
    assert.equal(await reader.findById(invalidId), null);
  } finally { await reader.onModuleDestroy(); }
});

test('supplier audit actions round trip with Mongo deduplication and no bank data', async t => {
  const uri = process.env.TEST_MONGODB_URI;
  assert.ok(uri); assert.match(new URL(uri).pathname, /^\/[^/]+_test$/);
  const inspect = new MongoClient(uri), collection = inspect.db().collection('audit_events');
  const writer = new AuditService(uri);
  const base = { occurredAt: new Date(), actor: { kind: 'user', userId: 12 }, module: 'suppliers', entity: 'supplier', recordId: 21, outcome: 'success' };
  const transition = { partyId: 17, versionBefore: 1, versionAfter: 2 };
  const events = [
    { ...base, eventId: randomUUID(), action: 'supplier.create', details: { partyId: 17, version: 1 } },
    { ...base, eventId: randomUUID(), action: 'supplier.update', details: { ...transition, bankAccountChanged: true,
      changes: [{ field: 'paymentDays', before: 30, after: 45 }, { field: 'isActive', before: true, after: false }] } },
    { ...base, eventId: randomUUID(), action: 'supplier.contact.update', details: { ...transition,
      changes: [{ field: 'contact.email', before: 'old@demo.example', after: 'new@demo.example' }] } },
  ];
  const invalidId = randomUUID();
  t.after(async () => { await writer.onModuleDestroy(); await collection.deleteMany({ _id: { $in: [...events.map(e => e.eventId), invalidId] } }); await inspect.close(); });
  for (const event of events) {
    await Promise.all(Array.from({ length: 6 }, () => writer.append(event)));
    await assert.rejects(writer.append({ ...event, actor: { kind: 'user', userId: 99 } }), { code: 'AUDIT_ID_CONFLICT' });
    await assert.rejects(writer.append({ ...event, eventId: invalidId, details: { ...event.details, accountNumber: 'DEMO-0000-0001' } }), { code: 'AUDIT_INVALID_EVENT' });
  }
  await writer.onModuleDestroy();
  const reader = new AuditService(uri);
  try {
    for (const event of events) assert.deepEqual(await reader.findById(event.eventId), event);
    assert.equal(await collection.countDocuments({ _id: { $in: events.map(e => e.eventId) } }), 3);
    assert.equal(await reader.findById(invalidId), null);
  } finally { await reader.onModuleDestroy(); }
});

test('item audit actions deduplicate exactly and reject field values at ingestion', async t => {
  const uri = process.env.TEST_MONGODB_URI;
  assert.ok(uri); assert.match(new URL(uri).pathname, /^\/[^/]+_test$/);
  const inspect = new MongoClient(uri), collection = inspect.db().collection('audit_events');
  const writer = new AuditService(uri);
  const base = { occurredAt: new Date(), actor: { kind: 'user', userId: 12 }, module: 'items', entity: 'item', recordId: 21, outcome: 'success' };
  const events = [
    { ...base, eventId: randomUUID(), action: 'item.create', details: { version: 1 } },
    { ...base, eventId: randomUUID(), action: 'item.update', details: { versionBefore: 1, versionAfter: 2,
      changedFields: ['currentListPrice', 'isActive'] } },
  ];
  t.after(async () => {
    try { await writer.onModuleDestroy(); await collection.deleteMany({ _id: { $in: events.map(event => event.eventId) } }); }
    finally { await inspect.close(); }
  });
  for (const event of events) {
    await Promise.all(Array.from({ length: 4 }, () => writer.append(event)));
    assert.deepEqual(await writer.findById(event.eventId), event);
    await assert.rejects(writer.append({ ...event, actor: { kind: 'user', userId: 99 } }), { code: 'AUDIT_ID_CONFLICT' });
    await assert.rejects(writer.append({ ...event, details: { ...event.details, currentListPrice: '987654321.12' } }), { code: 'AUDIT_INVALID_EVENT' });
  }
  assert.equal(await collection.countDocuments({ _id: { $in: events.map(event => event.eventId) } }), 2);
});

test('D5/D6 correction and linked submission/system approval deduplicate and retain safe details in Mongo', async t => {
  const uri = process.env.TEST_MONGODB_URI;
  assert.ok(uri); assert.ok(['127.0.0.1', 'localhost'].includes(new URL(uri).hostname));
  assert.match(new URL(uri).pathname, /^\/[^/]+_test$/);
  const inspect = new MongoClient(uri), collection = inspect.db().collection('audit_events'), writer = new AuditService(uri);
  const base = { occurredAt: new Date(), module: 'service_sheets', entity: 'service_sheet', recordId: 41, outcome: 'success' };
  const submission = { ...base, eventId: randomUUID(), actor: { kind: 'user', userId: 12 }, action: 'service_sheet.submit', details: { jobId: 31, versionId: 51 } };
  const approval = { ...base, eventId: randomUUID(), actor: { kind: 'system' }, action: 'service_sheet.approve', details: { ...submission.details, submissionEventId: submission.eventId } };
  const correction = { ...submission, eventId: randomUUID(), action: 'service_sheet.correct', details: { jobId: 31, versionId: 52, replacesVersionId: 51 } };
  const events = [submission, approval, correction];
  t.after(async () => {
    try { await writer.onModuleDestroy(); await collection.deleteMany({ _id: { $in: events.map(e => e.eventId) } }); }
    finally { await inspect.close(); }
  });
  for (const event of events) {
    await Promise.all(Array.from({ length: 4 }, () => writer.append(event)));
    assert.deepEqual(await writer.findById(event.eventId), event);
    await assert.rejects(writer.append({ ...event, details: { ...event.details, description: 'private' } }), { code: 'AUDIT_INVALID_EVENT' });
  }
  assert.equal(await collection.countDocuments({ _id: { $in: events.map(e => e.eventId) } }), 3);
});
