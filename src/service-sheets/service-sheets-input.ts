import { z } from 'zod';
import { parseJobInput } from '../jobs/jobs-input';
import { RequestValidationError } from '../http/request-validation.error';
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
const draftSchema = z.strictObject({
  serviceTypeId: z.string().nullable().optional(),
  checklistVersion: id.nullable().optional(),
  answers: unique(z.strictObject({ itemId: z.string(), checked: z.boolean() }), a => a.itemId).optional(),
  description: z.string().refine(v => [...v].every(c => c === '\n' || c === '\r' || (c.charCodeAt(0) >= 32 && !(c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159))), 'INVALID_FORMAT')
    .trim().transform(v => v || null).nullable().optional(),
  hours: decimal.nullable().optional(),
  materials: unique(z.strictObject({ itemId: id, unit: z.enum(['UN', 'M']),
    quantity: decimal.refine(v => /[1-9]/.test(v), 'OUT_OF_RANGE') }), m => m.itemId).optional(),
  photoFileIds: unique(id, v => v).optional(), signatureFileId: id.nullable().optional(),
});
const emptyDraft = { serviceTypeId: null, checklistVersion: null, answers: [], description: null, hours: null,
  materials: [], photoFileIds: [], signatureFileId: null };
export const draftInput = (value: unknown) => parseJobInput(draftSchema.transform(v => ({ ...emptyDraft, ...v })).superRefine((v, ctx) => {
  const type = serviceSheetCatalog.serviceTypes.find(t => t.enabledInProduction && t.id === v.serviceTypeId);
  const issue = (field: string) => ctx.addIssue({ code: 'custom', path: [field], message: 'OUT_OF_RANGE' });
  if (v.serviceTypeId !== null && !type) issue('serviceTypeId');
  if (v.checklistVersion !== (type?.checklistVersion ?? null)) issue('checklistVersion');
  v.answers.forEach((a, i) => {
    if (!type?.checklist.some(item => item.id === a.itemId)) ctx.addIssue({ code: 'custom', path: ['answers', i, 'itemId'], message: 'OUT_OF_RANGE' });
  });
}), value);
export const patchSheetInput = (value: unknown) => parseJobInput(draftSchema.extend({ expectedVersion: id })
  .superRefine((v, ctx) => {
    const issue = (field: string) => ctx.addIssue({ code: 'custom', path: [field], message: 'REQUIRED' });
    if (Object.keys(v).length === 1) issue('body');
    if (v.serviceTypeId !== undefined && v.checklistVersion === undefined) issue('checklistVersion');
    if (v.checklistVersion !== undefined && v.serviceTypeId === undefined) issue('serviceTypeId');
  }), value);
export function mergeDraft(patch: ReturnType<typeof patchSheetInput>, current: ReturnType<typeof draftInput>) {
  const fields = { ...patch };
  delete (fields as Partial<typeof patch>).expectedVersion;
  if ((fields.serviceTypeId !== undefined && fields.serviceTypeId !== current.serviceTypeId
    || fields.checklistVersion !== undefined && fields.checklistVersion !== current.checklistVersion) && fields.answers === undefined) {
    throw new RequestValidationError([{ field: 'answers', code: 'REQUIRED' }]);
  }
  const stored = Object.fromEntries(Object.keys(draftSchema.shape).map(key => [key, Reflect.get(current, key)]));
  return draftInput({ ...stored, ...fields });
}
export const submitSheetInput = (value: unknown) => parseJobInput(z.strictObject({ expectedVersion: id }), value);
export function submissionInput(current: ReturnType<typeof draftInput>) {
  const input = draftInput(Object.fromEntries(Object.keys(draftSchema.shape).map(key => [key, Reflect.get(current, key)])));
  const details: RequestValidationError['details'] = [];
  for (const field of ['serviceTypeId', 'checklistVersion', 'description', 'hours', 'signatureFileId'] as const) {
    if (input[field] === null) details.push({ field, code: 'REQUIRED' });
  }
  const type = serviceSheetCatalog.serviceTypes.find(t => t.id === input.serviceTypeId);
  for (const item of type?.checklist ?? []) {
    const index = input.answers.findIndex(a => a.itemId === item.id);
    if (item.required && (index < 0 || !input.answers[index].checked)) {
      details.push({ field: index < 0 ? 'answers' : `answers.${index}.checked`, code: index < 0 ? 'REQUIRED' : 'OUT_OF_RANGE' });
    }
  }
  if (input.photoFileIds.length < 3) details.push({ field: 'photoFileIds', code: 'OUT_OF_RANGE' });
  if (details.length) throw new RequestValidationError(details);
  return input;
}
const integer = (min: number, max = 2147483647) => z.string().regex(/^\d+$/, 'INVALID_FORMAT')
  .refine(v => Number(v) >= min && Number(v) <= max, 'OUT_OF_RANGE').transform(Number);
export const sheetsPage = (value: unknown) => parseJobInput(z.strictObject({
  limit: integer(1, 100).optional().default(20), offset: integer(0).optional().default(0),
}), value, 'query');

export const optionsQuery = (value: unknown) => parseJobInput(z.strictObject({
  limit: integer(1, 100).optional().default(20), offset: integer(0).optional().default(0),
  q: z.string().trim().min(1, 'OUT_OF_RANGE').max(100, 'OUT_OF_RANGE').optional(),
}), value, 'query');
