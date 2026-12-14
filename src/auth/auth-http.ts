import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { json } from 'express';
import { rateLimit } from 'express-rate-limit';
import { RequestValidationError } from '../http/request-validation.error';
import { requestOrigin } from '../http/request-origin';
import { AuthError } from './auth.error';

export function configureAuthHttp(app: INestApplication) {
  const checkOrigin = requestOrigin();
  const limitLogin = rateLimit({
    windowMs: 60_000, limit: 30, legacyHeaders: false, standardHeaders: false,
    handler: (_req, _res, next) => next(new AuthError('RATE_LIMITED')),
  });
  const limitRecovery = rateLimit({
    windowMs: 60_000, limit: 30, legacyHeaders: false, standardHeaders: false,
    handler: (_req, _res, next) => next(new AuthError('RECOVERY_RATE_LIMITED')),
  });
  app.use('/api/auth', (req: Request, res: Response, next: NextFunction) => {
    res.locals.authRoute = true;
    res.set('Cache-Control', 'no-store');
    const path = req.path.toLowerCase().replace(/\/$/, '');
    if (req.method === 'POST') {
      try { checkOrigin(req); } catch (error) { return next(error); }
    }
    if (!(path === '/accounts' && ['GET', 'HEAD'].includes(req.method)) && Object.keys(req.query).length) {
      return next(new RequestValidationError([{ field: 'query', code: 'UNEXPECTED_PARAMETER' }]));
    }
    if (path === '/login' && req.method === 'POST') return limitLogin(req, res, next);
    if (path === '/password-recovery/complete' && req.method === 'POST') return limitRecovery(req, res, next);
    if (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding']) {
      return next(new RequestValidationError([{ field: 'body', code: 'UNEXPECTED_PARAMETER' }]));
    }
    next();
  });
  // Nest detects parsers by middleware name. Keep its default parser for other routes.
  const parseLogin = json({ strict: false });
  app.use('/api/auth/login', (req: Request, res: Response, next: NextFunction) => parseLogin(req, res, next));
  const parseRecovery = json({ limit: '4kb', strict: false });
  app.use('/api/auth/password-recovery/complete', (req: Request, res: Response, next: NextFunction) =>
    parseRecovery(req, res, next));
}
