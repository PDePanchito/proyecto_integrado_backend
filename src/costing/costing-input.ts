import { z } from 'zod';
import { clientsQueryInput, parse } from '../clients/client-input';
import { RequestValidationError, type ValidationDetail } from '../http/request-validation.error';
import { withoutControls } from '../parties/rut-input';

// Validate textual decimals without passing money through floating point.
export const costingDecimal = (scale: number, zero = false, maxWholeDigits = 18 - scale) => z.string().regex(/^\d+(\.\d+)?$/, 'INVALID_FORMAT')
  .refine(value => (value.split('.')[1]?.length ?? 0) <= scale
    && value.split('.')[0].replace(/^0+/, '').length <= maxWholeDigits, 'OUT_OF_RANGE')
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
export const laborRatesQueryInput = (input: unknown) => {
  if (input && typeof input === 'object' && Object.hasOwn(input, 'q')) throw new RequestValidationError([{ field: 'query', code: 'UNEXPECTED_PARAMETER' }]);
  return clientsQueryInput(input);
};

const exportJobCostsQuery = z.strictObject({
  format: z.string().refine(value => value === 'xlsx' || value === 'pdf', 'INVALID_FORMAT'),
});
export type JobCostsExportFormat = 'xlsx' | 'pdf';
export const exportJobCostsQueryInput = (input: unknown): JobCostsExportFormat =>
  parse(exportJobCostsQuery, input, 'query').format as JobCostsExportFormat;

const key = z.string().min(1).max(128).refine(withoutControls).refine(value => value.trim() === value);
const unavailable = z.strictObject({ status: z.literal('unavailable'), reason: z.literal('NOT_INTEGRATED') });
const source = <T extends z.ZodType>(data: T) => z.discriminatedUnion('status', [
  unavailable, z.strictObject({ status: z.literal('available'), data }),
]);
const laborSource = source(z.array(z.strictObject({
  sheetKey: key, versionKey: key, approvedAt: costingDate, hours: costingDecimal(3, true),
})).refine(rows => new Set(rows.map(row => row.sheetKey)).size === rows.length));
const budgetSource = source(z.strictObject({ budgetKey: key, versionKey: key, amount: costingDecimal(2, true) }));
// Collections sum multiple numeric(18,2) payments with integer IDs.
const collectedSource = source(z.strictObject({ amount: costingDecimal(2, true, 26) }));

// Contradictory provider data is an internal integration error, never silently deduplicated.
export const approvedLaborSourceInput = (value: unknown) => laborSource.parse(value);
export const approvedBudgetSourceInput = (value: unknown) => budgetSource.parse(value);
export const collectedAmountSourceInput = (value: unknown) => collectedSource.parse(value);

const sheetFacts = z.strictObject({
  approvedSignedCount: z.int().nonnegative(), pendingCount: z.int().nonnegative(), observedCount: z.int().nonnegative(),
});
export const sheetClosureFactsSourceInput = (value: unknown) => source(sheetFacts).parse(value);

export function closeJobInput(value: unknown) {
  const parsed = z.strictObject({}).safeParse(value);
  if (!parsed.success) throw new RequestValidationError([{ field: 'body', code:
    parsed.error.issues.some(issue => issue.code === 'unrecognized_keys') ? 'UNEXPECTED_PARAMETER' : 'INVALID_TYPE' }]);
  return parsed.data;
}

// Aggregates can exceed a single numeric(18,s) value; retain exact signed decimal strings.
const total = z.string().regex(/^-?\d+\.\d{5}$/);
const quantity = z.string().regex(/^-?\d+\.\d{3}$/);
const quantityAmount = z.strictObject({ quantity, amount: total });
const delta = z.strictObject({ quantityDelta: quantity, amountDelta: total });
export const closureSnapshotSchema = z.strictObject({
  schemaVersion: z.literal(1),
  materials: z.strictObject({ amount: total, movementCount: z.int().nonnegative(), items: z.array(z.strictObject({
    itemId: z.int().positive(), unit: z.string(), delivered: quantityAmount, returned: quantityAmount,
    reversedDeliveries: delta, reversedReturns: delta, netQuantity: quantity, netAmount: total,
  })) }),
  labor: z.strictObject({ hours: quantity, amount: total, contributions: z.array(z.strictObject({
    sheetKey: key, versionKey: key, approvedAt: costingDate, hours: quantity,
    rateId: z.int().positive(), hourlyRate: z.string().regex(/^\d+\.\d{2}$/), amount: total,
  })) }),
  budget: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('available'), budgetKey: key, versionKey: key,
      amount: z.string().regex(/^\d+\.\d{2}$/) }),
    unavailable.extend({ amount: z.null() }),
  ]),
  realCost: total,
  sheetFacts,
});
export type ClosureSnapshot = z.infer<typeof closureSnapshotSchema>;
