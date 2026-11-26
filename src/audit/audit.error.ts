export const auditErrorCodes = ['AUDIT_INVALID_EVENT', 'AUDIT_INVALID_ID', 'AUDIT_ID_CONFLICT',
  'AUDIT_NOT_CONFIGURED', 'AUDIT_STORAGE_UNAVAILABLE'] as const;
type AuditErrorCode = typeof auditErrorCodes[number];

export class AuditError extends Error {
  constructor(readonly code: AuditErrorCode) {
    super(code);
  }
}
