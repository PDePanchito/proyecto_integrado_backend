# Job costing and closure API contract (D12)

D12 owns global labor rates, current job costing and management closure. It uses D4/D5's
immutable inventory ledger and integration ports for D6 sheets, D8 approved budgets and D10
collections. It does not create jobs, sheets, budgets, collections, reports or dashboards.
Stable API codes are English; the UI maps them to the Spanish messages below.

## Transport and permissions

All paths are relative to `/api`. Authentication uses the existing session cookie and
`roleAtLogin`, without extending session activity. Every response, including errors, has
`Cache-Control: no-store`. Mutations require the exact configured `Origin`,
`X-Omega-Request: 1` and `Content-Type: application/json` (charset is allowed). The JSON limit
is 100 KiB. Query parameters and request fields are strict. No D12 endpoint requires or
stores an `Idempotency-Key`. A second successful closure attempt returns 409
`JOB_ALREADY_CLOSED`; a duplicate labor-rate effective instant returns 409
`LABOR_RATE_EFFECTIVE_FROM_CONFLICT`.

| Role/session | Read rates | Create rate | Read job costs | Close job |
| --- | --- | --- | --- | --- |
| `management` (Gerencia) | Yes | Yes | Yes | Yes |
| `finance` | 403 | 403 | 403 | 403 |
| `warehouse` | 403 | 403 | 403 | 403 |
| `supervisor` | 403 | 403 | 403 | 403 |
| `technician` | 403 | 403 | 403 | 403 |
| `reader` | 403 | 403 | 403 | 403 |
| Missing/invalid/revoked/expired session or inactive account | 401 | 401 | 401 | 401 |

Authorization precedes input/resource lookup in services: a forbidden role gets 403 even for
malformed or unknown job IDs. Management gets 404 for malformed, out-of-range or missing IDs.
IDs are positive PostgreSQL integers (maximum 2147483647). Transport guards run before
controllers and can reject a request before authorization. Middleware for `/jobs` is scoped
to D12's `costs` and `close` paths, leaving future D3 routes independent.

## Labor rates

`GET /costing/labor-rates?limit=20&offset=0` returns 200
`{items,total,limit,offset}`, ordered by `effectiveFrom` descending. Limit is 1–100; offset
is a nonnegative integer. GET accepts no body. Only `limit` and `offset` are accepted.

`POST /costing/labor-rates` returns 201, without a Location header. Example amount is
fictional, not a seeded rate or fallback:

```http
POST /api/costing/labor-rates
Origin: https://omega.example.test
X-Omega-Request: 1
Content-Type: application/json

{"hourlyRate":"18000.00","reason":"Tarifa inicial autorizada"}
```

```json
{"id":4,"hourlyRate":"18000.00","effectiveFrom":"2026-11-29T15:00:00.123456Z","createdBy":13,"createdAt":"2026-11-29T15:00:00.123456Z","reason":"Tarifa inicial autorizada"}
```

`hourlyRate` is a strictly positive decimal string, maximum 16 integer digits and two decimal
places. `reason` is required, trimmed, 1–1000 characters, without control characters.
`effectiveFrom` is an optional ISO timestamp with timezone. Omission uses database time after
the rate-creation lock. A supplied instant must not precede `createdAt`; retroactive rates are
rejected. PostgreSQL microseconds are preserved. Rates are append-only with immutable triggers,
unique effective instants and no initial seed. Creation is serialized by a dedicated transaction
advisory lock. The applied rate is the greatest `effective_from <= approvedAt` of the current
approved sheet version. No applicable rate makes labor unavailable, never zero.

## Current job costs

`GET /jobs/:id/costs` accepts no query or body, and returns 200. The example shows a
delivery of two units followed by a return of one unit, and a current approved 3-hour sheet.
The IDs, approval instant and rate are fictional. This job has no linked budget or paid receipts.

