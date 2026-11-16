import { HttpException } from '@nestjs/common';

const failures = {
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
