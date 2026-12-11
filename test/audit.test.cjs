const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { AuditService } = require('../dist/audit/audit.service');

const event = {
  eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'system' },
  module: 'inventory', action: 'warehouse.create', entity: 'warehouse',
  outcome: 'success', recordId: 42, details: {},
};

test('D5 audit requires a user submission and a linked System approval without free text', () => {
  const { auditEventSchema } = require('../dist/audit/audit-event');
  const base = { ...event, module: 'service_sheets', entity: 'service_sheet', details: { jobId: 1, versionId: 2 } };
  const submit = { ...base, action: 'service_sheet.submit', actor: { kind: 'user', userId: 3 } };
  const approve = { ...base, action: 'service_sheet.approve', details: { ...base.details, submissionEventId: randomUUID() } };
  const correct = { ...submit, action: 'service_sheet.correct', details: { ...base.details, replacesVersionId: 1 } };
  assert.equal(auditEventSchema.safeParse(correct).success, true);
  for (const change of [{ actor: { kind: 'system' } }, { details: base.details }, { details: { ...correct.details, hours: '3.000' } }]) {
    assert.equal(auditEventSchema.safeParse({ ...correct, ...change }).success, false);
  }
  assert.equal(auditEventSchema.safeParse(submit).success, true);
  assert.equal(auditEventSchema.safeParse(approve).success, true);
  for (const invalid of [{ ...submit, actor: { kind: 'system' } }, { ...approve, actor: submit.actor },
    { ...approve, details: base.details }, { ...approve, details: { ...approve.details, hours: '3.000' } }]) {
    assert.equal(auditEventSchema.safeParse(invalid).success, false);
  }
});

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

test('inventory successes allow only ids, bounded line counts and action-specific enums', async () => {
  const { auditEventSchema } = require('../dist/audit/audit-event');
  const base = { ...event, actor: { kind: 'user', userId: 12 } };
  const movement = { warehouseId: 7, jobId: null, reversesId: null, countId: null, lineCount: 1 };
  const values = [
    ...['ingreso_compra', 'egreso_obra', 'devolucion_obra', 'merma', 'reversa', 'ajuste_conteo'].map(type => ({
      ...base, action: 'movement.create', entity: 'movement', details: { ...movement, type },
    })),
    { ...base, action: 'reversal.request', entity: 'reversal_request', details: { movementId: 8, status: 'pending' } },
    { ...base, action: 'reversal.authorize', entity: 'reversal_request',
      details: { movementId: 8, status: 'authorized', reversalMovementId: 9 } },
    { ...base, action: 'reversal.reject', entity: 'reversal_request', details: { movementId: 8, status: 'rejected' } },
    ...['pending', 'closed'].map(status => ({ ...base, action: 'count.create', entity: 'count',
      details: { warehouseId: 7, itemId: 8, status } })),
    { ...base, action: 'count.authorize', entity: 'count',
      details: { warehouseId: 7, itemId: 8, status: 'authorized', adjustmentMovementId: 9 } },
    { ...base, action: 'count.reject', entity: 'count', details: { warehouseId: 7, itemId: 8, status: 'rejected' } },
  ];
  for (const value of values) {
    assert.equal(auditEventSchema.safeParse(value).success, true, value.action);
    for (const field of ['cost', 'unitCost', 'currentListPrice', 'lineAmount', 'documentNumber', 'purchaseOrderReference',
      'reason', 'decisionReason', 'quantity', 'expectedQuantity', 'countedQuantity', 'difference', 'token', 'password', 'lines']) {
      await assert.rejects(new AuditService().append({ ...value, details: { ...value.details, [field]: 'private' } }),
        { code: 'AUDIT_INVALID_EVENT' });
    }
    for (const change of [
      { actor: { kind: 'system' } }, { actor: { ...value.actor, token: 'private' } },
      { outcome: 'failure' }, { entity: 'warehouse' }, { recordId: 0 }, { body: 'private' },
      { details: {} }, { details: { ...value.details, warehouseId: { quantity: '1' } } },
    ]) assert.equal(auditEventSchema.safeParse({ ...value, ...change }).success, false);
    for (const [field, leaf] of Object.entries(value.details)) {
      if (typeof leaf === 'number') {
        for (const invalid of [-1, 0, 1.5, '1', { reason: 'private' }]) {
          assert.equal(auditEventSchema.safeParse({ ...value, details: { ...value.details, [field]: invalid } }).success, false);
        }
      }
    }
    if ('status' in value.details) {
      const allowed = value.action === 'count.create' ? ['pending', 'closed'] : [value.details.status];
      for (const status of ['pending', 'closed', 'authorized', 'rejected', 'other'].filter(status => !allowed.includes(status))) {
        assert.equal(auditEventSchema.safeParse({ ...value, details: { ...value.details, status } }).success, false);
      }
    }
  }
  for (const details of [{ ...values[0].details, type: 'other' }, { ...values[0].details, lineCount: 101 }]) {
    assert.equal(auditEventSchema.safeParse({ ...values[0], details }).success, false);
  }
  for (const value of values.filter(value => value.action.endsWith('.reject'))) {
    for (const field of ['reversalMovementId', 'adjustmentMovementId']) {
      assert.equal(auditEventSchema.safeParse({ ...value, details: { ...value.details, [field]: 9 } }).success, false);
    }
  }
});

