import type { Request } from 'express';
import { AuthError } from '../auth/auth.error';

export function requestOrigin() {
  const origin = process.env.FRONTEND_ORIGIN;
  if (origin && (!URL.canParse(origin) || !/^https?:\/\//.test(origin) || new URL(origin).origin !== origin)) {
    throw new Error('FRONTEND_ORIGIN must be an exact HTTP or HTTPS origin.');
  }
  return (req: Request) => {
    if (!origin || req.get('origin') !== origin || req.get('x-omega-request') !== '1') {
      throw new AuthError('REQUEST_ORIGIN_REJECTED');
    }
  };
}
