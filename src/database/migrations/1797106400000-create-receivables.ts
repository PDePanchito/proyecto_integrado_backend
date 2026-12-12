import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateReceivables1797106400000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.receivable_documents (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        client_id integer NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
        job_id integer REFERENCES public.jobs(id) ON DELETE RESTRICT,
        document_number text NOT NULL CHECK (char_length(document_number) BETWEEN 1 AND 200),
        document_number_key text GENERATED ALWAYS AS (lower(document_number)) STORED,
        amount numeric(18,2) NOT NULL CHECK (amount BETWEEN 0.01 AND 9999999999999999.99),
        due_on date NOT NULL,
        UNIQUE (client_id, document_number_key)
      );
      CREATE INDEX receivable_documents_job_idx ON public.receivable_documents(job_id) WHERE job_id IS NOT NULL;
      CREATE INDEX receivable_documents_due_idx ON public.receivable_documents(due_on,id);

      CREATE TABLE public.receivable_payments (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        document_id integer NOT NULL REFERENCES public.receivable_documents(id) ON DELETE RESTRICT,
        paid_on date NOT NULL,
        amount numeric(18,2) NOT NULL CHECK (amount BETWEEN 0.01 AND 9999999999999999.99),
        reference text NOT NULL CHECK (char_length(reference) BETWEEN 1 AND 200),
        registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        registered_by integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT
      );
      CREATE INDEX receivable_payments_history_idx ON public.receivable_payments(document_id,paid_on DESC,id DESC);

      CREATE TABLE public.receivable_receipts (
        actor_id integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        key uuid NOT NULL,
        operation text NOT NULL CHECK (operation IN ('document.create', 'payment.create')),
        document_id integer NOT NULL REFERENCES public.receivable_documents(id) ON DELETE RESTRICT,
        request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
        response_body jsonb NOT NULL,
        PRIMARY KEY (actor_id,key)
      );
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE public.receivable_receipts, public.receivable_payments, public.receivable_documents');
  }
}
