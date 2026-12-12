import { ConflictException } from '@nestjs/common';

export class ReceivablesError extends ConflictException {
  constructor(readonly code: 'DOCUMENT_NUMBER_DUPLICATE' | 'CLIENT_INACTIVE' | 'JOB_CLIENT_MISMATCH' | 'PAYMENT_EXCEEDS_BALANCE') {
    super({ code });
  }
}
