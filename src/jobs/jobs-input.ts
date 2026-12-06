import { z } from 'zod';
import { RequestValidationError, type ValidationDetail } from '../http/request-validation.error';
import { withoutControls } from '../parties/rut-input';

const text = (max: number) => z.string().refine(withoutControls, 'INVALID_FORMAT').trim().min(1, 'REQUIRED').max(max, 'OUT_OF_RANGE');
const id = z.number().int().min(1, 'OUT_OF_RANGE').max(2147483647, 'OUT_OF_RANGE');
// Avoid Date's year 0..99 coercion and time-zone conversions.
export const civilDate = z.string().refine(value => {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const days = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return m >= 1 && m <= 12 && d >= 1 && d <= days[m - 1];
}, 'INVALID_FORMAT');
const description = z.string().refine(withoutControls, 'INVALID_FORMAT').trim().max(500, 'OUT_OF_RANGE')
  .transform(value => value || null).nullable();
const mutable = { name: text(200), description, location: text(500), clientId: id, startDate: civilDate, endDate: civilDate };
const team = { supervisorId: id, technicianIds: z.array(id).max(100, 'OUT_OF_RANGE').superRefine((values, ctx) => {
  const seen = new Set<number>();
  values.forEach((value, i) => {
    if (seen.has(value)) ctx.addIssue({ code: 'custom', path: [i], message: 'DUPLICATE' });
    seen.add(value);
  });
}) };
export function parseJobInput<T>(schema: z.ZodType<T>, input: unknown, root = 'body'): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new RequestValidationError(parsed.error.issues.map(issue => {
    let value = input;
    for (const key of issue.path) value = value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
    let code: ValidationDetail['code'] = 'INVALID_FORMAT';
    if (issue.code === 'unrecognized_keys') code = 'UNEXPECTED_PARAMETER';
    else if (value === undefined) code = 'REQUIRED';
    else if (issue.code === 'invalid_value' && typeof value !== 'string') code = 'INVALID_TYPE';
    else if (issue.code === 'invalid_type') {
      code = value === undefined ? 'REQUIRED' : 'INVALID_TYPE';
      if (value === null && ['name', 'location'].includes(String(issue.path[0]))) code = 'REQUIRED';
      if (typeof value === 'number') code = 'OUT_OF_RANGE';
    } else if (['REQUIRED', 'OUT_OF_RANGE', 'DUPLICATE'].includes(issue.message)) code = issue.message as ValidationDetail['code'];
    else if (issue.code === 'too_big' || issue.code === 'too_small') code = 'OUT_OF_RANGE';
    const field = issue.path.map(String).join('.');
    return { field: field ? (root === 'query' ? `query.${field}` : field) : root, code };
  }));
}
export const createJobInput = (value: unknown) => parseJobInput(z.strictObject({ ...mutable,
  description: description.optional().default(null), jobCode: text(40).regex(/^[A-Z0-9][A-Z0-9_-]{0,39}$/, 'INVALID_FORMAT'),
  ...team, technicianIds: team.technicianIds.optional().default([]),
}), value);
export const patchJobInput = (value: unknown) => parseJobInput(z.strictObject({
  name: mutable.name.optional(), description: description.optional(), location: mutable.location.optional(),
  clientId: id.optional(), startDate: civilDate.optional(), endDate: civilDate.optional(), version: id,
}).refine(value => Object.keys(value).some(k => k !== 'version'), 'REQUIRED'), value);
export const assignmentsInput = (value: unknown) => parseJobInput(z.strictObject({ version: id, ...team }), value);
const queryInt = (min: number, max = 2147483647) => z.string().regex(/^\d+$/, 'INVALID_FORMAT')
  .refine(value => Number(value) >= min && Number(value) <= max, 'OUT_OF_RANGE').transform(Number);
const page = { limit: queryInt(1, 100).optional().default(20), offset: queryInt(0).optional().default(0) };
const interval = { from: civilDate.optional(), to: civilDate.optional() };
const status = z.enum(['en_proceso', 'finalizada']);
export const jobsQueryInput = (value: unknown) => parseJobInput(z.strictObject({ ...page, ...interval,
  status: status.optional(), clientId: queryInt(1).optional(), q: text(100).optional(),
  supervisorId: queryInt(1).optional(), technicianId: queryInt(1).optional(),
}), value, 'query');
export const agendaQueryInput = (value: unknown) => parseJobInput(z.strictObject({ ...page, ...interval,
  status, accountId: queryInt(1).optional(),
}), value, 'query');
export const assignableQueryInput = (value: unknown) => parseJobInput(z.strictObject({ ...page,
  role: z.enum(['supervisor', 'technician']), q: text(100).optional(),
}), value, 'query');
export const jobKeyInput = (value: unknown) => parseJobInput(z.uuid().toLowerCase(), value, 'Idempotency-Key');
export function jobId(raw: string) {
  if (!/^[1-9]\d{0,9}$/.test(raw) || Number(raw) > 2147483647) return null;
  return Number(raw);
}
export function requireInterval(start?: string, end?: string, field = 'endDate') {
  if (start && end && end < start) throw new RequestValidationError([{ field, code: 'OUT_OF_RANGE' }]);
}
