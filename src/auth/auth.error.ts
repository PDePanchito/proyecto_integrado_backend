import { HttpException } from '@nestjs/common';

const failures = {
  LAST_ACTIVE_MANAGER: [409, 'At least one management account must remain active.'],
  FORBIDDEN: [403, 'You do not have permission to perform this action.'],
  NOT_FOUND: [404, 'The resource was not found.'],
  INVALID_CREDENTIALS: [401, 'Invalid username or password.'],
  SESSION_REQUIRED: [401, 'A valid session is required.'],
  REQUEST_ORIGIN_REJECTED: [403, 'The request origin could not be verified.'],
  RATE_LIMITED: [429, 'Too many login attempts. Try again later.'],
} as const;

export class AuthError extends HttpException {
  constructor(readonly code: keyof typeof failures) {
    const [status, message] = failures[code];
    super({ code, message }, status);
  }
}
