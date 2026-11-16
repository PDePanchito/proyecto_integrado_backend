import { Module } from '@nestjs/common';
import { AuditModule } from './audit/audit.module';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { HealthModule } from './health/health.module';

@Module({ imports: [HealthModule, AuditModule], controllers: [AuthController], providers: [AuthService] })
export class AppModule {}
