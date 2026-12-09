import { z } from 'zod';
import { parse, queryInteger, text, version } from '../clients/client-input';
import { RequestValidationError } from '../http/request-validation.error';
import { withoutControls } from '../parties/rut-input';
import { ItemsError } from './items.error';

const itemCode = z.string().refine(withoutControls, 'INVALID_FORMAT').trim().min(1, 'REQUIRED').max(40, 'OUT_OF_RANGE')
  .transform(value => value.toUpperCase()).pipe(z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,39}$/, 'INVALID_FORMAT'));
const optionalText = (max: number) => z.string().refine(withoutControls, 'INVALID_FORMAT').trim()
  .max(max, 'OUT_OF_RANGE').transform(value => value || null).nullable().optional();
// Bound precision before conversion; all arithmetic and normalization stay in decimal strings/BigInt.
const decimal = (scale: number) => z.string().regex(/^\d+(\.\d+)?$/, { error: 'INVALID_FORMAT', abort: true })
  .refine(value => (value.split('.')[1]?.length ?? 0) <= scale
    && value.split('.')[0].replace(/^0+/, '').length <= 18 - scale, { error: 'OUT_OF_RANGE', abort: true })
  .transform(value => {
    const [whole, fraction = ''] = value.split('.');
    return `${whole.replace(/^0+(?=\d)/, '')}.${fraction.padEnd(scale, '0')}`;
  });
const fields = {
  name: text(200), unit: z.string().refine(value => value === 'UN' || value === 'M', 'INVALID_FORMAT')
    .transform(value => value as 'UN' | 'M'), currentListPrice: decimal(2),
  minimumStock: decimal(3), criticalStock: decimal(3), location: optionalText(80), description: optionalText(500),
};
const exceeds = (critical: string, minimum: string) => BigInt(critical.replace('.', '')) > BigInt(minimum.replace('.', ''));
const create = z.strictObject({
  itemCode, ...fields, minimumStock: fields.minimumStock.optional().default('0.000'),
  criticalStock: fields.criticalStock.optional().default('0.000'),
}).superRefine((value, ctx) => {
  if (exceeds(value.criticalStock, value.minimumStock)) ctx.addIssue({ code: 'custom', path: ['criticalStock'], message: 'OUT_OF_RANGE' });
});
const patch = z.strictObject({
  name: fields.name.optional(), unit: fields.unit.optional(), currentListPrice: fields.currentListPrice.optional(),
  minimumStock: fields.minimumStock.optional(), criticalStock: fields.criticalStock.optional(),
  location: fields.location, description: fields.description, isActive: z.boolean().optional(), expectedVersion: version,
}).superRefine((value, ctx) => {
  if (Object.keys(value).every(key => key === 'expectedVersion')) ctx.addIssue({ code: 'custom', path: [], message: 'REQUIRED' });
  if (value.criticalStock !== undefined && value.minimumStock !== undefined && exceeds(value.criticalStock, value.minimumStock)) {
    ctx.addIssue({ code: 'custom', path: ['criticalStock'], message: 'OUT_OF_RANGE' });
  }
});
export const createItemInput = (input: unknown) => parse(create, input);
export function patchItemInput(input: unknown) {
  if (input && typeof input === 'object' && Object.hasOwn(input, 'itemCode')) throw new ItemsError('ITEM_CODE_IMMUTABLE');
  return parse(patch, input);
}
export function requireStockOrder(value: { criticalStock: string; minimumStock: string }) {
  if (exceeds(value.criticalStock, value.minimumStock)) {
    throw new RequestValidationError([{ field: 'criticalStock', code: 'OUT_OF_RANGE' }]);
  }
}
export const itemsQueryInput = (input: unknown) => parse(z.strictObject({
  q: text(100).optional(),
  isActive: z.string().refine(value => value === 'true' || value === 'false', 'INVALID_FORMAT')
    .transform(value => value === 'true').optional(),
  limit: queryInteger(1, 100).optional().default(20), offset: queryInteger(0, 2147483647).optional().default(0),
}), input, 'query');
