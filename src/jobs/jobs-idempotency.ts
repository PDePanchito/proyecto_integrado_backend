import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { JobCreateReceipt } from './job-create-receipt.entity';
import { JobsError } from './jobs.error';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(Reflect.get(value, key))).join(',') + '}';
  return JSON.stringify(value) ?? 'undefined';
}
export const jobRequestHash = (body: unknown) => createHash('sha256').update('POST /api/jobs\n' + canonical(body)).digest('hex');
export async function lockJobReceipt(manager: EntityManager, actorId: number, key: string, hash: string) {
  // Separate namespace from inventory and Files; transaction lock covers absent receipts too.
  await manager.query("SELECT pg_advisory_xact_lock(hashtext('jobs.create:' || $1::text),hashtext($2))", [actorId, key]);
  const stored = await manager.findOneBy(JobCreateReceipt, { actorId, key });
  if (stored && (stored.operation !== 'POST /api/jobs' || stored.requestHash !== hash)) throw new JobsError('IDEMPOTENCY_KEY_REUSED');
  return stored;
}
