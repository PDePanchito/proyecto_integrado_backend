import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthService } from '../auth/auth.service';
import { DatabaseModule } from '../database/database.module';
import { AgendaController } from './agenda.controller';
import { JobsController } from './jobs.controller';
import { JobsAccessService } from './jobs-access.service';
import { JobsService } from './jobs.service';
@Module({ imports: [DatabaseModule, AuditModule], controllers: [JobsController, AgendaController],
  providers: [AuthService, JobsAccessService, JobsService] })
export class JobsModule {}
