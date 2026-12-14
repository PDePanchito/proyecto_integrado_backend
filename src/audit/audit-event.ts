import { z } from 'zod';

export const auditEventId = z.uuidv4().toLowerCase();
const recordId = z.int().positive();

const warehouseCreate = z.strictObject({
  eventId: auditEventId,
  occurredAt: z.date(),
  actor: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('system') }),
    z.strictObject({ kind: z.literal('user'), userId: recordId }),
  ]),
  module: z.literal('inventory'),
  action: z.literal('warehouse.create'),
  entity: z.literal('warehouse'),
});

const warehouseCreateEvent = z.discriminatedUnion('outcome', [
  warehouseCreate.extend({
    outcome: z.literal('success'),
    recordId,
    details: z.strictObject({}),
  }),
  warehouseCreate.extend({
    outcome: z.literal('failure'),
    recordId: recordId.nullable(),
    details: z.strictObject({ reason: z.enum(['validation_failed', 'permission_denied']) }),
  }),
]);

// Only mutable leaves can appear in a diff; no objects or full resource snapshots.
export const clientAuditFieldLimits = {
  rut: 32, legalName: 200, businessLine: 200,
  'address.line': 250, 'address.commune': 100, 'address.region': 100, 'address.postalCode': 20,
  'contact.name': 150, 'contact.email': 254, 'contact.phone': 16,
  'representative.name': 150, 'representative.rut': 32, paymentTerms: 500,
} as const;
export type ClientAuditField = keyof typeof clientAuditFieldLimits;

const change = z.strictObject({
  field: z.enum(Object.keys(clientAuditFieldLimits) as [ClientAuditField, ...ClientAuditField[]]),
  before: z.string().max(500).nullable(),
  after: z.string().max(500).nullable(),
}).refine(value => value.before !== value.after)
  .refine(value => [value.before, value.after].every(item => item === null || item.length <= clientAuditFieldLimits[value.field]));
const changes = z.array(change).min(1).max(Object.keys(clientAuditFieldLimits).length)
  .refine(value => new Set(value.map(item => item.field)).size === value.length);
const transition = z.strictObject({ partyId: recordId, versionBefore: recordId, versionAfter: recordId })
  .refine(value => value.versionAfter === value.versionBefore + 1);
const clientEvent = z.strictObject({
  eventId: auditEventId, occurredAt: z.date(),
  actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
  module: z.literal('clients'), entity: z.literal('client'), recordId, outcome: z.literal('success'),
});

const supplierEvent = z.strictObject({
  eventId: auditEventId, occurredAt: z.date(), actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
  module: z.literal('suppliers'), entity: z.literal('supplier'), recordId, outcome: z.literal('success'),
});
// Supplier diffs reuse the client limits for shared fields. Bank data never enters a diff.
export const supplierAuditTextFields = [
  'rut', 'legalName', 'businessLine', 'contact.name', 'contact.email', 'contact.phone', 'paymentTerms',
] as const satisfies readonly ClientAuditField[];
const paymentDays = z.int().min(0).max(365);
const supplierChange = z.union([
  z.strictObject({
    field: z.enum(supplierAuditTextFields), before: z.string().max(500).nullable(), after: z.string().max(500).nullable(),
  }).refine(value => value.before !== value.after)
    .refine(value => [value.before, value.after].every(item => item === null || item.length <= clientAuditFieldLimits[value.field])),
  z.strictObject({ field: z.literal('paymentDays'), before: paymentDays, after: paymentDays })
    .refine(value => value.before !== value.after),
  z.strictObject({ field: z.literal('isActive'), before: z.boolean(), after: z.boolean() })
    .refine(value => value.before !== value.after),
]);
export type SupplierAuditChange = z.infer<typeof supplierChange>;
const supplierChanges = z.array(supplierChange).max(supplierAuditTextFields.length + 2)
  .refine(value => new Set(value.map(item => item.field)).size === value.length);
