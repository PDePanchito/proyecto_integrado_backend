import { ConflictException } from '@nestjs/common';
export class JobsError extends ConflictException {
  constructor(readonly code: 'JOB_CODE_TAKEN' | 'JOB_CLOSED' | 'VERSION_CONFLICT' | 'JOB_CLIENT_LOCKED' | 'IDEMPOTENCY_KEY_REUSED') {
    super({ code });
  }
}