```json
{
  "jobId":31,"status":"en_proceso","currency":"CLP",
  "materials":{"status":"available","amount":"85000.00000","movementCount":2,"items":[
    {"itemId":101,"unit":"UN",
     "delivered":{"quantity":"2.000","amount":"170000.00000"},
     "returned":{"quantity":"1.000","amount":"85000.00000"},
     "reversedDeliveries":{"quantityDelta":"0.000","amountDelta":"0.00000"},
     "reversedReturns":{"quantityDelta":"0.000","amountDelta":"0.00000"},
     "netQuantity":"1.000","netAmount":"85000.00000"}
  ]},
  "labor":{"status":"available","hours":"3.000","amount":"54000.00000","contributions":[
    {"sheetKey":"71","versionKey":"501","approvedAt":"2026-12-11T12:10:00.654321Z",
     "hours":"3.000","rateId":4,"hourlyRate":"18000.00","amount":"54000.00000"}
  ]},
  "budget":{"status":"unavailable","reason":"NOT_INTEGRATED","amount":null},
  "realCost":{"amount":"139000.00000","partial":false,"knownAmount":"139000.00000"},
  "estimatedMargin":{"status":"unavailable","amount":null},
  "collected":{"status":"available","amount":"0.00"},
  "closure":null
}
```

When available, labor is `{status:"available",hours,amount,contributions}`. Each contribution
is `{sheetKey,versionKey,approvedAt,hours,rateId,hourlyRate,amount}`. Budget is
`{status:"available",budgetKey,versionKey,amount}`; collected is `{status:"available",amount}`.
An available empty labor list yields `hours:"0.000",amount:"0.00000",contributions:[]`.
Unavailable labor uses `NOT_INTEGRATED` or `LABOR_RATE_NOT_CONFIGURED`, with null totals/details.

Costs and the approved budget use net CLP without VAT or overheads. All monetary arithmetic uses
PostgreSQL `numeric`, and responses retain decimal strings beyond JavaScript's safe integer range.
Rates, budget and collected have two decimal places; quantities/hours have three; products,
material/labor/real costs and margin have five. UI formatting can explicitly round for display,
without changing API data. Materials for the V1 OBR-001 fixture equal `"117500.00000"`.

Materials sum `delivered_delta * unit_cost` across every warehouse for the job. Include
originals, returns and reversal lines exactly once; do not exclude an original because it was
reversed. `movementCount` counts distinct movements, not lines. Deliveries/returns have
positive quantity/amount breakdowns; reversed deliveries/returns expose signed deltas. Net
quantity and amount are signed totals. A return retains its D5 stored price, which can differ
from its delivery price. Negative material costs remain negative.

`realCost.amount = materials.amount + labor.amount` only when labor is available. Otherwise
`amount:null`, `partial:true`, and `knownAmount` contains only known costs. Estimated margin is
approved budget minus complete real cost. It stays unavailable if either is missing.
`collected` shows actual gross CLP received in the demo. It contributes only to the live collections
total, independent of the estimated margin, closure prerequisites and historical closure snapshot.
GET uses one `REPEATABLE READ` transaction/manager for all reads and ports, without writing facts.

## Closing a job

`POST /jobs/:id/close` accepts exactly `{}`, without query parameters. It returns 200:

```http
POST /api/jobs/31/close
Origin: https://omega.example.test
X-Omega-Request: 1
Content-Type: application/json

{}
```

The response has `{jobId,status:"finalizada",closedAt,closedBy:{id,displayName},snapshot}`.
`closedAt` is a database timestamp. `GET /jobs/:id/costs` then includes
`closure:{closedAt,closedBy:{id,displayName},snapshot}` along with **current** costs. The closer's
display name is read from the account; no personal data is copied into the snapshot.

The strict immutable snapshot version 1 contains:

| Field | Shape |
| --- | --- |
| `schemaVersion` | Numeric literal `1`. |
| `materials` | `{amount,movementCount,items}`; same complete detail as current costs, without `status`. |
| `labor` | `{hours,amount,contributions}`; same complete valued contributions, without `status`. |
| `budget` | Available budget with key/version and decimal string amount, or `{status:"unavailable",reason:"NOT_INTEGRATED",amount:null}`. |
| `realCost` | Complete total as a five-decimal string. |
| `sheetFacts` | `{approvedSignedCount,pendingCount,observedCount}` nonnegative integer counts. |

All monetary totals in the snapshot are strings; absent budget is explicitly null rather than
an invented zero. The snapshot has no signatures, photographs, names or other personal data.
Unknown fields/versions and invalid provider data fail safely as `INTERNAL_ERROR`.

