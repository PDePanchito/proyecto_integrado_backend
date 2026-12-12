import { z } from 'zod';
import { RequestValidationError, type ValidationDetail } from '../http/request-validation.error';
import { withoutControls } from '../parties/rut-input';

export function invalid(field: string, code: ValidationDetail['code']): never {
  throw new RequestValidationError([{ field, code }]);
}
function parse<T>(schema: z.ZodType<T>, input: unknown, root = 'body'): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new RequestValidationError(result.error.issues.map(issue => {
    const path = issue.path.map(String).join('.');
    let code: ValidationDetail['code'] = 'INVALID_FORMAT';
    if (issue.code === 'unrecognized_keys') code = 'UNEXPECTED_PARAMETER';
    else if (issue.code === 'invalid_type') {
      let value = input;
      for (const key of issue.path) value = value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
      code = value === undefined ? 'REQUIRED' : 'INVALID_TYPE';
      if (typeof value === 'number' && (issue.expected === 'int' || issue.expected === 'number')) code = 'OUT_OF_RANGE';
    } else if (issue.code === 'too_big' || issue.code === 'too_small') code = issue.message === 'REQUIRED' ? 'REQUIRED' : 'OUT_OF_RANGE';
    else if (['REQUIRED', 'OUT_OF_RANGE', 'DUPLICATE'].includes(issue.message)) code = issue.message as ValidationDetail['code'];
    if (issue.code === 'invalid_union' || issue.code === 'invalid_value') {
      let value = input;
      for (const key of issue.path) value = value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
      code = value === undefined ? 'REQUIRED' : typeof value === 'string' ? 'INVALID_FORMAT' : 'INVALID_TYPE';
    }
    return { field: path ? (root === 'query' ? `query.${path}` : path) : root, code };
  }));
}
const id = z.number().int().min(1, 'OUT_OF_RANGE').max(2147483647, 'OUT_OF_RANGE');
const text = (max: number) => z.string().refine(withoutControls, 'INVALID_FORMAT').trim().min(1, 'REQUIRED').max(max, 'OUT_OF_RANGE');
const decimal = (scale: number, zero = false) => z.string().regex(/^-?\d+(\.\d+)?$/, 'INVALID_FORMAT')
  .refine(value => (value.split('.')[1]?.length ?? 0) <= scale && value.split('.')[0].replace(/^-?0*/, '').length <= 18 - scale, 'OUT_OF_RANGE')
  .refine(value => !value.startsWith('-') && (zero || /[1-9]/.test(value)), 'OUT_OF_RANGE');
const quantity = decimal(3);
const line = z.strictObject({ itemId: id, quantity });
const purchaseLine = line.extend({ unitCost: decimal(2) });
const occurredAt = z.iso.datetime({ offset: true, error: 'INVALID_FORMAT' })
  .refine(value => Date.parse(value) <= Date.now(), 'OUT_OF_RANGE');
const common = { warehouseId: id, occurredAt };
const movement = z.discriminatedUnion('type', [
  z.strictObject({ ...common, type: z.literal('ingreso_compra'), supplierId: id, documentNumber: text(200),
    purchaseOrderReference: text(200).nullable().optional(), lines: z.array(purchaseLine).min(1).max(100) }),
  z.strictObject({ ...common, type: z.literal('egreso_obra'), jobId: id, lines: z.array(line).min(1).max(100) }),
  z.strictObject({ ...common, type: z.literal('devolucion_obra'), jobId: id, lines: z.array(line).min(1).max(100) }),
  z.strictObject({ ...common, type: z.literal('merma'), reason: text(1000), lines: z.array(line).min(1).max(100) }),
]).superRefine((value, ctx) => {
  const seen = new Set<number>();
  value.lines.forEach((entry, index) => {
    if (seen.has(entry.itemId)) ctx.addIssue({ code: 'custom', path: ['lines', index, 'itemId'], message: 'DUPLICATE' });
    seen.add(entry.itemId);
  });
});
const version = z.string().regex(/^(0|[1-9]\d*)$/, 'INVALID_FORMAT')
  .pipe(z.string().refine(value => BigInt(value) <= 9223372036854775807n, 'OUT_OF_RANGE'));
export const movementInput = (value: unknown) => parse(movement, value);
export const reversalInput = (value: unknown) => parse(z.strictObject({ reason: text(1000) }), value);
export const decisionInput = (value: unknown) => parse(z.strictObject({ action: z.enum(['authorize', 'reject']), reason: text(1000) }), value);
export const countInput = (value: unknown) => parse(z.strictObject({ warehouseId: id, itemId: id, countedQuantity: decimal(3, true), expectedVersion: version }), value);
export const warehouseInput = (value: unknown) => parse(z.strictObject({ name: text(200) }), value);
export const keyInput = (value: unknown) => parse(z.uuid({ error: 'INVALID_FORMAT' }), value, 'Idempotency-Key').toLowerCase();
export const emptyQuery = (value: unknown) => parse(z.strictObject({}), value, 'query');
const queryInt = (min: number, max = 2147483647) => z.string().regex(/^\d+$/, 'INVALID_FORMAT')
  .refine(value => Number(value) >= min && Number(value) <= max, 'OUT_OF_RANGE').transform(Number);
const pagination = { limit: queryInt(1, 100).optional().default(20), offset: queryInt(0).optional().default(0) };
export const types = ['ingreso_compra', 'egreso_obra', 'devolucion_obra', 'merma', 'ajuste_conteo', 'reversa'] as const;
export const movementsQuery = (value: unknown) => parse(z.strictObject({ ...pagination, warehouseId: queryInt(1).optional(),
  itemId: queryInt(1).optional(), jobId: queryInt(1).optional(), type: z.enum(types).optional() }), value, 'query');
export const reversalsQuery = (value: unknown) => parse(z.strictObject({ ...pagination, movementId: queryInt(1).optional(),
  status: z.enum(['pending', 'authorized', 'rejected']).optional() }), value, 'query');
export const countsQuery = (value: unknown) => parse(z.strictObject({ ...pagination, warehouseId: queryInt(1).optional(),
  itemId: queryInt(1).optional(), status: z.enum(['pending', 'closed', 'authorized', 'rejected']).optional() }), value, 'query');
export const balancesQuery = (value: unknown) => parse(z.strictObject({ ...pagination, warehouseId: queryInt(1),
  itemId: queryInt(1).optional(), itemCode: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,39}$/).optional(), jobId: queryInt(1).optional() }), value, 'query');
export const lookupsQuery = (value: unknown) => parse(z.strictObject({ ...pagination, kind: z.enum(['items', 'jobs', 'suppliers', 'warehouses']) }), value, 'query');
export type MovementInput = ReturnType<typeof movementInput>;
export type CountInput = ReturnType<typeof countInput>;
export type DecisionInput = ReturnType<typeof decisionInput>;
