import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreatePurchaseOrders1797192800000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE public.purchase_orders (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        order_number text NOT NULL CONSTRAINT purchase_orders_order_number_key UNIQUE
          CHECK (order_number ~ '^[A-Z0-9][A-Z0-9_-]{0,39}$'),
        supplier_id integer NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
        order_date date NOT NULL,
        notes text CHECK (char_length(notes) BETWEEN 1 AND 500),
        created_by integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX purchase_orders_list_idx ON public.purchase_orders(order_date DESC, id DESC);
      CREATE INDEX purchase_orders_supplier_idx ON public.purchase_orders(supplier_id, order_date DESC, id DESC);

      -- The unit is a snapshot, not a reference to items(id, unit): the catalog unit may change later.
      CREATE TABLE public.purchase_order_lines (
        purchase_order_id integer NOT NULL REFERENCES public.purchase_orders(id) ON DELETE RESTRICT,
        line_number smallint NOT NULL CHECK (line_number BETWEEN 1 AND 100),
        item_id integer NOT NULL REFERENCES public.items(id) ON DELETE RESTRICT,
        unit text NOT NULL CHECK (unit IN ('UN', 'M')),
        quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
        unit_price numeric(18,2) NOT NULL CHECK (unit_price >= 0),
        CHECK (unit <> 'UN' OR quantity = trunc(quantity)),
        PRIMARY KEY (purchase_order_id, line_number),
        UNIQUE (purchase_order_id, item_id)
      );
      CREATE INDEX purchase_order_lines_item_idx ON public.purchase_order_lines(item_id);

      CREATE FUNCTION public.purchase_orders_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'Purchase orders are immutable' USING ERRCODE = '23514';
      END $$;
      CREATE TRIGGER purchase_orders_immutable BEFORE UPDATE OR DELETE ON public.purchase_orders
        FOR EACH ROW EXECUTE FUNCTION public.purchase_orders_immutable();
      CREATE TRIGGER purchase_order_lines_immutable BEFORE UPDATE OR DELETE ON public.purchase_order_lines
        FOR EACH ROW EXECUTE FUNCTION public.purchase_orders_immutable();
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`DROP TABLE public.purchase_order_lines;
      DROP TABLE public.purchase_orders;
      DROP FUNCTION public.purchase_orders_immutable();`);
  }
}
