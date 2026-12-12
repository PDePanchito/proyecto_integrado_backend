import { z } from 'zod';
import { RequestValidationError } from '../http/request-validation.error';
import { jobId, parseJobInput } from '../jobs/jobs-input';
import { withoutControls } from '../parties/rut-input';

const id = z.int32().min(1, 'OUT_OF_RANGE');
const text = (length: number) => z.string().refine(withoutControls, 'INVALID_FORMAT').trim()
  .min(1, 'REQUIRED').max(length, 'OUT_OF_RANGE');
const fields = {
  lines: z.array(z.strictObject({
    kind: z.enum(['material', 'labor']), description: text(500),
    quantity: z.string().regex(/^\d{1,15}(?:\.\d{1,3})?$/).refine(value => /[1-9]/.test(value), 'OUT_OF_RANGE'),
    unitPrice: z.string().regex(/^\d{1,16}(?:\.\d{1,2})?$/),
  })).min(1, 'REQUIRED').max(100, 'OUT_OF_RANGE'),
  discountRate: z.string().regex(/^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/).optional().default('0'),
};
const editor = z.strictObject(fields);
const decision = z.strictObject({ version: id, decision: z.enum(['approve', 'reject']), reason: text(1000).optional() })
  .superRefine((value, ctx) => {
    if (value.decision === 'reject' && value.reason === undefined) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'REQUIRED' });
    }
  });

export const createBudgetInput = (body: unknown) => parseJobInput(editor.extend({ jobId: id, clientId: id }), body);
export const reviseBudgetInput = (body: unknown) => parseJobInput(editor.extend({ baseVersionId: id }), body);
export const updateBudgetInput = (body: unknown) => parseJobInput(editor.extend({ version: id }), body);
export const budgetVersionInput = (body: unknown) => parseJobInput(z.strictObject({ version: id }), body);
export const budgetDecisionInput = (body: unknown) => parseJobInput(decision, body);
export const budgetQuery = (query: unknown) => parseJobInput(z.strictObject({
  jobId: z.string().refine(value => jobId(value) !== null).transform(Number),
}), query, 'query');

function scaled(value: string, places: number) {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(places, '0'));
}
function decimal(value: bigint, places: number) {
  const digits = value.toString().padStart(places + 1, '0');
  return digits.slice(0, -places) + '.' + digits.slice(-places);
}
const rounded = (value: bigint, divisor: bigint) => (value + divisor / 2n) / divisor;
const maxCents = 999_999_999_999_999_999n;

export function priceBudget(input: z.infer<typeof editor>) {
  let subtotal = 0n;
  const lines = input.lines.map(line => {
    const quantity = scaled(line.quantity, 3), unitPrice = scaled(line.unitPrice, 2);
    const amount = rounded(quantity * unitPrice, 1000n);
    subtotal += amount;
    return { ...line, quantity: decimal(quantity, 3), unitPrice: decimal(unitPrice, 2), lineSubtotal: decimal(amount, 2) };
  });
  const rate = scaled(input.discountRate, 4);
  const discount = rounded(subtotal * rate, 10000n);
  const net = subtotal - discount, vat = rounded(net * 19n, 100n), total = net + vat;
  if (subtotal > maxCents || total > maxCents) throw new RequestValidationError([{ field: 'lines', code: 'OUT_OF_RANGE' }]);
  return { lines, subtotal: decimal(subtotal, 2), discountRate: decimal(rate, 4), discountAmount: decimal(discount, 2),
    netSubtotal: decimal(net, 2), vatRate: '0.1900', vatAmount: decimal(vat, 2), total: decimal(total, 2) };
}
