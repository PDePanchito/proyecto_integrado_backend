import { ConflictException } from '@nestjs/common';
export class ServiceSheetsError extends ConflictException {
  constructor(readonly code: 'SHEET_IMMUTABLE' | 'SHEET_NOT_APPROVED' | 'LABOR_RATE_NOT_CONFIGURED') { super({ code }); }
}
