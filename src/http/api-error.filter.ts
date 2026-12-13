import { ItemsError } from '../items/items.error';
import { ServiceSheetsError } from '../service-sheets/service-sheets.error';
import { PayablesError } from '../payables/payables.error';
import { ReceivablesError } from '../receivables/receivables.error';
import { BudgetsError } from '../budgets/budgets.error';
import { JobsError } from '../jobs/jobs.error';
import {
  ArgumentsHost, Catch, ExceptionFilter, HttpException,
} from '@nestjs/common';
import type { Response } from 'express';
import { isHttpError } from 'http-errors';
import { AuditHistoryError } from '../audit/audit-history.error';
import { AuthError } from '../auth/auth.error';
import { CostingError, jobCloseConditions } from '../costing/costing.error';
import { ClientsError } from '../clients/clients.error';
import { FilesError } from '../files/files.error';
import { InventoryError } from '../inventory/inventory.error';
import { SuppliersError } from '../suppliers/suppliers.error';
import { RequestValidationError } from './request-validation.error';

const codes: Record<number, string> = {
  400: 'BAD_REQUEST',
  404: 'NOT_FOUND',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};

const safeMessages: Record<string, string> = {
  BAD_REQUEST: 'The request is malformed.', NOT_FOUND: 'The resource was not found.',
  PAYLOAD_TOO_LARGE: 'The request is too large.', UNSUPPORTED_MEDIA_TYPE: 'Unsupported media type.',
  INTERNAL_ERROR: 'The server could not complete the request.',
};

@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) {
      response.end();
      return;
    }

    const auth = response.locals.authRoute === true;
    if (error instanceof CostingError && error.code === 'JOB_CLOSE_CONDITIONS') {
      response.status(409).json({ code: error.code,
        conditions: jobCloseConditions.filter(condition => error.conditions?.includes(condition)) });
      return;
    }
    if (error instanceof ServiceSheetsError || error instanceof JobsError || error instanceof BudgetsError || error instanceof ReceivablesError || error instanceof PayablesError
      || error instanceof CostingError || error instanceof AuthError || error instanceof ClientsError
      || error instanceof ItemsError || error instanceof SuppliersError || error instanceof InventoryError || error instanceof FilesError || error instanceof AuditHistoryError) {
      response.status(error.getStatus()).json(auth ? error.getResponse() : { code: error.code });
      return;
    }
    if (error instanceof RequestValidationError) {
      response.status(400).json({
        code: 'VALIDATION_FAILED',
        ...(auth && { message: 'Check the submitted fields.' }),
        details: error.details,
      });
      return;
    }

    let status = 500;
    if (error instanceof HttpException) status = error.getStatus();
    else if (isHttpError(error)) status = error.statusCode;

    const code = codes[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_FAILED');
    response.status(status).json(auth ? { code, message: safeMessages[code] ?? 'The request could not be completed.' } : { code });
  }
}
