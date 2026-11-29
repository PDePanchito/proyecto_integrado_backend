import { HttpException } from '@nestjs/common';

export const jobCloseConditions = [
  'SHEET_FACTS_UNAVAILABLE', 'NO_APPROVED_SIGNED_SHEET', 'PENDING_SHEETS', 'OBSERVED_SHEETS',
  'LABOR_UNAVAILABLE', 'NON_POSITIVE_LABOR_COST', 'NON_POSITIVE_MATERIAL_COST', 'PENDING_INVENTORY_REVERSALS',
] as const;
export type JobCloseCondition = typeof jobCloseConditions[number];

export class CostingError extends HttpException {
  constructor(readonly code: 'LABOR_RATE_EFFECTIVE_FROM_CONFLICT' | 'JOB_ALREADY_CLOSED' | 'JOB_CLOSE_CONDITIONS',
    readonly conditions?: readonly JobCloseCondition[]) {
    super({ code }, 409);
  }
}
