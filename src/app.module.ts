import { Module } from '@nestjs/common';
import { AuditModule } from './audit/audit.module';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { HealthModule } from './health/health.module';
import { DatabaseService } from './database/database.service';
import { ClientsController } from './clients/clients.controller';
import { ClientsService } from './clients/clients.service';

@Module({ imports: [HealthModule, AuditModule], controllers: [AuthController, ClientsController],
  providers: [DatabaseService, AuthService, ClientsService] })
export class AppModule {}
