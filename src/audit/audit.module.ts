import { Module } from '@nestjs/common';
import { AuditService } from './audit.service';
import { AuditOutboxService } from './audit-outbox.service';

@Module({
  providers: [AuditOutboxService, { provide: AuditService, useFactory: () => new AuditService(process.env.MONGODB_URI) }],
  exports: [AuditService, AuditOutboxService],
})
export class AuditModule {}
