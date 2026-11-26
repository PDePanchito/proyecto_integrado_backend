import { UnsupportedMediaTypeException, type INestApplication } from '@nestjs/common';
import { json, type NextFunction, type Request, type Response } from 'express';
import { requestOrigin } from '../http/request-origin';
import { RequestValidationError } from '../http/request-validation.error';

export function configureInventoryHttp(app: INestApplication) {
  const checkOrigin = requestOrigin();
  const parseBody = json({ strict: false });
  app.use('/api/inventory', (req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    const mutation = ['POST', 'PATCH', 'DELETE', 'PUT'].includes(req.method);
    try {
      if (mutation) {
        checkOrigin(req);
        if (req.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new UnsupportedMediaTypeException();
      }
      if (req.method === 'GET' && (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])) {
        throw new RequestValidationError([{ field: 'body', code: 'UNEXPECTED_PARAMETER' }]);
      }
    } catch (error) { return next(error); }
    if (mutation) return parseBody(req, res, next);
    next();
  });
}
