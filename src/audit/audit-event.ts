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

export const auditEventSchema = z.discriminatedUnion('outcome', [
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

export type AuditEvent = z.infer<typeof auditEventSchema>;
