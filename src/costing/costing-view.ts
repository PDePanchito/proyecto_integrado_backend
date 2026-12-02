export type MaterialItem = {
  itemId: number; unit: string;
  delivered: { quantity: string; amount: string };
  returned: { quantity: string; amount: string };
  reversedDeliveries: { quantityDelta: string; amountDelta: string };
  reversedReturns: { quantityDelta: string; amountDelta: string };
  netQuantity: string; netAmount: string;
};
export type Materials = { status: 'available'; amount: string; movementCount: number; items: MaterialItem[] };
export type LaborContribution = {
  sheetKey: string; versionKey: string; approvedAt: string; hours: string;
  rateId: number; hourlyRate: string; amount: string;
};
export type Labor = { status: 'available'; hours: string; amount: string; contributions: LaborContribution[] }
  | { status: 'unavailable'; reason: 'NOT_INTEGRATED' | 'LABOR_RATE_NOT_CONFIGURED'; hours: null; amount: null; contributions: null };

// pg's Date parser truncates microseconds. Preserve the actual rate boundary in the API.
export const laborRateColumns = `id, hourly_rate AS "hourlyRate",
  to_char(effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "effectiveFrom",
  created_by AS "createdBy",
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt", reason`;
export type LaborRateView = {
  id: number; hourlyRate: string; effectiveFrom: string; createdBy: number; createdAt: string; reason: string;
};
