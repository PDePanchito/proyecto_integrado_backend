import { Module, type DynamicModule } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthService } from '../auth/auth.service';
import { DatabaseModule } from '../database/database.module';
import { CostingAccessService } from './costing-access.service';
import { APPROVED_LABOR_PORT, SHEET_CLOSURE_FACTS_PORT, APPROVED_BUDGET_PORT, COLLECTED_AMOUNT_PORT,
  type ApprovedLaborPort, type SheetClosureFactsPort, type ApprovedBudgetPort, type CollectedAmountPort } from './costing-ports';
import { defaultApprovedLabor, defaultSheetClosureFacts, defaultApprovedBudget, defaultCollectedAmount } from './default-costing-ports';
import { JobCostingController } from './job-costing.controller';
import { JobCostsExportService } from './job-costs-export.service';
import { JobCostsService } from './job-costs.service';
import { JobClosuresService } from './job-closures.service';
import { LaborRatesController } from './labor-rates.controller';
import { LaborRatesService } from './labor-rates.service';

export interface CostingProviders {
  approvedLabor?: ApprovedLaborPort; sheetClosureFacts?: SheetClosureFactsPort;
  approvedBudget?: ApprovedBudgetPort; collectedAmount?: CollectedAmountPort;
}
@Module({})
export class CostingModule {
  static register(overrides: CostingProviders = {}): DynamicModule {
    return { module: CostingModule, imports: [DatabaseModule, AuditModule],
      controllers: [LaborRatesController, JobCostingController], exports: [LaborRatesService, JobCostsService, JobCostsExportService, JobClosuresService,
        APPROVED_LABOR_PORT, SHEET_CLOSURE_FACTS_PORT, APPROVED_BUDGET_PORT, COLLECTED_AMOUNT_PORT],
      providers: [AuthService, CostingAccessService, LaborRatesService, JobCostsService, JobCostsExportService, JobClosuresService,
        { provide: APPROVED_LABOR_PORT, useValue: overrides.approvedLabor ?? defaultApprovedLabor },
        { provide: SHEET_CLOSURE_FACTS_PORT, useValue: overrides.sheetClosureFacts ?? defaultSheetClosureFacts },
        { provide: APPROVED_BUDGET_PORT, useValue: overrides.approvedBudget ?? defaultApprovedBudget },
        { provide: COLLECTED_AMOUNT_PORT, useValue: overrides.collectedAmount ?? defaultCollectedAmount }] };
  }
}
