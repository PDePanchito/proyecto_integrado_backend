import type { MigrationInterface, QueryRunner } from 'typeorm';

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
      CREATE TABLE public.job_closures (
        job_id integer PRIMARY KEY REFERENCES public.jobs(id) ON DELETE RESTRICT,
        closed_by integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        closed_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(closed_at)),
        snapshot jsonb NOT NULL,
        CONSTRAINT job_closures_snapshot_check CHECK (COALESCE(
          jsonb_typeof(snapshot) = 'object'
          AND snapshot ?& ARRAY['schemaVersion','materials','labor','budget','realCost','sheetFacts']
          AND snapshot - ARRAY['schemaVersion','materials','labor','budget','realCost','sheetFacts'] = '{}'::jsonb
          AND snapshot->'schemaVersion' = '1'::jsonb
          AND jsonb_typeof(snapshot->'materials') = 'object'
          AND jsonb_typeof(snapshot->'labor') = 'object'
          AND jsonb_typeof(snapshot->'budget') = 'object'
          AND jsonb_typeof(snapshot->'sheetFacts') = 'object'
          AND (snapshot->'materials') ?& ARRAY['amount','movementCount','items']
          AND (snapshot->'materials') - ARRAY['amount','movementCount','items'] = '{}'::jsonb
          AND jsonb_typeof(snapshot #> '{materials,movementCount}') = 'number'
          AND snapshot #>> '{materials,movementCount}' ~ '^(0|[1-9][0-9]*)$'
          AND jsonb_typeof(snapshot #> '{materials,items}') = 'array'
          AND (snapshot->'labor') ?& ARRAY['hours','amount','contributions']
          AND (snapshot->'labor') - ARRAY['hours','amount','contributions'] = '{}'::jsonb
          AND jsonb_typeof(snapshot #> '{labor,hours}') = 'string'
          AND snapshot #>> '{labor,hours}' ~ '^[0-9]+[.][0-9]{3}$'
          AND jsonb_typeof(snapshot #> '{labor,contributions}') = 'array'
          AND (snapshot->'sheetFacts') ?& ARRAY['approvedSignedCount','pendingCount','observedCount']
          AND (snapshot->'sheetFacts') - ARRAY['approvedSignedCount','pendingCount','observedCount'] = '{}'::jsonb
          AND jsonb_typeof(snapshot #> '{sheetFacts,approvedSignedCount}') = 'number'
          AND jsonb_typeof(snapshot #> '{sheetFacts,pendingCount}') = 'number'
          AND jsonb_typeof(snapshot #> '{sheetFacts,observedCount}') = 'number'
          AND snapshot #>> '{sheetFacts,approvedSignedCount}' ~ '^(0|[1-9][0-9]*)$'
          AND snapshot #>> '{sheetFacts,pendingCount}' ~ '^(0|[1-9][0-9]*)$'
          AND snapshot #>> '{sheetFacts,observedCount}' ~ '^(0|[1-9][0-9]*)$'
          AND jsonb_typeof(snapshot #> '{materials,amount}') = 'string'
          AND jsonb_typeof(snapshot #> '{labor,amount}') = 'string'
          AND jsonb_typeof(snapshot->'realCost') = 'string'
          AND snapshot #>> '{materials,amount}' ~ '^-?[0-9]+[.][0-9]{5}$'
          AND snapshot #>> '{labor,amount}' ~ '^-?[0-9]+[.][0-9]{5}$'
          AND snapshot->>'realCost' ~ '^-?[0-9]+[.][0-9]{5}$'
          AND ((snapshot #>> '{budget,status}' = 'unavailable'
              AND (snapshot->'budget') ?& ARRAY['status','reason','amount']
              AND (snapshot->'budget') - ARRAY['status','reason','amount'] = '{}'::jsonb
              AND snapshot #>> '{budget,reason}' = 'NOT_INTEGRATED'
              AND snapshot #> '{budget,amount}' = 'null'::jsonb)
            OR (snapshot #>> '{budget,status}' = 'available'
              AND (snapshot->'budget') ?& ARRAY['status','budgetKey','versionKey','amount']
              AND (snapshot->'budget') - ARRAY['status','budgetKey','versionKey','amount'] = '{}'::jsonb
              AND jsonb_typeof(snapshot #> '{budget,budgetKey}') = 'string'
              AND jsonb_typeof(snapshot #> '{budget,versionKey}') = 'string'
              AND jsonb_typeof(snapshot #> '{budget,amount}') = 'string'
              AND snapshot #>> '{budget,amount}' ~ '^[0-9]+[.][0-9]{2}$')),
          false))
      );
      CREATE INDEX job_closures_closed_by_idx ON public.job_closures (closed_by);
      CREATE TRIGGER job_closures_immutable BEFORE UPDATE OR DELETE ON public.job_closures
        FOR EACH ROW EXECUTE FUNCTION public.costing_immutable();
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE public.job_closures;
      DROP TABLE public.labor_rates;
      DROP FUNCTION public.costing_immutable();
    `);
  }
}
