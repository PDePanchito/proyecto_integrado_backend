import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPasswordRecovery1797365600000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE public.accounts ADD COLUMN verified_work_phone text
      UNIQUE CHECK (verified_work_phone ~ '^\\+[1-9][0-9]{7,14}$')`);
    await queryRunner.query(`CREATE TABLE public.account_password_recovery (
      account_id integer PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
      token_hash text NOT NULL UNIQUE,
      expires_at timestamptz NOT NULL
    )`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE public.account_password_recovery');
    await queryRunner.query('ALTER TABLE public.accounts DROP COLUMN verified_work_phone');
  }
}
