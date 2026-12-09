import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { requestOrigin } from '../http/request-origin';
import { RequestValidationError } from '../http/request-validation.error';

export function configureAuditHttp(app: INestApplication) {
  const checkOrigin = requestOrigin();
  app.use('/api/audit', (req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    try {
      // Audit events are read-only: write attempts are origin-checked here and refused with 405 by the controller.
      if (['POST', 'PATCH', 'DELETE', 'PUT'].includes(req.method)) checkOrigin(req);
      if (req.method === 'GET' && (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])) {
        throw new RequestValidationError([{ field: 'body', code: 'UNEXPECTED_PARAMETER' }]);
      }
    } catch (error) { return next(error); }
    next();
  });
}
