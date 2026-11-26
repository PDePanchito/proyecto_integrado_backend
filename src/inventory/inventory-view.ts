import type { EntityManager } from 'typeorm';
import { AuthError } from '../auth/auth.error';
import { InventoryMovement } from './inventory-movement.entity';
import { InventoryCount } from './inventory-count.entity';
import { InventoryReversalRequest } from './inventory-reversal-request.entity';

export async function movementView(manager: EntityManager, id: number, costs: boolean) {
  const row = await manager.findOne(InventoryMovement, { where: { id }, relations: { author: true } });
  if (!row) throw new AuthError('NOT_FOUND');
  const lines = await manager.query(`SELECT id, line_number AS "lineNumber", item_id AS "itemId", unit, quantity,
    stock_delta AS "stockDelta", delivered_delta AS "deliveredDelta", reverses_line_id AS "reversesLineId"
    ${costs ? ', unit_cost AS "unitCost", (quantity * unit_cost)::text AS "lineAmount"' : ''}
    FROM public.inventory_movement_lines WHERE movement_id=$1 ORDER BY line_number`, [id]);
  return { id: row.id, folio: row.folio, type: row.type, warehouseId: row.warehouseId, supplierId: row.supplierId,
    documentNumber: row.documentNumber, purchaseOrderReference: row.purchaseOrderReference, jobId: row.jobId,
    reason: row.reason, author: { id: row.author.id, displayName: row.author.displayName },
    occurredAt: row.occurredAt.toISOString(), createdAt: row.createdAt.toISOString(),
    reversesId: row.reversesId, countId: row.countId, lines };
}
export async function countView(manager: EntityManager, id: number) {
  const row = await manager.findOneBy(InventoryCount, { id });
  if (!row) throw new AuthError('NOT_FOUND');
  const movement = await manager.findOneBy(InventoryMovement, { countId: id });
  return { id: row.id, warehouseId: row.warehouseId, itemId: row.itemId, unit: row.unit,
    expectedQuantity: row.expectedQuantity, countedQuantity: row.countedQuantity, difference: row.difference,
    expectedVersion: row.expectedVersion, recordedBy: row.recordedBy, recordedAt: row.recordedAt.toISOString(),
    status: row.status, decisionReason: row.decisionReason, decidedBy: row.decidedBy,
    decidedAt: row.decidedAt?.toISOString() ?? null, adjustmentMovementId: movement?.id ?? null };
}
export async function reversalView(manager: EntityManager, id: number) {
  const row = await manager.findOneBy(InventoryReversalRequest, { id });
  if (!row) throw new AuthError('NOT_FOUND');
  return { id: row.id, movementId: row.movementId, reason: row.reason, requestedBy: row.requestedBy,
    requestedAt: row.requestedAt.toISOString(), status: row.status, decisionReason: row.decisionReason,
    decidedBy: row.decidedBy, decidedAt: row.decidedAt?.toISOString() ?? null, reversalMovementId: row.reversalMovementId };
}
