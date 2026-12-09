import { HttpException } from '@nestjs/common';

export class SuppliersError extends HttpException {
  constructor(readonly code: 'VERSION_CONFLICT') {
    super({ code }, 409);
  }
}
