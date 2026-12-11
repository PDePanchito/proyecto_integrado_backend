import type { MigrationInterface, QueryRunner } from 'typeorm';
export class CreateServiceSheetReceipts1796774400000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE public.service_sheet_receipts (
      actor_id integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
      key uuid NOT NULL, sheet_id integer NOT NULL REFERENCES public.service_sheets(id) ON DELETE RESTRICT,
      operation text NOT NULL, request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
      http_status integer NOT NULL CHECK (http_status IN (200,201)), response_body jsonb NOT NULL,
      location text, PRIMARY KEY(actor_id,key)
    ); CREATE INDEX service_sheet_receipts_sheet_idx ON public.service_sheet_receipts(sheet_id)`);
  }
  async down(runner: QueryRunner): Promise<void> { await runner.query('DROP TABLE public.service_sheet_receipts'); }
}
