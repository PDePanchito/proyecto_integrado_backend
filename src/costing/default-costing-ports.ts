import type { ApprovedLaborPort, SheetClosureFactsPort, ApprovedBudgetPort, CollectedAmountPort } from './costing-ports';

export const defaultApprovedLabor: ApprovedLaborPort = {
  async currentApproved() { return { status: 'unavailable', reason: 'NOT_INTEGRATED' }; },
};
export const defaultSheetClosureFacts: SheetClosureFactsPort = {
  async facts() { return { status: 'unavailable', reason: 'NOT_INTEGRATED' }; },
};
export const defaultApprovedBudget: ApprovedBudgetPort = {
  async total() { return { status: 'unavailable', reason: 'NOT_INTEGRATED' }; },
};
export const defaultCollectedAmount: CollectedAmountPort = {
  async total() { return { status: 'unavailable', reason: 'NOT_INTEGRATED' }; },
};