// Item catalog events never store field values, including price values.
export const itemAuditFields = [
  'name', 'unit', 'currentListPrice', 'minimumStock', 'criticalStock', 'location', 'description', 'isActive',
] as const;
const itemEvent = z.strictObject({
  eventId: auditEventId, occurredAt: z.date(), actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
  module: z.literal('items'), entity: z.literal('item'), recordId, outcome: z.literal('success'),
});
const itemTransition = z.strictObject({
  versionBefore: recordId, versionAfter: recordId,
  changedFields: z.array(z.enum(itemAuditFields)).min(1).max(itemAuditFields.length)
    .refine(value => new Set(value).size === value.length),
}).refine(value => value.versionAfter === value.versionBefore + 1);
const inventoryEvent = z.strictObject({
  eventId: auditEventId, occurredAt: z.date(),
  actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
  module: z.literal('inventory'), recordId, outcome: z.literal('success'),
});
const reversalEvent = inventoryEvent.extend({ entity: z.literal('reversal_request') });
const countEvent = inventoryEvent.extend({ entity: z.literal('count') });
const countDetails = z.strictObject({ warehouseId: recordId, itemId: recordId });
const fileEvent = z.strictObject({
  eventId: auditEventId, occurredAt: z.date(),
  actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
  module: z.literal('files'), entity: z.literal('file'), recordId, outcome: z.literal('success'),
});
const fileContext = z.strictObject({ jobId: recordId.nullable(), sheetId: recordId.nullable() });
const fileSlot = z.enum(['before', 'during', 'after', 'signature', 'document']);

const jobEvent = z.strictObject({
  eventId: auditEventId, occurredAt: z.date(), actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
  module: z.literal('jobs'), entity: z.literal('job'), recordId, outcome: z.literal('success'),
});
const jobIds = z.array(recordId).max(100).refine(ids => ids.every((id, i) => i === 0 || id > ids[i - 1]));

export const budgetAuditActions = [
  'budget.create', 'budget.revise', 'budget.update', 'budget.send', 'budget.approve', 'budget.reject', 'budget.link',
] as const;
const budgetEvent = z.strictObject({
  eventId: auditEventId, occurredAt: z.date(), actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
  module: z.literal('budgets'), entity: z.literal('budget'), recordId, outcome: z.literal('success'),
  details: z.strictObject({ jobId: recordId, versionId: recordId }),
});

const receivableEvent = z.strictObject({
  eventId: auditEventId, occurredAt: z.date(), actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
  module: z.literal('receivables'), entity: z.literal('receivable'), recordId, outcome: z.literal('success'),
});
const receivableDetails = z.strictObject({ jobId: recordId.nullable() });

// Order numbers, notes, quantities and amounts never enter the event.
const purchaseOrderEvent = z.strictObject({
  eventId: auditEventId, occurredAt: z.date(), actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
  module: z.literal('purchase_orders'), entity: z.literal('purchase_order'), recordId, outcome: z.literal('success'),
});

const payableEvent = z.strictObject({
  eventId: auditEventId, occurredAt: z.date(), actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
  module: z.literal('payables'), entity: z.literal('payable'), recordId, outcome: z.literal('success'),
});
const payableDetails = z.strictObject({ supplierId: recordId });

const authUser = z.strictObject({ kind: z.literal('user'), userId: recordId });
const authSystem = z.strictObject({ kind: z.literal('system') });
const authEvent = z.strictObject({
  eventId: auditEventId, occurredAt: z.date(), module: z.literal('auth'), entity: z.literal('account'),
});
const authSuccess = authEvent.extend({
  actor: authUser, recordId, outcome: z.literal('success'), details: z.strictObject({}),
});

