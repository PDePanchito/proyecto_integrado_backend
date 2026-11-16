import { Module } from '@nestjs/common';
import { AuditService } from './audit.service';

@Module({
  providers: [{ provide: AuditService, useFactory: () => new AuditService(process.env.MONGODB_URI) }],
  exports: [AuditService],
})
export class AuditModule {}
