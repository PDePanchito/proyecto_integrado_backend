import { z } from 'zod';
import { RequestValidationError, type ValidationDetail } from '../http/request-validation.error';
import { budgetAuditActions, type AuditEvent } from './audit-event';

export const auditModules = ['inventory', 'items', 'clients', 'suppliers', 'jobs', 'costing', 'files', 'service_sheets', 'auth', 'budgets', 'receivables', 'purchase_orders', 'payables'] as const satisfies readonly AuditEvent['module'][];
export const auditEntities = [
  'warehouse', 'movement', 'reversal_request', 'count', 'item', 'client', 'supplier', 'job', 'labor_rate', 'file', 'service_sheet', 'account', 'budget', 'receivable', 'purchase_order', 'payable',
] as const satisfies readonly AuditEvent['entity'][];
export const auditActions = [
  'warehouse.create', 'movement.create', 'reversal.request', 'reversal.authorize', 'reversal.reject',
  'count.create', 'count.authorize', 'count.reject',
  'client.create', 'client.update', 'client.contact.update', 'client.delete',
  'item.create', 'item.update',
  'supplier.create', 'supplier.update', 'supplier.contact.update',
  'job.create', 'job.update', 'job.assign', 'job.close', 'labor_rate.create',
  ...budgetAuditActions, 'receivable.create', 'receivable.payment', 'purchase_order.create', 'payable.create', 'payable.payment',
  'file.upload', 'file.attach', 'file.delete', 'service_sheet.create', 'service_sheet.update', 'service_sheet.correct', 'service_sheet.submit', 'service_sheet.approve',
  'auth.login_succeeded', 'auth.login_failed', 'auth.account_locked', 'auth.logout', 'auth.session_expired',
  'auth.account_deactivate', 'auth.account_reactivate', 'auth.account_change_denied',
  'auth.password_recovery_issued', 'auth.password_recovery_completed',
] as const satisfies readonly AuditEvent['action'][];
type MovementType = Extract<AuditEvent, { action: 'movement.create' }>['details']['type'];
export const auditMovementTypes = [
  'ingreso_compra', 'egreso_obra', 'devolucion_obra', 'merma', 'reversa', 'ajuste_conteo',
] as const satisfies readonly MovementType[];

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new RequestValidationError(result.error.issues.map(issue => {
    const field = issue.path.map(String).join('.');
    const value: unknown = field && input && typeof input === 'object' ? Reflect.get(input, issue.path[0]) : undefined;
    let code: ValidationDetail['code'] = 'INVALID_FORMAT';
    if (issue.code === 'unrecognized_keys') code = 'UNEXPECTED_PARAMETER';
    else if (issue.message === 'REQUIRED' || issue.message === 'OUT_OF_RANGE' || issue.message === 'UNEXPECTED_PARAMETER') code = issue.message;
    else if (value === undefined) code = 'REQUIRED';
    else if (typeof value !== 'string') code = 'INVALID_TYPE';
    return { field: field ? `query.${field}` : 'query', code };
  }));
}
// `abort` keeps a malformed value from also being reported as out of range.
const queryInt = (min: number, max = 2147483647) => z.string().regex(/^\d+$/, { error: 'INVALID_FORMAT', abort: true })
  .refine(value => Number(value) >= min && Number(value) <= max, 'OUT_OF_RANGE').transform(Number);
const pagination = { limit: queryInt(1, 100).optional().default(20), offset: queryInt(0).optional().default(0) };
const instant = z.iso.datetime({ offset: true, error: 'INVALID_FORMAT' }).transform(value => new Date(value));
const actor = z.string().regex(/^(system|[1-9]\d{0,9})$/, { error: 'INVALID_FORMAT', abort: true })
  .refine(value => value === 'system' || Number(value) <= 2147483647, 'OUT_OF_RANGE')
  .transform(value => (value === 'system' ? 'system' as const : Number(value)));
const eventsQuery = z.strictObject({
  ...pagination, from: instant.optional(), to: instant.optional(), actor: actor.optional(),
  module: z.enum(auditModules).optional(), action: z.enum(auditActions).optional(),
  entity: z.enum(auditEntities).optional(), recordId: queryInt(1).optional(),
  movementType: z.enum(auditMovementTypes).optional(),
}).superRefine((value, ctx) => {
  // `to` is exclusive: an empty or inverted range is a client mistake, not an empty history.
  if (value.from && value.to && value.from >= value.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'OUT_OF_RANGE' });
  // Record ids are only unique within one entity type.
  if (value.recordId !== undefined && !value.entity) ctx.addIssue({ code: 'custom', path: ['entity'], message: 'REQUIRED' });
  // A movement type only narrows movement events, so the action must say so.
  if (value.movementType && !value.action) ctx.addIssue({ code: 'custom', path: ['action'], message: 'REQUIRED' });
  if (value.movementType && value.action && value.action !== 'movement.create') {
    ctx.addIssue({ code: 'custom', path: ['movementType'], message: 'UNEXPECTED_PARAMETER' });
  }
});
export const auditEventsQuery = (value: unknown) => parse(eventsQuery, value);
export const auditActorsQuery = (value: unknown) => parse(z.strictObject(pagination), value);
export const emptyQuery = (value: unknown) => parse(z.strictObject({}), value);
export type AuditEventsQuery = ReturnType<typeof auditEventsQuery>;
