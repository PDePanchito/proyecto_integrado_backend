import type { EntityManager } from 'typeorm';

export type Source<T> = { status: 'available'; data: T } | { status: 'unavailable'; reason: 'NOT_INTEGRATED' };
export type ApprovedLabor = { sheetKey: string; versionKey: string; approvedAt: string; hours: string };

// D6 must return only the CURRENT approved version of each logical sheet, once.
// A correction replaces its predecessor; a pending/observed current version contributes nothing.
// Implementations must use the caller's manager (and transaction) for every read.
export interface ApprovedLaborPort {
  currentApproved(jobId: number, manager: EntityManager): Promise<Source<ApprovedLabor[]>>;
}
export interface SheetClosureFactsPort {
  // Counts of CURRENT versions; approvedSignedCount requires a valid signature.
  // D6 mutations must lock jobs first and reject finalizada, so these facts stay stable during closure.
  facts(jobId: number, manager: EntityManager): Promise<Source<{
    approvedSignedCount: number; pendingCount: number; observedCount: number;
  }>>;
}
export interface ApprovedBudgetPort {
  total(jobId: number, manager: EntityManager): Promise<Source<{ budgetKey: string; versionKey: string; amount: string }>>;
}
export interface CollectedAmountPort {
  total(jobId: number, manager: EntityManager): Promise<Source<{ amount: string }>>;
}
export const APPROVED_LABOR_PORT = Symbol('APPROVED_LABOR_PORT');
export const SHEET_CLOSURE_FACTS_PORT = Symbol('SHEET_CLOSURE_FACTS_PORT');
export const APPROVED_BUDGET_PORT = Symbol('APPROVED_BUDGET_PORT');
export const COLLECTED_AMOUNT_PORT = Symbol('COLLECTED_AMOUNT_PORT');
