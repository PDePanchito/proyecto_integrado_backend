import { Module, type DynamicModule } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthService } from '../auth/auth.service';
import { DatabaseModule } from '../database/database.module';
import { WORK_ACCESS_PORT, type WorkAccessPort } from '../jobs/work-access.port';
import { defaultWorkAccess } from '../jobs/default-work-access';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import { FilesStorage } from './storage/files-storage';
import { filesStorageProvider } from './storage/files-storage.provider';
import { FILES_CLEANUP_OPTIONS, type FilesCleanupWorkerOptions } from './files-cleanup.worker';

export interface FilesProviders { storage?: FilesStorage; workAccess?: WorkAccessPort; cleanup?: FilesCleanupWorkerOptions }
@Module({})
export class FilesModule {
  static register(overrides: FilesProviders = {}): DynamicModule {
    return { module: FilesModule, imports: [DatabaseModule, AuditModule], controllers: [FilesController],
      exports: [FilesService, FilesStorage, WORK_ACCESS_PORT, FILES_CLEANUP_OPTIONS],
      providers: [AuthService, FilesService, overrides.storage ? { provide: FilesStorage, useValue: overrides.storage } : filesStorageProvider,
        { provide: FILES_CLEANUP_OPTIONS, useValue: overrides.cleanup ?? {} },
        { provide: WORK_ACCESS_PORT, useValue: overrides.workAccess ?? defaultWorkAccess }] };
  }
}
