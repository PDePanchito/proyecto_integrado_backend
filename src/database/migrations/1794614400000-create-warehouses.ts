import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateWarehouses1794614400000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE public.warehouses (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        name text NOT NULL CONSTRAINT warehouses_name_nonblank CHECK (name ~ '[^[:space:]]')
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE public.warehouses');
  }
}
