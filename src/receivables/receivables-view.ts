import type { EntityManager } from 'typeorm';
import { AuthError } from '../auth/auth.error';
import type { documentsQuery, paymentsQuery } from './receivable-input';

type Status = NonNullable<ReturnType<typeof documentsQuery>['status']>;
type Document = { id: number; documentNumber: string; clientId: number; clientName: string;
  jobId: number | null; jobName: string | null; currency: 'CLP'; amount: string;
  paidAmount: string; balance: string; paymentCount: number; dueOn: string; status: Status };
type Payment = { id: number; documentId: number; paidOn: string; amount: string; reference: string;
  registeredAt: string; registeredBy: { id: number; username: string; displayName: string } };
type Page<T> = { items: T[]; total: number };

const documentScope = {
  detail: 'WHERE id=$1',
  page: 'ORDER BY due_on,id LIMIT $1 OFFSET $2',
  all: '',
};

function documentState(scope: keyof typeof documentScope) {
  return `WITH documents AS (
    SELECT id,document_number,client_id,job_id,amount,due_on FROM public.receivable_documents ${documentScope[scope]}
  ), totals AS (
    SELECT p.document_id, SUM(p.amount) AS paid, COUNT(*)::int AS count FROM public.receivable_payments p
    ${scope === 'all' ? '' : 'JOIN documents d ON d.id=p.document_id'} GROUP BY p.document_id
  ), state AS (
    SELECT d.id,d.document_number,d.client_id,d.job_id,d.amount,d.due_on,
      COALESCE(t.paid,0.00) AS paid,COALESCE(t.count,0) AS payment_count,
      CASE WHEN d.amount=t.paid THEN 'paid'
        WHEN d.due_on < (statement_timestamp() AT TIME ZONE 'America/Santiago')::date THEN 'overdue'
        ELSE 'pending' END AS status
    FROM documents d LEFT JOIN totals t ON t.document_id=d.id
  )`;
}

function documentView(source: 'state' | 'page') {
  return `SELECT d.id,d.document_number AS "documentNumber",d.client_id AS "clientId",p.legal_name AS "clientName",
    d.job_id AS "jobId",j.name AS "jobName",'CLP' AS currency,d.amount::text AS amount,d.paid::text AS "paidAmount",
    (d.amount-d.paid)::text AS balance,d.payment_count AS "paymentCount",to_char(d.due_on,'YYYY-MM-DD') AS "dueOn",d.status
    FROM ${source} d JOIN public.clients c ON c.id=d.client_id JOIN public.parties p ON p.id=c.party_id
    LEFT JOIN public.jobs j ON j.id=d.job_id`;
}

export async function receivableDocument(manager: EntityManager, id: number) {
  const [document] = await manager.query<Document[]>(`${documentState('detail')} ${documentView('state')}`, [id]);
  if (!document) throw new AuthError('NOT_FOUND');
  return document;
}

export async function receivableDocuments(manager: EntityManager, { status, limit, offset }: ReturnType<typeof documentsQuery>) {
  // Only a status filter needs balances for documents outside the requested page.
  const projection = status === undefined
    ? `${documentState('page')}, projected AS (${documentView('state')})`
    : `${documentState('all')}, filtered AS (SELECT * FROM state WHERE status=$3),
      page AS (SELECT * FROM filtered ORDER BY due_on,id LIMIT $1 OFFSET $2),
      projected AS (${documentView('page')})`;
  const totalFrom = status === undefined ? 'public.receivable_documents' : 'filtered';
  const [page] = await manager.query<Page<Document>[]>(`${projection}
    SELECT (SELECT COUNT(*)::int FROM ${totalFrom}) AS total,
      COALESCE(jsonb_agg(to_jsonb(projected) ORDER BY projected."dueOn",projected.id),'[]'::jsonb) AS items FROM projected`,
  status === undefined ? [limit, offset] : [limit, offset, status]);
  return { ...page, limit, offset };
}

const paymentView = `p.id,p.document_id AS "documentId",to_char(p.paid_on,'YYYY-MM-DD') AS "paidOn",
  p.amount::text AS amount,p.reference,to_char(p.registered_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "registeredAt",
  jsonb_build_object('id',a.id,'username',a.username,'displayName',a.display_name) AS "registeredBy"`;

export async function receivablePayments(manager: EntityManager, id: number, { limit, offset }: ReturnType<typeof paymentsQuery>) {
  const [row] = await manager.query<{ total: number }[]>(`SELECT (SELECT COUNT(*)::int FROM public.receivable_payments WHERE document_id=$1) AS total
    FROM public.receivable_documents WHERE id=$1`, [id]);
  if (!row) throw new AuthError('NOT_FOUND');
  const items = await manager.query<Payment[]>(`SELECT ${paymentView} FROM public.receivable_payments p
    JOIN public.accounts a ON a.id=p.registered_by WHERE p.document_id=$1 ORDER BY p.paid_on DESC,p.id DESC LIMIT $2 OFFSET $3`,
  [id, limit, offset]);
  return { items, total: row.total, limit, offset };
}

export async function appendReceivablePayment(manager: EntityManager, id: number, amount: string, paidOn: string,
  reference: string, actorId: number) {
  // The caller holds the document lock. Under READ COMMITTED this statement sees all preceding payments.
  const [row] = await manager.query<{ payment: Payment; balance: string }[]>(`WITH remaining AS (
    SELECT d.amount - COALESCE(SUM(p.amount),0.00) AS balance FROM public.receivable_documents d
    LEFT JOIN public.receivable_payments p ON p.document_id=d.id WHERE d.id=$1 GROUP BY d.id
  ), inserted AS (
    INSERT INTO public.receivable_payments (document_id,amount,paid_on,reference,registered_by)
    SELECT $1,$2::numeric,$3::date,$4,$5 FROM remaining WHERE $2::numeric <= remaining.balance
    RETURNING id,document_id,amount,paid_on,reference,registered_by,registered_at
  ), projected AS (
    SELECT ${paymentView} FROM inserted p JOIN public.accounts a ON a.id=p.registered_by
  )
  SELECT to_jsonb(projected) AS payment,(remaining.balance-inserted.amount)::text AS balance
    FROM projected JOIN inserted ON inserted.id=projected.id CROSS JOIN remaining`, [id, amount, paidOn, reference, actorId]);
  return row;
}
