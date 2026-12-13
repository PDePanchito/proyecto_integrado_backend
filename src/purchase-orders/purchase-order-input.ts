import { z } from 'zod';
import { parse, queryInteger, text } from '../clients/client-input';
import { RequestValidationError, type ValidationDetail } from '../http/request-validation.error';
import { civilDate } from '../jobs/jobs-input';
import { withoutControls } from '../parties/rut-input';

const codePattern = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const id = z.number().int().min(1, 'OUT_OF_RANGE').max(2147483647, 'OUT_OF_RANGE');
// Same rule and detail codes as supplierCode.
const orderNumber = z.string().refine(withoutControls, 'INVALID_FORMAT').trim().min(1, 'REQUIRED').max(40, 'OUT_OF_RANGE')
  .transform(value => value.toUpperCase()).pipe(z.string().regex(codePattern, 'INVALID_FORMAT'));
// The exact lookup reports blank and overlong numbers as INVALID_FORMAT: they can never match an order.
const orderNumberQuery = z.string().refine(withoutControls, { error: 'INVALID_FORMAT', abort: true }).trim()
  .transform(value => value.toUpperCase()).pipe(z.string().regex(codePattern, 'INVALID_FORMAT'));
// D4 decimal rule; the value is padded to its scale so the UN check can read the fraction digits.
const decimal = (scale: number, zero: boolean) => z.string()
  .regex(/^-?\d+(\.\d+)?$/, { error: 'INVALID_FORMAT', abort: true })
  .refine(value => {
    const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
    return !value.startsWith('-') && (zero || /[1-9]/.test(value)) && fraction.length <= scale
      && whole.replace(/^0+/, '').length <= 18 - scale;
  }, 'OUT_OF_RANGE')
  .transform(value => {
    const [whole, fraction = ''] = value.split('.');
    return `${whole.replace(/^0+(?=\d)/, '')}.${fraction.padEnd(scale, '0')}`;
  });
const line = z.strictObject({ itemId: id, quantity: decimal(3, false), unitPrice: decimal(2, true) });
const create = z.strictObject({
  orderNumber, supplierId: id, orderDate: civilDate,
  notes: text(500).nullable().optional().transform(value => value ?? null),
  lines: z.array(line).min(1, 'REQUIRED').max(100, 'OUT_OF_RANGE'),
});
const page = { limit: queryInteger(1, 100).optional().default(20), offset: queryInteger(0, 2147483647).optional().default(0) };
const list = z.strictObject({
  q: text(100).optional(), supplierId: queryInteger(1, 2147483647).optional(), orderNumber: orderNumberQuery.optional(), ...page,
});
const itemOptions = z.strictObject({ q: text(100).optional(), ...page });

// Repeated items are found on the raw lines so they are reported together with every other field error.
function duplicateItems(input: unknown): ValidationDetail[] {
  const lines: unknown = input && typeof input === 'object' ? Reflect.get(input, 'lines') : undefined;
  if (!Array.isArray(lines)) return [];
  const seen = new Set<number>();
  return lines.flatMap((entry: unknown, index) => {
    const itemId: unknown = entry && typeof entry === 'object' ? Reflect.get(entry, 'itemId') : undefined;
    if (typeof itemId !== 'number' || !Number.isInteger(itemId)) return [];
    if (seen.has(itemId)) return [{ field: `lines.${index}.itemId`, code: 'DUPLICATE' as const }];
    seen.add(itemId);
    return [];
  });
}

export function createPurchaseOrderInput(input: unknown) {
  let value: z.output<typeof create> | undefined;
  let details: ValidationDetail[] = [];
  try {
    value = parse(create, input);
  } catch (error) {
    if (!(error instanceof RequestValidationError)) throw error;
    details = error.details;
  }
  details = [...details, ...duplicateItems(input)];
  if (details.length || !value) throw new RequestValidationError(details);
  return value;
}

export function purchaseOrdersQueryInput(input: unknown) {
  const value = parse(list, input, 'query');
  if (value.orderNumber === undefined) return value;
  const conflicts: ValidationDetail[] = [];
  if (value.q !== undefined) conflicts.push({ field: 'query.q', code: 'UNEXPECTED_PARAMETER' });
  if (value.supplierId !== undefined) conflicts.push({ field: 'query.supplierId', code: 'UNEXPECTED_PARAMETER' });
  if (value.offset !== 0) conflicts.push({ field: 'query.offset', code: 'OUT_OF_RANGE' });
  if (conflicts.length) throw new RequestValidationError(conflicts);
  return value;
}

export const itemOptionsQueryInput = (input: unknown) => parse(itemOptions, input, 'query');

export type CreatePurchaseOrderInput = ReturnType<typeof createPurchaseOrderInput>;
export type PurchaseOrdersQuery = ReturnType<typeof purchaseOrdersQueryInput>;
