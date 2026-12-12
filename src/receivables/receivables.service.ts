import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import type { AuditEvent } from '../audit/audit-event';
import { Account } from '../auth/account.entity';
import { activeSession } from '../auth/active-session';
import { AuthError } from '../auth/auth.error';
import type { SessionIdentity } from '../auth/session-token';
import { Client } from '../clients/client.entity';
import { DatabaseService } from '../database/database.service';
import { Job } from '../jobs/job.entity';
import { jobId, jobKeyInput } from '../jobs/jobs-input';
import { JobsError } from '../jobs/jobs.error';
import { documentInput, documentsQuery, paymentInput, paymentsQuery } from './receivable-input';
import { ReceivablesError } from './receivables.error';
import { appendReceivablePayment, receivableDocument, receivableDocuments, receivablePayments } from './receivables-view';

type Operation = 'document.create' | 'payment.create';
type Audit = Extract<AuditEvent, { module: 'receivables' }>;
type AuditInput<T = Audit> = T extends Audit ? Pick<T, 'action' | 'details'> : never;
type WriteResult<T> = { documentId: number; response: T; audit: AuditInput };

function pathId(raw: string) {
  const id = jobId(raw);
  if (!id) throw new AuthError('NOT_FOUND');
  return id;
}

@Injectable()
export class ReceivablesService {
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
    return this.access(identity, false, manager => receivableDocuments(manager, documentsQuery(query)));
  }

  get(identity: SessionIdentity | null, rawId: string) {
    return this.access(identity, false, manager => receivableDocument(manager, pathId(rawId)));
  }

  payments(identity: SessionIdentity | null, rawId: string, query: unknown) {
    return this.access(identity, false, manager => receivablePayments(manager, pathId(rawId), paymentsQuery(query)));
  }

  create(identity: SessionIdentity | null, body: unknown, keyHeader: unknown) {
    return this.access(identity, true, async (manager, actorId, confirm) => {
      const input = documentInput(body);
      return this.mutate(manager, actorId, keyHeader, 'document.create', null, input, confirm, async () => {
        const job = input.jobId === null ? null : await manager.findOne(Job, {
          where: { id: input.jobId }, lock: { mode: 'pessimistic_write' },
        });
        if (input.jobId !== null && !job) throw new AuthError('NOT_FOUND');
        const client = await manager.findOne(Client, { where: { id: input.clientId }, lock: { mode: 'pessimistic_write' } });
        await confirm();
        if (!client) throw new AuthError('NOT_FOUND');
        if (client.deletedAt) throw new ReceivablesError('CLIENT_INACTIVE');
        if (job && job.clientId !== client.id) throw new ReceivablesError('JOB_CLIENT_MISMATCH');

        const [inserted] = await manager.query<{ id: number }[]>(`INSERT INTO public.receivable_documents
          (client_id,job_id,document_number,amount,due_on) VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (client_id,document_number_key) DO NOTHING RETURNING id`,
        [client.id, input.jobId, input.documentNumber, input.amount, input.dueOn]);
        if (!inserted) throw new ReceivablesError('DOCUMENT_NUMBER_DUPLICATE');
        return { documentId: inserted.id, response: await receivableDocument(manager, inserted.id),
          audit: { action: 'receivable.create', details: { jobId: input.jobId } } };
      });
    });
  }

  pay(identity: SessionIdentity | null, rawId: string, body: unknown, keyHeader: unknown) {
    return this.access(identity, true, async (manager, actorId, confirm) => {
      const id = pathId(rawId), input = paymentInput(body);
      return this.mutate(manager, actorId, keyHeader, 'payment.create', id, input, confirm, async () => {
        const [document] = await manager.query<{ jobId: number | null }[]>(
          'SELECT job_id AS "jobId" FROM public.receivable_documents WHERE id=$1 FOR UPDATE', [id]);
        await confirm();
        if (!document) throw new AuthError('NOT_FOUND');
        const receipt = await appendReceivablePayment(manager, id, input.amount, input.paidOn, input.reference, actorId);
        if (!receipt) throw new ReceivablesError('PAYMENT_EXCEEDS_BALANCE');
        return { documentId: id, response: receipt,
          audit: { action: 'receivable.payment', details: { jobId: document.jobId, paymentId: receipt.payment.id } } };
      });
    });
  }

  private async mutate<T>(manager: EntityManager, actorId: number, keyHeader: unknown, operation: Operation,
    target: number | null, input: object, confirm: () => Promise<void>, write: () => Promise<WriteResult<T>>) {
    const key = jobKeyInput(keyHeader);
    // The schemas produce normalized values with fixed key order. Include the operation and path target.
    const hash = createHash('sha256').update(JSON.stringify([operation, target, input])).digest('hex');
    await manager.query("SELECT pg_advisory_xact_lock(hashtext('receivables:' || $1::text),hashtext($2))", [actorId, key]);
    await confirm();
    const [receipt] = await manager.query<{ operation: Operation; request_hash: string; response_body: T }[]>(`SELECT
      operation,request_hash,response_body FROM public.receivable_receipts WHERE actor_id=$1 AND key=$2`, [actorId, key]);
    if (receipt) {
      if (receipt.operation !== operation || receipt.request_hash !== hash) throw new JobsError('IDEMPOTENCY_KEY_REUSED');
      return receipt.response_body;
    }

    const result = await write();
    await this.outbox.insert(manager, { ...result.audit, eventId: randomUUID(), occurredAt: new Date(),
      actor: { kind: 'user', userId: actorId }, module: 'receivables', entity: 'receivable', recordId: result.documentId, outcome: 'success' });
    await manager.query(`INSERT INTO public.receivable_receipts (actor_id,key,operation,document_id,request_hash,response_body)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb)`, [actorId, key, operation, result.documentId, hash, JSON.stringify(result.response)]);
    return result.response;
  }
}
