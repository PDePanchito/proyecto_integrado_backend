import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAccountsAndSessions1794787200000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE public.account_role AS ENUM
        ('management', 'finance', 'warehouse', 'supervisor', 'technician', 'reader')
    `);
    await queryRunner.query(`
      CREATE TABLE public.accounts (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        username text NOT NULL,
        username_key text GENERATED ALWAYS AS (
          lower(regexp_replace(username, '^[[:space:]]+|[[:space:]]+$', '', 'g'))
        ) STORED NOT NULL UNIQUE CHECK (username_key <> ''),
        display_name text NOT NULL CHECK (display_name ~ '[^[:space:]]'),
        password_hash text NOT NULL CHECK (
          password_hash ~ '^[$]argon2id[$]v=19[$]m=[0-9]+,t=[0-9]+,p=[0-9]+[$][A-Za-z0-9+/]+[$][A-Za-z0-9+/]+$'
        ),
        role public.account_role NOT NULL,
        is_active boolean NOT NULL DEFAULT true,
        failed_attempts smallint NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 5),
        locked_until timestamptz
      )
    `);
    await queryRunner.query(`
      CREATE TABLE public.auth_sessions (
        id uuid PRIMARY KEY,
        account_id integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        role_at_login public.account_role NOT NULL,
        started_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_activity_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        revoked_at timestamptz,
        CHECK (last_activity_at >= started_at),
        CHECK (revoked_at IS NULL OR revoked_at >= started_at)
      )
    `);
    await queryRunner.query('CREATE INDEX auth_sessions_account_idx ON public.auth_sessions (account_id)');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE public.auth_sessions');
    await queryRunner.query('DROP TABLE public.accounts');
    await queryRunner.query('DROP TYPE public.account_role');
  }
}
