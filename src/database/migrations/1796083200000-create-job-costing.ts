import type { MigrationInterface, QueryRunner } from 'typeorm';

// M3 will extend this migration with job_closures and its own immutable trigger.
export class CreateJobCosting1796083200000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.labor_rates (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        hourly_rate numeric(18,2) NOT NULL CHECK (hourly_rate > 0 AND hourly_rate < 'Infinity'::numeric),
        effective_from timestamptz NOT NULL UNIQUE CHECK (isfinite(effective_from)),
        created_by integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(created_at)),
        reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 1000 AND reason ~ '[^[:space:]]'),
        CHECK (effective_from >= created_at)
      );
      CREATE INDEX labor_rates_created_by_idx ON public.labor_rates (created_by);
      CREATE FUNCTION public.costing_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'Costing facts are immutable' USING ERRCODE = '23514';
      END $$;
      CREATE TRIGGER labor_rates_immutable BEFORE UPDATE OR DELETE ON public.labor_rates
        FOR EACH ROW EXECUTE FUNCTION public.costing_immutable();
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE public.labor_rates;
      DROP FUNCTION public.costing_immutable();
    `);
  }
}
