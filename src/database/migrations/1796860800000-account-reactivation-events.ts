import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AccountReactivationEvents1796860800000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE public.account_deactivation_events DROP CONSTRAINT account_deactivation_events_check');
    await runner.query(`ALTER TABLE public.account_deactivation_events ADD CONSTRAINT account_deactivation_events_check CHECK (
      (outcome IN ('deactivated', 'reactivated') AND target_id IS NOT NULL) OR
      (outcome = 'denied' AND target_id IS NULL)
    )`);
  }

  async down(runner: QueryRunner): Promise<void> {
    // The legacy schema cannot represent reactivations. Preserve all legacy history.
    await runner.query("DELETE FROM public.account_deactivation_events WHERE outcome = 'reactivated'");
    await runner.query('ALTER TABLE public.account_deactivation_events DROP CONSTRAINT account_deactivation_events_check');
    await runner.query(`ALTER TABLE public.account_deactivation_events ADD CONSTRAINT account_deactivation_events_check CHECK (
      (outcome = 'deactivated' AND target_id IS NOT NULL) OR
      (outcome = 'denied' AND target_id IS NULL)
    )`);
  }
}
