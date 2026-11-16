import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AuthTransitions1794873600000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.auth_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        kind text NOT NULL CHECK (kind IN ('login_failed', 'login_succeeded', 'account_locked', 'logout')),
        account_id integer REFERENCES public.accounts(id)
      )
    `);
    await runner.query(`
      CREATE FUNCTION public.revoke_account_sessions() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE public.auth_sessions SET revoked_at = clock_timestamp()
          WHERE account_id = NEW.id AND revoked_at IS NULL;
        RETURN NEW;
      END $$
    `);
    await runner.query(`
      CREATE TRIGGER revoke_account_sessions AFTER UPDATE OF is_active ON public.accounts
        FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active)
        EXECUTE FUNCTION public.revoke_account_sessions()
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TRIGGER revoke_account_sessions ON public.accounts');
    await runner.query('DROP FUNCTION public.revoke_account_sessions()');
    await runner.query('DROP TABLE public.auth_events');
  }
}
