import { z } from 'zod';
import { parseJobInput } from '../jobs/jobs-input';
import { receivableDocumentSchema } from '../receivables/receivable-input';

const document = receivableDocumentSchema.omit({ clientId: true, jobId: true }).extend({
  supplierId: z.int32().min(1, 'OUT_OF_RANGE'),
});

export const documentInput = (body: unknown) => parseJobInput(document, body);
export { documentsQuery, paymentInput, paymentsQuery } from '../receivables/receivable-input';
