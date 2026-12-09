import { HttpException } from '@nestjs/common';

type Code = 'AUDIT_UNAVAILABLE' | 'AUDIT_IMMUTABLE';
export class AuditHistoryError extends HttpException {
  constructor(readonly code: Code) { super({ code }, code === 'AUDIT_IMMUTABLE' ? 405 : 503); }
}
