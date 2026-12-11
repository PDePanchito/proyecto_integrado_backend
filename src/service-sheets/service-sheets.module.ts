import { Module, type DynamicModule } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthService } from '../auth/auth.service';
import { DatabaseModule } from '../database/database.module';
import { JobsAccessService } from '../jobs/jobs-access.service';
import { ServiceSheetsController } from './service-sheets.controller';
import { ServiceSheetsService } from './service-sheets.service';
@Module({})
export class ServiceSheetsModule {
  static register(files: DynamicModule): DynamicModule {
    return { module: ServiceSheetsModule, imports: [DatabaseModule, AuditModule, files],
      controllers: [ServiceSheetsController], providers: [AuthService, JobsAccessService, ServiceSheetsService] };
  }
}
