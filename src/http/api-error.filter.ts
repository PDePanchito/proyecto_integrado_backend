import {
  ArgumentsHost, BadRequestException, Catch, ExceptionFilter, HttpException,
} from '@nestjs/common';
import type { Response } from 'express';
import { isHttpError } from 'http-errors';

type ValidationDetail = { field: string; code: 'UNEXPECTED_PARAMETER' };

export class RequestValidationError extends BadRequestException {
  constructor(readonly details: ValidationDetail[]) {
    super();
  }
}

const codes: Record<number, string> = {
  400: 'BAD_REQUEST',
  404: 'NOT_FOUND',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};

@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) {
      response.end();
      return;
    }

    if (error instanceof RequestValidationError) {
      response.status(400).json({ code: 'VALIDATION_FAILED', details: error.details });
      return;
    }

    let status = 500;
    if (error instanceof HttpException) status = error.getStatus();
    else if (isHttpError(error)) status = error.statusCode;

    const code = codes[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_FAILED');
    response.status(status).json({ code });
  }
}
