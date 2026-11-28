import type { EntityManager } from 'typeorm';

// Namespace is shared with future cleanup/publication locks. Hash collisions only serialize extra work.
export async function lockFileKey(manager: EntityManager, key: string) {
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`files:${key}`]);
}
export const lockUpload = (manager: EntityManager, actorId: number, uploadId: string) =>
  lockFileKey(manager, `upload:${actorId}:${uploadId}`);
