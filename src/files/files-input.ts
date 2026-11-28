import { z } from 'zod';
import { AuthError } from '../auth/auth.error';
import { RequestValidationError, type ValidationDetail } from '../http/request-validation.error';

export function invalidFile(field: string, code: ValidationDetail['code'] = 'INVALID_FORMAT'): never {
  throw new RequestValidationError([{ field, code }]);
}
function parse<T>(schema: z.ZodType<T>, input: unknown, root = 'body', multipart = false): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new RequestValidationError(parsed.error.issues.map(issue => {
    let code: ValidationDetail['code'] = 'INVALID_FORMAT';
    let value = input;
    for (const key of issue.path) value = value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
    if (issue.code === 'unrecognized_keys') code = 'UNEXPECTED_PARAMETER';
    else if (value === undefined) code = 'REQUIRED';
    else if (multipart && Array.isArray(value)) code = 'DUPLICATE';
    else if (issue.code === 'invalid_type') code = value === undefined ? 'REQUIRED' : 'INVALID_TYPE';
    else if (issue.code === 'too_big' || issue.code === 'too_small' || issue.message === 'OUT_OF_RANGE') code = 'OUT_OF_RANGE';
    return { field: (root === 'query' && issue.path.length ? 'query.' : '') + (issue.path.join('.') || root), code };
  }));
}
const integer = z.number().int().min(1).max(2147483647);
const queryInteger = (min: number, max: number) => z.string().regex(/^[0-9]+$/)
  .refine(value => Number(value) >= min && Number(value) <= max, 'OUT_OF_RANGE').transform(Number);
export const uploadInput = (body: unknown) => parse(z.strictObject({
  uploadId: z.uuid().transform(value => value.toLowerCase()),
  slot: z.enum(['before', 'during', 'after', 'signature', 'document']),
  jobId: queryInteger(1, 2147483647).optional(),
}), body, 'body', true);
export const linkInput = (body: unknown) => parse(z.strictObject({ jobId: integer }), body);
export const deleteFileInput = (body: unknown) => parse(z.strictObject({}), body);
export const filesQueryInput = (query: unknown) => parse(z.strictObject({
  jobId: queryInteger(1, 2147483647),
  limit: queryInteger(1, 100).optional().default(20),
  offset: queryInteger(0, 2147483647).optional().default(0),
}), query, 'query');
export const emptyFilesQuery = (query: unknown) => parse(z.strictObject({}), query, 'query');
export function fileId(raw: string): number {
  if (!/^[1-9]\d{0,9}$/.test(raw) || Number(raw) > 2147483647) throw new AuthError('NOT_FOUND');
  return Number(raw);
}
