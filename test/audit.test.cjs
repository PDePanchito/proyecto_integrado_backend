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

test('client events accept only safe transition metadata and changed, bounded, allowlisted leaves', async () => {
  const { auditEventSchema } = require('../dist/audit/audit-event');
  const client = { ...event, actor: { kind: 'user', userId: 12 }, module: 'clients', entity: 'client' };
  const transition = { partyId: 7, versionBefore: 1, versionAfter: 2 };
  const changed = { field: 'contact.email', before: 'old@demo.example', after: 'new@demo.example' };
  const update = { ...client, action: 'client.contact.update', details: { ...transition, changes: [changed] } };
  for (const value of [
    { ...client, action: 'client.create', details: { partyId: 7, version: 1 } }, update,
    { ...client, action: 'client.update', details: { ...transition, changes: [{ field: 'representative.name', before: null, after: 'Demo' }] } },
    { ...client, action: 'client.delete', details: { ...transition, deletedAt: new Date().toISOString() } },
  ]) assert.equal(auditEventSchema.safeParse(value).success, true);

  for (const change of [
    { actor: { kind: 'system' } }, { outcome: 'failure' }, { recordId: null },
    { body: { private: 'value' } }, { cookies: 'private' },
    { details: { ...update.details, token: 'private' } },
    { details: { ...update.details, versionAfter: 3 } },
    ...[
      [], [changed, changed], [{ ...changed, after: changed.before }],
      [{ ...changed, field: 'token' }], [{ ...changed, field: 'contact' }],
      [{ ...changed, after: { email: 'private' } }], [{ ...changed, after: 'x'.repeat(255) }],
      [{ field: 'legalName', before: 'Old', after: 'New' }],
    ].map(changes => ({ details: { ...update.details, changes } })),
  ]) {
    await assert.rejects(new AuditService().append({ ...update, ...change }), { code: 'AUDIT_INVALID_EVENT' });
  }

  const generalUpdate = { ...update, action: 'client.update' };
  for (const field of ['password', 'token', 'contact', 'contact.document', 'address', 'representative', 'partyId', 'deletedAt']) {
    await assert.rejects(new AuditService().append({ ...generalUpdate,
      details: { ...generalUpdate.details, changes: [{ ...changed, field }] },
    }), { code: 'AUDIT_INVALID_EVENT' });
  }
  // Creation/deletion carry transition metadata only, never identity/contact snapshots.
  for (const value of [
    { ...client, action: 'client.create', details: { partyId: 7, version: 1 } },
    { ...client, action: 'client.delete', details: { ...transition, deletedAt: new Date().toISOString() } },
  ]) {
    for (const extra of [
      { rut: '77777777-7' }, { legalName: 'Agrícola Los Aromos Demo SpA' },
      { contact: { name: 'Contacto Demo', email: 'contacto@aromos.example' } },
      { changes: [changed] },
    ]) {
      await assert.rejects(new AuditService().append({ ...value, details: { ...value.details, ...extra } }),
        { code: 'AUDIT_INVALID_EVENT' });
    }
  }
});
