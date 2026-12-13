import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreatePayables1797279200000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.payable_documents (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        supplier_id integer NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
        document_number text NOT NULL CHECK (char_length(document_number) BETWEEN 1 AND 200),
        document_number_key text GENERATED ALWAYS AS (upper(btrim(document_number))) STORED,
        amount numeric(18,2) NOT NULL CHECK (amount BETWEEN 0.01 AND 9999999999999999.99),
        due_on date NOT NULL,
        UNIQUE (supplier_id, document_number_key)
      );
      CREATE INDEX payable_documents_due_idx ON public.payable_documents(due_on,id);

      CREATE TABLE public.payable_payments (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        document_id integer NOT NULL REFERENCES public.payable_documents(id) ON DELETE RESTRICT,
        paid_on date NOT NULL,
        amount numeric(18,2) NOT NULL CHECK (amount BETWEEN 0.01 AND 9999999999999999.99),
        reference text NOT NULL CHECK (char_length(reference) BETWEEN 1 AND 200),
        registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        registered_by integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT
      );
      CREATE INDEX payable_payments_history_idx ON public.payable_payments(document_id,paid_on DESC,id DESC);

      CREATE TABLE public.payable_receipts (
        actor_id integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        key uuid NOT NULL,
        operation text NOT NULL CHECK (operation IN ('document.create', 'payment.create')),
        document_id integer NOT NULL REFERENCES public.payable_documents(id) ON DELETE RESTRICT,
        request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
        response_body jsonb NOT NULL,
        PRIMARY KEY (actor_id,key)
      );
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE public.payable_receipts, public.payable_payments, public.payable_documents');
  }
}
