import { Module } from '@nestjs/common';
import { AuditModule } from './audit/audit.module';
import { HealthModule } from './health/health.module';

@Module({ imports: [HealthModule, AuditModule] })
export class AppModule {}
