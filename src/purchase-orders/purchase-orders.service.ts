import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { Account } from '../auth/account.entity';
import { activeSession } from '../auth/active-session';
import { AuthError } from '../auth/auth.error';
import type { SessionIdentity } from '../auth/session-token';
import { DatabaseService } from '../database/database.service';
import { RequestValidationError, type ValidationDetail } from '../http/request-validation.error';
import { jobId } from '../jobs/jobs-input';
import { createPurchaseOrderInput, itemOptionsQueryInput, purchaseOrdersQueryInput } from './purchase-order-input';
import { purchaseOrder, purchaseOrderItemOptions, purchaseOrders } from './purchase-orders-view';

type Operation = 'read' | 'create';

function allowed(role: string, operation: Operation) {
  return role === 'finance' || (operation === 'read' && (role === 'management' || role === 'warehouse'));
}

function pathId(raw: string) {
  const id = jobId(raw);
  if (!id) throw new AuthError('NOT_FOUND');
  return id;
}

@Injectable()
export class PurchaseOrdersService {
  constructor(private readonly database: DatabaseService, private readonly outbox: AuditOutboxService) {}

  // Session and role are checked inside the transaction, before any input is parsed.
  private async access<T>(identity: SessionIdentity | null, operation: Operation,
    run: (manager: EntityManager, actorId: number, prices: boolean, confirm: () => Promise<void>) => Promise<T>) {
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    const db = await this.database.get();
    return db.transaction(operation === 'create' ? 'READ COMMITTED' : 'REPEATABLE READ', async manager => {
      const account = await manager.findOne(Account, { where: { id: identity.accountId }, lock: { mode: 'pessimistic_read' } });
      let role = '';
      const confirm = async () => {
        role = (await activeSession(manager, identity, account, false)).user.role;
        if (!allowed(role, operation)) throw new AuthError('FORBIDDEN');
      };
      await confirm();
      // Bodega never receives prices: the view drops the keys instead of leaving it to the screen.
      const result = await run(manager, identity.accountId, role !== 'warehouse', confirm);
      if (operation === 'create') await confirm();
      return result;
    });
  }

  list(identity: SessionIdentity | null, query: unknown) {
    return this.access(identity, 'read', (manager, _actor, prices) => purchaseOrders(manager, purchaseOrdersQueryInput(query), prices));
  }

  get(identity: SessionIdentity | null, rawId: string) {
    return this.access(identity, 'read', (manager, _actor, prices) => purchaseOrder(manager, pathId(rawId), prices));
  }

  itemOptions(identity: SessionIdentity | null, query: unknown) {
    return this.access(identity, 'create', manager => purchaseOrderItemOptions(manager, itemOptionsQueryInput(query)));
  }

  create(identity: SessionIdentity | null, body: unknown) {
    return this.access(identity, 'create', async (manager, actorId) => {
      const input = createPurchaseOrderInput(body);
      // FOR SHARE makes a concurrent deactivation or D2 unit change wait until this order commits.
      const [supplier] = await manager.query<{ id: number; isActive: boolean }[]>(
        'SELECT id, is_active AS "isActive" FROM public.suppliers WHERE id = $1 FOR SHARE', [input.supplierId]);
      const items = new Map((await manager.query<{ id: number; unit: 'UN' | 'M'; isActive: boolean }[]>(
        'SELECT id, unit, is_active AS "isActive" FROM public.items WHERE id = ANY($1::int[]) ORDER BY id FOR SHARE',
        [input.lines.map(line => line.itemId)])).map(row => [row.id, row]));
      if (!supplier || items.size !== input.lines.length) throw new AuthError('NOT_FOUND');

      const invalid: ValidationDetail[] = [];
      if (!supplier.isActive) invalid.push({ field: 'supplierId', code: 'OUT_OF_RANGE' });
      const units = input.lines.map((line, index) => {
        const item = items.get(line.itemId)!;
        if (!item.isActive) invalid.push({ field: `lines.${index}.itemId`, code: 'OUT_OF_RANGE' });
        if (item.unit === 'UN' && !/^\d+\.000$/.test(line.quantity)) invalid.push({ field: `lines.${index}.quantity`, code: 'OUT_OF_RANGE' });
        return item.unit;
      });
      if (invalid.length) throw new RequestValidationError(invalid);

      // A concurrent create of the same number waits on the unique index and then sees the conflict.
      const [order] = await manager.query<{ id: number }[]>(`INSERT INTO public.purchase_orders
        (order_number, supplier_id, order_date, notes, created_by) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (order_number) DO NOTHING RETURNING id`,
      [input.orderNumber, supplier.id, input.orderDate, input.notes, actorId]);
      if (!order) throw new RequestValidationError([{ field: 'orderNumber', code: 'DUPLICATE' }]);
      await manager.query(`INSERT INTO public.purchase_order_lines
        (purchase_order_id, line_number, item_id, unit, quantity, unit_price)
        SELECT $1, line.n, line.item_id, line.unit, line.quantity, line.unit_price
        FROM unnest($2::int[], $3::text[], $4::numeric[], $5::numeric[]) WITH ORDINALITY
          AS line(item_id, unit, quantity, unit_price, n)`,
      [order.id, input.lines.map(line => line.itemId), units, input.lines.map(line => line.quantity),
        input.lines.map(line => line.unitPrice)]);
      await this.outbox.insert(manager, {
        eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user', userId: actorId },
        module: 'purchase_orders', entity: 'purchase_order', action: 'purchase_order.create', recordId: order.id,
        outcome: 'success', details: { supplierId: supplier.id, lineCount: input.lines.length },
      });
      return purchaseOrder(manager, order.id, true);
    });
  }
}
