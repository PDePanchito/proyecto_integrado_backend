import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { type AuditEvent, auditEventSchema } from './audit-event';
import { AuditError } from './audit.error';

function validate(input: AuditEvent) {
  const event = auditEventSchema.safeParse(input);
  if (!event.success) throw new AuditError('AUDIT_INVALID_EVENT');
  return event.data;
}

@Injectable()
export class AuditOutboxService {
  async insert(manager: EntityManager, input: AuditEvent): Promise<void> {
    const event = validate(input);
    await manager.query('INSERT INTO public.audit_outbox (event_id, payload) VALUES ($1, $2::jsonb)',
      [event.eventId, JSON.stringify(event)]);
  }

  async insertMany(manager: EntityManager, events: AuditEvent[]): Promise<void> {
    if (!events.length) return;
    const batch = events.map(validate);
    await manager.query(`INSERT INTO public.audit_outbox (event_id, payload)
      SELECT (payload->>'eventId')::uuid, payload FROM jsonb_array_elements($1::jsonb) AS events(payload)`,
      [JSON.stringify(batch)]);
  }
}