Closure runs in a single `READ COMMITTED` transaction. It revalidates session/role with
account/session locks, locks `jobs FOR UPDATE`, checks existence and state, then reads D6 facts,
current costs and pending reversal requests using the same manager. It revalidates authorization
after lock waits and before writes, without extending activity. A `finalizada` job returns
`JOB_ALREADY_CLOSED` even if it predates D12 and has no closure row. Historical closed jobs
retain `closure:null`; no historical evidence is fabricated.

Failures return 409 with only safe condition codes, in the following fixed order:

| Condition | Rule | Spanish UI message |
| --- | --- | --- |
| `SHEET_FACTS_UNAVAILABLE` | D6 facts unavailable. | No se puede verificar el estado de las hojas de servicio. |
| `NO_APPROVED_SIGNED_SHEET` | Available count of current approved signed sheets is zero. | Debe existir al menos una hoja aprobada y firmada. |
| `PENDING_SHEETS` | Current pending sheets exist. | Hay hojas de servicio pendientes. |
| `OBSERVED_SHEETS` | Current observed sheets exist. | Hay hojas de servicio observadas. |
| `LABOR_UNAVAILABLE` | D6 labor missing or a contribution has no applicable rate. | No se puede calcular el costo de mano de obra. |
| `NON_POSITIVE_LABOR_COST` | Available labor total is zero/nonpositive. | El costo de mano de obra debe ser mayor que cero. |
| `NON_POSITIVE_MATERIAL_COST` | Material total is zero or negative. | El costo de materiales debe ser mayor que cero. |
| `PENDING_INVENTORY_REVERSALS` | Pending reversal request on any movement of this job. | Hay solicitudes de reversa de inventario pendientes. |

```json
{"code":"JOB_CLOSE_CONDITIONS","conditions":["SHEET_FACTS_UNAVAILABLE","LABOR_UNAVAILABLE"]}
```

Unknown sheet facts suppress the three derived sheet-count conditions. Unavailable labor
suppresses its nonpositive condition. All known failing conditions are reported together.
Budget and collected values never block closure. Production D6 ports read persisted current versions.
Unexpected provider errors are internal failures, not silently converted to missing information.

Success inserts `job_closures` (one row per job, FKs to job/account), sets only
`jobs.status='finalizada'`, and inserts `job.close` into the existing audit outbox. All three
commit or roll back together. There is no reopening endpoint. `job_closures` and `labor_rates`
reject UPDATE/DELETE. Both belong to migration `1796083200000-create-job-costing.ts`;
its down drops closures before rates and their immutable function, without CASCADE or changing
job states. Schema rollback does not reopen a job. Test migration changes on a fresh disposable
schema, since this branch extends the existing migration.

## Inventory concurrency and audit

Inventory mutations, reversal requests and both reversal decisions lock the same job row.
Their lock order remains authorization → inventory actor/key → movement → request (when present)
→ supplier/job → items → warehouse balances → job balances. Closure locks the job and reads
movements/requests without acquiring their row locks, avoiding an inverted lock order.

If a reversal request gets the job lock first, closure waits and then sees its pending state.
If closure gets the lock first, a later reversal request is still permitted on the closed job.
Reversal authorization/rejection also serializes with closure. Normal outputs/returns after
closure fail with D5's `JOB_CLOSED`. Authorized reversals after closure remain allowed; they
change current costs, preserve the historical snapshot and do not reopen the job. D6 mutations
lock jobs first and reject closed jobs with `JOB_CLOSED`, including new sheets/corrections,
PATCH no-ops and submit. Authorized idempotent replays retain D6's original-result semantics.

Audit uses `module:"costing"`, user actors and success events:

| Action/entity | Safe `details` |
| --- | --- |
| `labor_rate.create` / `labor_rate` | `{}` |
| `job.close` / `job` | `{status:"finalizada",snapshotVersion:1}` |

No money, hours, free text or personal data goes into audit details. Failed operations, reads
and repeated closure attempts emit no successful event. The existing worker delivers the
PostgreSQL outbox to Mongo; Mongo unavailability does not invalidate a committed mutation.

## Integration ports and downstream consumers

