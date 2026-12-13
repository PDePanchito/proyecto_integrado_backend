import { z } from 'zod';
import { civilDate, parseJobInput } from '../jobs/jobs-input';
import { withoutControls } from '../parties/rut-input';

const id = z.int32().min(1, 'OUT_OF_RANGE');
const amount = z.string().regex(/^\d+(?:\.\d+)?$/, 'INVALID_FORMAT')
  .refine(value => {
    const [whole, fraction = ''] = value.split('.');
    return whole.length <= 16 && fraction.length <= 2 && /[1-9]/.test(value);
  }, 'OUT_OF_RANGE')
  .transform(value => {
    const [whole, fraction = ''] = value.split('.');
    return (whole.replace(/^0+(?=\d)/, '') + '.' + fraction.padEnd(2, '0'));
  });
const text = z.string().refine(withoutControls, 'INVALID_FORMAT').trim().min(1, 'REQUIRED').max(200, 'OUT_OF_RANGE');
export const receivableDocumentSchema = z.strictObject({
  clientId: id, jobId: id.optional().transform(value => value ?? null), documentNumber: text, amount, dueOn: civilDate,
});
const payment = z.strictObject({ paidOn: civilDate, amount, reference: text });

const queryInt = (min: number, max: number) => z.string().regex(/^\d+$/, { error: 'INVALID_FORMAT', abort: true })
  .refine(value => Number(value) >= min && Number(value) <= max, 'OUT_OF_RANGE').transform(Number);
const page = { limit: queryInt(1, 100).default(20), offset: queryInt(0, 2147483647).default(0) };
const documents = z.strictObject({ status: z.enum(['pending', 'overdue', 'paid']).optional(), ...page });
const payments = z.strictObject(page);

export const documentInput = (body: unknown) => parseJobInput(receivableDocumentSchema, body);
export const paymentInput = (body: unknown) => parseJobInput(payment, body);
export const documentsQuery = (query: unknown) => parseJobInput(documents, query, 'query');
export const paymentsQuery = (query: unknown) => parseJobInput(payments, query, 'query');
