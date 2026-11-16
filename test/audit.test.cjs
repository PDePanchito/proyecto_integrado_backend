const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { AuditService } = require('../dist/audit/audit.service');

const event = {
  eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'system' },
  module: 'inventory', action: 'warehouse.create', entity: 'warehouse',
  outcome: 'success', recordId: 42, details: {},
};

test('rejects invalid events and identifiers before connecting and omits submitted data from errors', async () => {
  const audit = new AuditService();
  for (const change of [
    { eventId: 'invalid' }, { occurredAt: new Date(NaN) }, { recordId: null },
    { action: 'other' }, { entity: 'other' }, { module: 'other' }, { outcome: 'other' },
    { actor: { kind: 'user', userId: -1 } }, { actor: { kind: 'system', token: 'private' } },
    { password: 'private' }, { details: { token: 'private' } },
    { outcome: 'failure', details: { reason: 'private' } },
  ]) {
    await assert.rejects(audit.append({ ...event, ...change }), {
      code: 'AUDIT_INVALID_EVENT', message: 'AUDIT_INVALID_EVENT',
    });
  }
  await assert.rejects(audit.findById('private'), { code: 'AUDIT_INVALID_ID' });
});

test('requires an explicit database in the audit URI', async () => {
  for (const uri of [undefined, 'mongodb://localhost', 'mongodb://localhost/?retryWrites=true']) {
    const audit = new AuditService(uri);
    await assert.rejects(audit.append(event), { code: 'AUDIT_NOT_CONFIGURED' });
    await audit.onModuleDestroy();
  }
});
