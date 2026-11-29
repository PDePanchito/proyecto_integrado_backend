import { z } from 'zod';
import { clientsQueryInput } from '../clients/client-input';
import { RequestValidationError, type ValidationDetail } from '../http/request-validation.error';
import { withoutControls } from '../parties/rut-input';

// Validate textual decimals without passing money through floating point.
export const costingDecimal = (scale: number, zero = false) => z.string().regex(/^\d+(\.\d+)?$/, 'INVALID_FORMAT')
  .refine(value => (value.split('.')[1]?.length ?? 0) <= scale
    && value.split('.')[0].replace(/^0+/, '').length <= 18 - scale, 'OUT_OF_RANGE')
  .refine(value => zero || /[1-9]/.test(value), 'OUT_OF_RANGE');
export const costingDate = z.iso.datetime({ offset: true, error: 'INVALID_FORMAT' });
const createRate = z.strictObject({
  hourlyRate: costingDecimal(2), effectiveFrom: costingDate.optional(),
  reason: z.string().refine(withoutControls, 'INVALID_FORMAT').trim().min(1, 'REQUIRED').max(1000, 'OUT_OF_RANGE'),
});
export function createLaborRateInput(input: unknown) {
  const parsed = createRate.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new RequestValidationError(parsed.error.issues.map(issue => {
    let code: ValidationDetail['code'] = 'INVALID_FORMAT';
    if (issue.code === 'unrecognized_keys') code = 'UNEXPECTED_PARAMETER';
    else if (issue.code === 'invalid_type') {
      const value = input && typeof input === 'object' ? Reflect.get(input, issue.path[0] ?? '') : input;
      code = value === undefined ? 'REQUIRED' : 'INVALID_TYPE';
    } else if (issue.message === 'REQUIRED' || issue.message === 'OUT_OF_RANGE') code = issue.message;
    return { field: issue.path.map(String).join('.') || 'body', code };
  }));
}
export const laborRatesQueryInput = clientsQueryInput;

const key = z.string().min(1).max(128).refine(withoutControls).refine(value => value.trim() === value);
const unavailable = z.strictObject({ status: z.literal('unavailable'), reason: z.literal('NOT_INTEGRATED') });
const source = <T extends z.ZodType>(data: T) => z.discriminatedUnion('status', [
  unavailable, z.strictObject({ status: z.literal('available'), data }),
]);
const laborSource = source(z.array(z.strictObject({
  sheetKey: key, versionKey: key, approvedAt: costingDate, hours: costingDecimal(3, true),
})).refine(rows => new Set(rows.map(row => row.sheetKey)).size === rows.length));
const budgetSource = source(z.strictObject({ budgetKey: key, versionKey: key, amount: costingDecimal(2, true) }));
const collectedSource = source(z.strictObject({ amount: costingDecimal(2, true) }));

// Contradictory provider data is an internal integration error, never silently deduplicated.
export const approvedLaborSourceInput = (value: unknown) => laborSource.parse(value);
export const approvedBudgetSourceInput = (value: unknown) => budgetSource.parse(value);
export const collectedAmountSourceInput = (value: unknown) => collectedSource.parse(value);
