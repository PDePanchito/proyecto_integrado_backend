import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSupplierFicha1796515200000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    // No supplier API existed before D1. Refuse to invent contacts or payment days for existing rows.
    await runner.query(`LOCK TABLE public.suppliers IN ACCESS EXCLUSIVE MODE;
      DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.suppliers) THEN
        RAISE EXCEPTION 'D1 requires an empty suppliers table; reconcile legacy suppliers before migration';
      END IF; END $$;
      ALTER TABLE public.suppliers
        ADD COLUMN contact_name text NOT NULL CONSTRAINT suppliers_contact_name_valid CHECK (
          char_length(contact_name) BETWEEN 1 AND 150 AND contact_name !~ '^[[:space:]]|[[:space:]]$'
        ),
        ADD COLUMN contact_email text CONSTRAINT suppliers_contact_email_valid CHECK (
          char_length(contact_email) BETWEEN 1 AND 254 AND contact_email !~ '^[[:space:]]|[[:space:]]$'
        ),
        ADD COLUMN contact_phone text CONSTRAINT suppliers_contact_phone_format CHECK (contact_phone ~ '^[+][1-9][0-9]{7,14}$'),
        ADD COLUMN payment_days integer NOT NULL CONSTRAINT suppliers_payment_days_range CHECK (payment_days BETWEEN 0 AND 365),
        ADD COLUMN payment_terms text CONSTRAINT suppliers_payment_terms_valid CHECK (
          char_length(payment_terms) BETWEEN 1 AND 500 AND payment_terms !~ '^[[:space:]]|[[:space:]]$'
        ),
        ADD COLUMN bank_name text CONSTRAINT suppliers_bank_name_valid CHECK (
          char_length(bank_name) BETWEEN 1 AND 100 AND bank_name !~ '^[[:space:]]|[[:space:]]$'
        ),
        ADD COLUMN bank_account_type text CONSTRAINT suppliers_bank_account_type_valid CHECK (
          bank_account_type IN ('corriente', 'vista', 'ahorro')
        ),
        ADD COLUMN bank_account_number_ciphertext text CONSTRAINT suppliers_bank_account_number_ciphertext_format CHECK (
          bank_account_number_ciphertext ~ '^v1:[A-Za-z0-9_-]{43,78}$'
        ),
        ADD COLUMN version integer NOT NULL DEFAULT 1 CONSTRAINT suppliers_version_positive CHECK (version > 0),
        ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        ADD COLUMN updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        ADD CONSTRAINT suppliers_contact_required CHECK (contact_email IS NOT NULL OR contact_phone IS NOT NULL),
        ADD CONSTRAINT suppliers_bank_account_complete CHECK (
          (bank_name IS NULL) = (bank_account_type IS NULL)
          AND (bank_name IS NULL) = (bank_account_number_ciphertext IS NULL)
        ),
        ADD CONSTRAINT suppliers_timestamps_consistent CHECK (updated_at >= created_at)`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE public.suppliers
      DROP COLUMN contact_name, DROP COLUMN contact_email, DROP COLUMN contact_phone,
      DROP COLUMN payment_days, DROP COLUMN payment_terms, DROP COLUMN bank_name, DROP COLUMN bank_account_type,
      DROP COLUMN bank_account_number_ciphertext, DROP COLUMN version, DROP COLUMN created_at, DROP COLUMN updated_at`);
  }
}
