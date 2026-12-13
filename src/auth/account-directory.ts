import { z } from 'zod';
import { RequestValidationError } from '../http/request-validation.error';

const integer = (min: number, max: number) => z.string().regex(/^\d+$/)
  .transform(Number).pipe(z.number().int().min(min).max(max));
const pagination = z.strictObject({
  limit: integer(1, 100).optional().default(20),
  offset: integer(0, 2147483647).optional().default(0),
});

export function accountDirectoryPagination(query: unknown) {
  const result = pagination.safeParse(query);
  if (result.success) return result.data;
  throw new RequestValidationError(result.error.issues.map(issue => ({
    field: issue.path.length ? `query.${issue.path.join('.')}` : 'query',
    code: issue.code === 'unrecognized_keys' ? 'UNEXPECTED_PARAMETER' : 'INVALID_FORMAT',
  })));
}
