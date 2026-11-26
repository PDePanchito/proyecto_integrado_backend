import { HttpException } from '@nestjs/common';

export class ClientsError extends HttpException {
  constructor(readonly code: 'VERSION_CONFLICT' | 'CLIENT_IN_USE') {
    super({ code }, 409);
  }
}
