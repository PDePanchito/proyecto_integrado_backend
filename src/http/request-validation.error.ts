import { BadRequestException } from '@nestjs/common';

type ValidationDetail = { field: string; code: 'UNEXPECTED_PARAMETER' };

export class RequestValidationError extends BadRequestException {
  constructor(readonly details: ValidationDetail[]) {
    super();
  }
}
