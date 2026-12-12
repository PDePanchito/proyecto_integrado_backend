import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type EntityManager, type EntityTarget, type ObjectLiteral } from 'typeorm';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { Account } from '../auth/account.entity';
import { activeSession } from '../auth/active-session';
import { AuthError } from '../auth/auth.error';
import { AuthService } from '../auth/auth.service';
import type { SessionIdentity } from '../auth/session-token';
import { DatabaseService } from '../database/database.service';
import { Item } from '../items/item.entity';
import { Job } from '../jobs/job.entity';
import { Supplier } from '../suppliers/supplier.entity';
import { Warehouse } from '../warehouses/warehouse.entity';
import { InventoryMovement } from './inventory-movement.entity';
import { InventoryMovementLine } from './inventory-movement-line.entity';
import { InventoryCount } from './inventory-count.entity';
import { InventoryReversalRequest } from './inventory-reversal-request.entity';
import { InventoryBalance } from './inventory-balance.entity';
import { InventoryError } from './inventory.error';
import * as input from './inventory-input';
import { countView, countViews, movementView, movementViews, reversalRecordView, reversalView, withMovementAuthor } from './inventory-view';
import { lockIdempotency, storeIdempotency, type MutationResult } from './inventory-idempotency';

type Operation = 'read' | 'warehouse' | 'management';
export type Mutation = 'movement' | 'reversal' | 'reversalDecision' | 'count' | 'countDecision';
export type Read = 'movements' | 'movement' | 'reversals' | 'counts' | 'count' | 'balances' | 'lookups';
type Line = { itemId: number; unit: 'UN' | 'M'; quantity: string; unitCost: string;
  stockSign: 1 | -1; deliveredSign: -1 | 0 | 1; reversesLineId?: number };
function permissions(role: string, operation: Operation) {
  if (operation === 'read' ? !['warehouse', 'management'].includes(role) : role !== operation) throw new AuthError('FORBIDDEN');
}
function pathId(raw?: string) {
  if (!raw || !/^[1-9]\d{0,9}$/.test(raw) || Number(raw) > 2147483647) throw new AuthError('NOT_FOUND');
  return Number(raw);
}
async function requireRow<T extends ObjectLiteral>(manager: EntityManager, entity: EntityTarget<T>, id: number, lock = false): Promise<T> {
  const row = await manager.getRepository(entity).createQueryBuilder('r').where('r.id = :id', { id })
    .setLock(lock ? 'pessimistic_write' : 'pessimistic_read').getOne();
  if (!row) throw new AuthError('NOT_FOUND');
  return row;
}
async function requireExists<T extends ObjectLiteral>(manager: EntityManager, entity: EntityTarget<T>, id: number) {
  if (!await manager.getRepository(entity).createQueryBuilder('r').where('r.id = :id', { id }).getExists()) {
    throw new AuthError('NOT_FOUND');
  }
}
function integerQuantity(unit: string, quantity: string, field: string) {
  if (unit === 'UN' && /[1-9]/.test(quantity.split('.')[1] ?? '')) input.invalid(field, 'OUT_OF_RANGE');
}

