import type { EntityManager } from 'typeorm';
import { JobsError } from './jobs.error';

// Reference writers must hold the job lock. Include deleted files and reversed history.
// D10 must extend this predicate when their persisted references arrive.
export async function requireUnreferencedJob(manager: EntityManager, id: number) {
  const [row] = await manager.query(`SELECT EXISTS(SELECT 1 FROM public.inventory_movements WHERE job_id=$1)
    OR EXISTS(SELECT 1 FROM public.files WHERE job_id=$1)
    OR EXISTS(SELECT 1 FROM public.service_sheets WHERE job_id=$1)
    OR EXISTS(SELECT 1 FROM public.job_budgets WHERE job_id=$1) AS used`, [id]);
  if (row.used) throw new JobsError('JOB_CLIENT_LOCKED');
}
