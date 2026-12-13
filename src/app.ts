import { configureServiceSheetsHttp } from './service-sheets/service-sheets-http';
import 'reflect-metadata';
import { configureItemsHttp } from './items/items-http';
import { configureJobsHttp } from './jobs/jobs-http';
import { NestFactory } from '@nestjs/core';
import { configureCostingHttp } from './costing/costing-http';
import type { CostingProviders } from './costing/costing.module';
import { configureReceivablesHttp } from './receivables/receivables-http';
import { configureBudgetsHttp } from './budgets/budgets-http';
import { configureAuditHttp } from './audit/audit-http';
import { configureAuthHttp } from './auth/auth-http';
import { configureFilesHttp } from './files/files-http';
import type { FilesProviders } from './files/files.module';
import { AppModule } from './app.module';
import { ApiErrorFilter } from './http/api-error.filter';
import { configureClientsHttp } from './clients/clients-http';
import { configureInventoryHttp } from './inventory/inventory-http';
import { configurePurchaseOrdersHttp } from './purchase-orders/purchase-orders-http';
import { configureSuppliersHttp } from './suppliers/suppliers-http';

export async function createApp(files: FilesProviders = {}, costing: CostingProviders = {}) {
  const app = await NestFactory.create(AppModule.register(files, costing), { logger: false, abortOnError: false });
  configureAuthHttp(app);
  configureClientsHttp(app);
  configureSuppliersHttp(app);
  configureItemsHttp(app);
  configureInventoryHttp(app);
  configureFilesHttp(app);
  configureCostingHttp(app);
  configureJobsHttp(app);
  configureBudgetsHttp(app);
  configureReceivablesHttp(app);
  configurePurchaseOrdersHttp(app);
  configureServiceSheetsHttp(app);
  configureAuditHttp(app);
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new ApiErrorFilter());
  return app;
}
