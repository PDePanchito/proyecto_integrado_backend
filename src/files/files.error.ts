import { HttpException } from '@nestjs/common';

const statuses = {
  FILE_IMMUTABLE: 409, FILE_LIMIT_REACHED: 409, FILE_ALREADY_ATTACHED: 409, FILE_IN_USE: 409,
  JOB_CLOSED: 409, IDEMPOTENCY_KEY_REUSED: 409, PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415, STORAGE_NOT_CONFIGURED: 503, STORAGE_UNAVAILABLE: 503,
  FILE_PROCESSING_BUSY: 503, BAD_REQUEST: 400,
} as const;
export class FilesError extends HttpException {
  constructor(readonly code: keyof typeof statuses) { super({ code }, statuses[code]); }
}
