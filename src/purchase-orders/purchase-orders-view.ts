import type { EntityManager } from 'typeorm';
import { AuthError } from '../auth/auth.error';
import { literalLike } from '../http/literal-like';
import type { PurchaseOrdersQuery } from './purchase-order-input';

type Supplier = { id: number; supplierCode: string; legalName: string; isActive: boolean };
type Account = { id: number; displayName: string };
type Line = { lineNumber: number; itemId: number; itemCode: string; itemName: string; unit: 'UN' | 'M';
  quantity: string; unitPrice?: string; lineAmount?: string };
export type PurchaseOrderSummary = { id: number; orderNumber: string; supplier: Supplier; orderDate: string; notes: string | null;
  lineCount: number; totalAmount?: string; createdBy: Account; createdAt: string };
export type PurchaseOrder = Omit<PurchaseOrderSummary, 'lineCount'> & { lines: Line[]; lineCount: number };
type ItemOption = { id: number; itemCode: string; name: string; unit: 'UN' | 'M' };

// Amounts are numeric products of the stored lines (scale 3 + 2), so totals never drift from the lines.
const summaryColumns = `o.id, o.order_number AS "orderNumber",
  jsonb_build_object('id', s.id, 'supplierCode', s.supplier_code, 'legalName', p.legal_name, 'isActive', s.is_active) AS supplier,
  to_char(o.order_date, 'YYYY-MM-DD') AS "orderDate", o.notes, t.line_count AS "lineCount", t.total::text AS "totalAmount",
  jsonb_build_object('id', a.id, 'displayName', a.display_name) AS "createdBy",
  to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt"`;
const summaryJoins = `JOIN public.suppliers s ON s.id = o.supplier_id JOIN public.parties p ON p.id = s.party_id
  JOIN public.accounts a ON a.id = o.created_by
  CROSS JOIN LATERAL (SELECT count(*)::int AS line_count, sum(l.quantity * l.unit_price) AS total
    FROM public.purchase_order_lines l WHERE l.purchase_order_id = o.id) t`;

function summary(row: PurchaseOrderSummary, prices: boolean): PurchaseOrderSummary {
  const { totalAmount, ...rest } = row;
  return prices ? { ...rest, totalAmount } : rest;
}

export async function purchaseOrder(manager: EntityManager, id: number, prices: boolean): Promise<PurchaseOrder> {
  const [row] = await manager.query<PurchaseOrderSummary[]>(`SELECT ${summaryColumns} FROM public.purchase_orders o
    ${summaryJoins} WHERE o.id = $1`, [id]);
  if (!row) throw new AuthError('NOT_FOUND');
  const lines = await manager.query<Required<Line>[]>(`SELECT l.line_number AS "lineNumber", l.item_id AS "itemId",
    i.item_code AS "itemCode", i.name AS "itemName", l.unit, l.quantity::text AS quantity, l.unit_price::text AS "unitPrice",
    (l.quantity * l.unit_price)::text AS "lineAmount"
    FROM public.purchase_order_lines l JOIN public.items i ON i.id = l.item_id
    WHERE l.purchase_order_id = $1 ORDER BY l.line_number`, [id]);
  const { lineCount, totalAmount, createdBy, createdAt, ...head } = row;
  // Bodega never receives prices: the keys are removed here, not hidden by the screen.
  const shown = lines.map(({ unitPrice, lineAmount, ...line }) => (prices ? { ...line, unitPrice, lineAmount } : line));
  return { ...head, lines: shown, lineCount, ...(prices && { totalAmount }), createdBy, createdAt };
}

export async function purchaseOrders(manager: EntityManager, query: PurchaseOrdersQuery, prices: boolean) {
  const { q, supplierId, orderNumber, limit, offset } = query;
  const filtered = `SELECT o.id, o.order_date FROM public.purchase_orders o
    JOIN public.suppliers s ON s.id = o.supplier_id JOIN public.parties p ON p.id = s.party_id
    WHERE ($1::text IS NULL OR o.order_number ILIKE $1 OR p.legal_name ILIKE $1 OR s.supplier_code ILIKE $1)
      AND ($2::int IS NULL OR o.supplier_id = $2) AND ($3::text IS NULL OR o.order_number = $3)`;
  const [page] = await manager.query<{ total: number; items: PurchaseOrderSummary[] }[]>(`WITH filtered AS (${filtered}),
    page AS (SELECT id FROM filtered ORDER BY order_date DESC, id DESC LIMIT $4 OFFSET $5),
    projected AS (SELECT ${summaryColumns}, o.order_date FROM page JOIN public.purchase_orders o ON o.id = page.id ${summaryJoins})
    SELECT (SELECT count(*)::int FROM filtered) AS total,
      COALESCE(jsonb_agg(to_jsonb(projected) - 'order_date' ORDER BY projected.order_date DESC, projected.id DESC), '[]'::jsonb) AS items
    FROM projected`, [q === undefined ? null : literalLike(q), supplierId ?? null, orderNumber ?? null, limit, offset]);
  return { items: page.items.map(row => summary(row, prices)), total: page.total, limit, offset };
}

export async function purchaseOrderItemOptions(manager: EntityManager, query: { q?: string; limit: number; offset: number }) {
  const { q, limit, offset } = query;
  const [page] = await manager.query<{ total: number; items: ItemOption[] }[]>(`WITH filtered AS (
      SELECT id, item_code, name, unit FROM public.items
      WHERE is_active AND ($1::text IS NULL OR item_code ILIKE $1 OR name ILIKE $1)
    ), page AS (SELECT * FROM filtered ORDER BY item_code ASC, id ASC LIMIT $2 OFFSET $3)
    SELECT (SELECT count(*)::int FROM filtered) AS total,
      COALESCE(jsonb_agg(jsonb_build_object('id', id, 'itemCode', item_code, 'name', name, 'unit', unit)
        ORDER BY item_code ASC, id ASC), '[]'::jsonb) AS items FROM page`, [q === undefined ? null : literalLike(q), limit, offset]);
  return { items: page.items, total: page.total, limit, offset };
}
