import type { WorkAccessPort } from './work-access.port';

// Preserve the caller's transaction and lock order; Files owns authentication/job locking.
export const defaultWorkAccess: WorkAccessPort = {
  async canAccessWork(actor, jobId, manager) {
    if (!['management', 'supervisor', 'technician'].includes(actor.role)) return false;
    const [row] = await manager.query(`SELECT EXISTS(SELECT 1 FROM public.jobs j WHERE j.id=$1
      AND EXISTS(SELECT 1 FROM public.accounts actor WHERE actor.id=$3 AND actor.is_active)
      AND ($2::text='management' OR EXISTS(SELECT 1 FROM public.job_assignments a
        WHERE a.job_id=j.id AND a.account_id=$3 AND a.role=$2 AND a.unassigned_at IS NULL))) AS allowed`,
    [jobId, actor.role, actor.id]);
    return row.allowed;
  },
};
