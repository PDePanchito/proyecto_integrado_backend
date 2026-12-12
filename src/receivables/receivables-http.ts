import { UnsupportedMediaTypeException, type INestApplication } from '@nestjs/common';
import { json, type NextFunction, type Request, type Response } from 'express';
import { requestOrigin } from '../http/request-origin';
import { RequestValidationError } from '../http/request-validation.error';

export function configureReceivablesHttp(app: INestApplication) {
  const origin = requestOrigin(), parse = json({ strict: false, limit: '100kb' });
  app.use('/api/receivables', (req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    const mutation = req.method === 'POST';
    try {
      if (mutation) {
        origin(req);
        if (req.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new UnsupportedMediaTypeException();
      }
      const collection = req.path === '/' || /^\/[^/]+\/payments\/?$/i.test(req.path);
      if ((mutation || !collection) && Object.keys(req.query).length) {
        throw new RequestValidationError([{ field: 'query', code: 'UNEXPECTED_PARAMETER' }]);
      }
      if (req.method === 'GET' && (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])) {
        throw new RequestValidationError([{ field: 'body', code: 'UNEXPECTED_PARAMETER' }]);
      }
    } catch (error) { return next(error); }
    if (mutation) return parse(req, res, next);
    next();
  });
}
