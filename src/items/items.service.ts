import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type EntityManager, QueryFailedError } from 'typeorm';
import { itemAuditFields } from '../audit/audit-event';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { Account } from '../auth/account.entity';
import { activeSession } from '../auth/active-session';
import { AuthError } from '../auth/auth.error';
import { AuthService } from '../auth/auth.service';
import type { SessionIdentity } from '../auth/session-token';
import { DatabaseService } from '../database/database.service';
import { literalLike } from '../http/literal-like';
import { RequestValidationError } from '../http/request-validation.error';
import { createItemInput, itemsQueryInput, patchItemInput, requireStockOrder } from './item-input';
import { itemView } from './item-view';
import { Item } from './item.entity';
import { ItemsError } from './items.error';

type Operation = 'read' | 'write';
function permissions(role: string, operation: Operation) {
  if (role === 'management' || (role === 'warehouse' && operation === 'read')) return;
  throw new AuthError('FORBIDDEN');
}
function itemId(raw: string) {
  if (!/^[1-9]\d{0,9}$/.test(raw) || Number(raw) > 2147483647) throw new AuthError('NOT_FOUND');
  return Number(raw);
}
function mapConstraint(error: unknown): never {
  if (error instanceof QueryFailedError) {
    const driver = error.driverError as { code?: string; constraint?: string };
    if (driver.code === '23505' && driver.constraint === 'items_item_code_key') throw new ItemsError('ITEM_CODE_TAKEN');
    // Historical movement lines pin their original unit through the existing composite FK.
    if (driver.code === '23503' && ['inventory_movement_lines_item_id_unit_fkey', 'inventory_counts_item_id_unit_fkey'].includes(driver.constraint ?? '')) {
      throw new RequestValidationError([{ field: 'unit', code: 'OUT_OF_RANGE' }]);
    }
  }
  throw error;
}

@Injectable()
export class ItemsService {
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService,
    private readonly outbox: AuditOutboxService) {}

  private async authorize(identity: SessionIdentity | null, operation: Operation) {
    const { user } = await this.auth.session(identity, false);
    permissions(user.role, operation);
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    return { identity, role: user.role };
  }
  private async revalidate(manager: EntityManager, identity: SessionIdentity) {
    const account = await manager.findOne(Account, { where: { id: identity.accountId }, lock: { mode: 'pessimistic_read' } });
    const { user } = await activeSession(manager, identity, account, false);
    permissions(user.role, 'write');
  }
  async list(identity: SessionIdentity | null, query: unknown) {
    const { role } = await this.authorize(identity, 'read');
    const { limit, offset, q, isActive } = itemsQueryInput(query);
    const db = await this.database.get();
    return db.transaction('REPEATABLE READ', async manager => {
      const qb = manager.createQueryBuilder(Item, 'i');
      if (q) qb.andWhere('(i.item_code ILIKE :q OR i.name ILIKE :q)', { q: literalLike(q) });
      if (isActive !== undefined) qb.andWhere('i.is_active = :isActive', { isActive });
      const [rows, total] = await qb.orderBy('i.name', 'ASC').addOrderBy('i.id', 'ASC').take(limit).skip(offset).getManyAndCount();
      return { items: rows.map(row => itemView(row, role === 'management')), total, limit, offset };
    });
  }
  async get(identity: SessionIdentity | null, rawId: string) {
    const { role } = await this.authorize(identity, 'read');
    const id = itemId(rawId);
    const db = await this.database.get();
    const row = await db.manager.findOneBy(Item, { id });
    if (!row) throw new AuthError('NOT_FOUND');
    return itemView(row, role === 'management');
  }
  async create(identity: SessionIdentity | null, body: unknown) {
    const { identity: actor } = await this.authorize(identity, 'write');
    const input = createItemInput(body);
    const db = await this.database.get();
    try {
      return await db.transaction(async manager => {
        await this.revalidate(manager, actor);
        const row = await manager.save(Item, manager.create(Item, {
          ...input, location: input.location ?? null, description: input.description ?? null,
        }));
        await this.audit(manager, actor.accountId, null, row);
        return itemView(row, true);
      });
    } catch (error) { mapConstraint(error); }
  }
  async patch(identity: SessionIdentity | null, rawId: string, body: unknown) {
    const { identity: actor } = await this.authorize(identity, 'write');
    const id = itemId(rawId);
    const { expectedVersion, ...input } = patchItemInput(body);
    const db = await this.database.get();
    try {
      return await db.transaction(async manager => {
        const row = await manager.findOne(Item, { where: { id }, lock: { mode: 'pessimistic_write' } });
        await this.revalidate(manager, actor);
        if (!row) throw new AuthError('NOT_FOUND');
        if (expectedVersion !== row.version) throw new ItemsError('VERSION_CONFLICT');
        const next = manager.create(Item, { ...row, ...input });
        requireStockOrder(next);
        if (itemAuditFields.every(field => row[field] === next[field])) return itemView(row, true);
        await manager.update(Item, id, { ...input, version: row.version + 1 });
        const saved = await manager.findOneByOrFail(Item, { id });
        await this.audit(manager, actor.accountId, row, saved);
        return itemView(saved, true);
      });
    } catch (error) { mapConstraint(error); }
  }
  private async audit(manager: EntityManager, actorId: number, before: Item | null, after: Item) {
    const event = {
      eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user' as const, userId: actorId },
      module: 'items' as const, entity: 'item' as const, recordId: after.id, outcome: 'success' as const,
    };
    if (!before) {
      await this.outbox.insert(manager, { ...event, action: 'item.create', details: { version: after.version } });
    } else {
      await this.outbox.insert(manager, { ...event, action: 'item.update', details: {
        versionBefore: before.version, versionAfter: after.version,
        changedFields: itemAuditFields.filter(field => before[field] !== after[field]),
      } });
    }
  }
}
