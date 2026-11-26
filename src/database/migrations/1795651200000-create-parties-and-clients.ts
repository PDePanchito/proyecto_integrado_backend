import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreatePartiesAndClients1795651200000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.parties (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        rut text NOT NULL,
        rut_key text GENERATED ALWAYS AS (
          upper(regexp_replace(rut, '[.[:space:]]', '', 'g'))
        ) STORED NOT NULL,
        legal_name text NOT NULL,
        business_line text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        CONSTRAINT parties_rut_key_unique UNIQUE (rut_key),
        CONSTRAINT parties_rut_valid CHECK (
          char_length(rut) BETWEEN 1 AND 32 AND rut !~ '^[[:space:]]|[[:space:]]$'
        ),
        CONSTRAINT parties_rut_key_format CHECK (rut_key ~ '^[1-9][0-9]{0,7}-[0-9K]$'),
        CONSTRAINT parties_legal_name_valid CHECK (
          char_length(legal_name) BETWEEN 1 AND 200 AND legal_name !~ '^[[:space:]]|[[:space:]]$'
        ),
        CONSTRAINT parties_business_line_valid CHECK (
          char_length(business_line) BETWEEN 1 AND 200 AND business_line !~ '^[[:space:]]|[[:space:]]$'
        ),
        CONSTRAINT parties_timestamps_consistent CHECK (updated_at >= created_at)
      )
    `);
    await runner.query(`
      CREATE TABLE public.clients (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        party_id integer NOT NULL,
        address_line text NOT NULL,
        address_commune text NOT NULL,
        address_region text NOT NULL,
        address_postal_code text,
        contact_name text NOT NULL,
        contact_email text,
        contact_phone text,
        representative_name text,
        representative_rut text,
        payment_terms text,
        version integer NOT NULL DEFAULT 1,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        deleted_at timestamptz,
        CONSTRAINT clients_party_id_unique UNIQUE (party_id),
        CONSTRAINT clients_party_id_fkey FOREIGN KEY (party_id)
          REFERENCES public.parties(id) ON DELETE RESTRICT,
        CONSTRAINT clients_address_line_valid CHECK (
          char_length(address_line) BETWEEN 1 AND 250 AND address_line !~ '^[[:space:]]|[[:space:]]$'
        ),
        CONSTRAINT clients_address_commune_valid CHECK (
          char_length(address_commune) BETWEEN 1 AND 100 AND address_commune !~ '^[[:space:]]|[[:space:]]$'
        ),
        CONSTRAINT clients_address_region_valid CHECK (
          char_length(address_region) BETWEEN 1 AND 100 AND address_region !~ '^[[:space:]]|[[:space:]]$'
        ),
        CONSTRAINT clients_address_postal_code_valid CHECK (
          char_length(address_postal_code) BETWEEN 1 AND 20
          AND address_postal_code !~ '^[[:space:]]|[[:space:]]$'
        ),
        CONSTRAINT clients_contact_name_valid CHECK (
          char_length(contact_name) BETWEEN 1 AND 150 AND contact_name !~ '^[[:space:]]|[[:space:]]$'
        ),
        CONSTRAINT clients_contact_email_valid CHECK (
          char_length(contact_email) BETWEEN 1 AND 254 AND contact_email !~ '^[[:space:]]|[[:space:]]$'
        ),
        CONSTRAINT clients_contact_phone_format CHECK (contact_phone ~ '^[+][1-9][0-9]{7,14}$'),
        CONSTRAINT clients_contact_required CHECK (contact_email IS NOT NULL OR contact_phone IS NOT NULL),
        CONSTRAINT clients_representative_name_valid CHECK (
          char_length(representative_name) BETWEEN 1 AND 150
          AND representative_name !~ '^[[:space:]]|[[:space:]]$'
        ),
        CONSTRAINT clients_representative_rut_format CHECK (representative_rut ~ '^[1-9][0-9]{0,7}-[0-9K]$'),
        CONSTRAINT clients_representative_name_required CHECK (
          representative_rut IS NULL OR representative_name IS NOT NULL
        ),
        CONSTRAINT clients_payment_terms_valid CHECK (
          char_length(payment_terms) BETWEEN 1 AND 500 AND payment_terms !~ '^[[:space:]]|[[:space:]]$'
        ),
        CONSTRAINT clients_version_positive CHECK (version > 0),
        CONSTRAINT clients_timestamps_consistent CHECK (
          updated_at >= created_at
          AND (deleted_at IS NULL OR (deleted_at >= created_at AND deleted_at <= updated_at))
        )
      )
    `);
    await runner.query('CREATE INDEX clients_active_id_idx ON public.clients (id) WHERE deleted_at IS NULL');
    await runner.query(`
      CREATE TABLE public.audit_outbox (
        event_id uuid PRIMARY KEY,
        payload jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        attempts integer NOT NULL DEFAULT 0,
        next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        last_error_code text,
        CONSTRAINT audit_outbox_payload_valid CHECK (
          jsonb_typeof(payload) = 'object'
          AND payload ->> 'eventId' IS NOT NULL
          AND payload ->> 'eventId' = event_id::text
        ),
        CONSTRAINT audit_outbox_attempts_nonnegative CHECK (attempts >= 0),
        CONSTRAINT audit_outbox_last_error_code_valid CHECK (last_error_code IN (
          'AUDIT_INVALID_EVENT', 'AUDIT_INVALID_ID', 'AUDIT_ID_CONFLICT',
          'AUDIT_NOT_CONFIGURED', 'AUDIT_STORAGE_UNAVAILABLE', 'INTERNAL_ERROR'
        ))
      )
    `);
    await runner.query('CREATE INDEX audit_outbox_next_attempt_idx ON public.audit_outbox (next_attempt_at, event_id)');
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE public.audit_outbox');
    await runner.query('DROP TABLE public.clients');
    await runner.query('DROP TABLE public.parties');
  }
}
