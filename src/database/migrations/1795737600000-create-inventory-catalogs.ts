import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateInventoryCatalogs1795737600000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.items (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        item_code text NOT NULL UNIQUE CHECK (item_code ~ '^[A-Z0-9][A-Z0-9_-]{0,39}$'),
        name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200 AND name !~ '^[[:space:]]|[[:space:]]$'),
        unit text NOT NULL CHECK (unit IN ('UN', 'M')),
        current_list_price numeric(18,2) NOT NULL CHECK (current_list_price > 0 AND current_list_price < 'Infinity'::numeric),
        minimum_stock numeric(18,3) NOT NULL DEFAULT 0 CHECK (minimum_stock >= 0 AND minimum_stock < 'Infinity'::numeric),
        critical_stock numeric(18,3) NOT NULL DEFAULT 0 CHECK (critical_stock >= 0 AND critical_stock <= minimum_stock),
        is_active boolean NOT NULL DEFAULT true,
        UNIQUE (id, unit)
      );
      CREATE TABLE public.jobs (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        job_code text NOT NULL UNIQUE CHECK (job_code ~ '^[A-Z0-9][A-Z0-9_-]{0,39}$'),
        name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200 AND name !~ '^[[:space:]]|[[:space:]]$'),
        status text NOT NULL DEFAULT 'en_proceso' CHECK (status IN ('en_proceso', 'finalizada'))
      );
      CREATE TABLE public.suppliers (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        supplier_code text NOT NULL UNIQUE CHECK (supplier_code ~ '^[A-Z0-9][A-Z0-9_-]{0,39}$'),
        party_id integer NOT NULL UNIQUE REFERENCES public.parties(id) ON DELETE RESTRICT,
        is_active boolean NOT NULL DEFAULT true
      )
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE public.suppliers, public.jobs, public.items');
  }
}
