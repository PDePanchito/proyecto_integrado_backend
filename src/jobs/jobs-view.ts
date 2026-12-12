import type { EntityManager } from 'typeorm';
import { Job } from './job.entity';

export async function jobDetail(manager: EntityManager, job: Job, operational: boolean) {
  const [linked] = await manager.query<{ name: string; closedAt: string | null; budgetId: number | null }[]>(`SELECT p.legal_name AS name,
    to_char(c.closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "closedAt", b.id AS "budgetId"
    FROM public.clients cl JOIN public.parties p ON p.id=cl.party_id
    LEFT JOIN public.job_closures c ON c.job_id=$1
    LEFT JOIN public.job_budgets b ON b.job_id=$1 AND b.linked_version_id IS NOT NULL WHERE cl.id=$2`, [job.id, job.clientId]);
  const base = { id: job.id, jobCode: job.jobCode, name: job.name, description: job.description,
    location: job.location, client: { id: job.clientId, name: linked.name }, startDate: job.startDate, endDate: job.endDate,
    status: job.status, closedAt: job.status === 'finalizada' ? linked.closedAt : null,
    budget: null, budgetId: linked.budgetId, version: job.version, createdAt: job.createdAt.toISOString(), updatedAt: job.updatedAt.toISOString() };
  if (!operational) return base;
  const members: { id: number; displayName: string; role: string; isActive: boolean }[] = await manager.query(`
    SELECT a.id,a.display_name AS "displayName", t.role,a.is_active AS "isActive"
    FROM public.job_assignments t JOIN public.accounts a ON a.id=t.account_id
    WHERE t.job_id=$1 AND t.unassigned_at IS NULL ORDER BY a.id`, [job.id]);
  return { ...base, supervisor: members.find(a => a.role === 'supervisor')!, technicians: members.filter(a => a.role === 'technician') };
}