export const auditEventSchema = z.discriminatedUnion('action', [
  authSuccess.extend({ action: z.literal('auth.login_succeeded') }),
  ...budgetAuditActions.map(action => budgetEvent.extend({ action: z.literal(action) })),
  receivableEvent.extend({ action: z.literal('receivable.create'), details: receivableDetails }),
  receivableEvent.extend({ action: z.literal('receivable.payment'), details: receivableDetails.extend({ paymentId: recordId }) }),
  payableEvent.extend({ action: z.literal('payable.create'), details: payableDetails }),
  payableEvent.extend({ action: z.literal('payable.payment'), details: payableDetails.extend({ paymentId: recordId }) }),
  purchaseOrderEvent.extend({ action: z.literal('purchase_order.create'),
    details: z.strictObject({ supplierId: recordId, lineCount: z.int().min(1).max(100) }) }),
  authSuccess.extend({ action: z.literal('auth.logout') }),
  authSuccess.extend({ action: z.literal('auth.account_deactivate') }),
  authSuccess.extend({ action: z.literal('auth.account_reactivate') }),
  authSuccess.extend({ action: z.literal('auth.password_recovery_issued') }),
  authSuccess.extend({ action: z.literal('auth.password_recovery_completed'), actor: authSystem }),
  authSuccess.extend({ action: z.literal('auth.account_locked'), actor: authSystem }),
  authSuccess.extend({ action: z.literal('auth.session_expired'), actor: authSystem,
    details: z.strictObject({ reason: z.enum(['idle', 'absolute']) }) }),
  authEvent.extend({ action: z.literal('auth.login_failed'), actor: authSystem, recordId: recordId.nullable(),
    outcome: z.literal('failure'), details: z.strictObject({ reason: z.literal('invalid_credentials') }) }),
  authEvent.extend({ action: z.literal('auth.account_change_denied'), actor: authUser, recordId: z.null(),
    outcome: z.literal('failure'), details: z.strictObject({ operation: z.enum(['deactivate', 'reactivate']),
      reason: z.enum(['FORBIDDEN', 'NOT_FOUND', 'LAST_ACTIVE_MANAGER']) }) }),
  z.strictObject({ eventId: auditEventId, occurredAt: z.date(),
    actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
    module: z.literal('service_sheets'), action: z.literal('service_sheet.correct'), entity: z.literal('service_sheet'),
    recordId, outcome: z.literal('success'), details: z.strictObject({ jobId: recordId, versionId: recordId, replacesVersionId: recordId }),
  }),
  z.strictObject({ eventId: auditEventId, occurredAt: z.date(),
    actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
    module: z.literal('service_sheets'), action: z.literal('service_sheet.submit'), entity: z.literal('service_sheet'),
    recordId, outcome: z.literal('success'), details: z.strictObject({ jobId: recordId, versionId: recordId }),
  }),
  z.strictObject({ eventId: auditEventId, occurredAt: z.date(),
    actor: z.strictObject({ kind: z.literal('system') }),
    module: z.literal('service_sheets'), action: z.literal('service_sheet.approve'), entity: z.literal('service_sheet'),
    recordId, outcome: z.literal('success'), details: z.strictObject({ jobId: recordId, versionId: recordId, submissionEventId: auditEventId }),
  }),
  z.strictObject({ eventId: auditEventId, occurredAt: z.date(),
    actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
    module: z.literal('service_sheets'), action: z.literal('service_sheet.create'), entity: z.literal('service_sheet'),
    recordId, outcome: z.literal('success'), details: z.strictObject({ jobId: recordId, versionId: recordId }),
  }),
  z.strictObject({ eventId: auditEventId, occurredAt: z.date(),
    actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
    module: z.literal('service_sheets'), action: z.literal('service_sheet.update'), entity: z.literal('service_sheet'),
    recordId, outcome: z.literal('success'), details: z.strictObject({ jobId: recordId, versionId: recordId,
      versionBefore: recordId, versionAfter: recordId }).refine(v => v.versionAfter === v.versionBefore + 1),
  }),
  itemEvent.extend({ action: z.literal('item.create'), details: z.strictObject({ version: recordId }) }),
  itemEvent.extend({ action: z.literal('item.update'), details: itemTransition }),
  jobEvent.extend({ action: z.literal('job.create'), details: z.strictObject({ clientId: recordId, supervisorId: recordId, technicianIds: jobIds }) }),
  jobEvent.extend({ action: z.literal('job.update'), details: z.strictObject({ clientIdBefore: recordId, clientIdAfter: recordId }) }),
  jobEvent.extend({ action: z.literal('job.assign'), details: z.strictObject({ supervisorIdBefore: recordId,
    supervisorIdAfter: recordId, addedTechnicianIds: jobIds, removedTechnicianIds: jobIds }) }),
  z.strictObject({
    eventId: auditEventId, occurredAt: z.date(),
    actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
    module: z.literal('costing'), action: z.literal('job.close'), entity: z.literal('job'),
    recordId, outcome: z.literal('success'),
    details: z.strictObject({ status: z.literal('finalizada'), snapshotVersion: z.literal(1) }),
  }),
  z.strictObject({
    eventId: auditEventId, occurredAt: z.date(),
    actor: z.strictObject({ kind: z.literal('user'), userId: recordId }),
    module: z.literal('costing'), action: z.literal('labor_rate.create'), entity: z.literal('labor_rate'),
    recordId, outcome: z.literal('success'), details: z.strictObject({}),
  }),
  fileEvent.extend({
    action: z.literal('file.upload'), details: fileContext.extend({
      kind: z.enum(['photo', 'signature', 'document']), slot: fileSlot,
      contentType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
      byteSize: z.int().min(1).max(8388608),
    }),
  }),
  fileEvent.extend({
    action: z.literal('file.attach'), details: fileContext.extend({ jobId: recordId, slot: fileSlot }),
  }),
  fileEvent.extend({
    action: z.literal('file.delete'),
    actor: z.discriminatedUnion('kind', [fileEvent.shape.actor, z.strictObject({ kind: z.literal('system') })]),
    details: fileContext.extend({ reason: z.enum(['author', 'orphan_expired']) }),
  }).refine(event => event.details.reason === 'orphan_expired'
    ? event.actor.kind === 'system' && event.details.jobId === null && event.details.sheetId === null
    : event.actor.kind === 'user'),
  warehouseCreateEvent,
  inventoryEvent.extend({
    action: z.literal('movement.create'), entity: z.literal('movement'),
    details: z.strictObject({
      type: z.enum(['ingreso_compra', 'egreso_obra', 'devolucion_obra', 'merma', 'reversa', 'ajuste_conteo']),
      warehouseId: recordId, jobId: recordId.nullable(), reversesId: recordId.nullable(), countId: recordId.nullable(),
      lineCount: z.int().min(1).max(100),
    }),
  }),
  reversalEvent.extend({
    action: z.literal('reversal.request'), details: z.strictObject({ movementId: recordId, status: z.literal('pending') }),
  }),
  reversalEvent.extend({
    action: z.literal('reversal.authorize'),
    details: z.strictObject({ movementId: recordId, status: z.literal('authorized'), reversalMovementId: recordId }),
  }),
  reversalEvent.extend({
    action: z.literal('reversal.reject'), details: z.strictObject({ movementId: recordId, status: z.literal('rejected') }),
  }),
  countEvent.extend({
    action: z.literal('count.create'), details: countDetails.extend({ status: z.enum(['pending', 'closed']) }),
  }),
  countEvent.extend({
    action: z.literal('count.authorize'),
    details: countDetails.extend({ status: z.literal('authorized'), adjustmentMovementId: recordId }),
  }),
  countEvent.extend({
    action: z.literal('count.reject'), details: countDetails.extend({ status: z.literal('rejected') }),
  }),
  clientEvent.extend({
    action: z.literal('client.create'), details: z.strictObject({ partyId: recordId, version: recordId }),
  }),
  clientEvent.extend({ action: z.literal('client.update'), details: transition.safeExtend({ changes }) }),
  clientEvent.extend({
    action: z.literal('client.contact.update'),
    details: transition.safeExtend({ changes: changes.refine(value => value.every(item => item.field.startsWith('contact.'))) }),
  }),
  clientEvent.extend({
    action: z.literal('client.delete'), details: transition.safeExtend({ deletedAt: z.iso.datetime() }),
  }),
  supplierEvent.extend({
    action: z.literal('supplier.create'), details: z.strictObject({ partyId: recordId, version: recordId }),
  }),
  supplierEvent.extend({
    action: z.literal('supplier.update'),
    details: transition.safeExtend({ changes: supplierChanges, bankAccountChanged: z.boolean() })
      .refine(value => value.changes.length > 0 || value.bankAccountChanged),
  }),
  supplierEvent.extend({
    action: z.literal('supplier.contact.update'),
    details: transition.safeExtend({
      changes: supplierChanges.min(1).refine(value => value.every(item => item.field.startsWith('contact.'))),
    }),
  }),
]);

export type AuditEvent = z.infer<typeof auditEventSchema>;
