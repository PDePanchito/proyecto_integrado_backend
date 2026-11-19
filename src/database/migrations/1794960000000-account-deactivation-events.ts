import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AccountDeactivationEvents1794960000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.account_deactivation_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        actor_id integer NOT NULL REFERENCES public.accounts(id),
        target_id integer REFERENCES public.accounts(id),
        outcome text NOT NULL CHECK (
          (outcome = 'deactivated' AND target_id IS NOT NULL) OR
          (outcome = 'denied' AND target_id IS NULL)
        )
      )
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE public.account_deactivation_events');
  }
}
