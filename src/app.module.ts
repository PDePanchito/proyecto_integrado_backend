import { Module } from '@nestjs/common';
import { AuditModule } from './audit/audit.module';
import { AuditOutboxWorker } from './audit/audit-outbox.worker';
import { AuditService } from './audit/audit.service';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { HealthModule } from './health/health.module';
import { DatabaseService } from './database/database.service';
import { DatabaseModule } from './database/database.module';
import { ClientsController } from './clients/clients.controller';
import { ClientsService } from './clients/clients.service';
import { InventoryController } from './inventory/inventory.controller';
import { filesStorageProvider } from './files/storage/files-storage.provider';
import { InventoryService } from './inventory/inventory.service';

@Module({ imports: [HealthModule, AuditModule, DatabaseModule], controllers: [AuthController, ClientsController, InventoryController],
  providers: [AuthService, ClientsService, InventoryService, filesStorageProvider, {
    provide: AuditOutboxWorker, inject: [DatabaseService, AuditService],
    useFactory: (database: DatabaseService, audit: AuditService) => new AuditOutboxWorker(database, audit),
  }] })
export class AppModule {}