test('file successes strictly allow safe metadata and system actors only for orphan expiration', async () => {
  const { auditEventSchema } = require('../dist/audit/audit-event');
  const base = { ...event, actor: { kind: 'user', userId: 12 }, module: 'files', entity: 'file' };
  const context = { jobId: 7, sheetId: null };
  const values = [
    { ...base, action: 'file.upload', details: { ...context, kind: 'photo', slot: 'before', contentType: 'image/jpeg', byteSize: 100 } },
    { ...base, action: 'file.attach', details: { ...context, slot: 'before' } },
    { ...base, action: 'file.delete', details: { ...context, reason: 'author' } },
    { ...base, actor: { kind: 'system' }, action: 'file.delete', details: { jobId: null, sheetId: null, reason: 'orphan_expired' } },
  ];
  for (const value of values) {
    assert.equal(auditEventSchema.safeParse(value).success, true);
    for (const field of ['url', 'storageKey', 'key', 'bucket', 'filename', 'originalName', 'bytes', 'body', 'document', 'credentials', 'password', 'token']) {
      for (const invalid of [{ ...value, [field]: 'synthetic-private' },
        { ...value, details: { ...value.details, [field]: 'synthetic-private' } },
        { ...value, actor: { ...value.actor, [field]: 'synthetic-private' } }]) {
        await assert.rejects(new AuditService().append(invalid), { code: 'AUDIT_INVALID_EVENT' });
      }
    }
    for (const change of [{ outcome: 'failure' }, { recordId: 0 }, { entity: 'job' }, { details: {} }]) {
      assert.equal(auditEventSchema.safeParse({ ...value, ...change }).success, false);
    }
  }
  for (const value of values.slice(0, 3)) {
    assert.equal(auditEventSchema.safeParse({ ...value, actor: { kind: 'system' } }).success, false);
  }
  for (const change of [{ actor: base.actor }, { details: { ...values[3].details, jobId: 7 } },
    { details: { ...values[3].details, sheetId: 8 } }, { details: { ...values[3].details, reason: 'other' } }]) {
    assert.equal(auditEventSchema.safeParse({ ...values[3], ...change }).success, false);
  }
  for (const byteSize of [0, 8388609, 1.5, '100']) {
    assert.equal(auditEventSchema.safeParse({ ...values[0], details: { ...values[0].details, byteSize } }).success, false);
  }
});

test('supplier events allow transition metadata and allowlisted diffs, and never bank data', async () => {
  const { auditEventSchema } = require('../dist/audit/audit-event');
  const supplier = { ...event, actor: { kind: 'user', userId: 12 }, module: 'suppliers', entity: 'supplier' };
  const transition = { partyId: 7, versionBefore: 1, versionAfter: 2 };
  const contact = { field: 'contact.email', before: 'old@demo.example', after: 'new@demo.example' };
  const update = { ...supplier, action: 'supplier.update', details: { ...transition, changes: [
    { field: 'legalName', before: 'Old', after: 'New' }, { field: 'paymentTerms', before: null, after: 'Contado' },
    { field: 'paymentDays', before: 30, after: 0 }, { field: 'isActive', before: true, after: false },
  ], bankAccountChanged: false } };
  const created = { ...supplier, action: 'supplier.create', details: { partyId: 7, version: 1 } };
  const contactUpdate = { ...supplier, action: 'supplier.contact.update', details: { ...transition, changes: [contact] } };
  for (const value of [created, update, contactUpdate,
    { ...update, details: { ...transition, changes: [], bankAccountChanged: true } },
    { ...update, details: { ...transition, changes: [contact], bankAccountChanged: true } },
  ]) assert.equal(auditEventSchema.safeParse(value).success, true, value.action);

  const bankFields = ['bankAccount', 'bankAccount.bank', 'bankAccount.accountType', 'bankAccount.accountNumber',
    'bankName', 'bankAccountType', 'bankAccountNumberCiphertext', 'accountNumber'];
  for (const value of [
    { ...update, details: { ...transition, changes: [], bankAccountChanged: false } },
    { ...update, details: { ...transition, changes: update.details.changes } },
    { ...update, details: { ...update.details, versionAfter: 3 } },
    { ...contactUpdate, details: { ...contactUpdate.details, bankAccountChanged: true } },
    { ...contactUpdate, details: { ...transition, changes: [] } },
    { ...contactUpdate, details: { ...transition, changes: [{ field: 'paymentDays', before: 30, after: 0 }] } },
    { ...created, details: { partyId: 7, version: 1, supplierCode: 'PRV-01' } },
    { ...created, details: { partyId: 7, version: 1, bankAccountChanged: true } },
    ...bankFields.map(field => ({ ...update, details: { ...update.details, [field]: 'DEMO-0000-0001' } })),
    ...[
      [{ field: 'paymentDays', before: '30', after: 0 }], [{ field: 'paymentDays', before: 30, after: 366 }],
      [{ field: 'paymentDays', before: 30, after: 1.5 }], [{ field: 'paymentDays', before: 30, after: 30 }],
      [{ field: 'isActive', before: 'true', after: false }], [{ field: 'isActive', before: true, after: true }],
      [{ field: 'legalName', before: 'Old', after: 7 }], [{ field: 'legalName', before: 'Same', after: 'Same' }],
      [contact, contact], [{ ...contact, after: 'x'.repeat(255) }], [{ ...contact, after: { email: 'private' } }],
      [{ field: 'supplierCode', before: 'PRV-01', after: 'PRV-02' }], [{ field: 'address.line', before: 'A', after: 'B' }],
      [{ field: 'representative.name', before: null, after: 'Demo' }],
      ...bankFields.map(field => [{ field, before: null, after: 'DEMO-0000-0001' }]),
    ].map(changes => ({ ...update, details: { ...update.details, changes } })),
    { ...update, actor: { kind: 'system' } }, { ...update, outcome: 'failure' }, { ...update, module: 'clients' },
    { ...update, entity: 'client' }, { ...update, recordId: 0 }, { ...update, body: { private: 'value' } },
  ]) await assert.rejects(new AuditService().append(value), { code: 'AUDIT_INVALID_EVENT' });
});
