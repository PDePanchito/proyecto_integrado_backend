import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { type AuditEvent, auditEventSchema } from './audit-event';
import { AuditError } from './audit.error';

@Injectable()
export class AuditOutboxService {
  async insert(manager: EntityManager, input: AuditEvent): Promise<void> {
    const event = auditEventSchema.safeParse(input);
    if (!event.success) throw new AuditError('AUDIT_INVALID_EVENT');
    await manager.query('INSERT INTO public.audit_outbox (event_id, payload) VALUES ($1, $2::jsonb)',
      [event.data.eventId, JSON.stringify(event.data)]);
  }
}
