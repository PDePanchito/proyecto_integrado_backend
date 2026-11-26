import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateInventory1795824000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.inventory_balances (
        warehouse_id integer NOT NULL REFERENCES public.warehouses(id) ON DELETE RESTRICT,
        item_id integer NOT NULL REFERENCES public.items(id) ON DELETE RESTRICT,
        quantity numeric(18,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0 AND quantity < 'Infinity'::numeric),
        version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
        PRIMARY KEY (warehouse_id, item_id)
      );
      CREATE TABLE public.inventory_job_balances (
        job_id integer NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
        item_id integer NOT NULL REFERENCES public.items(id) ON DELETE RESTRICT,
        quantity numeric(18,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0 AND quantity < 'Infinity'::numeric),
        PRIMARY KEY (job_id, item_id)
      );
      CREATE TABLE public.inventory_counts (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        warehouse_id integer NOT NULL REFERENCES public.warehouses(id) ON DELETE RESTRICT,
        item_id integer NOT NULL,
        unit text NOT NULL,
        expected_quantity numeric(18,3) NOT NULL CHECK (expected_quantity >= 0 AND expected_quantity < 'Infinity'::numeric),
        counted_quantity numeric(18,3) NOT NULL CHECK (counted_quantity >= 0 AND counted_quantity < 'Infinity'::numeric),
        difference numeric(18,3) GENERATED ALWAYS AS (counted_quantity - expected_quantity) STORED NOT NULL,
        expected_version bigint NOT NULL CHECK (expected_version >= 0),
        recorded_by integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        status text NOT NULL CHECK (status IN ('pending', 'closed', 'authorized', 'rejected')),
        decision_reason text CHECK (char_length(decision_reason) BETWEEN 1 AND 1000 AND decision_reason ~ '[^[:space:]]'),
        decided_by integer REFERENCES public.accounts(id) ON DELETE RESTRICT,
        decided_at timestamptz,
        FOREIGN KEY (item_id, unit) REFERENCES public.items(id, unit) ON DELETE RESTRICT,
        CHECK (unit <> 'UN' OR (expected_quantity = trunc(expected_quantity) AND counted_quantity = trunc(counted_quantity))),
        CHECK ((difference = 0 AND status = 'closed') OR (difference <> 0 AND status IN ('pending', 'authorized', 'rejected'))),
        CHECK (
          (status IN ('closed', 'pending') AND num_nonnulls(decision_reason, decided_by, decided_at) = 0)
          OR (status IN ('authorized', 'rejected') AND num_nonnulls(decision_reason, decided_by, decided_at) = 3
            AND decided_at >= recorded_at)
        )
      );
      CREATE UNIQUE INDEX inventory_counts_pending_unique ON public.inventory_counts (warehouse_id, item_id) WHERE status = 'pending';
      CREATE TABLE public.inventory_movements (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        folio text GENERATED ALWAYS AS ('MOV-' || id::text) STORED NOT NULL UNIQUE,
        type text NOT NULL CHECK (type IN ('ingreso_compra', 'egreso_obra', 'devolucion_obra', 'merma', 'ajuste_conteo', 'reversa')),
        warehouse_id integer NOT NULL REFERENCES public.warehouses(id) ON DELETE RESTRICT,
        supplier_id integer REFERENCES public.suppliers(id) ON DELETE RESTRICT,
        document_number text CHECK (char_length(document_number) BETWEEN 1 AND 200 AND document_number ~ '[^[:space:]]'),
        purchase_order_reference text CHECK (char_length(purchase_order_reference) BETWEEN 1 AND 200 AND purchase_order_reference ~ '[^[:space:]]'),
        job_id integer REFERENCES public.jobs(id) ON DELETE RESTRICT,
        reason text CHECK (char_length(reason) BETWEEN 1 AND 1000 AND reason ~ '[^[:space:]]'),
        author_id integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        occurred_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        line_count smallint NOT NULL CHECK (line_count BETWEEN 1 AND 100),
        reverses_id integer UNIQUE REFERENCES public.inventory_movements(id) ON DELETE RESTRICT,
        count_id integer UNIQUE REFERENCES public.inventory_counts(id) ON DELETE RESTRICT,
        CHECK (reverses_id <> id),
        CONSTRAINT inventory_movements_metadata CHECK (
          (type = 'ingreso_compra' AND supplier_id IS NOT NULL AND document_number IS NOT NULL AND job_id IS NULL AND reason IS NULL AND reverses_id IS NULL AND count_id IS NULL)
          OR (type IN ('egreso_obra', 'devolucion_obra') AND job_id IS NOT NULL AND num_nonnulls(supplier_id, document_number, purchase_order_reference, reason, reverses_id, count_id) = 0)
          OR (type = 'merma' AND reason IS NOT NULL AND num_nonnulls(supplier_id, document_number, purchase_order_reference, job_id, reverses_id, count_id) = 0)
          OR (type = 'ajuste_conteo' AND count_id IS NOT NULL AND num_nonnulls(supplier_id, document_number, purchase_order_reference, job_id, reverses_id) = 0)
          OR (type = 'reversa' AND reverses_id IS NOT NULL AND count_id IS NULL)
        )
      );
      CREATE TABLE public.inventory_movement_lines (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        movement_id integer NOT NULL REFERENCES public.inventory_movements(id) ON DELETE RESTRICT,
        line_number smallint NOT NULL CHECK (line_number BETWEEN 1 AND 100),
        item_id integer NOT NULL,
        unit text NOT NULL,
        quantity numeric(18,3) NOT NULL CHECK (quantity > 0 AND quantity < 'Infinity'::numeric),
        unit_cost numeric(18,2) NOT NULL CHECK (unit_cost > 0 AND unit_cost < 'Infinity'::numeric),
        stock_sign smallint NOT NULL CHECK (stock_sign IN (-1, 1)),
        delivered_sign smallint NOT NULL CHECK (delivered_sign IN (-1, 0, 1)),
        stock_delta numeric(18,3) GENERATED ALWAYS AS (quantity * stock_sign) STORED NOT NULL,
        delivered_delta numeric(18,3) GENERATED ALWAYS AS (quantity * delivered_sign) STORED NOT NULL,
        reverses_line_id integer UNIQUE REFERENCES public.inventory_movement_lines(id) ON DELETE RESTRICT,
        FOREIGN KEY (item_id, unit) REFERENCES public.items(id, unit) ON DELETE RESTRICT,
        CHECK (unit <> 'UN' OR quantity = trunc(quantity)),
        UNIQUE (movement_id, item_id),
        UNIQUE (movement_id, line_number)
      );
      CREATE TABLE public.inventory_reversal_requests (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        movement_id integer NOT NULL REFERENCES public.inventory_movements(id) ON DELETE RESTRICT,
        reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000 AND reason ~ '[^[:space:]]'),
        requested_by integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'authorized', 'rejected')),
        decision_reason text CHECK (char_length(decision_reason) BETWEEN 1 AND 1000 AND decision_reason ~ '[^[:space:]]'),
        decided_by integer REFERENCES public.accounts(id) ON DELETE RESTRICT,
        decided_at timestamptz,
        reversal_movement_id integer UNIQUE REFERENCES public.inventory_movements(id) ON DELETE RESTRICT,
        CHECK (
          (status = 'pending' AND num_nonnulls(decision_reason, decided_by, decided_at, reversal_movement_id) = 0)
          OR (status IN ('authorized', 'rejected') AND num_nonnulls(decision_reason, decided_by, decided_at) = 3
            AND decided_at >= requested_at AND ((status = 'authorized') = (reversal_movement_id IS NOT NULL)))
        )
      );
      CREATE UNIQUE INDEX inventory_reversal_requests_pending_unique ON public.inventory_reversal_requests (movement_id) WHERE status = 'pending';
      CREATE TABLE public.inventory_idempotency (
        actor_id integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        key uuid NOT NULL,
        operation text NOT NULL CHECK (operation ~ '^(POST|PUT|PATCH|DELETE) /[^[:space:]]*$'),
        request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
        http_status smallint NOT NULL CHECK (http_status IN (200, 201)),
        response_body jsonb NOT NULL,
        location text,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        movement_id integer REFERENCES public.inventory_movements(id) ON DELETE RESTRICT,
        reversal_request_id integer REFERENCES public.inventory_reversal_requests(id) ON DELETE RESTRICT,
        count_id integer REFERENCES public.inventory_counts(id) ON DELETE RESTRICT,
        PRIMARY KEY (actor_id, key),
        CHECK (num_nonnulls(movement_id, reversal_request_id, count_id) = 1)
      );
      CREATE TABLE public.inventory_evidence_links (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        movement_id integer REFERENCES public.inventory_movements(id) ON DELETE RESTRICT,
        count_id integer REFERENCES public.inventory_counts(id) ON DELETE RESTRICT,
        attachment_id integer,
        CHECK (num_nonnulls(movement_id, count_id) = 1)
      )
    `);
    await runner.query(`
      CREATE FUNCTION public.inventory_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'Inventory ledger is immutable' USING ERRCODE = '23514';
      END $$;
      CREATE TRIGGER inventory_movements_immutable BEFORE UPDATE OR DELETE ON public.inventory_movements
        FOR EACH ROW EXECUTE FUNCTION public.inventory_immutable();
      CREATE TRIGGER inventory_movement_lines_immutable BEFORE UPDATE OR DELETE ON public.inventory_movement_lines
        FOR EACH ROW EXECUTE FUNCTION public.inventory_immutable();

      CREATE FUNCTION public.inventory_decision_only() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'Inventory facts are immutable' USING ERRCODE = '23514';
        END IF;
        IF TG_OP = 'INSERT' THEN
          IF NEW.status NOT IN ('pending', 'closed') THEN
            RAISE EXCEPTION 'Inventory decisions require a pending record' USING ERRCODE = '23514';
          END IF;
        ELSIF OLD.status <> 'pending' OR NEW.status NOT IN ('authorized', 'rejected')
          OR (to_jsonb(OLD) - ARRAY['status', 'decision_reason', 'decided_by', 'decided_at', 'reversal_movement_id', 'difference'])
            IS DISTINCT FROM
             (to_jsonb(NEW) - ARRAY['status', 'decision_reason', 'decided_by', 'decided_at', 'reversal_movement_id', 'difference']) THEN
          RAISE EXCEPTION 'Only a pending inventory decision may change' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER inventory_counts_decision_only BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_counts
        FOR EACH ROW EXECUTE FUNCTION public.inventory_decision_only();
      CREATE TRIGGER inventory_reversal_requests_decision_only BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_reversal_requests
        FOR EACH ROW EXECUTE FUNCTION public.inventory_decision_only();

      CREATE FUNCTION public.inventory_validate_movement(movement integer) RETURNS void LANGUAGE plpgsql AS $$
      DECLARE
        m public.inventory_movements%ROWTYPE;
        original public.inventory_movements%ROWTYPE;
        c public.inventory_counts%ROWTYPE;
      BEGIN
        SELECT * INTO STRICT m FROM public.inventory_movements WHERE id = movement;
        IF (SELECT count(*) FROM public.inventory_movement_lines WHERE movement_id = m.id) <> m.line_count
          OR (SELECT max(line_number) FROM public.inventory_movement_lines WHERE movement_id = m.id) <> m.line_count THEN
          RAISE EXCEPTION 'Movement lines must be complete and consecutive' USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
          SELECT 1 FROM public.inventory_movement_lines l WHERE l.movement_id = m.id AND (
            (m.type = 'ingreso_compra' AND (l.stock_sign <> 1 OR l.delivered_sign <> 0))
            OR (m.type = 'egreso_obra' AND (l.stock_sign <> -1 OR l.delivered_sign <> 1))
            OR (m.type = 'devolucion_obra' AND (l.stock_sign <> 1 OR l.delivered_sign <> -1))
            OR (m.type = 'merma' AND (l.stock_sign <> -1 OR l.delivered_sign <> 0))
            OR (m.type <> 'reversa' AND l.reverses_line_id IS NOT NULL)
          )
        ) THEN
          RAISE EXCEPTION 'Movement line signs do not match its type' USING ERRCODE = '23514';
        END IF;
        IF m.type = 'reversa' THEN
          SELECT * INTO STRICT original FROM public.inventory_movements WHERE id = m.reverses_id;
          IF original.type = 'reversa' OR m.warehouse_id <> original.warehouse_id
            OR m.job_id IS DISTINCT FROM original.job_id OR m.line_count <> original.line_count THEN
            RAISE EXCEPTION 'Reversal header does not match original' USING ERRCODE = '23514';
          END IF;
          IF EXISTS (
            SELECT 1 FROM public.inventory_movement_lines l
            LEFT JOIN public.inventory_movement_lines o ON o.id = l.reverses_line_id
            WHERE l.movement_id = m.id AND (o.id IS NULL OR o.movement_id <> original.id
              OR (l.line_number, l.item_id, l.unit, l.quantity, l.unit_cost, l.stock_sign, l.delivered_sign)
                IS DISTINCT FROM (o.line_number, o.item_id, o.unit, o.quantity, o.unit_cost, -o.stock_sign, -o.delivered_sign))
          ) THEN
            RAISE EXCEPTION 'Reversal must copy every original line with opposite deltas' USING ERRCODE = '23514';
          END IF;
        ELSIF m.type = 'ajuste_conteo' THEN
          SELECT * INTO STRICT c FROM public.inventory_counts WHERE id = m.count_id;
          IF c.status <> 'authorized' OR c.warehouse_id <> m.warehouse_id OR m.line_count <> 1 OR EXISTS (
            SELECT 1 FROM public.inventory_movement_lines l WHERE l.movement_id = m.id
              AND (l.item_id <> c.item_id OR l.unit <> c.unit OR l.quantity <> abs(c.difference)
                OR l.stock_sign <> sign(c.difference) OR l.delivered_sign <> 0)
          ) THEN
            RAISE EXCEPTION 'Adjustment must match its authorized count' USING ERRCODE = '23514';
          END IF;
        END IF;
      END $$;
      CREATE FUNCTION public.inventory_movement_complete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_TABLE_NAME = 'inventory_movements' THEN
          PERFORM public.inventory_validate_movement(NEW.id);
        ELSE
          PERFORM public.inventory_validate_movement(NEW.movement_id);
        END IF;
        RETURN NULL;
      END $$;
      CREATE CONSTRAINT TRIGGER inventory_movements_complete AFTER INSERT ON public.inventory_movements
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.inventory_movement_complete();
      CREATE CONSTRAINT TRIGGER inventory_movement_lines_complete AFTER INSERT ON public.inventory_movement_lines
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.inventory_movement_complete();

      CREATE FUNCTION public.inventory_count_complete() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE c public.inventory_counts%ROWTYPE;
      BEGIN
        SELECT * INTO STRICT c FROM public.inventory_counts WHERE id = NEW.id;
        IF (SELECT count(*) FROM public.inventory_movements WHERE count_id = c.id AND type = 'ajuste_conteo')
          <> (CASE WHEN c.status = 'authorized' THEN 1 ELSE 0 END) THEN
          RAISE EXCEPTION 'Only authorized counts have exactly one adjustment' USING ERRCODE = '23514';
        END IF;
        RETURN NULL;
      END $$;
      CREATE CONSTRAINT TRIGGER inventory_counts_complete AFTER INSERT OR UPDATE ON public.inventory_counts
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.inventory_count_complete();
      CREATE FUNCTION public.inventory_request_complete() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE r public.inventory_reversal_requests%ROWTYPE;
      BEGIN
        SELECT * INTO STRICT r FROM public.inventory_reversal_requests WHERE id = NEW.id;
        IF EXISTS (SELECT 1 FROM public.inventory_movements WHERE id = r.movement_id AND type = 'reversa')
          OR (r.status = 'authorized' AND NOT EXISTS (
            SELECT 1 FROM public.inventory_movements WHERE id = r.reversal_movement_id AND type = 'reversa' AND reverses_id = r.movement_id
          )) THEN
          RAISE EXCEPTION 'Request must reference its original movement and reversal' USING ERRCODE = '23514';
        END IF;
        RETURN NULL;
      END $$;
      CREATE CONSTRAINT TRIGGER inventory_reversal_requests_complete AFTER INSERT OR UPDATE ON public.inventory_reversal_requests
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.inventory_request_complete();
    `);
    // Cover history filters and referencing columns not already led by a PK/unique index.
    await runner.query(`
      CREATE INDEX inventory_movements_created_idx ON public.inventory_movements (created_at DESC, id DESC);
      CREATE INDEX inventory_movements_warehouse_idx ON public.inventory_movements (warehouse_id, created_at DESC, id DESC);
      CREATE INDEX inventory_movements_job_idx ON public.inventory_movements (job_id, created_at DESC, id DESC);
      CREATE INDEX inventory_movements_type_idx ON public.inventory_movements (type, created_at DESC, id DESC);
      CREATE INDEX inventory_movements_supplier_idx ON public.inventory_movements (supplier_id);
      CREATE INDEX inventory_movements_author_idx ON public.inventory_movements (author_id);
      CREATE INDEX inventory_movement_lines_item_idx ON public.inventory_movement_lines (item_id, movement_id);
      CREATE INDEX inventory_balances_item_idx ON public.inventory_balances (item_id);
      CREATE INDEX inventory_job_balances_item_idx ON public.inventory_job_balances (item_id, job_id);
      CREATE INDEX inventory_reversal_requests_status_idx ON public.inventory_reversal_requests (status, requested_at DESC, id DESC);
      CREATE INDEX inventory_reversal_requests_movement_idx ON public.inventory_reversal_requests (movement_id, id DESC);
      CREATE INDEX inventory_reversal_requests_actor_idx ON public.inventory_reversal_requests (requested_by);
      CREATE INDEX inventory_reversal_requests_decider_idx ON public.inventory_reversal_requests (decided_by);
      CREATE INDEX inventory_counts_status_idx ON public.inventory_counts (status, recorded_at DESC, id DESC);
      CREATE INDEX inventory_counts_warehouse_item_idx ON public.inventory_counts (warehouse_id, item_id, id DESC);
      CREATE INDEX inventory_counts_item_idx ON public.inventory_counts (item_id, unit);
      CREATE INDEX inventory_counts_actor_idx ON public.inventory_counts (recorded_by);
      CREATE INDEX inventory_counts_decider_idx ON public.inventory_counts (decided_by);
      CREATE INDEX inventory_idempotency_movement_idx ON public.inventory_idempotency (movement_id);
      CREATE INDEX inventory_idempotency_request_idx ON public.inventory_idempotency (reversal_request_id);
      CREATE INDEX inventory_idempotency_count_idx ON public.inventory_idempotency (count_id);
      CREATE INDEX inventory_evidence_links_movement_idx ON public.inventory_evidence_links (movement_id);
      CREATE INDEX inventory_evidence_links_count_idx ON public.inventory_evidence_links (count_id)
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE public.inventory_evidence_links, public.inventory_idempotency,
        public.inventory_reversal_requests, public.inventory_movement_lines,
        public.inventory_movements, public.inventory_counts,
        public.inventory_job_balances, public.inventory_balances;
      DROP FUNCTION public.inventory_request_complete(), public.inventory_count_complete(),
        public.inventory_movement_complete(), public.inventory_validate_movement(integer),
        public.inventory_decision_only(), public.inventory_immutable()
    `);
  }
}
