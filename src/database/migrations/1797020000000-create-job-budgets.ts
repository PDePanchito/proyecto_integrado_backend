import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateJobBudgets1797020000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.job_budgets (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        job_id integer NOT NULL UNIQUE REFERENCES public.jobs(id) ON DELETE RESTRICT,
        client_id integer NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
        linked_version_id integer
      );
      CREATE TABLE public.job_budget_versions (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        budget_id integer NOT NULL REFERENCES public.job_budgets(id) ON DELETE RESTRICT,
        number integer NOT NULL CHECK (number > 0),
        version integer NOT NULL DEFAULT 1 CHECK (version > 0),
        status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'approved', 'rejected')),
        lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) BETWEEN 1 AND 100),
        subtotal numeric(18,2) NOT NULL CHECK (subtotal >= 0),
        discount_rate numeric(5,4) NOT NULL CHECK (discount_rate BETWEEN 0 AND 1),
        discount_amount numeric(18,2) NOT NULL CHECK (discount_amount BETWEEN 0 AND subtotal),
        net_subtotal numeric(18,2) NOT NULL CHECK (net_subtotal = subtotal - discount_amount),
        vat_rate numeric(5,4) NOT NULL CHECK (vat_rate BETWEEN 0 AND 1),
        vat_amount numeric(18,2) NOT NULL CHECK (vat_amount >= 0),
        total numeric(18,2) NOT NULL CHECK (total = net_subtotal + vat_amount),
        sent_at timestamptz,
        decided_at timestamptz,
        decided_by integer REFERENCES public.accounts(id) ON DELETE RESTRICT,
        decision_reason text CHECK (char_length(btrim(decision_reason)) BETWEEN 1 AND 1000),
        UNIQUE (budget_id, number), UNIQUE (budget_id, id),
        CHECK ((status = 'draft') = (sent_at IS NULL)),
        CHECK ((status IN ('approved', 'rejected') AND decided_at IS NOT NULL AND decided_by IS NOT NULL)
          OR (status IN ('draft', 'sent') AND num_nonnulls(decided_at, decided_by, decision_reason) = 0)),
        CHECK (status <> 'rejected' OR decision_reason IS NOT NULL)
      );
      CREATE UNIQUE INDEX job_budget_versions_one_open_idx ON public.job_budget_versions(budget_id)
        WHERE status IN ('draft', 'sent');
      ALTER TABLE public.job_budgets ADD CONSTRAINT job_budgets_linked_version_fkey
        FOREIGN KEY (id, linked_version_id) REFERENCES public.job_budget_versions(budget_id, id) ON DELETE RESTRICT;

      CREATE FUNCTION public.job_budget_version_history() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'Budget versions cannot be deleted' USING ERRCODE = '23514';
        END IF;
        IF (NEW.id, NEW.budget_id, NEW.number) IS DISTINCT FROM (OLD.id, OLD.budget_id, OLD.number)
            OR NEW.version <> OLD.version + 1 THEN
          RAISE EXCEPTION 'Invalid budget version update' USING ERRCODE = '23514';
        END IF;
        IF OLD.status = 'draft' AND NEW.status = 'draft' THEN RETURN NEW; END IF;
        IF OLD.status = 'draft' AND NEW.status = 'sent'
            AND (to_jsonb(OLD) - ARRAY['status','version','sent_at']) = (to_jsonb(NEW) - ARRAY['status','version','sent_at']) THEN
          RETURN NEW;
        END IF;
        IF OLD.status = 'sent' AND NEW.status IN ('approved', 'rejected')
            AND (to_jsonb(OLD) - ARRAY['status','version','decided_at','decided_by','decision_reason'])
              = (to_jsonb(NEW) - ARRAY['status','version','decided_at','decided_by','decision_reason']) THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'Budget version history is immutable' USING ERRCODE = '23514';
      END $$;
      CREATE TRIGGER job_budget_versions_history BEFORE UPDATE OR DELETE ON public.job_budget_versions
        FOR EACH ROW EXECUTE FUNCTION public.job_budget_version_history();
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE public.job_budgets DROP CONSTRAINT job_budgets_linked_version_fkey;
      DROP TABLE public.job_budget_versions, public.job_budgets;
      DROP FUNCTION public.job_budget_version_history();
    `);
  }
}
