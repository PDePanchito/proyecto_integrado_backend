import { randomInt, randomUUID } from 'node:crypto';
import { Account } from '../../dist/auth/account.entity.js';
import { Client } from '../../dist/clients/client.entity.js';
import { Party } from '../../dist/parties/party.entity.js';
import { Job } from '../../dist/jobs/job.entity.js';
import { JobAssignment } from '../../dist/jobs/job-assignment.entity.js';

const originalClients = new Map();

// Complete fixtures obey the same deferred constraints as production writes.
export async function completeJob(manager, fields = {}, team = {}) {
  return manager.transaction(async tx => {
    const supervisor = team.supervisorId ? { id: team.supervisorId } : await tx.save(Account, {
      username: 'd3-fixture-' + randomUUID(), displayName: 'Supervisor ficticio', role: 'supervisor',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$ZGVtb25vbmNl$ZGVtb3RhZw',
    });
    let clientId = fields.clientId;
    if (!clientId) {
      const party = await tx.save(Party, { rut: `${randomInt(10000000, 100000000)}-K`, legalName: 'Cliente ficticio', businessLine: 'Pruebas' });
      const client = await tx.save(Client, { partyId: party.id, addressLine: 'Dirección ficticia', addressCommune: 'Chillán',
        addressRegion: 'Ñuble', contactName: 'Contacto ficticio', contactEmail: 'demo@example.test' });
      clientId = client.id;
    }
    const job = await tx.save(Job, { jobCode: randomUUID().toUpperCase(), name: 'Obra ficticia', location: 'Lugar ficticio',
      startDate: '2026-01-01', endDate: '2026-12-31', ...fields, clientId });
    await tx.insert(JobAssignment, [{ jobId: job.id, accountId: supervisor.id, role: 'supervisor', assignedBy: team.actorId ?? supervisor.id },
      ...(team.technicianIds ?? []).map(accountId => ({ jobId: job.id, accountId, role: 'technician', assignedBy: team.actorId ?? supervisor.id }))]);
    originalClients.set(job.id, clientId);
    return job;
  });
}

// Test teardown only: remove disposable append-only histories after consumers have been removed.
export async function removeJobs(manager, ids) {
  if (!ids.length) return;
  const clients = await manager.query('SELECT client_id FROM public.jobs WHERE id=ANY($1::int[])', [ids]);
  for (const id of ids) {
    if (originalClients.has(id)) clients.push({ client_id: originalClients.get(id) });
    originalClients.delete(id);
  }
  const accounts = await manager.query(`SELECT DISTINCT a.id FROM public.accounts a JOIN public.job_assignments t ON t.account_id=a.id
    WHERE t.job_id=ANY($1::int[]) AND a.username LIKE 'd3-fixture-%'`, [ids]);
  await manager.query('DELETE FROM public.job_create_receipts WHERE job_id=ANY($1::int[])', [ids]);
  await manager.query('ALTER TABLE public.job_assignments DISABLE TRIGGER job_assignment_history');
  await manager.query('DELETE FROM public.job_assignments WHERE job_id=ANY($1::int[])', [ids]);
  await manager.query('DELETE FROM public.jobs WHERE id=ANY($1::int[])', [ids]);
  await manager.query('SET CONSTRAINTS ALL IMMEDIATE');
  await manager.query('SET CONSTRAINTS ALL DEFERRED');
  await manager.query('ALTER TABLE public.job_assignments ENABLE TRIGGER job_assignment_history');
  for (const { client_id } of clients) {
    const deleted = await manager.query(`DELETE FROM public.clients c WHERE c.id=$1 AND NOT EXISTS(SELECT 1 FROM public.jobs WHERE client_id=c.id) RETURNING party_id`, [client_id]);
    for (const { party_id } of deleted) await manager.query('DELETE FROM public.parties p WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM public.suppliers WHERE party_id=p.id)', [party_id]);
  }
  for (const { id } of accounts) await manager.query('DELETE FROM public.accounts WHERE id=$1', [id]);
}
