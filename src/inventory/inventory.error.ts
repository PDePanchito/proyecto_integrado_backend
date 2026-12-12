import { HttpException } from '@nestjs/common';

type Code = 'INSUFFICIENT_STOCK' | 'EXCESS_RETURN' | 'JOB_CLOSED' | 'REVERSAL_NOT_ALLOWED' | 'ALREADY_DECIDED'
  | 'VERSION_CONFLICT' | 'IDEMPOTENCY_KEY_REUSED' | 'REVERSAL_PENDING' | 'COUNT_PENDING' | 'MOVEMENT_IMMUTABLE'
  | 'WAREHOUSE_ALREADY_INITIALIZED';
export class InventoryError extends HttpException {
  constructor(readonly code: Code) { super({ code }, code === 'MOVEMENT_IMMUTABLE' ? 405 : 409); }
}
