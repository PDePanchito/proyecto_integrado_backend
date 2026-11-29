import { HttpException } from '@nestjs/common';

export class CostingError extends HttpException {
  constructor(readonly code: 'LABOR_RATE_EFFECTIVE_FROM_CONFLICT') {
    super({ code }, 409);
  }
}
