import type { MigrationInterface, QueryRunner } from 'typeorm';

// Persist the distinction so failed orphan deletes can retry immediately after a restart,
// while author deletes always keep their full 24-hour retention window.
export class FileDeletionReason1795996800000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE public.files ADD COLUMN deletion_reason text;
      ALTER TABLE public.files ADD CONSTRAINT files_deletion_reason_check CHECK (
        deletion_reason IS NULL OR (deleted_at IS NOT NULL AND (
          deletion_reason = 'author' OR
          (deletion_reason = 'orphan_expired' AND job_id IS NULL AND sheet_id IS NULL)
        ))
      );
      CREATE OR REPLACE FUNCTION public.files_protect_history() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'File rows cannot be physically deleted' USING ERRCODE = '23514';
        END IF;
        IF (to_jsonb(OLD) - ARRAY['job_id', 'sheet_id', 'immutable_at', 'deleted_at', 'storage_deleted_at', 'deletion_reason'])
          IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['job_id', 'sheet_id', 'immutable_at', 'deleted_at', 'storage_deleted_at', 'deletion_reason']) THEN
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
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    // The generic history function safely ignores absent JSON keys after this rollback.
    await runner.query('ALTER TABLE public.files DROP COLUMN deletion_reason');
  }
}
