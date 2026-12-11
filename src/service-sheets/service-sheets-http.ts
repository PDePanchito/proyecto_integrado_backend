import { UnsupportedMediaTypeException, type INestApplication } from '@nestjs/common';
import { json, type NextFunction, type Request, type Response } from 'express';
import { requestOrigin } from '../http/request-origin';
import { RequestValidationError } from '../http/request-validation.error';
export function configureServiceSheetsHttp(app: INestApplication) {
  const origin = requestOrigin(), parse = json({ strict: false, limit: '100kb' });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!/^\/api\/(?:jobs\/[^/]+\/service-sheets|service-sheets(?:\/|$))/.test(req.path)) return next();
    res.set('Cache-Control', 'no-store');
    try {
      if (req.method === 'POST') {
        origin(req);
        if (req.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new UnsupportedMediaTypeException();
      }
      if (req.method === 'GET' && (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])) {
        throw new RequestValidationError([{ field: 'body', code: 'UNEXPECTED_PARAMETER' }]);
      }
    } catch (error) { return next(error); }
    if (req.method === 'POST') return parse(req, res, next);
    next();
  });
}
