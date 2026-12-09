import { Injectable } from '@nestjs/common';
import { AuthError } from '../auth/auth.error';
import { AuthService } from '../auth/auth.service';
import type { SessionIdentity } from '../auth/session-token';
import { DatabaseService } from '../database/database.service';
import { type AuditEvent, auditEventId } from './audit-event';
import { AuditError } from './audit.error';
import { AuditService } from './audit.service';
import { AuditHistoryError } from './audit-history.error';
import { auditViews } from './audit-history-view';
import { auditActorsQuery, auditEventsQuery, emptyQuery } from './audit-input';

@Injectable()
export class AuditHistoryService {
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService,
    private readonly audit: AuditService) {}

  // Only management reads the operation history, and every other role is denied before the query is parsed.
  private async authorize(identity: SessionIdentity | null) {
    const { user } = await this.auth.session(identity, false);
    if (user.role !== 'management') throw new AuthError('FORBIDDEN');
  }

  private async storage<T>(work: () => Promise<T>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AuditError) throw new AuditHistoryError('AUDIT_UNAVAILABLE');
      throw error;
    }
  }

  private async views(events: AuditEvent[]) {
    if (!events.length) return [];
    const db = await this.database.get();
    return db.transaction('REPEATABLE READ', manager => auditViews(manager, events));
  }

  async list(identity: SessionIdentity | null, query: unknown) {
    await this.authorize(identity);
    const { limit, offset, ...filter } = auditEventsQuery(query);
    const page = await this.storage(() => this.audit.list(filter, { limit, offset }));
    return { items: await this.views(page.items), total: page.total, limit, offset };
  }

  async get(identity: SessionIdentity | null, rawId: string, query: unknown) {
    await this.authorize(identity);
    emptyQuery(query);
    const id = auditEventId.safeParse(rawId);
    if (!id.success) throw new AuthError('NOT_FOUND');
    const event = await this.storage(() => this.audit.findById(id.data));
    if (!event) throw new AuthError('NOT_FOUND');
    const [view] = await this.views([event]);
    return view;
  }

  async actors(identity: SessionIdentity | null, query: unknown) {
    await this.authorize(identity);
    const { limit, offset } = auditActorsQuery(query);
    const db = await this.database.get();
    return db.transaction('REPEATABLE READ', async manager => {
      const [{ total }] = await manager.query('SELECT count(*)::integer AS total FROM public.accounts');
      const items = await manager.query(`SELECT id, display_name AS "displayName" FROM public.accounts
        ORDER BY display_name, id LIMIT $1 OFFSET $2`, [limit, offset]);
      return { items, total, limit, offset };
    });
  }

  async immutable(identity: SessionIdentity | null) {
    await this.authorize(identity);
    throw new AuditHistoryError('AUDIT_IMMUTABLE');
  }
}
