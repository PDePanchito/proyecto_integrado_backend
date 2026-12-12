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
  async total(jobId, manager) {
    const [data] = await manager.query<{ budgetKey: string; versionKey: string; amount: string }[]>(`SELECT
      b.id::text AS "budgetKey", v.id::text AS "versionKey", v.net_subtotal::text AS amount
      FROM public.job_budgets b JOIN public.job_budget_versions v
        ON v.budget_id=b.id AND v.id=b.linked_version_id AND v.status='approved' WHERE b.job_id=$1`, [jobId]);
    return data ? { status: 'available', data } : { status: 'unavailable', reason: 'NOT_INTEGRATED' };
  },
};
export const defaultCollectedAmount: CollectedAmountPort = {
  async total(jobId, manager) {
    const [data] = await manager.query<{ amount: string }[]>(`SELECT COALESCE(SUM(p.amount),0.00)::text AS amount
      FROM public.receivable_documents d JOIN public.receivable_payments p ON p.document_id=d.id WHERE d.job_id=$1`, [jobId]);
    return { status: 'available', data };
  },
};
