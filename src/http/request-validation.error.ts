import { BadRequestException } from '@nestjs/common';

export type ValidationDetail = {
  field: string;
  code: 'UNEXPECTED_PARAMETER' | 'REQUIRED' | 'INVALID_TYPE' | 'INVALID_FORMAT' | 'OUT_OF_RANGE' | 'DUPLICATE';
};

export class RequestValidationError extends BadRequestException {
  constructor(readonly details: ValidationDetail[]) {
    super();
  }
}
