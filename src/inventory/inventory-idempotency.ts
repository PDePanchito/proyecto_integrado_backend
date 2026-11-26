import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { InventoryIdempotency } from './inventory-idempotency.entity';
import { InventoryError } from './inventory.error';

export type MutationResult = { status: 200 | 201; body: unknown; location: string | null;
  movementId?: number; reversalRequestId?: number; countId?: number };
// Sort object keys, preserving array order and the original scalar payload.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(Reflect.get(value, key))).join(',') + '}';
  return JSON.stringify(value) ?? 'undefined';
}
export async function lockIdempotency(manager: EntityManager, actorId: number, key: string, operation: string, body: unknown) {
  const hash = createHash('sha256').update(operation + '\n' + canonical(body)).digest('hex');
  await manager.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [actorId, key]);
  const stored = await manager.findOneBy(InventoryIdempotency, { actorId, key });
  if (stored && (stored.requestHash !== hash || stored.operation !== operation)) throw new InventoryError('IDEMPOTENCY_KEY_REUSED');
  return { hash, replay: stored ? { status: stored.httpStatus, body: stored.responseBody, location: stored.location } : null };
}
export async function storeIdempotency(manager: EntityManager, actorId: number, key: string, operation: string,
  requestHash: string, result: MutationResult) {
  await manager.query(`INSERT INTO public.inventory_idempotency
    (actor_id,key,operation,request_hash,http_status,response_body,location,movement_id,reversal_request_id,count_id)
    VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10)`,
  [actorId, key, operation, requestHash, result.status, JSON.stringify(result.body), result.location,
    result.movementId ?? null, result.reversalRequestId ?? null, result.countId ?? null]);
}
