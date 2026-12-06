import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddJobsAssignmentsAgenda1796428800000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    // Production has no legacy jobs. Refuse to invent client, dates or team for existing rows.
    await runner.query(`LOCK TABLE public.jobs IN ACCESS EXCLUSIVE MODE;
      DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.jobs) THEN
        RAISE EXCEPTION 'D3 requires an empty jobs table; reconcile legacy jobs before migration';
      END IF; END $$;
      ALTER TABLE public.jobs
        ADD COLUMN client_id integer NOT NULL CONSTRAINT jobs_client_id_fkey REFERENCES public.clients(id) ON DELETE RESTRICT,
        ADD COLUMN description text CHECK (description IS NULL OR (description=btrim(description) AND length(description) BETWEEN 1 AND 500 AND description !~ '[[:cntrl:]]')),
        ADD COLUMN location text NOT NULL CHECK (location=btrim(location) AND length(location) BETWEEN 1 AND 500 AND location !~ '[[:cntrl:]]'),
        ADD COLUMN start_date date NOT NULL CHECK (start_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
        ADD COLUMN end_date date NOT NULL CHECK (end_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31' AND end_date>=start_date),
        ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version>0),
        ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(created_at)),
        ADD COLUMN updated_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(updated_at) AND updated_at>=created_at);
      CREATE INDEX jobs_client_id_idx ON public.jobs(client_id);
      CREATE INDEX jobs_start_id_idx ON public.jobs(start_date,id);
      CREATE INDEX jobs_status_start_id_idx ON public.jobs(status,start_date,id);
      CREATE INDEX files_job_id_idx ON public.files(job_id);
      CREATE TABLE public.job_assignments (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        job_id integer NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
        account_id integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        assigned_by integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        role text NOT NULL CHECK (role IN ('supervisor','technician')),
        assigned_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(assigned_at)),
        unassigned_at timestamptz,
        unassigned_by integer REFERENCES public.accounts(id) ON DELETE RESTRICT,
        CHECK ((unassigned_at IS NULL)=(unassigned_by IS NULL)),
        CHECK (unassigned_at IS NULL OR (isfinite(unassigned_at) AND unassigned_at>=assigned_at))
      );
      CREATE UNIQUE INDEX job_assignments_current_account_uq ON public.job_assignments(job_id,account_id) WHERE unassigned_at IS NULL;
      CREATE UNIQUE INDEX job_assignments_current_supervisor_uq ON public.job_assignments(job_id) WHERE role='supervisor' AND unassigned_at IS NULL;
      CREATE INDEX job_assignments_account_id_idx ON public.job_assignments(account_id,job_id);
      CREATE INDEX job_assignments_current_scope_idx ON public.job_assignments(account_id,role,job_id) WHERE unassigned_at IS NULL;
      CREATE INDEX job_assignments_history_idx ON public.job_assignments(job_id,assigned_at,id);
      CREATE FUNCTION public.job_assignment_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Assignment history is immutable' USING ERRCODE='23514'; END IF;
        IF ROW(NEW.id,NEW.job_id,NEW.account_id,NEW.assigned_by,NEW.role,NEW.assigned_at)
          IS DISTINCT FROM ROW(OLD.id,OLD.job_id,OLD.account_id,OLD.assigned_by,OLD.role,OLD.assigned_at)
          OR OLD.unassigned_at IS NOT NULL OR NEW.unassigned_at IS NULL THEN
          RAISE EXCEPTION 'Assignment history is immutable' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER job_assignment_history BEFORE UPDATE OR DELETE ON public.job_assignments
        FOR EACH ROW EXECUTE FUNCTION public.job_assignment_history_guard();
      CREATE FUNCTION public.job_require_supervisor() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE target integer; BEGIN
        IF TG_TABLE_NAME='jobs' THEN target := NEW.id;
        ELSIF TG_OP='DELETE' THEN target := OLD.job_id;
        ELSE target := NEW.job_id; END IF;
        -- Serialize even direct SQL assignment changes on the parent row.
        PERFORM 1 FROM public.jobs WHERE id=target FOR UPDATE;
        IF FOUND AND (SELECT count(*) FROM public.job_assignments WHERE job_id=target AND role='supervisor' AND unassigned_at IS NULL)<>1 THEN
          RAISE EXCEPTION 'Exactly one current supervisor is required' USING ERRCODE='23514';
        END IF;
        RETURN NULL;
      END $$;
      CREATE CONSTRAINT TRIGGER jobs_require_supervisor AFTER INSERT ON public.jobs
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.job_require_supervisor();
      CREATE CONSTRAINT TRIGGER assignments_require_supervisor AFTER INSERT OR UPDATE OR DELETE ON public.job_assignments
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.job_require_supervisor();
      CREATE TABLE public.job_create_receipts (
        actor_id integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        key uuid NOT NULL,
        job_id integer NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
        operation text NOT NULL CHECK (operation='POST /api/jobs'),
        request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
        http_status smallint NOT NULL CHECK (http_status=201),
        response_body jsonb NOT NULL CHECK (jsonb_typeof(response_body)='object'),
        location text NOT NULL CHECK (location='/api/jobs/' || job_id::text),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(created_at)),
        PRIMARY KEY(actor_id,key)
      );
      CREATE INDEX job_create_receipts_job_id_idx ON public.job_create_receipts(job_id);`);
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`DROP TABLE public.job_create_receipts;
      DROP TRIGGER assignments_require_supervisor ON public.job_assignments;
      DROP TRIGGER jobs_require_supervisor ON public.jobs;
      DROP TABLE public.job_assignments;
      DROP FUNCTION public.job_require_supervisor();
      DROP FUNCTION public.job_assignment_history_guard();
      DROP INDEX public.files_job_id_idx;
      DROP INDEX public.jobs_client_id_idx;
      DROP INDEX public.jobs_start_id_idx;
      DROP INDEX public.jobs_status_start_id_idx;
      ALTER TABLE public.jobs DROP COLUMN client_id, DROP COLUMN description, DROP COLUMN location,
        DROP COLUMN start_date, DROP COLUMN end_date, DROP COLUMN version, DROP COLUMN created_at, DROP COLUMN updated_at;`);
  }
}
