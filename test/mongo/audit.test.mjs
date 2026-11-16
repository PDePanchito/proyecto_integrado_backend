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
  const ids = [created.eventId, failed.eventId, invalidId];
  t.after(async () => {
    try {
      await events.deleteMany({ _id: { $in: ids } });
    } finally {
      await inspect.close();
    }
  });

  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  try {
    const writer = app.get(AuditService);
    await Promise.all(Array.from({ length: 8 }, () => writer.append(created)));
    await writer.append(failed);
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
    assert.equal(await events.countDocuments({ _id: { $in: ids } }), 2);
  } finally {
    await reader.onModuleDestroy();
  }
});
