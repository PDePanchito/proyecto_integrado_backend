import { RequestValidationError, type ValidationDetail } from '../http/request-validation.error';

export function loginInput(body: unknown) {
  if (body === undefined) body = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new RequestValidationError([{ field: 'body', code: 'INVALID_TYPE' }]);
  }
  const fields = body as Record<string, unknown>;
  const details: ValidationDetail[] = [];
  for (const field of ['username', 'password']) {
    const value = fields[field];
    if (value === undefined || value === '' || (field === 'username' && typeof value === 'string' && !value.trim())) {
      details.push({ field, code: 'REQUIRED' });
    } else if (typeof value !== 'string') {
      details.push({ field, code: 'INVALID_TYPE' });
    }
  }
  if (Object.keys(fields).some(key => key !== 'username' && key !== 'password')) {
    details.push({ field: 'body', code: 'UNEXPECTED_PARAMETER' });
  }
  if (details.length) throw new RequestValidationError(details);
  return { username: (fields.username as string).trim(), password: fields.password as string };
}
