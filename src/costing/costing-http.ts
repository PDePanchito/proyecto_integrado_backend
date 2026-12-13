import { UnsupportedMediaTypeException, type INestApplication } from '@nestjs/common';
import { json, type NextFunction, type Request, type Response } from 'express';
import { requestOrigin } from '../http/request-origin';
import { RequestValidationError } from '../http/request-validation.error';

export function configureCostingHttp(app: INestApplication) {
  const checkOrigin = requestOrigin();
  const parseBody = json({ strict: false, limit: '100kb' });
  const middleware = (req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    try {
      if (req.method === 'POST') {
        checkOrigin(req);
        if (req.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          throw new UnsupportedMediaTypeException();
        }
        if (Object.keys(req.query).length) {
          throw new RequestValidationError([{ field: 'query', code: 'UNEXPECTED_PARAMETER' }]);
        }
      } else if (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding']) {
        throw new RequestValidationError([{ field: 'body', code: 'UNEXPECTED_PARAMETER' }]);
      }
    } catch (error) { return next(error); }
    if (req.method === 'POST') return parseBody(req, res, next);
    next();
  };
  app.use('/api/costing/labor-rates', middleware);
  // Keep this scoped to D12/D14, leaving future D3 job routes alone.
  app.use(/^\/api\/jobs\/[^/]+\/(costs(\/export)?|close)\/?$/i, middleware);
}