Register overrides via `CostingModule.register(...)`, or the optional second argument of
`createApp(files, costing)`. Existing `createApp()`/`createApp(files)` callers keep working.
Symbol tokens: `APPROVED_LABOR_PORT`, `SHEET_CLOSURE_FACTS_PORT`, `APPROVED_BUDGET_PORT`,
`COLLECTED_AMOUNT_PORT`. Every method receives `(jobId, manager: EntityManager)` and must use
that exact caller transaction/manager for all database reads.

All ports return a strict discriminated source: `{status:"available",data:T}` or
`{status:"unavailable",reason:"NOT_INTEGRATED"}`. The integrated D6, D8 and D10 providers read with
the supplied manager. D8 returns unavailable until a version is linked. No sheets yields available
empty labor and zero counts. Malformed or contradictory data fails internally.

| Owner/port | Method and data | Required semantics |
| --- | --- | --- |
| D6 `ApprovedLaborPort` | `currentApproved`: `[{sheetKey,versionKey,approvedAt,hours}]` | One CURRENT approved version per logical sheet, unique `sheetKey`, opaque stable keys (1–128 characters), ISO approval timestamp, nonnegative decimal string hours (max 15 integer/3 fractional digits). A pending/observed correction excludes its predecessor; never return simply the last approved version. D6 guarantees job ownership and retention of referenced versions. |
| D6 `SheetClosureFactsPort` | `facts`: `{approvedSignedCount,pendingCount,observedCount}` | Nonnegative integer counts of CURRENT versions; an approved signed count must reflect a valid signature. Use the same current-version rules as labor. |
| D8 `ApprovedBudgetPort` | `total`: `{budgetKey,versionKey,amount}` | The explicitly linked approved version. Stable opaque keys and a nonnegative decimal string for the net subtotal after discount and before VAT (max 16 integer digits and two decimal places). |
| D10 `CollectedAmountPort` | `total`: `{amount}` | Exact sum of committed customer payments on receivables linked to the requested job. Returns a nonnegative CLP decimal string with up to 26 integer digits and two fractional digits, or `"0.00"` when there are no qualifying payments. |

D6 locks `jobs` before creating/correcting/approving sheets, rejects `finalizada`, and preserves
approved version identity, hours and approval time. Labor valuation uses immutable nonretroactive
rates effective at that version's `approvedAt`; no per-sheet labor snapshot table or approval
capture hook exists in D12. D3 reserves the transition to `finalizada` to D12 without a bypassing PATCH.
The D6 adapters retain PostgreSQL microseconds and three-decimal hours; `sheetKey`/`versionKey`
are decimal IDs as strings. Signed facts require the current version's active author-owned,
same-job signature frozen at `approvedAt`; current drafts count as pending and observed is zero.
CostingModule's Symbol providers register these defaults without importing ServiceSheetsModule;
`register(...)`/`createApp(...)` can still override each port independently in tests.

The D10 adapter includes payments on open and finalized jobs. Open balances, client-only payments
and supplier payments are outside the aggregate. For example, a CLP `"100000.00"` linked document
with one `"30000.00"` payment contributes `"30000.00"`. The demo uses the gross amount paid, pending
commercial review of VAT treatment. D8 still uses the linked quote's net subtotal for the estimated
margin. Management's D12 response includes only the collections aggregate. Finance keeps access to
receivable documents and payment history through D10.

D13 dashboards and D14 reports should consume this contract or `JobCostsService` through their
authorized server flow. Preserve decimal strings, distinguish incomplete real costs from known
subtotals, label estimated margin separately from collections, and label current values separately
from immutable closure values. Do not recompute cost from stock balances, exclude reversed
originals, fabricate missing-source zeros or sum all historical sheet versions. D12 introduces
no global aggregation/report endpoints and grants no extra roles to consumers.

## Integration status and dashboard guidance (D13/D14)

