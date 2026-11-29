import type { EntityManager } from 'typeorm';
import { closureSnapshotSchema, type ClosureSnapshot } from './costing-input';

export type ClosureView = { closedAt: string; closedBy: { id: number; displayName: string }; snapshot: ClosureSnapshot };

export async function jobClosureView(manager: EntityManager, jobId: number): Promise<ClosureView | null> {
  const [row] = await manager.query<ClosureView[]>(`SELECT
    to_char(c.closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "closedAt",
    jsonb_build_object('id', a.id, 'displayName', a.display_name) AS "closedBy", c.snapshot
    FROM public.job_closures c JOIN public.accounts a ON a.id=c.closed_by WHERE c.job_id=$1`, [jobId]);
  return row ? { ...row, snapshot: closureSnapshotSchema.parse(row.snapshot) } : null;
}
