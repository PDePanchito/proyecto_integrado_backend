import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddItemFicha1796601600000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    // No legacy codes, thresholds or prices are rewritten. The D4 threshold/code checks remain.
    // NOT VALID avoids scanning legacy rows; PostgreSQL still checks every subsequent insert/update.
    await runner.query(`ALTER TABLE public.items
      ADD COLUMN location text CONSTRAINT items_location_valid CHECK (
        char_length(location) BETWEEN 1 AND 80 AND location !~ '^[[:space:]]|[[:space:]]$'
      ),
      ADD COLUMN description text CONSTRAINT items_description_valid CHECK (
        char_length(description) BETWEEN 1 AND 500 AND description !~ '^[[:space:]]|[[:space:]]$'
      ),
      ADD COLUMN version integer NOT NULL DEFAULT 1 CONSTRAINT items_version_positive CHECK (version > 0),
      DROP CONSTRAINT items_current_list_price_check,
      ADD CONSTRAINT items_current_list_price_check CHECK (
        current_list_price >= 0 AND current_list_price < 'Infinity'::numeric
      ) NOT VALID`);
  }

  async down(runner: QueryRunner): Promise<void> {
    // D2 permits zero: leave such rows intact when restoring the earlier write constraint.
    await runner.query(`ALTER TABLE public.items
      DROP COLUMN location, DROP COLUMN description, DROP COLUMN version,
      DROP CONSTRAINT items_current_list_price_check,
      ADD CONSTRAINT items_current_list_price_check CHECK (
        current_list_price > 0 AND current_list_price < 'Infinity'::numeric
      ) NOT VALID`);
  }
}
