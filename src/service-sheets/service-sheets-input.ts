import { z } from 'zod';
import { parseJobInput } from '../jobs/jobs-input';
import { serviceSheetCatalog } from './service-sheet-catalog';

const id = z.number().int().min(1, 'OUT_OF_RANGE').max(2147483647, 'OUT_OF_RANGE');
const decimal = z.string().regex(/^\d{1,15}(?:\.\d{1,3})?$/, 'INVALID_FORMAT').transform(value => {
  const [whole, fraction = ''] = value.split('.');
  return `${whole.replace(/^0+(?=\d)/, '')}.${fraction.padEnd(3, '0')}`;
});
function unique<T>(schema: z.ZodType<T>, key: (value: T) => unknown) {
  return z.array(schema).superRefine((values, ctx) => {
    const seen = new Set();
    values.forEach((value, i) => {
      if (seen.has(key(value))) ctx.addIssue({ code: 'custom', path: [i], message: 'DUPLICATE' });
      seen.add(key(value));
    });
  });
}
export const draftInput = (value: unknown) => parseJobInput(z.strictObject({
  serviceTypeId: z.string().nullable().optional().default(null),
  checklistVersion: id.nullable().optional().default(null),
  answers: unique(z.strictObject({ itemId: z.string(), checked: z.boolean() }), a => a.itemId).optional().default([]),
  description: z.string().refine(v => [...v].every(c => c === '\n' || c === '\r' || (c.charCodeAt(0) >= 32 && !(c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159))), 'INVALID_FORMAT')
    .trim().transform(v => v || null).nullable().optional().default(null),
  hours: decimal.nullable().optional().default(null),
  materials: unique(z.strictObject({ itemId: id, unit: z.enum(['UN', 'M']),
    quantity: decimal.refine(v => /[1-9]/.test(v), 'OUT_OF_RANGE') }), m => m.itemId).optional().default([]),
  photoFileIds: unique(id, v => v).optional().default([]), signatureFileId: id.nullable().optional().default(null),
}).superRefine((v, ctx) => {
  const type = serviceSheetCatalog.serviceTypes.find(t => t.enabledInProduction && t.id === v.serviceTypeId);
  const issue = (field: string) => ctx.addIssue({ code: 'custom', path: [field], message: 'OUT_OF_RANGE' });
  if (v.serviceTypeId !== null && !type) issue('serviceTypeId');
  if (v.checklistVersion !== (type?.checklistVersion ?? null)) issue('checklistVersion');
  v.answers.forEach((a, i) => {
    if (!type?.checklist.some(item => item.id === a.itemId)) ctx.addIssue({ code: 'custom', path: ['answers', i, 'itemId'], message: 'OUT_OF_RANGE' });
  });
}), value);
const integer = (min: number, max = 2147483647) => z.string().regex(/^\d+$/, 'INVALID_FORMAT')
  .refine(v => Number(v) >= min && Number(v) <= max, 'OUT_OF_RANGE').transform(Number);
export const sheetsPage = (value: unknown) => parseJobInput(z.strictObject({
  limit: integer(1, 100).optional().default(20), offset: integer(0).optional().default(0),
}), value, 'query');
