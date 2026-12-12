import type { EntityManager, SelectQueryBuilder } from 'typeorm';
import { AuthError } from '../auth/auth.error';
import { InventoryMovement } from './inventory-movement.entity';
import type { InventoryMovementLine } from './inventory-movement-line.entity';
import { InventoryCount } from './inventory-count.entity';
import { InventoryReversalRequest } from './inventory-reversal-request.entity';

type MovementLineView = Pick<InventoryMovementLine,
  'id' | 'lineNumber' | 'itemId' | 'unit' | 'quantity' | 'stockDelta' | 'deliveredDelta' | 'reversesLineId'> &
  { unitCost?: string; lineAmount?: string };

export function withMovementAuthor(builder: SelectQueryBuilder<InventoryMovement>) {
  return builder.innerJoin('m.author', 'author').addSelect(['author.id', 'author.displayName']);
}

export async function movementViews(manager: EntityManager, rows: InventoryMovement[], costs: boolean) {
  if (!rows.length) return [];
  const lines = await manager.query<(MovementLineView & { movementId: number })[]>(`SELECT movement_id AS "movementId",
    id, line_number AS "lineNumber", item_id AS "itemId", unit, quantity,
    stock_delta AS "stockDelta", delivered_delta AS "deliveredDelta", reverses_line_id AS "reversesLineId"
    ${costs ? ', unit_cost AS "unitCost", (quantity * unit_cost)::text AS "lineAmount"' : ''}
    FROM public.inventory_movement_lines WHERE movement_id=ANY($1::integer[]) ORDER BY movement_id, line_number`, [rows.map(row => row.id)]);
  const byMovement = new Map<number, MovementLineView[]>();
  for (const { movementId, ...line } of lines) {
    const group = byMovement.get(movementId);
    if (group) group.push(line);
    else byMovement.set(movementId, [line]);
  }
  return rows.map(row => ({ id: row.id, folio: row.folio, type: row.type, warehouseId: row.warehouseId, supplierId: row.supplierId,
    documentNumber: row.documentNumber, purchaseOrderReference: row.purchaseOrderReference, jobId: row.jobId,
    reason: row.reason, author: { id: row.author.id, displayName: row.author.displayName },
    occurredAt: row.occurredAt.toISOString(), createdAt: row.createdAt.toISOString(),
    reversesId: row.reversesId, countId: row.countId, lines: byMovement.get(row.id) ?? [] }));
}

export async function movementView(manager: EntityManager, id: number, costs: boolean) {
  const row = await withMovementAuthor(manager.createQueryBuilder(InventoryMovement, 'm')).where('m.id = :id', { id }).getOne();
  if (!row) throw new AuthError('NOT_FOUND');
  const [view] = await movementViews(manager, [row], costs);
  return view;
}

export async function countViews(manager: EntityManager, rows: InventoryCount[]) {
  if (!rows.length) return [];
  const movements = await manager.query<{ countId: number; id: number }[]>(`SELECT count_id AS "countId", id
    FROM public.inventory_movements WHERE count_id=ANY($1::integer[])`, [rows.map(row => row.id)]);
  const adjustments = new Map(movements.map(movement => [movement.countId, movement.id]));
  return rows.map(row => ({ id: row.id, warehouseId: row.warehouseId, itemId: row.itemId, unit: row.unit,
    expectedQuantity: row.expectedQuantity, countedQuantity: row.countedQuantity, difference: row.difference,
    expectedVersion: row.expectedVersion, recordedBy: row.recordedBy, recordedAt: row.recordedAt.toISOString(),
    status: row.status, decisionReason: row.decisionReason, decidedBy: row.decidedBy,
    decidedAt: row.decidedAt?.toISOString() ?? null, adjustmentMovementId: adjustments.get(row.id) ?? null }));
}
export async function countView(manager: EntityManager, id: number) {
  const row = await manager.findOneBy(InventoryCount, { id });
  if (!row) throw new AuthError('NOT_FOUND');
  const [view] = await countViews(manager, [row]);
  return view;
}
export function reversalRecordView(row: InventoryReversalRequest) {
  return { id: row.id, movementId: row.movementId, reason: row.reason, requestedBy: row.requestedBy,
    requestedAt: row.requestedAt.toISOString(), status: row.status, decisionReason: row.decisionReason,
    decidedBy: row.decidedBy, decidedAt: row.decidedAt?.toISOString() ?? null, reversalMovementId: row.reversalMovementId };
}
export async function reversalView(manager: EntityManager, id: number) {
  const row = await manager.findOneBy(InventoryReversalRequest, { id });
  if (!row) throw new AuthError('NOT_FOUND');
  return reversalRecordView(row);
}
