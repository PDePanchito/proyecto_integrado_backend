import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateFiles1795910400000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.files (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        uploaded_by integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        kind text NOT NULL CHECK (kind IN ('photo', 'signature', 'document')),
        slot text NOT NULL CHECK (slot IN ('before', 'during', 'after', 'signature', 'document')),
        job_id integer REFERENCES public.jobs(id) ON DELETE RESTRICT,
        sheet_id integer CHECK (sheet_id > 0),
        content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
        byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 8388608),
        checksum_sha256 text NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
        storage_key text NOT NULL UNIQUE CHECK (char_length(storage_key) BETWEEN 1 AND 200),
        immutable_at timestamptz,
        deleted_at timestamptz,
        storage_deleted_at timestamptz,
        CHECK (sheet_id IS NULL OR job_id IS NOT NULL),
        CHECK (immutable_at IS NULL OR sheet_id IS NOT NULL),
        CHECK (immutable_at IS NULL OR deleted_at IS NULL),
        CHECK (storage_deleted_at IS NULL OR deleted_at IS NOT NULL),
        CHECK (immutable_at >= created_at),
        CHECK (deleted_at >= created_at),
        CHECK (storage_deleted_at >= deleted_at),
        CONSTRAINT files_kind_slot_content_type CHECK (
          (kind = 'photo' AND slot IN ('before', 'during', 'after') AND content_type IN ('image/jpeg', 'image/png', 'image/webp'))
          OR (kind = 'signature' AND slot = 'signature' AND content_type IN ('image/png', 'image/webp'))
          OR (kind = 'document' AND slot = 'document' AND content_type = 'application/pdf')
        )
      );
      CREATE INDEX files_active_context_idx ON public.files (job_id, sheet_id, created_at DESC, id DESC)
        WHERE deleted_at IS NULL;
      CREATE INDEX files_active_unattached_author_idx ON public.files (uploaded_by, created_at, id)
        WHERE deleted_at IS NULL AND job_id IS NULL;
      CREATE INDEX files_orphans_created_idx ON public.files (created_at)
        WHERE deleted_at IS NULL AND job_id IS NULL AND sheet_id IS NULL;
      CREATE INDEX files_pending_storage_delete_idx ON public.files (deleted_at)
        WHERE deleted_at IS NOT NULL AND storage_deleted_at IS NULL;

      CREATE TABLE public.file_upload_receipts (
        actor_id integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        upload_id uuid NOT NULL,
        file_id integer NOT NULL UNIQUE REFERENCES public.files(id) ON DELETE RESTRICT,
        input_checksum_sha256 text NOT NULL CHECK (input_checksum_sha256 ~ '^[0-9a-f]{64}$'),
        http_status smallint NOT NULL CHECK (http_status = 201),
        response_body jsonb NOT NULL CHECK (jsonb_typeof(response_body) = 'object'),
        location text NOT NULL CHECK (location ~ '^/api/files/[1-9][0-9]*$'),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (actor_id, upload_id)
      );

      CREATE FUNCTION public.files_protect_history() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'File rows cannot be physically deleted' USING ERRCODE = '23514';
        END IF;
        IF (to_jsonb(OLD) - ARRAY['job_id', 'sheet_id', 'immutable_at', 'deleted_at', 'storage_deleted_at'])
          IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['job_id', 'sheet_id', 'immutable_at', 'deleted_at', 'storage_deleted_at']) THEN
          RAISE EXCEPTION 'File content and authorship are immutable' USING ERRCODE = '23514';
        END IF;
        IF OLD.immutable_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
          RAISE EXCEPTION 'Approved files are immutable' USING ERRCODE = '23514';
        END IF;
        IF OLD.deleted_at IS NOT NULL AND
          (to_jsonb(OLD) - 'storage_deleted_at') IS DISTINCT FROM (to_jsonb(NEW) - 'storage_deleted_at') THEN
          RAISE EXCEPTION 'Deleted files cannot be restored or changed' USING ERRCODE = '23514';
        END IF;
        IF OLD.storage_deleted_at IS NOT NULL AND NEW.storage_deleted_at IS DISTINCT FROM OLD.storage_deleted_at THEN
          RAISE EXCEPTION 'Storage deletion cannot be undone or changed' USING ERRCODE = '23514';
        END IF;
        IF (OLD.job_id IS NOT NULL AND NEW.job_id IS DISTINCT FROM OLD.job_id)
          OR (OLD.sheet_id IS NOT NULL AND NEW.sheet_id IS DISTINCT FROM OLD.sheet_id) THEN
          RAISE EXCEPTION 'A file context cannot be removed or replaced' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER files_protect_history BEFORE UPDATE OR DELETE ON public.files
        FOR EACH ROW EXECUTE FUNCTION public.files_protect_history();

      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM public.inventory_evidence_links e
          LEFT JOIN public.files f ON f.id = e.attachment_id
          WHERE e.attachment_id IS NOT NULL AND f.id IS NULL) THEN
          RAISE EXCEPTION 'Cannot add inventory_evidence_links_attachment_id_fkey: orphan attachment_id references exist in public.inventory_evidence_links; reconcile them before retrying'
            USING ERRCODE = '23503';
        END IF;
      END $$;
      ALTER TABLE public.inventory_evidence_links ADD CONSTRAINT inventory_evidence_links_attachment_id_fkey
        FOREIGN KEY (attachment_id) REFERENCES public.files(id) ON DELETE RESTRICT;
      CREATE INDEX inventory_evidence_links_attachment_idx ON public.inventory_evidence_links (attachment_id);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE public.inventory_evidence_links DROP CONSTRAINT inventory_evidence_links_attachment_id_fkey;
      DROP INDEX public.inventory_evidence_links_attachment_idx;
      DROP TABLE public.file_upload_receipts;
      DROP TABLE public.files;
      DROP FUNCTION public.files_protect_history();
    `);
  }
}
