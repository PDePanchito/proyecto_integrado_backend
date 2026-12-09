# Items API contract (MVP-D2)

Backend contract for [frontend #19](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/19),
with Francisco's field and permission decisions, dated 9 Dec 2026. This extends the
[suppliers conventions](suppliers-api-contract.md) and the [inventory API](inventory-api-contract.md).
The item form manages catalog metadata; only D4 movements change stock.

## Transport and session

Use the same-origin `/api` proxy and `__Host-omega_session` cookie. POST and PATCH require
`Origin`, `X-Omega-Request: 1` and `Content-Type: application/json`; the JSON limit is 100 KiB.
Every response, including errors and unsupported routes under `/api/items`, has
`Cache-Control: no-store`. Writes use the existing request-origin helper and express-rate-limit
with the auth limiter's error/response conventions: 120 mutation requests per IP per minute,
429 `RATE_LIMITED`. There is no idempotent replay.

Only the list accepts query parameters. GET requests have no body. Inputs are strict objects;
unknown keys fail with 400 `VALIDATION_FAILED`, `body` / `UNEXPECTED_PARAMETER` (or `query`
for unknown query keys). Errors contain only an allowlisted code and validation paths/codes,
never input values, entity snapshots or prices.

## Endpoints and permissions

| Request | Input | Success |
| --- | --- | --- |
| `GET /api/items` | Optional `q`, `isActive`, `limit`, `offset`; no body | 200 list envelope |
| `GET /api/items/:id` | No query or body | 200 Item |
| `POST /api/items` | CreateItem JSON | 201 Item; `Location: /api/items/:id` |
| `PATCH /api/items/:id` | `expectedVersion` plus at least one mutable field | 200 Item |

| Role | List and detail | `currentListPrice` in responses | Create / PATCH |
| --- | --- | --- | --- |
| `management` | Yes | Yes | Yes |
| `warehouse` | Yes | Key omitted | 403 |
| `finance`, `supervisor`, `technician`, `reader` | 403 | Never | 403 |
| No session | 401 | Never | 401 |

Session and role authorization happen before parsing catalog inputs or looking up the ID.
A forbidden role therefore receives 403 even with a malformed or missing ID. Writes revalidate
the account/session in the transaction, after acquiring the business row lock on PATCH.
Path IDs are positive PostgreSQL integer decimals without leading zeros; malformed or missing
IDs give 404 `NOT_FOUND` after authorization.

There is no DELETE, PUT or custom method handler: these behave exactly like unsupported methods
on suppliers (404 `NOT_FOUND`, no `Allow` header). The existing supplier transport rules also
apply: POST/PATCH/DELETE first require the origin/CSRF and JSON headers, so malformed transport
can fail before routing. Deactivate and reactivate with PATCH `isActive` instead.

## Create, list and detail JSON

Create an item with `POST /api/items`:

```json
{
  "itemCode": " art-001 ",
  "name": "Tubo de cobre demo",
  "unit": "M",
  "currentListPrice": "12500.50",
  "minimumStock": "10",
  "criticalStock": "3.5",
  "location": "Pasillo A-01",
  "description": "Material ficticio para pruebas"
}
```

Management receives the same resource shape on create, detail, list and PATCH:

```json
{
  "id": 102,
  "itemCode": "ART-001",
  "name": "Tubo de cobre demo",
  "unit": "M",
  "location": "Pasillo A-01",
  "description": "Material ficticio para pruebas",
  "minimumStock": "10.000",
  "criticalStock": "3.500",
  "currentListPrice": "12500.50",
  "isActive": true,
  "version": 1
}
```

Warehouse receives this object with `currentListPrice` omitted entirely, including inside list
items. The serializer opts into prices only for management. Nullable `location` and `description`
are always present; neither a stock quantity nor a default warehouse is part of Item.
Prices use two decimal places and thresholds three. Keep these as strings in clients; do not
round them through JavaScript Number. IDs, versions, counts and pagination values are JSON integers.

`GET /api/items?q=ART&isActive=true&limit=20&offset=0` returns
`{"items":[Item],"total":1,"limit":20,"offset":0}`. The count and rows share one repeatable-read
snapshot. Ordering is fixed at `name ASC, id ASC`. `q` is a trimmed nonblank string up to 100
characters and matches a case-insensitive literal substring of code or name (`%` and `_` remain
literal). `isActive` is exactly `true` or `false`; omission includes both active and inactive
items. `limit` is 1–100 (default 20); `offset` is 0–2147483647 (default 0). Empty lists retain
this envelope; an offset beyond the end returns an empty `items` array and the full `total`.

## Input validation and PATCH

| Field | Rules |
| --- | --- |
| `itemCode` | Required on create. Trim + uppercase; `^[A-Z0-9][A-Z0-9_-]{0,39}$`, 1–40 characters. Unique, including concurrent creates. Immutable after create. |
| `name` | Required on create; trimmed nonblank text, at most 200 characters. |
| `unit` | Required on create; `UN` or `M`. A unit already referenced by a movement line or count cannot change (`unit` / `OUT_OF_RANGE`); historical units stay intact. |
| `currentListPrice` | Required on create. Nonnegative decimal string, at most 2 fractional digits, maximum `9999999999999999.99` (numeric(18,2)); zero allowed. |
| `minimumStock`, `criticalStock` | Optional on create (default `"0.000"`); nonnegative decimal strings, at most 3 fractional digits, maximum `999999999999999.999` (numeric(18,3)). Critical must be ≤ minimum. |
| `location`, `description` | Optional nullable text, maximum 80 / 500 characters. Trimmed; empty or whitespace-only becomes null. No control characters. |
| `isActive` | PATCH only, JSON boolean. New items are active. |
| `expectedVersion` | PATCH only, required positive JSON integer, maximum 2147483647; send the last received `version`. |

Numeric strings contain only digits and an optional dot with fractional digits. No sign, exponent,
comma, surrounding whitespace, NaN or Infinity. JSON numbers are rejected for prices/thresholds.
Leading zeros are accepted and normalized. Required texts and codes reject control characters.
Every input object rejects unknown keys. `stock`, `quantity`, `balance`, `balances`, `initialStock`,
`warehouseId` and all other stock fields are therefore invalid on create and PATCH; the form
cannot insert or update balances. Thresholds configure warnings and do not change stock.

PATCH accepts mutable create fields (`name`, `unit`, `currentListPrice`, `minimumStock`,
`criticalStock`, `location`, `description`) plus `isActive` and `expectedVersion`.
Supplying `itemCode`, even unchanged, gives 400 `ITEM_CODE_IMMUTABLE`. `version` is a response
field; use **`expectedVersion`**, rather than the supplier request field `version`, for item PATCH.

Omitted keys retain their values; explicit null clears nullable texts. PATCH checks the resulting
critical/minimum pair inside the transaction under a row lock, including when only one threshold
is sent. A stale version gives 409 `VERSION_CONFLICT`, even on a no-op. An effective edit increments
`version` exactly once. A normalized no-op returns the unchanged resource and emits no event. A D4 purchase that
changes the current price also increments the catalog version, preventing stale form overwrites;
its existing movement event covers that change.
A body containing only `expectedVersion` is invalid.

Deactivate with `{"expectedVersion":1,"isActive":false}`; reactivate using the new version and
`isActive:true`. Inactive items remain readable and in lookups for history; D4 continues rejecting
new ordinary movements for them.

## Stock with a warehouse selector

Reuse these existing inventory endpoints for management and warehouse:

1. `GET /api/inventory/lookups?kind=warehouses` for the paginated warehouse selector.
2. `GET /api/inventory/balances?warehouseId=7&itemId=102` for detail stock, or
   `GET /api/inventory/balances?warehouseId=7` for a paginated warehouse balance list.
3. Join by `itemId`; preserve each response's `warehouseId` and decimal-string `quantity`.
   A valid item with no balance row in that warehouse returns `"0.000"`.

There is no aggregate stock or assumed primary warehouse and no extra stock endpoint in D2.
Paginate the balance list independently; its order/pagination need not match the catalog list.
Warehouse prices are also omitted by those inventory responses. D4 still requires positive
movement costs: a zero catalog price is valid, but outputs/returns/losses and count adjustments
that would copy it fail with `OUT_OF_RANGE` on the item reference until a positive price is set
(or a purchase supplies a positive unit cost); see the inventory contract. A catalog PATCH does not advance
the inventory balance version or change quantity; balance versions belong to inventory.

## Failures and suggested Spanish copy

| HTTP / code | UI behavior |
| --- | --- |
| 401 `SESSION_REQUIRED` | “Inicia sesión para continuar.” |
| 403 `FORBIDDEN` | “No tienes permiso para esta acción.” |
| 404 `NOT_FOUND` | “El artículo no está disponible. Vuelve a la lista.” |
| 409 `ITEM_CODE_TAKEN` | “Este código ya está asignado a otro artículo.” |
| 400 `ITEM_CODE_IMMUTABLE` | “El código del artículo no se puede cambiar.” |
| 409 `VERSION_CONFLICT` | “Este artículo cambió mientras lo editabas. Actualiza los datos antes de guardar.” |
| 400 `VALIDATION_FAILED`, `criticalStock` / `OUT_OF_RANGE` | “El stock crítico debe ser menor o igual al mínimo.” |
| 400 `VALIDATION_FAILED`, `body` / `UNEXPECTED_PARAMETER` | “El formulario contiene campos no permitidos; las existencias se cambian mediante movimientos.” |
| 429 `RATE_LIMITED` | “Espera un momento antes de volver a guardar.” |

Other validation paths and codes follow suppliers/clients (`REQUIRED`, `INVALID_TYPE`,
`INVALID_FORMAT`, `OUT_OF_RANGE`, `UNEXPECTED_PARAMETER`). Malformed JSON is 400 `BAD_REQUEST`,
wrong media type is 415 `UNSUPPORTED_MEDIA_TYPE`, and an oversized body is 413 `PAYLOAD_TOO_LARGE`.
No failure echoes the submitted data.

## Audit events

Each effective mutation inserts a validated PostgreSQL outbox event in the same transaction;
if the insert fails the catalog write rolls back. The existing worker delivers to MongoDB.
Events use `module:"items"`, `entity:"item"`, a user actor, the item ID as `recordId`, and
`outcome:"success"`.

| Action | Exact details |
| --- | --- |
| `item.create` | `version` |
| `item.update` | `versionBefore`, `versionAfter`, `changedFields` |

Changed fields are unique names from `name`, `unit`, `currentListPrice`, `minimumStock`,
`criticalStock`, `location`, `description`, `isActive`. Neither field values nor snapshots enter
the event, including price values. Gerencia can filter these actions in the
[audit history](audit-api-contract.md), which resolves the record label using the current item code.
Failures and no-ops produce no success event.

## Migration and legacy data

`1796601600000-add-item-ficha` adds nullable location/description and positive integer version
(default 1) to existing items without changing IDs, codes, prices, units, thresholds or references.
The D4 migration already enforces the uppercase 40-character code pattern and exact unique code,
nonnegative finite minimum, and nonnegative critical ≤ minimum. D2 retains those constraints;
no additional threshold scan or rewrite can reject existing rows. A database managed by the
existing migrations cannot contain noncanonical codes; D2 does not uppercase or merge legacy data.
If a separately modified database has bypassed the D4 checks, reconcile that drift separately;
this migration does not invent a new case-insensitive index that could fail on historical collisions.

The old price check required strictly positive prices. D2 replaces it with ≥0 and finite,
`NOT VALID`, which preserves legacy rows without a full validation scan and enforces the rule on
all subsequent INSERT/UPDATE operations. New nullable columns and version default are safe on
populated tables. Existing numeric precision and threshold/order checks remain the database
backstop for API validation. The ALTER TABLE takes PostgreSQL's normal schema lock.

Down removes the three new columns and restores the old strictly positive price check as
`NOT VALID`: any zero-price item created under D2 is preserved, though an older writer must set
its price above zero before updating that row. Reapplying up works with these rows. Down discards
location/description/version metadata, as expected; neither direction modifies stock.
