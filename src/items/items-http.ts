import { UnsupportedMediaTypeException, type INestApplication } from '@nestjs/common';
import { json, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { AuthError } from '../auth/auth.error';
import { requestOrigin } from '../http/request-origin';
import { RequestValidationError } from '../http/request-validation.error';

export function configureItemsHttp(app: INestApplication) {
  const checkOrigin = requestOrigin();
  const limitWrites = rateLimit({
    windowMs: 60_000, limit: 120, legacyHeaders: false, standardHeaders: false,
    handler: (_req, _res, next) => next(new AuthError('RATE_LIMITED')),
  });
  const parseBody = json({ strict: false });
  app.use('/api/items', (req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    const mutation = ['POST', 'PATCH', 'DELETE'].includes(req.method);
    try {
      if (mutation) {
        checkOrigin(req);
        if (req.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          throw new UnsupportedMediaTypeException();
        }
      }
      if ((mutation || req.path.replace(/\/$/, '') !== '') && Object.keys(req.query).length) {
        throw new RequestValidationError([{ field: 'query', code: 'UNEXPECTED_PARAMETER' }]);
      }
      if (!mutation && (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])) {
        throw new RequestValidationError([{ field: 'body', code: 'UNEXPECTED_PARAMETER' }]);
      }
    } catch (error) { return next(error); }
    if (mutation) return limitWrites(req, res, error => error ? next(error) : parseBody(req, res, next));
    next();
  });
}
