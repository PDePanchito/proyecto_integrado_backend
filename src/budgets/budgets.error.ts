import { ConflictException } from '@nestjs/common';

export class BudgetsError extends ConflictException {
  constructor(readonly code: 'BUDGET_ALREADY_EXISTS' | 'BUDGET_STATE_CONFLICT') { super({ code }); }
}
