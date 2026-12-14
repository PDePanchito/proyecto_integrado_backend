import { CreateServiceSheetReceipts1796774400000 } from './migrations/1796774400000-create-service-sheet-receipts';
import { CreateServiceSheets1796688000000 } from './migrations/1796688000000-create-service-sheets';
import { ServiceSheet, ServiceSheetVersion, ServiceSheetMaterial, ServiceSheetPhoto } from '../service-sheets/service-sheet.entity';
import 'reflect-metadata';
import { AddItemFicha1796601600000 } from './migrations/1796601600000-add-item-ficha';
import { AddJobsAssignmentsAgenda1796428800000 } from './migrations/1796428800000-add-jobs-assignments-agenda';
import { AddSupplierFicha1796515200000 } from './migrations/1796515200000-add-supplier-ficha';
import { JobAssignment } from '../jobs/job-assignment.entity';
import { JobCreateReceipt } from '../jobs/job-create-receipt.entity';
import { DataSource } from 'typeorm';
import { LaborRate } from '../costing/labor-rate.entity';
import { JobClosure } from '../costing/job-closure.entity';
import { CreateJobCosting1796083200000 } from './migrations/1796083200000-create-job-costing';
import { Account } from '../auth/account.entity';
import { AuthSession } from '../auth/session.entity';
import { File } from '../files/file.entity';
import { FileUploadReceipt } from '../files/file-upload-receipt.entity';
import { Client } from '../clients/client.entity';
import { InventoryBalance } from '../inventory/inventory-balance.entity';
import { InventoryCount } from '../inventory/inventory-count.entity';
import { InventoryEvidenceLink } from '../inventory/inventory-evidence-link.entity';
import { InventoryIdempotency } from '../inventory/inventory-idempotency.entity';
import { InventoryJobBalance } from '../inventory/inventory-job-balance.entity';
import { InventoryMovementLine } from '../inventory/inventory-movement-line.entity';
import { InventoryMovement } from '../inventory/inventory-movement.entity';
import { InventoryReversalRequest } from '../inventory/inventory-reversal-request.entity';
import { Item } from '../items/item.entity';
import { Job } from '../jobs/job.entity';
import { Party } from '../parties/party.entity';
import { Supplier } from '../suppliers/supplier.entity';
import { Warehouse } from '../warehouses/warehouse.entity';
import { CreateWarehouses1794614400000 } from './migrations/1794614400000-create-warehouses';
import { CreateAccountsAndSessions1794787200000 } from './migrations/1794787200000-create-accounts-and-sessions';
import { AuthTransitions1794873600000 } from './migrations/1794873600000-auth-transitions';
import { AccountDeactivationEvents1794960000000 } from './migrations/1794960000000-account-deactivation-events';
import { AccountReactivationEvents1796860800000 } from './migrations/1796860800000-account-reactivation-events';
import { CreatePayables1797279200000 } from './migrations/1797279200000-create-payables';
import { AddPasswordRecovery1797365600000 } from './migrations/1797365600000-add-password-recovery';
import { CreateReceivables1797106400000 } from './migrations/1797106400000-create-receivables';
import { CreatePurchaseOrders1797192800000 } from './migrations/1797192800000-create-purchase-orders';
import { CreateJobBudgets1797020000000 } from './migrations/1797020000000-create-job-budgets';
import { AuditSessionExpiry1796947200000 } from './migrations/1796947200000-audit-session-expiry';
import { CreatePartiesAndClients1795651200000 } from './migrations/1795651200000-create-parties-and-clients';
import { CreateInventoryCatalogs1795737600000 } from './migrations/1795737600000-create-inventory-catalogs';
import { CreateInventory1795824000000 } from './migrations/1795824000000-create-inventory';
import { CreateFiles1795910400000 } from './migrations/1795910400000-create-files';
import { FileDeletionReason1795996800000 } from './migrations/1795996800000-file-deletion-reason';

export function createPostgresDataSource(url: string): DataSource {
  if (!url.trim()) {
    throw new Error('A PostgreSQL connection URL is required.');
  }

  return new DataSource({
    type: 'postgres',
    url,
    schema: 'public',
    entities: [
      ServiceSheet, ServiceSheetVersion, ServiceSheetMaterial, ServiceSheetPhoto,
      JobAssignment, JobCreateReceipt, JobClosure, LaborRate, Warehouse, Account, AuthSession, Party, Client, Item, Job, Supplier,
      InventoryBalance, InventoryJobBalance, InventoryCount, InventoryMovement,
      InventoryMovementLine, InventoryReversalRequest, InventoryIdempotency, InventoryEvidenceLink, File, FileUploadReceipt,
    ],
    migrations: [
      CreateWarehouses1794614400000, CreateAccountsAndSessions1794787200000,
      AuthTransitions1794873600000, AccountDeactivationEvents1794960000000,
      CreatePartiesAndClients1795651200000,
      CreateInventoryCatalogs1795737600000, CreateInventory1795824000000, CreateFiles1795910400000, FileDeletionReason1795996800000, CreateJobCosting1796083200000, AddJobsAssignmentsAgenda1796428800000,
      AddSupplierFicha1796515200000, AddItemFicha1796601600000, CreateServiceSheets1796688000000, CreateServiceSheetReceipts1796774400000,
      AccountReactivationEvents1796860800000, AuditSessionExpiry1796947200000, CreateJobBudgets1797020000000, CreateReceivables1797106400000,
      CreatePurchaseOrders1797192800000,
      CreatePayables1797279200000,
      AddPasswordRecovery1797365600000,
    ],
    synchronize: false,
    migrationsRun: false,
  });
}
