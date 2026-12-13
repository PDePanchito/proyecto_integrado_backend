import { ConflictException } from '@nestjs/common';

export class PayablesError extends ConflictException {
  constructor(readonly code: 'DOCUMENT_NUMBER_DUPLICATE' | 'SUPPLIER_INACTIVE' | 'PAYMENT_EXCEEDS_BALANCE') {
    super({ code });
  }
}
