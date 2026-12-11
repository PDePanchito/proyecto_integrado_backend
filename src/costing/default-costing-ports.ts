import type { ApprovedLaborPort, SheetClosureFactsPort, ApprovedBudgetPort, CollectedAmountPort } from './costing-ports';
import { ServiceSheetsRepository } from '../service-sheets/service-sheets.repository';

// Persistence has no module dependencies or connection of its own. Keep registration in
// CostingModule's Symbol providers so createApp overrides still replace each port independently.
const sheets = new ServiceSheetsRepository();
export const defaultApprovedLabor: ApprovedLaborPort = {
  async currentApproved(jobId, manager) {
    return { status: 'available', data: await sheets.currentApproved(jobId, manager) };
  },
};
export const defaultSheetClosureFacts: SheetClosureFactsPort = {
  async facts(jobId, manager) {
    return { status: 'available', data: await sheets.facts(jobId, manager) };
  },
};
export const defaultApprovedBudget: ApprovedBudgetPort = {
  async total() { return { status: 'unavailable', reason: 'NOT_INTEGRATED' }; },
};
export const defaultCollectedAmount: CollectedAmountPort = {
  async total() { return { status: 'unavailable', reason: 'NOT_INTEGRATED' }; },
};
