import { HttpException } from '@nestjs/common';

export class ItemsError extends HttpException {
  constructor(readonly code: 'VERSION_CONFLICT' | 'ITEM_CODE_TAKEN' | 'ITEM_CODE_IMMUTABLE') {
    super({ code }, code === 'ITEM_CODE_IMMUTABLE' ? 400 : 409);
  }
}
