import { ServiceSheetsModule } from './service-sheets/service-sheets.module';
import { ItemsController } from './items/items.controller';
import { ItemsService } from './items/items.service';
import { JobsModule } from './jobs/jobs.module';
import { CostingModule, type CostingProviders } from './costing/costing.module';
import { Module, type DynamicModule } from '@nestjs/common';
import { ReceivablesController } from './receivables/receivables.controller';
import { ReceivablesService } from './receivables/receivables.service';
import { PayablesController } from './payables/payables.controller';
import { PayablesService } from './payables/payables.service';
import { BudgetsController } from './budgets/budgets.controller';
import { BudgetsService } from './budgets/budgets.service';
import { AuditController } from './audit/audit.controller';
import { AuditHistoryService } from './audit/audit-history.service';
import { AuditModule } from './audit/audit.module';
import { AuditOutboxWorker } from './audit/audit-outbox.worker';
import { AuditOutboxService } from './audit/audit-outbox.service';
import { AuditService } from './audit/audit.service';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { PasswordRecoveryService } from './auth/password-recovery.service';
import { SessionExpiryWorker } from './auth/session-expiry.worker';
import { HealthModule } from './health/health.module';
import { DatabaseService } from './database/database.service';
import { DatabaseModule } from './database/database.module';
import { ClientsController } from './clients/clients.controller';
import { ClientsService } from './clients/clients.service';
import { InventoryController } from './inventory/inventory.controller';
import { FilesModule, type FilesProviders } from './files/files.module';
import { FILES_CLEANUP_OPTIONS, FilesCleanupWorker, type FilesCleanupWorkerOptions } from './files/files-cleanup.worker';
import { FilesStorage } from './files/storage/files-storage';
import { InventoryService } from './inventory/inventory.service';
import { PurchaseOrdersController } from './purchase-orders/purchase-orders.controller';
import { PurchaseOrdersService } from './purchase-orders/purchase-orders.service';
import { SuppliersController } from './suppliers/suppliers.controller';
import { SuppliersService } from './suppliers/suppliers.service';

@Module({ imports: [JobsModule, HealthModule, AuditModule, DatabaseModule],
  controllers: [ItemsController, AuthController, ClientsController, SuppliersController, InventoryController, AuditController, BudgetsController, ReceivablesController,
    PurchaseOrdersController, PayablesController],
  providers: [ItemsService, AuthService, PasswordRecoveryService, SessionExpiryWorker, ClientsService, SuppliersService, InventoryService, AuditHistoryService, BudgetsService, ReceivablesService,
    PurchaseOrdersService, PayablesService, {
    // Stop workers before the imported database/storage modules close their resources.
    provide: FilesCleanupWorker, inject: [DatabaseService, FilesStorage, AuditOutboxService, FILES_CLEANUP_OPTIONS],
    useFactory: (database: DatabaseService, storage: FilesStorage, outbox: AuditOutboxService, options: FilesCleanupWorkerOptions) =>
      new FilesCleanupWorker(database, storage, outbox, options),
  }, {
    provide: AuditOutboxWorker, inject: [DatabaseService, AuditService],
    useFactory: (database: DatabaseService, audit: AuditService) => new AuditOutboxWorker(database, audit),
  }] })
export class AppModule {
  static register(files: FilesProviders = {}, costing: CostingProviders = {}): DynamicModule {
    const filesModule = FilesModule.register(files);
    return { module: AppModule, imports: [filesModule, ServiceSheetsModule.register(filesModule), CostingModule.register(costing)] };
  }
}
