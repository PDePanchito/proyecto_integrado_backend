import { ConflictException } from '@nestjs/common';
export class ServiceSheetsError extends ConflictException {
  constructor(readonly code: 'SHEET_IMMUTABLE') { super({ code }); }
}
