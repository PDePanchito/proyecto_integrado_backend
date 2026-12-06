import { UnsupportedMediaTypeException, type INestApplication } from '@nestjs/common';
import { json, type NextFunction, type Request, type Response } from 'express';
import { requestOrigin } from '../http/request-origin';
import { RequestValidationError } from '../http/request-validation.error';
export function configureJobsHttp(app: INestApplication) {
  const origin = requestOrigin(), parse = json({ strict: false, limit: '100kb' });
  app.use((req: Request, res: Response, next: NextFunction) => {
    // D12 owns its own transport; never intercept costs/close.
    const path = req.path.replace(/\/$/, '');
    if (!(path === '/api/agenda' || path === '/api/jobs' || /^\/api\/jobs\/[^/]+(?:\/assignments)?$/.test(path))) return next();
    res.set('Cache-Control', 'no-store');
    const mutation = ['POST', 'PATCH', 'PUT'].includes(req.method);
    try {
      if (mutation) {
        origin(req);
        if (req.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new UnsupportedMediaTypeException();
      }
      const collection = ['/api/agenda', '/api/jobs', '/api/jobs/assignable-accounts'].includes(path);
      if ((mutation || !collection) && Object.keys(req.query).length) throw new RequestValidationError([{ field: 'query', code: 'UNEXPECTED_PARAMETER' }]);
      if (req.method === 'GET' && (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])) throw new RequestValidationError([{ field: 'body', code: 'UNEXPECTED_PARAMETER' }]);
    } catch (error) { return next(error); }
    if (mutation) return parse(req, res, next);
    next();
  });
}
