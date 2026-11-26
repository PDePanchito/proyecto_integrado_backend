import { AuditOutboxWorker } from '../../../dist/audit/audit-outbox.worker.js';

export function worker(t, db, append, options = {}) {
  const instance = new AuditOutboxWorker({ get: async () => db }, { append }, { enabled: true, ...options });
  t.after(() => instance.onModuleDestroy());
  return instance;
}
export async function enqueue(db, value) {
  // Make worker fixtures due explicitly: PostgreSQL's default has finer precision than the JS clock.
  await db.query('INSERT INTO public.audit_outbox (event_id, payload, next_attempt_at) VALUES ($1, $2, $3)',
    [value.eventId, JSON.stringify(value), new Date(0)]);
}
