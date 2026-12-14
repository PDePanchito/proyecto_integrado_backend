import type { EntityManager } from 'typeorm';
import type { AuditEvent } from './audit-event';

type Kind = 'warehouse' | 'movement' | 'job' | 'item' | 'reversal_request' | 'count' | 'client' | 'supplier' | 'account' | 'labor_rate' | 'file' | 'service_sheet' | 'budget' | 'receivable' | 'purchase_order' | 'payable';
type Target = { kind: Kind; id: number };
export type AuditReference = Target & { label: string | null };
type Lookup = 'account' | 'warehouse' | 'movement' | 'job' | 'item';
// A movement can hold up to 100 lines: name the first few items and let details.lineCount tell the rest.
const itemsPerMovement = 3;
const lookups: Record<Lookup, string> = {
  account: 'SELECT id, display_name AS label FROM public.accounts WHERE id = ANY($1::int[])',
  warehouse: 'SELECT id, name AS label FROM public.warehouses WHERE id = ANY($1::int[])',
  movement: 'SELECT id, folio AS label FROM public.inventory_movements WHERE id = ANY($1::int[])',
  job: 'SELECT id, job_code AS label FROM public.jobs WHERE id = ANY($1::int[])',
  item: 'SELECT id, item_code AS label FROM public.items WHERE id = ANY($1::int[])',
};
const lookupOf = (kind: Kind): Lookup | null =>
  (kind === 'account' || kind === 'warehouse' || kind === 'movement' || kind === 'job' || kind === 'item' ? kind : null);
const target = (kind: Kind, id: number | null): Target[] => (id === null ? [] : [{ kind, id }]);
const accounts = (ids: number[]) => ids.map(id => ({ kind: 'account' as const, id }));
// Before/after IDs are often equal (an edit that keeps the client, a reassignment that keeps the supervisor).
const distinct = (list: Target[]) => list.filter((entry, index) =>
  list.findIndex(other => other.kind === entry.kind && other.id === entry.id) === index);

function unhandled(event: never): never {
  throw new Error(`Unhandled audit action ${(event as AuditEvent).action}.`);
}

function targets(event: AuditEvent): { record: Target | null; related: Target[] } {
  switch (event.action) {
    case 'auth.login_succeeded':
    case 'auth.login_failed':
    case 'auth.account_locked':
    case 'auth.logout':
    case 'auth.session_expired':
    case 'auth.account_deactivate':
    case 'auth.account_reactivate':
    case 'auth.password_recovery_issued':
    case 'auth.password_recovery_completed':
    case 'auth.account_change_denied':
      return { record: target('account', event.recordId)[0] ?? null, related: [] };
    case 'payable.create':
    case 'payable.payment':
      return { record: { kind: 'payable', id: event.recordId }, related: target('supplier', event.details.supplierId) };
    case 'receivable.create':
    case 'receivable.payment':
      return { record: { kind: 'receivable', id: event.recordId }, related: target('job', event.details.jobId) };
    case 'purchase_order.create':
      return { record: { kind: 'purchase_order', id: event.recordId }, related: target('supplier', event.details.supplierId) };
    case 'budget.create':
    case 'budget.revise':
    case 'budget.update':
    case 'budget.send':
    case 'budget.approve':
    case 'budget.reject':
    case 'budget.link':
      return { record: { kind: 'budget', id: event.recordId }, related: target('job', event.details.jobId) };
    case 'service_sheet.create':
    case 'service_sheet.correct':
    case 'service_sheet.update':
    case 'service_sheet.submit':
    case 'service_sheet.approve':
      return { record: { kind: 'service_sheet', id: event.recordId }, related: target('job', event.details.jobId) };
    case 'warehouse.create':
      return { record: target('warehouse', event.recordId)[0] ?? null, related: [] };
    case 'movement.create':
      return { record: { kind: 'movement', id: event.recordId }, related: [...target('warehouse', event.details.warehouseId),
        ...target('job', event.details.jobId), ...target('movement', event.details.reversesId), ...target('count', event.details.countId)] };
    case 'reversal.request':
    case 'reversal.reject':
      return { record: { kind: 'reversal_request', id: event.recordId }, related: target('movement', event.details.movementId) };
    case 'reversal.authorize':
      return { record: { kind: 'reversal_request', id: event.recordId },
        related: [...target('movement', event.details.movementId), ...target('movement', event.details.reversalMovementId)] };
    case 'count.create':
    case 'count.reject':
      return { record: { kind: 'count', id: event.recordId },
        related: [...target('warehouse', event.details.warehouseId), ...target('item', event.details.itemId)] };
    case 'count.authorize':
      return { record: { kind: 'count', id: event.recordId }, related: [...target('warehouse', event.details.warehouseId),
        ...target('item', event.details.itemId), ...target('movement', event.details.adjustmentMovementId)] };
    case 'client.create':
    case 'client.update':
    case 'client.contact.update':
    case 'client.delete':
      return { record: { kind: 'client', id: event.recordId }, related: [] };
    case 'item.create':
    case 'item.update':
      return { record: { kind: 'item', id: event.recordId }, related: [] };
    case 'supplier.create':
    case 'supplier.update':
    case 'supplier.contact.update':
      return { record: { kind: 'supplier', id: event.recordId }, related: [] };
    case 'job.create':
      return { record: { kind: 'job', id: event.recordId }, related: distinct([...target('client', event.details.clientId),
        ...accounts([event.details.supervisorId, ...event.details.technicianIds])]) };
    case 'job.update':
      return { record: { kind: 'job', id: event.recordId },
        related: distinct([...target('client', event.details.clientIdBefore), ...target('client', event.details.clientIdAfter)]) };
    case 'job.assign':
      return { record: { kind: 'job', id: event.recordId }, related: distinct(accounts([event.details.supervisorIdBefore,
        event.details.supervisorIdAfter, ...event.details.addedTechnicianIds, ...event.details.removedTechnicianIds])) };
    case 'job.close':
      return { record: { kind: 'job', id: event.recordId }, related: [] };
    case 'labor_rate.create':
      return { record: { kind: 'labor_rate', id: event.recordId }, related: [] };
    case 'file.upload':
    case 'file.attach':
    case 'file.delete':
      return { record: { kind: 'file', id: event.recordId }, related: target('job', event.details.jobId) };
    default:
      return unhandled(event);
  }
}