@Injectable()
export class InventoryService {
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService,
    private readonly outbox: AuditOutboxService) {}

  private auditEvent(actorId: number) {
    return { eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'user' as const, userId: actorId },
      module: 'inventory' as const, outcome: 'success' as const };
  }

  private async authorize(identity: SessionIdentity | null, operation: Operation) {
    const { user } = await this.auth.session(identity, false);
    permissions(user.role, operation);
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    return { identity, user };
  }
  private async revalidate(manager: EntityManager, identity: SessionIdentity, operation: Operation) {
    const account = await manager.findOne(Account, { where: { id: identity.accountId }, lock: { mode: 'pessimistic_read' } });
    const { user } = await activeSession(manager, identity, account, false);
    permissions(user.role, operation);
    return user;
  }
  async immutable(identity: SessionIdentity | null) {
    await this.authorize(identity, 'read');
    throw new InventoryError('MOVEMENT_IMMUTABLE');
  }

  async createFirstWarehouse(identity: SessionIdentity | null, key: unknown, body: unknown, query: unknown) {
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    const db = await this.database.get();
    return db.transaction('READ COMMITTED', async manager => {
      const user = await this.revalidate(manager, identity, 'management');
      input.emptyQuery(query);
      input.keyInput(key);
      const { name } = input.warehouseInput(body);

      // Every first-warehouse request contends on this lock, regardless of actor or key.
      await manager.query("SELECT pg_advisory_xact_lock(hashtext('inventory.first_warehouse')::bigint)");
      await this.revalidate(manager, identity, 'management');
      const existing = await manager.find(Warehouse, { take: 2 });
      if (existing.length > 0) {
        const [warehouse] = existing;
        if (existing.length === 1 && warehouse.name === name) return { status: 200, body: warehouse };
        throw new InventoryError('WAREHOUSE_ALREADY_INITIALIZED');
      }

      const [warehouse] = await manager.query<Warehouse[]>('INSERT INTO public.warehouses (name) VALUES ($1) RETURNING id, name', [name]);
      await this.outbox.insert(manager, { ...this.auditEvent(user.id), action: 'warehouse.create', entity: 'warehouse',
        recordId: warehouse.id, details: {} });
      await this.revalidate(manager, identity, 'management');
      return { status: 201, body: warehouse };
    });
  }

  async read(identity: SessionIdentity | null, kind: Read, query: unknown, rawId?: string) {
    const { user } = await this.authorize(identity, 'read');
    const costs = user.role === 'management';
    const db = await this.database.get();
    // One snapshot for list totals, headers, and lines.
    return db.transaction('REPEATABLE READ', async manager => {
      if (kind === 'movement' || kind === 'count') {
        input.emptyQuery(query);
        const id = pathId(rawId);
        return kind === 'movement' ? movementView(manager, id, costs) : countView(manager, id);
      }
      if (kind === 'lookups') return this.lookups(manager, input.lookupsQuery(query), costs);
      if (kind === 'balances') return this.balances(manager, input.balancesQuery(query), costs);
      if (kind === 'movements') {
        const q = input.movementsQuery(query);
        const builder = manager.createQueryBuilder(InventoryMovement, 'm');
        if (q.warehouseId) builder.andWhere('m.warehouse_id=:warehouseId', q);
        if (q.jobId) builder.andWhere('m.job_id=:jobId', q);
        if (q.type) builder.andWhere('m.type=:type', q);
        if (q.itemId) builder.andWhere(`EXISTS (SELECT 1 FROM public.inventory_movement_lines l WHERE l.movement_id=m.id AND l.item_id=:itemId)`, q);
        const total = await builder.getCount();
        // The author join is to-one, so SQL can paginate without multiplying movement headers.
        const rows = await withMovementAuthor(builder).orderBy('m.created_at', 'DESC').addOrderBy('m.id', 'DESC')
          .limit(q.limit).offset(q.offset).getMany();
        const items = await movementViews(manager, rows, costs);
        return { items, total, limit: q.limit, offset: q.offset };
      }
      if (kind === 'reversals') {
        const q = input.reversalsQuery(query);
        const builder = manager.createQueryBuilder(InventoryReversalRequest, 'r');
        if (q.movementId) builder.andWhere('r.movement_id=:movementId', q);
        if (q.status) builder.andWhere('r.status=:status', q);
        const [rows, total] = await builder.orderBy('r.requested_at', 'DESC').addOrderBy('r.id', 'DESC').take(q.limit).skip(q.offset).getManyAndCount();
        return { items: rows.map(reversalRecordView), total, limit: q.limit, offset: q.offset };
      }
      const q = input.countsQuery(query);
      const builder = manager.createQueryBuilder(InventoryCount, 'c');
      if (q.warehouseId) builder.andWhere('c.warehouse_id=:warehouseId', q);
      if (q.itemId) builder.andWhere('c.item_id=:itemId', q);
      if (q.status) builder.andWhere('c.status=:status', q);
      const [rows, total] = await builder.orderBy('c.recorded_at', 'DESC').addOrderBy('c.id', 'DESC').take(q.limit).skip(q.offset).getManyAndCount();
      return { items: await countViews(manager, rows), total, limit: q.limit, offset: q.offset };
    });
  }

  async mutate(identity: SessionIdentity | null, kind: Mutation, path: string, key: unknown, body: unknown, query: unknown, rawId?: string) {
    const operation = kind.endsWith('Decision') ? 'management' : 'warehouse';
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    const db = await this.database.get();
    return db.transaction(async manager => {
      const user = await this.revalidate(manager, identity, operation);
      input.emptyQuery(query);
      const id = ['reversal', 'reversalDecision', 'countDecision'].includes(kind) ? pathId(rawId) : null;
      const uuid = input.keyInput(key);
      const op = `POST ${path}`;
      const { hash, replay } = await lockIdempotency(manager, user.id, uuid, op, body);
      if (replay) {
        await this.revalidate(manager, identity, operation);
        return replay;
      }
      // Business writes, audit events, and the idempotent response share this transaction.
      let result: MutationResult;
      if (kind === 'movement') result = await this.createMovement(manager, user.id, input.movementInput(body));
      else if (kind === 'reversal') result = await this.requestReversal(manager, user.id, id!, input.reversalInput(body).reason);
      else if (kind === 'count') result = await this.createCount(manager, user.id, input.countInput(body));
      else if (kind === 'reversalDecision') result = await this.decideReversal(manager, user.id, id!, input.decisionInput(body));
      else result = await this.decideCount(manager, user.id, id!, input.decisionInput(body));
      // Recheck the idle deadline after any wait on business locks, without extending activity.
      await this.revalidate(manager, identity, operation);
      await storeIdempotency(manager, user.id, uuid, op, hash, result);
      return result;
    });
  }

  private async lookups(manager: EntityManager, q: ReturnType<typeof input.lookupsQuery>, costs: boolean) {
    let sql: string;
    let table: string;
    if (q.kind === 'items') {
      table = 'items';
      sql = `SELECT id, item_code AS "itemCode", name, unit, is_active AS "isActive"
        ${costs ? ', current_list_price AS "currentListPrice"' : ''} FROM public.items ORDER BY id DESC`;
    } else if (q.kind === 'jobs') {
      table = 'jobs';
      sql = 'SELECT id, job_code AS "jobCode", name, status FROM public.jobs ORDER BY id DESC';
    } else if (q.kind === 'suppliers') {
      table = 'suppliers';
      sql = `SELECT s.id, s.supplier_code AS "supplierCode", p.legal_name AS "legalName", s.is_active AS "isActive"
        FROM public.suppliers s JOIN public.parties p ON p.id=s.party_id ORDER BY s.id DESC`;
    } else {
      table = 'warehouses';
      sql = 'SELECT id, name FROM public.warehouses ORDER BY id DESC';
    }
    const [{ total }] = await manager.query(`SELECT count(*)::integer AS total FROM public.${table}`);
    const items = await manager.query(sql + ' LIMIT $1 OFFSET $2', [q.limit, q.offset]);
    return { items, total, limit: q.limit, offset: q.offset };
  }

  private async balances(manager: EntityManager, q: ReturnType<typeof input.balancesQuery>, costs: boolean) {
    await requireExists(manager, Warehouse, q.warehouseId);
    if (q.jobId) await requireExists(manager, Job, q.jobId);
    if (q.itemId) await requireExists(manager, Item, q.itemId);
    if (q.itemCode && !await manager.existsBy(Item, { itemCode: q.itemCode })) throw new AuthError('NOT_FOUND');
    const builder = manager.createQueryBuilder(Item, 'i')
      .leftJoin(InventoryBalance, 'b', 'b.item_id=i.id AND b.warehouse_id=:warehouseId', q);
    if (q.itemId) builder.andWhere('i.id=:itemId', q);
    if (q.itemCode) builder.andWhere('i.item_code=:itemCode', q);
    const total = await builder.getCount();
    builder.select(['i.id AS "itemId"', 'i.item_code AS "itemCode"', 'i.name AS name', 'i.unit AS unit',
      ':warehouseId::integer AS "warehouseId"', "COALESCE(b.quantity, 0::numeric(18,3))::text AS quantity", "COALESCE(b.version, 0)::text AS version"]);
    if (costs) builder.addSelect('i.current_list_price', 'currentListPrice');
    if (q.jobId) builder.addSelect(`COALESCE((SELECT j.quantity FROM public.inventory_job_balances j
      WHERE j.item_id=i.id AND j.job_id=:jobId),0::numeric(18,3))::text`, 'netDelivered');
    const items = await builder.orderBy('i.id', 'DESC').limit(q.limit).offset(q.offset).getRawMany();
    return { items, total, limit: q.limit, offset: q.offset };
  }

  private async lockItems(manager: EntityManager, ids: number[], ordinary = false) {
    const rows: Item[] = [];
    for (const id of [...ids].sort((a, b) => a - b)) {
      const row = await requireRow(manager, Item, id, true);
      if (ordinary && !row.isActive) input.invalid('lines.' + ids.indexOf(id) + '.itemId', 'OUT_OF_RANGE');
      rows.push(row);
    }
    return new Map(rows.map(row => [row.id, row]));
  }
  private async lockBalances(manager: EntityManager, warehouseId: number, ids: number[], jobId: number | null = null) {
    const sorted = [...ids].sort((a, b) => a - b);
    for (const itemId of sorted) {
      await manager.query(`INSERT INTO public.inventory_balances (warehouse_id,item_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [warehouseId, itemId]);
      await manager.query('SELECT quantity,version FROM public.inventory_balances WHERE warehouse_id=$1 AND item_id=$2 FOR UPDATE', [warehouseId, itemId]);
    }
    if (jobId) for (const itemId of sorted) {
      await manager.query(`INSERT INTO public.inventory_job_balances (job_id,item_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [jobId, itemId]);
      await manager.query('SELECT quantity FROM public.inventory_job_balances WHERE job_id=$1 AND item_id=$2 FOR UPDATE', [jobId, itemId]);
    }
  }
  private async applyBalances(manager: EntityManager, warehouseId: number, jobId: number | null, lines: Line[], reversal = false) {
    for (const line of [...lines].sort((a, b) => a.itemId - b.itemId)) {
      const [check] = await manager.query(`SELECT quantity + $3::numeric * $4 >= 0 AS valid,
        quantity + $3::numeric * $4 < 1000000000000000::numeric AS fits
        FROM public.inventory_balances WHERE warehouse_id=$1 AND item_id=$2`, [warehouseId, line.itemId, line.quantity, line.stockSign]);
      if (!check.valid) throw new InventoryError(reversal ? 'REVERSAL_NOT_ALLOWED' : 'INSUFFICIENT_STOCK');
      if (!check.fits) input.invalid('quantity', 'OUT_OF_RANGE');
      if (jobId && line.deliveredSign) {
        const [job] = await manager.query(`SELECT quantity + $3::numeric * $4 >= 0 AS valid,
          quantity + $3::numeric * $4 < 1000000000000000::numeric AS fits
          FROM public.inventory_job_balances WHERE job_id=$1 AND item_id=$2`, [jobId, line.itemId, line.quantity, line.deliveredSign]);
        if (!job.valid) throw new InventoryError(reversal ? 'REVERSAL_NOT_ALLOWED' : 'EXCESS_RETURN');
        if (!job.fits) input.invalid('quantity', 'OUT_OF_RANGE');
        await manager.query(`UPDATE public.inventory_job_balances SET quantity=quantity + $3::numeric * $4 WHERE job_id=$1 AND item_id=$2`,
          [jobId, line.itemId, line.quantity, line.deliveredSign]);
      }
      await manager.query(`UPDATE public.inventory_balances SET quantity=quantity + $3::numeric * $4, version=version+1 WHERE warehouse_id=$1 AND item_id=$2`,
        [warehouseId, line.itemId, line.quantity, line.stockSign]);
    }
  }
  private async insertMovement(manager: EntityManager, fields: Partial<InventoryMovement>, lines: Line[]) {
    const row = manager.create(InventoryMovement, { ...fields, lineCount: lines.length });
    await manager.insert(InventoryMovement, row);
    for (const [index, line] of lines.entries()) await manager.insert(InventoryMovementLine,
      { ...line, movementId: row.id, lineNumber: index + 1 });
    await this.outbox.insert(manager, { ...this.auditEvent(row.authorId), action: 'movement.create', entity: 'movement',
      recordId: row.id, details: { type: row.type, warehouseId: row.warehouseId, jobId: row.jobId ?? null,
        reversesId: row.reversesId ?? null, countId: row.countId ?? null, lineCount: row.lineCount } });
    return row.id;
  }
  private async createMovement(manager: EntityManager, actorId: number, value: input.MovementInput): Promise<MutationResult> {
    await requireRow(manager, Warehouse, value.warehouseId);
    if (value.type === 'ingreso_compra') {
      const supplier = await requireRow(manager, Supplier, value.supplierId, true);
      if (!supplier.isActive) input.invalid('supplierId', 'OUT_OF_RANGE');
    }
    const jobId = 'jobId' in value ? value.jobId : null;
    if (jobId && (await requireRow(manager, Job, jobId, true)).status !== 'en_proceso') throw new InventoryError('JOB_CLOSED');
    const ids = value.lines.map(line => line.itemId);
    const items = await this.lockItems(manager, ids, true);
    const lines: Line[] = value.lines.map((line, index) => {
      const item = items.get(line.itemId)!;
      integerQuantity(item.unit, line.quantity, `lines.${index}.quantity`);
      if (!('unitCost' in line) && !/[1-9]/.test(item.currentListPrice)) input.invalid(`lines.${index}.itemId`, 'OUT_OF_RANGE');
      return { itemId: item.id, unit: item.unit, quantity: line.quantity,
        unitCost: 'unitCost' in line ? line.unitCost : item.currentListPrice,
        stockSign: ['ingreso_compra', 'devolucion_obra'].includes(value.type) ? 1 : -1,
        deliveredSign: value.type === 'egreso_obra' ? 1 : value.type === 'devolucion_obra' ? -1 : 0 };
    });
    await this.lockBalances(manager, value.warehouseId, ids, jobId);
    await this.applyBalances(manager, value.warehouseId, jobId, lines);
    if (value.type === 'ingreso_compra') for (const line of lines) await manager.query(
      `UPDATE public.items SET current_list_price=$2::numeric, version=version+1
        WHERE id=$1 AND current_list_price IS DISTINCT FROM $2::numeric`, [line.itemId, line.unitCost]);
    const id = await this.insertMovement(manager, { type: value.type, warehouseId: value.warehouseId, authorId: actorId,
      occurredAt: new Date(value.occurredAt), jobId, supplierId: value.type === 'ingreso_compra' ? value.supplierId : null,
      documentNumber: value.type === 'ingreso_compra' ? value.documentNumber : null,
      purchaseOrderReference: value.type === 'ingreso_compra' ? value.purchaseOrderReference ?? null : null,
      reason: value.type === 'merma' ? value.reason : null }, lines);
    return { status: 201, location: `/api/inventory/movements/${id}`, body: await movementView(manager, id, false), movementId: id };
  }

  private async requestReversal(manager: EntityManager, actorId: number, id: number, reason: string): Promise<MutationResult> {
    const movement = await requireRow(manager, InventoryMovement, id, true);
    if (movement.type === 'reversa') throw new InventoryError('REVERSAL_NOT_ALLOWED');
    if (await manager.existsBy(InventoryMovement, { reversesId: id })) throw new InventoryError('ALREADY_DECIDED');
    if (await manager.existsBy(InventoryReversalRequest, { movementId: id, status: 'pending' })) throw new InventoryError('REVERSAL_PENDING');
    // D12: movement -> request (when present) -> job. Closed jobs still allow reversals.
    if (movement.jobId) await requireRow(manager, Job, movement.jobId, true);
    const row = manager.create(InventoryReversalRequest, { movementId: id, reason, requestedBy: actorId });
    await manager.insert(InventoryReversalRequest, row);
    await this.outbox.insert(manager, { ...this.auditEvent(actorId), action: 'reversal.request', entity: 'reversal_request',
      recordId: row.id, details: { movementId: id, status: 'pending' } });
    return { status: 201, location: null, body: await reversalView(manager, row.id), reversalRequestId: row.id };
  }
  private async decideReversal(manager: EntityManager, actorId: number, id: number, value: input.DecisionInput): Promise<MutationResult> {
    // Read the immutable target first, then lock movement before request on every reversal path.
    const snapshot = await manager.findOneBy(InventoryReversalRequest, { id });
    if (!snapshot) throw new AuthError('NOT_FOUND');
    const movement = await requireRow(manager, InventoryMovement, snapshot.movementId, true);
    const request = await requireRow(manager, InventoryReversalRequest, id, true);
    if (request.status !== 'pending') throw new InventoryError('ALREADY_DECIDED');
    // Serialize both rejection and authorization with closure, before reading/changing job facts.
    if (movement.jobId) await requireRow(manager, Job, movement.jobId, true);
    let reversalMovementId: number | null = null;
    if (value.action === 'authorize') {
      if (await manager.existsBy(InventoryMovement, { reversesId: movement.id })) throw new InventoryError('ALREADY_DECIDED');
      if (movement.supplierId) await requireRow(manager, Supplier, movement.supplierId, true);
      const original = await manager.find(InventoryMovementLine, { where: { movementId: movement.id }, order: { lineNumber: 'ASC' } });
      const ids = original.map(line => line.itemId);
      await this.lockItems(manager, ids);
      await this.lockBalances(manager, movement.warehouseId, ids, movement.jobId);
      const lines: Line[] = original.map(line => ({ itemId: line.itemId, unit: line.unit, quantity: line.quantity,
        unitCost: line.unitCost, stockSign: -line.stockSign as 1 | -1, deliveredSign: -line.deliveredSign as -1 | 0 | 1, reversesLineId: line.id }));
      await this.applyBalances(manager, movement.warehouseId, movement.jobId, lines, true);
      reversalMovementId = await this.insertMovement(manager, { type: 'reversa', warehouseId: movement.warehouseId,
        jobId: movement.jobId, reversesId: movement.id, authorId: actorId, occurredAt: new Date(), reason: value.reason }, lines);
    }
    await manager.update(InventoryReversalRequest, id, { status: value.action === 'authorize' ? 'authorized' : 'rejected',
      decidedBy: actorId, decidedAt: () => 'clock_timestamp()', decisionReason: value.reason, reversalMovementId });
    const event = { ...this.auditEvent(actorId), entity: 'reversal_request' as const, recordId: id };
    await this.outbox.insert(manager, reversalMovementId !== null
      ? { ...event, action: 'reversal.authorize', details: { movementId: movement.id, status: 'authorized', reversalMovementId } }
      : { ...event, action: 'reversal.reject', details: { movementId: movement.id, status: 'rejected' } });
    return { status: 200, location: null, body: await reversalView(manager, id), reversalRequestId: id };
  }

  private async createCount(manager: EntityManager, actorId: number, value: input.CountInput): Promise<MutationResult> {
    await requireRow(manager, Warehouse, value.warehouseId);
    const items = await this.lockItems(manager, [value.itemId]);
    const item = items.get(value.itemId)!;
    integerQuantity(item.unit, value.countedQuantity, 'countedQuantity');
    await this.lockBalances(manager, value.warehouseId, [value.itemId]);
    if (await manager.existsBy(InventoryCount, { warehouseId: value.warehouseId, itemId: value.itemId, status: 'pending' })) throw new InventoryError('COUNT_PENDING');
    const [balance] = await manager.query(`SELECT quantity,version::text, quantity=$3::numeric AS equal FROM public.inventory_balances
      WHERE warehouse_id=$1 AND item_id=$2`, [value.warehouseId, value.itemId, value.countedQuantity]);
    if (balance.version !== value.expectedVersion) throw new InventoryError('VERSION_CONFLICT');
    const row = manager.create(InventoryCount, { warehouseId: value.warehouseId, itemId: value.itemId, unit: item.unit,
      expectedQuantity: balance.quantity, countedQuantity: value.countedQuantity, expectedVersion: balance.version,
      recordedBy: actorId, status: balance.equal ? 'closed' : 'pending' });
    await manager.insert(InventoryCount, row);
    await this.outbox.insert(manager, { ...this.auditEvent(actorId), action: 'count.create', entity: 'count', recordId: row.id,
      details: { warehouseId: row.warehouseId, itemId: row.itemId, status: balance.equal ? 'closed' : 'pending' } });
    return { status: 201, location: `/api/inventory/counts/${row.id}`, body: await countView(manager, row.id), countId: row.id };
  }
  private async decideCount(manager: EntityManager, actorId: number, id: number, value: input.DecisionInput): Promise<MutationResult> {
    const count = await requireRow(manager, InventoryCount, id, true);
    if (count.status !== 'pending') throw new InventoryError('ALREADY_DECIDED');
    let adjustmentMovementId: number | null = null;
    if (value.action === 'authorize') {
      const items = await this.lockItems(manager, [count.itemId]);
      await this.lockBalances(manager, count.warehouseId, [count.itemId]);
      const balance = await manager.findOneByOrFail(InventoryBalance, { warehouseId: count.warehouseId, itemId: count.itemId });
      if (balance.version !== count.expectedVersion) throw new InventoryError('VERSION_CONFLICT');
      const [diff] = await manager.query('SELECT abs(difference)::text AS quantity, sign(difference)::integer AS sign FROM public.inventory_counts WHERE id=$1', [id]);
      if (!/[1-9]/.test(items.get(count.itemId)!.currentListPrice)) input.invalid('itemId', 'OUT_OF_RANGE');
      const lines: Line[] = [{ itemId: count.itemId, unit: count.unit, quantity: diff.quantity, stockSign: diff.sign,
        deliveredSign: 0, unitCost: items.get(count.itemId)!.currentListPrice }];
      await this.applyBalances(manager, count.warehouseId, null, lines);
      adjustmentMovementId = await this.insertMovement(manager, { type: 'ajuste_conteo', warehouseId: count.warehouseId, authorId: actorId,
        occurredAt: new Date(), countId: count.id, reason: value.reason }, lines);
    }
    await manager.update(InventoryCount, id, { status: value.action === 'authorize' ? 'authorized' : 'rejected',
      decidedBy: actorId, decidedAt: () => 'clock_timestamp()', decisionReason: value.reason });
    const event = { ...this.auditEvent(actorId), entity: 'count' as const, recordId: id };
    const details = { warehouseId: count.warehouseId, itemId: count.itemId };
    await this.outbox.insert(manager, adjustmentMovementId !== null
      ? { ...event, action: 'count.authorize', details: { ...details, status: 'authorized', adjustmentMovementId } }
      : { ...event, action: 'count.reject', details: { ...details, status: 'rejected' } });
    return { status: 200, location: null, body: await countView(manager, id), countId: id };
  }
}