PR #31 and D6/C1 provide persisted rates, ledger material costs, current approved labor, per-job
`GET /api/jobs/:id/costs` and guarded closure/snapshots. Cristopher can consume these now as
**management only**; no global dashboard aggregation endpoint or extra consumer role exists.
The production [D6 adapters](service-sheets-api-contract.md#audit-and-d12-integration) read
persisted current versions for labor and closure facts. Approval → pending correction → approved
correction contributes 1 → 0 → 1 rows, never both versions. Approval alone never closes a job.
Real cost is complete when labor is available, including a real zero for no approved sheets;
closure still requires all conditions above. The [D8 adapter](job-budgets-api-contract.md#audit-and-the-d12-adapter)
uses the formally linked approved quote. Jobs without a link retain `NOT_INTEGRATED` for
budget and have no estimated margin. The integrated D10 provider supplies the gross demo aggregate.
Frontend and D13/D14 dashboard and report acceptance remain separate work.

Show `partial:true`/`amount:null` as incomplete real cost and `knownAmount` as a known subtotal
(UI: “Costo parcial”), never a complete total. Missing budget/margin/collections display
“No disponible”, never zero. Preserve all decimal strings; round only for display, using decimal
arithmetic. Separate current costs, closure snapshots, estimated margin and actual collections.
Positive **ledger material cost** remains required to close, even for a labor-only service:
Francisco's interim assumption awaits FYAG confirmation. Sheet declarations do not satisfy it.

## Other errors and UI mapping

Error envelopes expose stable codes and safe validation `details:[{field,code}]` when applicable;
only `JOB_CLOSE_CONDITIONS` adds `conditions`. SQL, provider values, stack traces and internal
messages are never returned.

| HTTP/code | Spanish UI message |
| --- | --- |
| 400 `VALIDATION_FAILED` | Revisa los campos enviados. |
| 400 `BAD_REQUEST` | La solicitud no tiene un formato válido. |
| 401 `SESSION_REQUIRED` | Inicia sesión nuevamente. |
| 403 `FORBIDDEN` | No tienes permiso para realizar esta acción. |
| 403 `REQUEST_ORIGIN_REJECTED` | No se pudo verificar el origen de la solicitud. |
| 404 `NOT_FOUND` | No se encontró la obra o el recurso solicitado. |
| 409 `LABOR_RATE_EFFECTIVE_FROM_CONFLICT` | Ya existe una tarifa con esa vigencia. |
| 409 `JOB_ALREADY_CLOSED` | La obra ya está finalizada. |
| 409 `JOB_CLOSE_CONDITIONS` | La obra aún no cumple las condiciones de cierre. |
| 413 `PAYLOAD_TOO_LARGE` | La solicitud supera el tamaño permitido. |
| 415 `UNSUPPORTED_MEDIA_TYPE` | Envía la solicitud en formato JSON. |
| 500 `INTERNAL_ERROR` | No se pudo completar la operación. Intenta nuevamente. |

For uncertain POST outcomes, reload the resource/current costs before deciding what to show.
A retry of an already committed close returns `JOB_ALREADY_CLOSED`; it does not replay 200.

## Exporting job costs (D14)

`GET /api/jobs/:id/costs/export?format=xlsx|pdf` exports the current live D12 job-cost summary for Management (`management`) using the exact `JobCostsService` query (including after `job_closures` creation).

- **Permissions & errors:** enforces session (`401 SESSION_REQUIRED`) and `management` role (`403 FORBIDDEN`) before ID/query validation, `404 NOT_FOUND` on invalid/missing job IDs, and `400 VALIDATION_FAILED` if `format` is missing or not `xlsx` / `pdf`, or if extra query parameters or a request body are supplied.
- **Response headers:** `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Content-Disposition: attachment; filename="costos-<jobCode>.<xlsx|pdf>"`, and `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` or `application/pdf`.
- **Columns & values (10 columns matching `/panel/summary`):** `Código de obra`, `Fecha de consulta` (`America/Santiago`), `Materiales netos`, `Horas aprobadas vigentes`, `Mano de obra`, `Costo real` (`knownAmount` when `realCost.partial` is true), `Indicador de parcialidad` (`Completo` / `Costo parcial`), `Presupuesto`, `Margen estimado` (`No disponible` when `realCost.partial` or budget unavailable; otherwise preserves `0` and negative margins), and `Cobrado` (preserves `0` when collected is `"0.00"`).
- **Precision in Excel:** representable amounts (at most 15 significant decimal digits and exact IEEE-754 float64 round-trip) are written as Excel numeric cells; larger numbers fall back to exact decimal strings rather than silently rounding.
