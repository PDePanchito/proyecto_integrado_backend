import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateServiceSheets1796688000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      LOCK TABLE public.files IN ACCESS EXCLUSIVE MODE;
      DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.files WHERE sheet_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Cannot add files_sheet_version_fkey: orphan sheet_id references exist; reconcile before retrying' USING ERRCODE='23503';
      END IF; END $$;
      CREATE FUNCTION public.service_sheet_answers_valid(value jsonb) RETURNS boolean
      LANGUAGE sql IMMUTABLE STRICT AS $$
        SELECT CASE WHEN jsonb_typeof(value)<>'array' THEN false ELSE
          NOT EXISTS (SELECT 1 FROM jsonb_array_elements(value) a WHERE
            CASE WHEN jsonb_typeof(a)<>'object' THEN true ELSE NOT COALESCE(a ?& ARRAY['itemId','checked']
            AND a - ARRAY['itemId','checked']='{}'::jsonb AND jsonb_typeof(a->'itemId')='string'
            AND a->>'itemId' IN ('safety','operation','cleanup') AND jsonb_typeof(a->'checked')='boolean',false) END)
          AND (SELECT count(*)=count(DISTINCT a->>'itemId') FROM jsonb_array_elements(value) a) END;
      $$;
      CREATE TABLE public.service_sheets (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        job_id integer NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
        author_id integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        version integer NOT NULL DEFAULT 1 CHECK (version>0),
        current_version_id integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(created_at)),
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(updated_at) AND updated_at>=created_at),
        UNIQUE(id,job_id)
      );
      CREATE INDEX service_sheets_job_idx ON public.service_sheets(job_id,created_at DESC,id DESC);
      CREATE INDEX service_sheets_author_idx ON public.service_sheets(author_id);
      CREATE TABLE public.service_sheet_versions (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        sheet_id integer NOT NULL, job_id integer NOT NULL,
        number integer NOT NULL CHECK (number>0), replaces_version_id integer,
        replaces_number integer GENERATED ALWAYS AS (number-1) STORED,
        status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
        catalog_version integer NOT NULL DEFAULT 1 CHECK (catalog_version>0),
        service_type_id text, checklist_version integer CHECK (checklist_version>0),
        answers jsonb NOT NULL DEFAULT '[]' CHECK (public.service_sheet_answers_valid(answers)),
        description text, hours numeric(18,3) CHECK (hours>=0 AND hours<'Infinity'::numeric),
        signature_file_id integer,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(created_at)),
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(updated_at) AND updated_at>=created_at),
        submitted_at timestamptz, approved_at timestamptz, approval_origin text,
        UNIQUE(sheet_id,number), UNIQUE(sheet_id,id), UNIQUE(id,job_id), UNIQUE(sheet_id,id,number),
        FOREIGN KEY(sheet_id,job_id) REFERENCES public.service_sheets(id,job_id) ON DELETE RESTRICT,
        FOREIGN KEY(sheet_id,replaces_version_id,replaces_number) REFERENCES public.service_sheet_versions(sheet_id,id,number) ON DELETE RESTRICT,
        CHECK ((number=1 AND replaces_version_id IS NULL) OR (number>1 AND replaces_version_id IS NOT NULL)),
        CHECK ((service_type_id IS NULL AND checklist_version IS NULL AND answers='[]'::jsonb)
          OR (service_type_id IS NOT NULL AND btrim(service_type_id)<>'' AND checklist_version IS NOT NULL)),
        CHECK ((status='draft' AND submitted_at IS NULL AND approved_at IS NULL AND approval_origin IS NULL)
          OR (status='approved' AND submitted_at IS NOT NULL AND approved_at IS NOT NULL
            AND isfinite(approved_at) AND approved_at>=created_at AND submitted_at=approved_at
            AND approval_origin IS NOT NULL AND approval_origin='automatic' AND hours IS NOT NULL))
      );
      ALTER TABLE public.service_sheets ADD CONSTRAINT service_sheets_current_fkey
        FOREIGN KEY(id,current_version_id) REFERENCES public.service_sheet_versions(sheet_id,id)
        DEFERRABLE INITIALLY DEFERRED;
      ALTER TABLE public.files ADD CONSTRAINT files_sheet_version_fkey
        FOREIGN KEY(sheet_id,job_id) REFERENCES public.service_sheet_versions(id,job_id) ON DELETE RESTRICT;
      ALTER TABLE public.files ADD CONSTRAINT files_id_sheet_job_key UNIQUE(id,sheet_id,job_id);
      ALTER TABLE public.service_sheet_versions ADD CONSTRAINT service_sheet_signature_fkey
        FOREIGN KEY(signature_file_id,id,job_id) REFERENCES public.files(id,sheet_id,job_id) ON DELETE RESTRICT;
      CREATE TABLE public.service_sheet_materials (
        version_id integer NOT NULL REFERENCES public.service_sheet_versions(id) ON DELETE RESTRICT,
        item_id integer NOT NULL REFERENCES public.items(id) ON DELETE RESTRICT,
        unit text NOT NULL CHECK (unit IN ('UN','M')),
        quantity numeric(18,3) NOT NULL CHECK (quantity>0 AND quantity<'Infinity'::numeric),
        PRIMARY KEY(version_id,item_id)
      );
      CREATE INDEX service_sheet_materials_item_idx ON public.service_sheet_materials(item_id);
      CREATE TABLE public.service_sheet_photos (
        version_id integer NOT NULL, job_id integer NOT NULL, file_id integer NOT NULL,
        PRIMARY KEY(version_id,file_id),
        FOREIGN KEY(version_id,job_id) REFERENCES public.service_sheet_versions(id,job_id) ON DELETE RESTRICT,
        FOREIGN KEY(file_id,version_id,job_id) REFERENCES public.files(id,sheet_id,job_id) ON DELETE RESTRICT
      );
      CREATE INDEX service_sheet_photos_file_idx ON public.service_sheet_photos(file_id);
      CREATE FUNCTION public.service_sheet_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Sheets cannot be physically deleted' USING ERRCODE='23514'; END IF;
        IF TG_TABLE_NAME='service_sheets' THEN
          IF ROW(NEW.id,NEW.job_id,NEW.author_id,NEW.created_at) IS DISTINCT FROM ROW(OLD.id,OLD.job_id,OLD.author_id,OLD.created_at) THEN
            RAISE EXCEPTION 'Sheet identity is immutable' USING ERRCODE='23514'; END IF;
        ELSE
          IF OLD.status='approved' OR ROW(NEW.id,NEW.sheet_id,NEW.job_id,NEW.number,NEW.replaces_version_id,NEW.created_at)
            IS DISTINCT FROM ROW(OLD.id,OLD.sheet_id,OLD.job_id,OLD.number,OLD.replaces_version_id,OLD.created_at) THEN
            RAISE EXCEPTION 'Approved versions and version identity are immutable' USING ERRCODE='23514'; END IF;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER service_sheets_history BEFORE UPDATE OR DELETE ON public.service_sheets
        FOR EACH ROW EXECUTE FUNCTION public.service_sheet_history_guard();
      CREATE TRIGGER service_sheet_versions_history BEFORE UPDATE OR DELETE ON public.service_sheet_versions
        FOR EACH ROW EXECUTE FUNCTION public.service_sheet_history_guard();
      CREATE FUNCTION public.service_sheet_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE target integer; state text; BEGIN
        IF TG_OP='DELETE' THEN target:=OLD.version_id; ELSE target:=NEW.version_id; END IF;
        IF TG_OP='UPDATE' AND NEW.version_id<>OLD.version_id THEN
          RAISE EXCEPTION 'Line version is immutable' USING ERRCODE='23514'; END IF;
        SELECT status INTO state FROM public.service_sheet_versions WHERE id=target FOR UPDATE;
        IF state='approved' THEN RAISE EXCEPTION 'Approved version lines are immutable' USING ERRCODE='23514'; END IF;
        IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
      END $$;
      CREATE TRIGGER service_sheet_materials_history BEFORE INSERT OR UPDATE OR DELETE ON public.service_sheet_materials
        FOR EACH ROW EXECUTE FUNCTION public.service_sheet_line_guard();
      CREATE TRIGGER service_sheet_photos_history BEFORE INSERT OR UPDATE OR DELETE ON public.service_sheet_photos
        FOR EACH ROW EXECUTE FUNCTION public.service_sheet_line_guard();
    `);
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`SET CONSTRAINTS service_sheets_current_fkey IMMEDIATE;
      DROP TABLE public.service_sheet_photos, public.service_sheet_materials;
      ALTER TABLE public.service_sheet_versions DROP CONSTRAINT service_sheet_signature_fkey;
      ALTER TABLE public.files DROP CONSTRAINT files_sheet_version_fkey, DROP CONSTRAINT files_id_sheet_job_key;
      ALTER TABLE public.service_sheets DROP CONSTRAINT service_sheets_current_fkey;
      DROP TABLE public.service_sheet_versions;
      DROP TABLE public.service_sheets;
      DROP FUNCTION public.service_sheet_line_guard(), public.service_sheet_history_guard(), public.service_sheet_answers_valid(jsonb);`);
  }
}