// Every action is listed so a new event type cannot reach the history without a review of its details.
function details(event: AuditEvent) {
  switch (event.action) {
    case 'client.update':
    case 'client.contact.update':
    case 'supplier.update':
    case 'supplier.contact.update': {
      const { changes, ...transition } = event.details;
      // Before/after values can hold personal or contact data; the history names only the changed fields.
      return { ...transition, changedFields: changes.map(change => change.field) };
    }
    case 'receivable.create':
    case 'receivable.payment':
    case 'payable.create':
    case 'payable.payment':
    case 'purchase_order.create':
    case 'budget.create':
    case 'budget.revise':
    case 'budget.update':
    case 'budget.send':
    case 'budget.approve':
    case 'budget.reject':
    case 'budget.link':
    case 'service_sheet.create':
    case 'service_sheet.correct':
    case 'service_sheet.update':
    case 'service_sheet.submit':
    case 'service_sheet.approve':
    case 'item.create':
    case 'item.update':
    case 'warehouse.create':
    case 'movement.create':
    case 'reversal.request':
    case 'reversal.authorize':
    case 'reversal.reject':
    case 'count.create':
    case 'count.authorize':
    case 'count.reject':
    case 'client.create':
    case 'supplier.create':
    case 'client.delete':
    case 'job.create':
    case 'job.update':
    case 'job.assign':
    case 'job.close':
    case 'labor_rate.create':
    case 'file.upload':
    case 'file.attach':
    case 'file.delete':
    case 'auth.login_succeeded':
    case 'auth.login_failed':
    case 'auth.account_locked':
    case 'auth.logout':
    case 'auth.session_expired':
    case 'auth.account_deactivate':
    case 'auth.account_reactivate':
    case 'auth.password_recovery_issued':
    case 'auth.password_recovery_completed':
    case 'auth.account_change_denied':
      return event.details;
    default:
      return unhandled(event);
  }
}

export async function auditViews(manager: EntityManager, events: AuditEvent[]) {
  const planned = events.map(event => ({ event, ...targets(event) }));
  const owners = events.flatMap(event => (event.action === 'movement.create' ? [event.recordId] : []));
  const lines: { movementId: number; itemId: number }[] = owners.length ? await manager.query(`SELECT movement_id AS "movementId",
    item_id AS "itemId" FROM (SELECT movement_id, item_id, row_number() OVER (PARTITION BY movement_id ORDER BY line_number) AS position
    FROM public.inventory_movement_lines WHERE movement_id = ANY($1::int[])) ranked WHERE position <= $2
    ORDER BY movement_id, position`, [owners, itemsPerMovement]) : [];
  const items = new Map<number, Target[]>();
  for (const line of lines) items.set(line.movementId, [...items.get(line.movementId) ?? [], { kind: 'item', id: line.itemId }]);

  const ids: Record<Lookup, Set<number>> = { account: new Set(), warehouse: new Set(), movement: new Set(), job: new Set(), item: new Set() };
  for (const { event, record, related } of planned) {
    if (event.actor.kind === 'user') ids.account.add(event.actor.userId);
    for (const entry of [record, ...related]) {
      const lookup = entry && lookupOf(entry.kind);
      if (lookup) ids[lookup].add(entry.id);
    }
  }
  for (const line of lines) ids.item.add(line.itemId);
  const labels = {} as Record<Lookup, Map<number, string>>;
  for (const lookup of Object.keys(lookups) as Lookup[]) {
    const rows: { id: number; label: string }[] = ids[lookup].size ? await manager.query(lookups[lookup], [[...ids[lookup]]]) : [];
    labels[lookup] = new Map(rows.map(row => [row.id, row.label]));
  }
  const reference = (entry: Target): AuditReference => {
    const lookup = lookupOf(entry.kind);
    return { ...entry, label: (lookup && labels[lookup].get(entry.id)) ?? null };
  };

  return planned.map(({ event, record, related }) => ({
    id: event.eventId,
    occurredAt: event.occurredAt.toISOString(),
    actor: event.actor.kind === 'system' ? { kind: 'system' as const }
      : { kind: 'user' as const, id: event.actor.userId, displayName: labels.account.get(event.actor.userId) ?? null },
    module: event.module,
    action: event.action,
    entity: event.entity,
    outcome: event.outcome,
    record: record && reference(record),
    related: [...related, ...(event.action === 'movement.create' ? items.get(event.recordId) ?? [] : [])].map(reference),
    details: details(event),
  }));
}
export type AuditEventView = Awaited<ReturnType<typeof auditViews>>[number];
