# Purchase orders API contract (MVP-D9)

Proposal for review by Francisco, dated 11 Dec 2026. It covers the backend for
[frontend #24](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/24) (D9, HU-21).
It keeps the transport, session, validation and error conventions of the
[suppliers contract](suppliers-api-contract.md) (D1) and the decimal conventions of the
[inventory contract](inventory-api-contract.md) (D4); this document lists only what is specific to
purchase orders. Examples use the V1 dataset (OC-DEMO-0001 to PRV-01 with ART-001 and ART-002).
IDs and timestamps are illustrative.

Fields and permissions are proposals until Francisco approves them. The points to confirm are listed
at the end.

## Scope

A purchase order records what finance asked a supplier for: supplier, date and item lines with
quantity and unit price. The API computes the line amounts and the total, and keeps the order for
later consultation with its author and creation time. Creating an order never changes stock,
balances or catalog prices: goods enter only through the D4 purchase receipt (`ingreso_compra`),
which already carries `purchaseOrderReference`. Orders cannot be edited or deleted in the MVP.

This proposal uses manual order numbers and the existing D4 text reference. The October HU-21
backlog items for a system-generated sequential order number, partial receipts against an order
and outstanding quantities per line remain pending.

## Transport and session

Identical to suppliers: same-origin `/api` proxy, the `__Host-omega_session` cookie, the
`Origin` / `X-Omega-Request: 1` / `Content-Type: application/json` headers on POST, the 100 KiB JSON
limit, strict inputs that reject unknown keys, `Cache-Control: no-store` on every response
(including failures), and session revalidation on every request and inside the create transaction.
POST uses the items rate limit: 120 mutation requests per IP per minute, 429 `RATE_LIMITED`.
Only list routes accept query parameters; GET requests have no body.

## Endpoints and permissions

| Request | Input | Success |
| --- | --- | --- |
| `GET /api/purchase-orders` | Optional `q`, `supplierId`, `limit`, `offset`; or exact `orderNumber` with optional `limit` and `offset=0`; no body | 200 list envelope |
| `GET /api/purchase-orders/:id` | No query or body | 200 PurchaseOrder |
| `POST /api/purchase-orders` | CreatePurchaseOrder JSON | 201 PurchaseOrder; `Location: /api/purchase-orders/:id` |
| `GET /api/purchase-orders/item-options` | Optional `q`, `limit`, `offset`; no body | 200 list envelope of item options |

There is no PATCH, PUT or DELETE; they behave like unsupported methods on suppliers (404
`NOT_FOUND`, no `Allow` header). Path IDs are positive decimal PostgreSQL integers without leading
zeros; anything else is 404 after authorization.

| Role | List and detail | `unitPrice`, `lineAmount`, `totalAmount` | Create | Item options |
| --- | --- | --- | --- | --- |
| `finance` | Yes | Yes | Yes | Yes |
| `management` | Yes | Yes | 403 | 403 |
| `warehouse` | Yes | No (keys omitted) | 403 | 403 |
| `supervisor`, `technician`, `reader` | 403 | 403 | 403 | 403 |
| No session | 401 | Never | 401 | 401 |

Session and role authorization happen before parsing inputs or looking up the ID, as for items.
Warehouse reads orders so Bodega can check what it should receive and type the order number in the
D4 receipt. As in inventory, Bodega never receives prices: the serializer removes the keys, the
screen does not hide them.

Finance cannot read `/api/items` (D2 gives it 403), so the order form uses `item-options`: active
items only, each as `{"id","itemCode","name","unit"}`, without list price or stock. The supplier
selector uses the existing `GET /api/suppliers?isActive=true&q=...`, which finance already reads.

## Create, detail and list JSON

`POST /api/purchase-orders` request (OC-DEMO-0001):

```json
{
  "orderNumber": "OC-DEMO-0001",
  "supplierId": 21,
  "orderDate": "2026-11-20",
  "notes": null,
  "lines": [
    {"itemId": 101, "quantity": "24.000", "unitPrice": "85000.00"},
    {"itemId": 102, "quantity": "6.000", "unitPrice": "6500.00"}
  ]
}
```

201 response for `finance`, with `Location: /api/purchase-orders/31`.
`GET /api/purchase-orders/31` returns the same PurchaseOrder:

```json
{
  "id": 31,
  "orderNumber": "OC-DEMO-0001",
  "supplier": {"id": 21, "supplierCode": "PRV-01", "legalName": "Refrigeración Sur Demo SpA", "isActive": true},
  "orderDate": "2026-11-20",
  "notes": null,
  "lines": [
    {"lineNumber": 1, "itemId": 101, "itemCode": "ART-001", "itemName": "Gas refrigerante R-410A, cilindro 11,3 kg",
     "unit": "UN", "quantity": "24.000", "unitPrice": "85000.00", "lineAmount": "2040000.00000"},
    {"lineNumber": 2, "itemId": 102, "itemCode": "ART-002", "itemName": "Filtro secador 3/8 pulgada",
     "unit": "UN", "quantity": "6.000", "unitPrice": "6500.00", "lineAmount": "39000.00000"}
  ],
  "lineCount": 2,
  "totalAmount": "2079000.00000",
  "createdBy": {"id": 3, "displayName": "Analista Finanzas Demo"},
  "createdAt": "2026-11-20T13:00:00.000Z"
}
```

`warehouse` receives the same object without `unitPrice`, `lineAmount` and `totalAmount`. `notes`
is always present and may be null. Lines keep the order in which they were sent (`lineNumber` 1 to
n). Supplier and item code and name come from the current catalog; `unit`, `quantity` and
`unitPrice` are stored on the line at creation and never change. The line `unit` is the item's unit
captured when the order is created (see Persistence), so the order always shows the unit it was
written against even if the catalog unit changes afterward: an order of `2.500 M` keeps `2.500 M`
and is never reread as `2.500 UN`. The response never uses the current catalog unit for a line.

`GET /api/purchase-orders?limit=20&offset=0` returns
`{"items":[PurchaseOrderSummary],"total":1,"limit":20,"offset":0}` with the suppliers list rules:
`limit` 1–100 (default 20), `offset` 0–2147483647 (default 0), count and items from one snapshot.
A summary is the PurchaseOrder without `lines`. The order is `order_date DESC, id DESC`. Optional `q`
(trimmed, nonblank, at most 100 characters) is a case-insensitive literal substring of
`orderNumber`, the supplier `legalName` or the supplier `supplierCode`, with SQL wildcards escaped.
Optional `supplierId` (positive integer) filters by supplier; an unknown supplier gives an empty
page.

`GET /api/purchase-orders?orderNumber=OC-DEMO-0001` matches the entire normalized order number by
equality and returns the same envelope with zero or one item. Normalization is identical to create.
This lookup excludes `q` and `supplierId` and accepts only the first page. The recovery client sends
only `orderNumber`, using the default `limit=20` and `offset=0`.

`GET /api/purchase-orders/item-options` uses the same envelope and paging, orders by
`item_code ASC, id ASC`, and matches `q` against `itemCode` and `name`.

## Validation

All objects reject unknown keys, including nested lines. Text is trimmed; populated values cannot be
blank or contain control characters. The input never includes author, creation time, line numbers,
line amounts or totals; those keys fail as `UNEXPECTED_PARAMETER`.

| Field | Rules |
| --- | --- |
| `orderNumber` | Required. Trimmed and uppercased, then `^[A-Z0-9][A-Z0-9_-]{0,39}$` (the supplier and item code rule). Unique across all orders. |
| `supplierId` | Required positive JSON integer. Unknown gives 404 `NOT_FOUND`; inactive gives `supplierId` / `OUT_OF_RANGE`. |
| `orderDate` | Required real calendar date, exact `YYYY-MM-DD`, years 0001–9999, without timezone, like the D3 `startDate`. The backend computes no “today”; the form proposes today in `America/Santiago`. |
| `notes` | Optional nullable text, maximum 500. Omitted means null. |
| `lines` | 1–100 entries; an item may appear only once (`DUPLICATE` on its later `lines.N.itemId`). |
| `lines.N.itemId` | Required positive JSON integer. Unknown gives 404 `NOT_FOUND`; inactive gives `lines.N.itemId` / `OUT_OF_RANGE`. |
| `lines.N.quantity` | Same rule as the D4 `quantity`: decimal string > 0 accepted by numeric(18,3), no exponent, comma or whitespace; it is validated against the unit captured under lock for that line (see Persistence), and when that unit is `UN` the quantity must be integral. |
| `lines.N.unitPrice` | Decimal string ≥ 0 accepted by numeric(18,2) (at most 16 integer and 2 fractional digits), no exponent, comma or whitespace. Zero is allowed; negative gives `OUT_OF_RANGE`. |
| `q`, `supplierId`, `limit`, `offset` (query) | As in the suppliers list. |
| `query.orderNumber` | Optional single string on the purchase-order list. Use the create field's trim, uppercase, format and control-character checks. Blank or malformed values give `INVALID_FORMAT`; repeated or nested values give `INVALID_TYPE`. |
| Exact lookup combinations | With `orderNumber`, `query.q` and `query.supplierId` give `UNEXPECTED_PARAMETER`, and a positive `query.offset` gives `OUT_OF_RANGE`. `limit` retains the normal range. |

Structural validation runs before any reference or uniqueness check, and every independently
detectable field error is returned together in `details`. Reference checks (supplier and items) run
next, then the `orderNumber` uniqueness check. Any failure saves nothing: there are no partial
orders. Invalid list queries return 400 `VALIDATION_FAILED` with safe `query.*` details.

## Persistence and calculation

The create is one transaction: revalidate the session, read the supplier and every listed item
`FOR SHARE` (a concurrent deactivation waits, or the create sees the item inactive), insert the
order and its lines, and insert the audit event. Under that same `FOR SHARE` read, each line
snapshots the item's current `unit` into `purchase_order_lines.unit` and the quantity is validated
against that snapshot (the integer rule for `UN`), so a D2 unit change cannot slip in between the
check and the stored value. `createdBy` is the session account and `createdAt` the server time.

`lineAmount = quantity × unitPrice` and `totalAmount = Σ lineAmount` are computed by PostgreSQL
numeric when the order is read, from the stored immutable lines, so a total can never drift from its
lines. They are strings with five fractional digits, like the D4 `lineAmount`. Amounts are net CLP
without VAT, like inventory costs. The client never sends them; the screen does not compute money
with JavaScript floats.

Creating an order does not touch inventory balances, movements or `items.current_list_price`, so
stock stays the same (CP-21: ART-001 and ART-002 stay at 0).

Acceptance (unit snapshot): create an order whose line is recorded as `2.500 M`, then change that
item's catalog unit under D2 (allowed while it has no movements or counts), then `GET` the order:
the line still reports `unit: "M"` and `quantity: "2.500"`, never the new catalog unit.

## Double submit and concurrency

`POST /api/purchase-orders` has no `Idempotency-Key` and no replay, as for suppliers. The unique
`orderNumber` protects against a repeated confirm: resending the same order returns 400
`VALIDATION_FAILED` with `orderNumber` / `DUPLICATE` and saves nothing. Two concurrent creates with
the same normalized number produce one order and one duplicate failure. The screen disables the
confirm button while the request is pending and retains the submitted payload for recovery.

After an uncertain response, recover through the exact `orderNumber` lookup and load any matching
order's detail by ID. The exact match identifies the candidate to compare against the submitted
payload. Compare the normalized `orderNumber`, `supplier.id` against `supplierId`, `orderDate`,
trimmed `notes` (omitted notes are null), and each line's `itemId`, `quantity` and `unitPrice` in
`lineNumber` order. Compare decimal quantities and prices at their stored scales (three and two
decimal places) using exact arithmetic. Catalog display fields and server-generated fields are
outside the comparison.

- An exact detail match confirms an order with the submitted contents.
- Any difference is a recovery conflict. Keep the original input and show the existing order for
  review without confirming the submission or creating another order.
- An empty result leaves the submission unconfirmed and can precede the first transaction's commit.
  A user-initiated retry uses the same normalized order number and original payload. If it receives
  `DUPLICATE`, repeat the exact lookup and detail comparison. If either read fails, retry that read
  before deciding whether to submit again.

### Recovery acceptance checks

- Store only `OC-DEMO-00010` and verify `q=OC-DEMO-0001` can match it while `orderNumber=OC-DEMO-0001`
  returns `{items:[],total:0,limit:20,offset:0}`. Add `OC-DEMO-0001` and verify the exact lookup of
  its padded lowercase form returns that order alone, including where a supplier name contains
  the same text. Verify blank, malformed, repeated and nested order numbers return 400, as does
  combining `orderNumber` with `q`, `supplierId` or nonzero `offset`.
- Lose the 201 response and recover an order whose supplier, date, notes and ordered lines match
  the original submission. Equivalent decimal strings such as `24` and `24.000` match. A different
  note, line value or line order produces a conflict.
- Create concurrently from two finance sessions using spellings that normalize to the same number
  and different payloads. Verify one 201 and one 400 `orderNumber` / `DUPLICATE`, with one stored
  order. Recovery confirms only the payload that matches the saved detail. The other submission
  stays unconfirmed and produces no further create.

## Receipt link with D4

D4 does not change. When the goods arrive, Bodega records the `ingreso_compra` in inventory and
types the order number in `purchaseOrderReference` (V1 M01 and M02 use `OC-DEMO-0001`). D4 keeps
accepting that field as free text, so the link is the exact text, not a foreign key, and the MVP
does not track received quantities per order. D11 payables can reference the same order number
(V1 CXP-02).

The order always reports its own stored line unit; the receipt keeps D4's own unit snapshot, taken
from the catalog at the moment of the movement. These normally match, and they cannot drift once
goods start flowing: by D2 an item's unit may change only while it has no movements or counts, so
the first receipt (a movement) freezes the unit for every later one. The one window where they can
differ is before any receipt or count, if someone changes the catalog unit after the order exists;
there the order keeps the unit it was written against (for example `2.500 M`, which stays `2.500 M`)
and a receipt would record the then-current catalog unit. The order is immutable, so it is never
rewritten to the new unit, and the MVP does not reconcile that one-time discrepancy per order.

## Failures and Spanish UI behavior

Error bodies, status codes and detail codes are the same as for suppliers. Order-specific copy:

| HTTP and code | Suggested Spanish UI response |
| --- | --- |
| 404 `NOT_FOUND` on detail | “La orden de compra no está disponible. Vuelve a la lista y selecciona otra.” |
| 404 `NOT_FOUND` on create | “El proveedor o un artículo ya no existe. Actualiza la página y vuelve a seleccionarlo.” |
| `orderNumber` / `DUPLICATE` | “Este número de orden ya existe. Revisa la orden existente antes de crear otra.” |
| `orderNumber` / `INVALID_FORMAT` | “Usa letras, números, guion o guion bajo, sin espacios (por ejemplo OC-DEMO-0001).” |
| `supplierId` / `OUT_OF_RANGE` | “El proveedor está inactivo. Selecciona un proveedor activo.” |
| `orderDate` / `INVALID_FORMAT` | “Ingresa una fecha válida (día, mes y año).” |
| `lines` / `REQUIRED` | “Agrega al menos un artículo.” |
| `lines.N.itemId` / `DUPLICATE` | “Este artículo ya está en otra línea. Ajusta la cantidad de esa línea.” |
| `lines.N.itemId` / `OUT_OF_RANGE` | “El artículo está inactivo. Quita la línea o selecciona otro artículo.” |
| `lines.N.quantity` / `OUT_OF_RANGE` | “Ingresa una cantidad mayor que cero; las unidades (UN) deben ser enteras.” |
| `lines.N.unitPrice` / `OUT_OF_RANGE` | “Ingresa un precio igual o mayor que cero, con hasta dos decimales.” |

The form shows a summary (supplier, date, lines) before confirming. Any total shown there is a
preview computed with exact decimal arithmetic and labeled as such; the saved order shows the API
`totalAmount`.

## Audit events

The create inserts one validated event into `public.audit_outbox` in the same transaction, with the
delivery rules of the other modules: user actor, `module:"purchase_orders"`,
`entity:"purchase_order"`, the order ID as `recordId`, `outcome:"success"` and action
`purchase_order.create` with details `supplierId` and `lineCount`. Order number, notes, quantities
and amounts never enter the event (the audit schema already rejects cost and line fields). The
implementation adds this module and action to the D15 audit catalog, and the frontend audit
history adds their labels.

## Migration

New tables, so no data guard is needed:

- `public.purchase_orders`: identity `id`, unique `order_number` with the format check, `supplier_id`
  referencing `public.suppliers`, `order_date date`, nullable `notes` (1–500 characters),
  `created_by` referencing `public.accounts`, `created_at timestamptz`.
- `public.purchase_order_lines`: `purchase_order_id` referencing the order, `line_number` 1–100,
  `item_id` referencing `public.items`, `unit` (the item's unit snapshot, `UN` or `M`, the same
  check as `items.unit`), `quantity numeric(18,3) > 0`, `unit_price numeric(18,2) >= 0`,
  primary key (`purchase_order_id`, `line_number`) and unique (`purchase_order_id`, `item_id`).
- Indexes for the list order and the supplier filter. Like the inventory ledger, both tables reject
  UPDATE and DELETE with a trigger. The down migration drops lines before orders.

## Points to confirm with Francisco

1. `orderNumber` is typed by finance (OC-DEMO-0001) and unique, instead of a server folio. It also
   protects against double submit and is the text Bodega types in the receipt.
2. Permission matrix above: finance creates; management reads with amounts; warehouse reads without
   prices.
3. `item-options` for finance, instead of opening `/api/items` to finance.
4. Orders are immutable in the MVP: no edit, cancellation or deletion.
5. The receipt link is the text in `purchaseOrderReference`: D4 does not change, does not validate
   that the order exists, and received quantities are not tracked per order.
6. The order date follows the approved D3 date rule (no “today” check in the backend); prices are net
   CLP without VAT; a zero unit price is allowed.
7. Each line stores the item's unit snapshot (captured under the create lock) and the order reports
   that stored unit forever; the independent D4 receipt keeps its own catalog snapshot, which can
   only differ from the order before the first receipt or count (per the D2 unit-change rule).
