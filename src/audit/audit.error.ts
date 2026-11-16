type AuditErrorCode = 'AUDIT_INVALID_EVENT' | 'AUDIT_INVALID_ID' | 'AUDIT_ID_CONFLICT'
  | 'AUDIT_NOT_CONFIGURED' | 'AUDIT_STORAGE_UNAVAILABLE';

export class AuditError extends Error {
  constructor(readonly code: AuditErrorCode) {
    super(code);
  }
}
