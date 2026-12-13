import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import type { AuditEvent } from '../audit/audit-event';
import { Account } from '../auth/account.entity';
import { activeSession } from '../auth/active-session';
import { AuthError } from '../auth/auth.error';
import type { SessionIdentity } from '../auth/session-token';
import { Supplier } from '../suppliers/supplier.entity';
import { DatabaseService } from '../database/database.service';
import { jobId, jobKeyInput } from '../jobs/jobs-input';
import { JobsError } from '../jobs/jobs.error';
import { documentInput, documentsQuery, paymentInput, paymentsQuery } from './payable-input';
import { PayablesError } from './payables.error';
import { appendPayablePayment, payableDocument, payableDocuments, payablePayments } from './payables-view';

type Operation = 'document.create' | 'payment.create';
type Audit = Extract<AuditEvent, { module: 'payables' }>;
type AuditInput<T = Audit> = T extends Audit ? Pick<T, 'action' | 'details'> : never;
type WriteResult<T> = { documentId: number; response: T; audit: AuditInput };

function pathId(raw: string) {
  const id = jobId(raw);
  if (!id) throw new AuthError('NOT_FOUND');
  return id;
}

@Injectable()
export class PayablesService {
  constructor(private readonly database: DatabaseService, private readonly outbox: AuditOutboxService) {}

  private async access<T>(identity: SessionIdentity | null, write: boolean,
    run: (manager: EntityManager, actorId: number, confirm: () => Promise<void>) => Promise<T>) {
    if (!identity) throw new AuthError('SESSION_REQUIRED');
    const db = await this.database.get();
    return db.transaction(write ? 'READ COMMITTED' : 'REPEATABLE READ', async manager => {
      const account = await manager.findOne(Account, { where: { id: identity.accountId }, lock: { mode: 'pessimistic_read' } });
      const confirm = async () => {
        const session = await activeSession(manager, identity, account, false);
        if (session.user.role !== 'finance') throw new AuthError('FORBIDDEN');
      };
      await confirm();
      const result = await run(manager, identity.accountId, confirm);
      if (write) await confirm();
      return result;
    });
  }

  list(identity: SessionIdentity | null, query: unknown) {
    return this.access(identity, false, manager => payableDocuments(manager, documentsQuery(query)));
  }

  get(identity: SessionIdentity | null, rawId: string) {
    return this.access(identity, false, manager => payableDocument(manager, pathId(rawId)));
  }

  payments(identity: SessionIdentity | null, rawId: string, query: unknown) {
    return this.access(identity, false, manager => payablePayments(manager, pathId(rawId), paymentsQuery(query)));
  }

  create(identity: SessionIdentity | null, body: unknown, keyHeader: unknown) {
    return this.access(identity, true, async (manager, actorId, confirm) => {
      const input = documentInput(body);
      return this.mutate(manager, actorId, keyHeader, 'document.create', null, input, confirm, async () => {
        const supplier = await manager.findOne(Supplier, { where: { id: input.supplierId }, lock: { mode: 'pessimistic_write' } });
        await confirm();
        if (!supplier) throw new AuthError('NOT_FOUND');
        if (!supplier.isActive) throw new PayablesError('SUPPLIER_INACTIVE');

        // D4 takes the same supplier lock before inserting a purchase or its reversal.
        const [invoice] = await manager.query<{ id: number }[]>(`SELECT m.id FROM public.inventory_movements m
          WHERE m.supplier_id=$1 AND m.type='ingreso_compra'
            AND upper(btrim(m.document_number))=upper(btrim($2))
            AND NOT EXISTS (SELECT 1 FROM public.inventory_movements r WHERE r.reverses_id=m.id)
          LIMIT 1`, [supplier.id, input.documentNumber]);
        if (!invoice) throw new AuthError('NOT_FOUND');

        const [inserted] = await manager.query<{ id: number }[]>(`INSERT INTO public.payable_documents
          (supplier_id,document_number,amount,due_on) VALUES ($1,$2,$3,$4)
          ON CONFLICT (supplier_id,document_number_key) DO NOTHING RETURNING id`,
        [supplier.id, input.documentNumber, input.amount, input.dueOn]);
        if (!inserted) throw new PayablesError('DOCUMENT_NUMBER_DUPLICATE');
        return { documentId: inserted.id, response: await payableDocument(manager, inserted.id),
          audit: { action: 'payable.create', details: { supplierId: supplier.id } } };
      });
    });
  }

  pay(identity: SessionIdentity | null, rawId: string, body: unknown, keyHeader: unknown) {
    return this.access(identity, true, async (manager, actorId, confirm) => {
      const id = pathId(rawId), input = paymentInput(body);
      return this.mutate(manager, actorId, keyHeader, 'payment.create', id, input, confirm, async () => {
        const [document] = await manager.query<{ supplierId: number }[]>(
          'SELECT supplier_id AS "supplierId" FROM public.payable_documents WHERE id=$1 FOR UPDATE', [id]);
        await confirm();
        if (!document) throw new AuthError('NOT_FOUND');
        const receipt = await appendPayablePayment(manager, id, input.amount, input.paidOn, input.reference, actorId);
        if (!receipt) throw new PayablesError('PAYMENT_EXCEEDS_BALANCE');
        return { documentId: id, response: receipt,
          audit: { action: 'payable.payment', details: { supplierId: document.supplierId, paymentId: receipt.payment.id } } };
      });
    });
  }

  private async mutate<T>(manager: EntityManager, actorId: number, keyHeader: unknown, operation: Operation,
    target: number | null, input: object, confirm: () => Promise<void>, write: () => Promise<WriteResult<T>>) {
    const key = jobKeyInput(keyHeader);
    // The schemas produce normalized values with fixed key order. Include the operation and path target.
    const hash = createHash('sha256').update(JSON.stringify([operation, target, input])).digest('hex');
    await manager.query("SELECT pg_advisory_xact_lock(hashtext('payables:' || $1::text),hashtext($2))", [actorId, key]);
    await confirm();
    const [receipt] = await manager.query<{ operation: Operation; request_hash: string; response_body: T }[]>(`SELECT
      operation,request_hash,response_body FROM public.payable_receipts WHERE actor_id=$1 AND key=$2`, [actorId, key]);
    if (receipt) {
      if (receipt.operation !== operation || receipt.request_hash !== hash) throw new JobsError('IDEMPOTENCY_KEY_REUSED');
      return receipt.response_body;
    }

    const result = await write();
    await this.outbox.insert(manager, { ...result.audit, eventId: randomUUID(), occurredAt: new Date(),
      actor: { kind: 'user', userId: actorId }, module: 'payables', entity: 'payable', recordId: result.documentId, outcome: 'success' });
    await manager.query(`INSERT INTO public.payable_receipts (actor_id,key,operation,document_id,request_hash,response_body)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb)`, [actorId, key, operation, result.documentId, hash, JSON.stringify(result.response)]);
    return result.response;
  }
}
