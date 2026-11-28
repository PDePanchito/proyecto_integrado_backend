import { Module, type DynamicModule } from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { DatabaseModule } from '../database/database.module';
import { WORK_ACCESS_PORT, type WorkAccessPort } from '../jobs/work-access.port';
import { defaultWorkAccess } from '../jobs/default-work-access';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import { FilesStorage } from './storage/files-storage';
import { filesStorageProvider } from './storage/files-storage.provider';

export interface FilesProviders { storage?: FilesStorage; workAccess?: WorkAccessPort }
@Module({})
export class FilesModule {
  static register(overrides: FilesProviders = {}): DynamicModule {
    return { module: FilesModule, imports: [DatabaseModule], controllers: [FilesController], exports: [FilesService, FilesStorage, WORK_ACCESS_PORT],
      providers: [AuthService, FilesService, overrides.storage ? { provide: FilesStorage, useValue: overrides.storage } : filesStorageProvider,
        { provide: WORK_ACCESS_PORT, useValue: overrides.workAccess ?? defaultWorkAccess }] };
  }
}
