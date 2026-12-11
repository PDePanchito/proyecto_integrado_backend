import { UnsupportedMediaTypeException, type INestApplication } from '@nestjs/common';
import { json, type NextFunction, type Request, type Response } from 'express';
import { requestOrigin } from '../http/request-origin';
import { RequestValidationError } from '../http/request-validation.error';
export function configureServiceSheetsHttp(app: INestApplication) {
  const origin = requestOrigin(), parse = json({ strict: false, limit: '100kb' });
  const middleware = (req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    try {
      if (['POST', 'PATCH'].includes(req.method)) {
        origin(req);
        if (req.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new UnsupportedMediaTypeException();
      }
      if (req.method === 'GET' && (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])) {
        throw new RequestValidationError([{ field: 'body', code: 'UNEXPECTED_PARAMETER' }]);
      }
    } catch (error) { return next(error); }
    if (['POST', 'PATCH'].includes(req.method)) return parse(req, res, next);
    next();
  };
  // Match the D2 router's case-insensitive paths and optional trailing slash, as in costing.
  app.use(/^\/api\/(?:service-sheet-options|jobs\/[^/]+\/service-sheets|service-sheets\/[^/]+(?:\/versions\/[^/]+(?:\/evidence)?|\/submit|\/corrections)?)\/?$/i, middleware);
}
