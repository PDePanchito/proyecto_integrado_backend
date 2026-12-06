import { z } from 'zod';
import { RequestValidationError, type ValidationDetail } from '../http/request-validation.error';
import { rutSchema, withoutControls } from '../parties/rut-input';

export const text = (max: number) => z.string().refine(withoutControls, 'INVALID_FORMAT')
  .trim().min(1, 'REQUIRED').max(max, 'OUT_OF_RANGE');
const email = text(254).pipe(z.email({ error: 'INVALID_FORMAT' }));
const phone = z.string().refine(withoutControls, 'INVALID_FORMAT')
  .transform(value => value.replace(/\s/g, '')).pipe(z.string().regex(/^\+[1-9][0-9]{7,14}$/, 'INVALID_FORMAT'));
const address = z.strictObject({
  line: text(250), commune: text(100), region: text(100), postalCode: text(20).nullable().optional(),
});
export const contact = z.strictObject({
  name: text(150), email: email.nullable().optional(), phone: phone.nullable().optional(),
});
const representative = z.strictObject({ name: text(150), rut: rutSchema.nullable().optional() });
const fields = {
  rut: rutSchema, legalName: text(200), businessLine: text(200), address, contact,
  representative: representative.nullable().optional(), paymentTerms: text(500).nullable().optional(),
};
export const version = z.number().int().min(1, 'OUT_OF_RANGE').max(2147483647, 'OUT_OF_RANGE');
const create = z.strictObject(fields).superRefine((value, ctx) => {
  if (!value.contact.email && !value.contact.phone) {
    ctx.addIssue({ code: 'custom', path: ['contact'], message: 'REQUIRED' });
  }
});
const patch = z.strictObject({
  rut: fields.rut.optional(), legalName: fields.legalName.optional(), businessLine: fields.businessLine.optional(),
  address: address.partial().optional(), contact: contact.partial().optional(),
  representative: fields.representative, paymentTerms: fields.paymentTerms, version,
}).superRefine((value, ctx) => {
  if (Object.keys(value).every(key => key === 'version')) {
    ctx.addIssue({ code: 'custom', path: [], message: 'REQUIRED' });
  }
});

export function parse<T>(schema: z.ZodType<T>, input: unknown, root = 'body'): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const details: ValidationDetail[] = result.error.issues.map(issue => {
    const field = issue.path.map(String).join('.') || root;
    let code: ValidationDetail['code'] = 'INVALID_FORMAT';
    if (issue.code === 'unrecognized_keys') code = 'UNEXPECTED_PARAMETER';
    else if (issue.code === 'invalid_type') {
      let value = input;
      for (const key of issue.path) value = value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
      code = value === undefined ? 'REQUIRED' : 'INVALID_TYPE';
      if ((issue.expected === 'int' || issue.expected === 'number') && typeof value === 'number') code = 'OUT_OF_RANGE';
    } else if (issue.code === 'too_big' || issue.code === 'too_small') {
      code = issue.message === 'REQUIRED' ? 'REQUIRED' : 'OUT_OF_RANGE';
    } else if (issue.message === 'REQUIRED' || issue.message === 'OUT_OF_RANGE') code = issue.message;
    return { field: root === 'query' && issue.path.length ? `query.${field}` : field, code };
  });
  throw new RequestValidationError(details);
}

export const createClientInput = (input: unknown) => parse(create, input);
export const patchClientInput = (input: unknown) => parse(patch, input);
export const deleteClientInput = (input: unknown) => parse(z.strictObject({ version }), input);

export const queryInteger = (min: number, max: number) => z.string().regex(/^[0-9]+$/, 'INVALID_FORMAT')
  .pipe(z.string().refine(value => Number(value) >= min && Number(value) <= max, 'OUT_OF_RANGE'))
  .transform(Number);
export function clientsQueryInput(input: unknown) {
  return parse(z.strictObject({
    q: text(100).optional(),
    limit: queryInteger(1, 100).optional().default(20),
    offset: queryInteger(0, 2147483647).optional().default(0),
  }), input, 'query');
}

export function requireContact(contact: { email?: string | null; phone?: string | null }) {
  if (!contact.email && !contact.phone) {
    throw new RequestValidationError([{ field: 'contact', code: 'REQUIRED' }]);
  }
}

export function duplicateRut(): never {
  throw new RequestValidationError([{ field: 'rut', code: 'DUPLICATE' }]);
}
