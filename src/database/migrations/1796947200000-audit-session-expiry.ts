import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AuditSessionExpiry1796947200000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE public.auth_sessions ADD COLUMN expiry_audited_at timestamptz');
    // UTC arithmetic makes the deadline index independent of the database session's time zone.
    const deadline = `LEAST((last_activity_at AT TIME ZONE 'UTC') + interval '30 minutes',
      (started_at AT TIME ZONE 'UTC') + interval '8 hours')`;
    await runner.query(`CREATE INDEX auth_sessions_due_expiry_idx ON public.auth_sessions ((${deadline}), id)
      WHERE expiry_audited_at IS NULL AND (revoked_at IS NULL OR (revoked_at AT TIME ZONE 'UTC') >= ${deadline})`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP INDEX public.auth_sessions_due_expiry_idx');
    await runner.query('ALTER TABLE public.auth_sessions DROP COLUMN expiry_audited_at');
  }
}
