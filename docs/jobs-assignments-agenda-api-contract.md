# Jobs, assignments and agenda API contract (MVP-D3)

Status: Approved by Francisco on 3 Dec 2026; revised the same evening after Kesia's review of PR #32.
Implementation follows these defaults.

Reference for HU-13, HU-14, [frontend #20](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/20)
and B3 record scope. Francisco owns backend implementation; Kesia owns frontend integration.
This document defines D3 behavior; it does not claim that these endpoints already exist.

Follow the [clients contract](clients-api-contract.md), [inventory contract](inventory-api-contract.md),
[files contract](files-api-contract.md), [session contract](login-session-contract.md) and
[D12 costing and closure contract](job-costing-api-contract.md).
Examples are fictitious and use [V1 fixtures](mvp-v1-test-data-and-cases.md).
Numeric IDs and timestamps are illustrative, never fixed production identifiers.

## Scope and invariants

D3 creates and reads jobs, maintains their descriptive data and assignments, and exposes a personal agenda.
A successful create persists the job, client reference and complete initial assignment set atomically.

- Every D3-created job starts as `en_proceso`, with one supervisor and zero or more technicians.
- A required supervisor gives every new job an accountable coordinator and avoids an unowned operational state.
- `POST /api/jobs/:id/close`, owned by D12, is the **only application operation** that sets `finalizada`.
- No D3 POST, PATCH or PUT accepts `status`, including an unchanged value.
- A closed job rejects D3 data and assignment mutations with 409 `JOB_CLOSED`, including no-ops.
- Assignments survive reload, job closure and account deactivation; access is evaluated separately.
- D3 has no delete, cancel, reopen, annul, account creation, service-sheet, costing or budget approval operation.

Existing `GET /api/jobs/:id/costs` and `POST /api/jobs/:id/close` remain management-only D12 routes.
Their inputs, responses, prerequisites and errors are defined exclusively by the D12 contract.
`GET /api/jobs/:id` coexists with them and does not return their financial data.

Correction in this MVP is limited to mutable PATCH/PUT fields: name, description, location, dates,
clientId when not locked, and assignments; `jobCode` remains immutable.
A job created by mistake cannot be deleted or closed if it has no approved signed sheets, labor or materials
meeting D12's conditions. D12 close stays blocked until D6 integration and still requires those conditions;
the mistaken job remains `en_proceso`.

Follow-up after this D3 implementation is merged, outside this ticket: a management-only annulment,
allowed only when the job has no operational references (inventory movements including reversed history,
files, D6 sheets, D8 budgets and D10 receivables). It would introduce a new status `anulada`
and must not reuse `finalizada` or a D12 costing snapshot.

## Transport and session

Serve `/api` through the frontend same-origin proxy. Use `credentials: "same-origin"` and the existing
`__Host-omega_session` cookie: `Secure; HttpOnly; SameSite=Lax; Path=/`, without Domain.
Never expose or store the JWT in JavaScript. Preserve Origin, Cookie and Set-Cookie through the proxy.
Every D3 response, including errors and idempotent replays, has `Cache-Control: no-store`.

POST, PATCH and PUT require:

```http
Origin: https://omega.example.test
X-Omega-Request: 1
Content-Type: application/json
```

Origin must exactly equal `FRONTEND_ORIGIN`, including scheme and port, without a trailing slash or path.
Missing or incorrect Origin/marker gives 403 `REQUEST_ORIGIN_REJECTED`.
JSON with a charset parameter is accepted. Unsupported media types or encoding give 415.
The JSON parser limit is 100 KiB; merge-patch media types are unsupported.
`POST /api/jobs` additionally requires an `Idempotency-Key` UUID, as specified below.

GET requests accept no body. Only the collection routes accept their documented query parameters.
Detail and mutation routes accept no query. Unknown body keys and query parameters fail validation.
Register `assignable-accounts` before the `:id` route; scope D3 middleware without intercepting D12 routes.

Validate the PostgreSQL session and active account on every request, using `roleAtLogin`.
Revocation, deactivation, the 30-minute idle deadline and the 8-hour absolute deadline invalidate access.
Reads, writes, no-ops and replays never extend activity; use the explicit auth activity endpoint.
Mutations revalidate authorization after lock waits and before commit, holding authorization locks.
Authentication and operation permissions precede record lookup and service input validation.
Transport middleware may reject a request earlier.

## Endpoints

| Request | Input | Success |
| --- | --- | --- |
| `POST /api/jobs` | CreateJob JSON and `Idempotency-Key` | 201 JobDetail; `Location: /api/jobs/:id` |
| `GET /api/jobs` | Documented list filters, `limit`, `offset` | 200 paginated JobSummary |
| `GET /api/jobs/assignable-accounts` | Required `role`; optional `q`, `limit`, `offset` | 200 paginated AssignableAccount |
| `GET /api/jobs/:id` | No query/body | 200 role-specific JobDetail |
| `PATCH /api/jobs/:id` | `version` and at least one mutable field | 200 JobDetail |
| `PUT /api/jobs/:id/assignments` | `version`, `supervisorId`, `technicianIds` | 200 JobDetail |
| `GET /api/agenda` | Date/status filters; management may select `accountId`; pagination | 200 paginated AgendaItem |

Path IDs are positive decimal PostgreSQL integers, 1–2147483647, without leading zeros.
An authorized reader receives 404 for malformed, missing or out-of-scope job IDs.
A role forbidden from the operation receives 403 regardless of ID validity or existence.

## Matriz de roles × operación

| Role | Job list/detail | Create/PATCH/assign | Assignable accounts | Agenda | Inventory job lookup | D12 costs/close |
| --- | --- | --- | --- | --- | --- | --- |
| `management` | Global, operational detail | Yes | Yes | Global or selected account | Existing permission | Existing permission |
| `finance` | Global, basic detail | 403 | 403 | 403 | 403 | 403 |
| `warehouse` | 403 | 403 | 403 | 403 | Existing permission | 403 |
| `supervisor` | Currently supervised jobs | 403 | 403 | Own supervised jobs | 403 | 403 |
| `technician` | Currently assigned jobs | 403 | 403 | Own assigned jobs | 403 | 403 |
| `reader` | Global, basic detail | 403 | 403 | 403 | 403 | 403 |

Missing, invalid, expired or deactivated sessions receive 401 for all protected operations.
Finance uses job and client IDs to select a job for D10 receivables. The reader gets a general job register.
The reader's register is an intended read-only navigation entry: list and basic detail, without agenda,
create or edit. Neither finance nor reader receives assignment identities, assignment filters or agenda access.
Warehouse continues using the minimal inventory lookup; D3 grants no additional warehouse permissions.

Supervisor scope requires a current `supervisor` assignment matching the actor ID.
Technician scope requires a current `technician` assignment matching the actor ID.
“Current” means `unassigned_at IS NULL`; planned dates do not activate or expire assignments.
The authenticated actor must remain active. Operation roles come from the session, not browser input.
Assignment eligibility uses the target account's current stored role; role changes retain B3's next-login semantics.

Apply scope in SQL before pagination, totals and serialization. Filters can only narrow this scope.
An out-of-scope job returns exactly `{"code":"NOT_FOUND"}`, never 403 or existence metadata.
Job membership does not grant access to another person's account record or service sheets;
downstream modules retain their own ownership and operation rules.

## Create and detail JSON

`POST /api/jobs`, with a new UUID key for this intended creation:

```http
Idempotency-Key: 249ad44c-5129-473f-8027-0785b9298cf1
```

```json
{
  "jobCode": "OBR-001",
  "name": "Instalación Demo Los Aromos",
  "description": "Instalación de equipo de refrigeración de prueba.",
  "location": "Camino Demo 123, Chillán",
  "clientId": 41,
  "startDate": "2026-11-23",
  "endDate": "2026-12-04",
  "supervisorId": 51,
  "technicianIds": [61]
}
```

201 response, with `Location: /api/jobs/31`.
Management, the assigned supervisor and the assigned technician receive this operational detail on GET:

```json
{
  "id": 31,
  "jobCode": "OBR-001",
  "name": "Instalación Demo Los Aromos",
  "description": "Instalación de equipo de refrigeración de prueba.",
  "location": "Camino Demo 123, Chillán",
  "client": {"id":41,"name":"Agrícola Los Aromos Demo SpA"},
  "startDate": "2026-11-23",
  "endDate": "2026-12-04",
  "status": "en_proceso",
  "closedAt": null,
  "supervisor": {"id":51,"displayName":"Supervisora Demo Uno","role":"supervisor","isActive":true},
  "technicians": [{"id":61,"displayName":"Técnica de prueba","role":"technician","isActive":true}],
  "budget": null,
  "version": 1,
  "createdAt": "2026-11-23T12:00:00.000Z",
  "updatedAt": "2026-11-23T12:00:00.000Z"
}
```

`client.id` identifies `clients.id`, not a party. `client.name` is the linked party's current `legalName`.
Assignment `id` identifies an account, not a `job_assignments` row; `role` is its assignment role.
Names and `isActive` are read from accounts. No username, email, phone or credential fields are returned.
The operational detail includes the job's current team, including retained inactive assignments.
Technicians are ordered by account ID ascending. Historical assignments do not appear in that array.

Finance and reader receive this complete basic detail instead:

```json
{
  "id":31,
  "jobCode":"OBR-001",
  "name":"Instalación Demo Los Aromos",
  "description":"Instalación de equipo de refrigeración de prueba.",
  "location":"Camino Demo 123, Chillán",
  "client":{"id":41,"name":"Agrícola Los Aromos Demo SpA"},
  "startDate":"2026-11-23",
  "endDate":"2026-12-04",
  "status":"en_proceso",
  "closedAt":null,
  "budget":null,
  "version":1,
  "createdAt":"2026-11-23T12:00:00.000Z",
  "updatedAt":"2026-11-23T12:00:00.000Z"
}
```

Assignment keys are omitted for these roles, not sent as null or hidden in the frontend.
Nullable fields belonging to a projection are always present. IDs and versions are JSON integers.
`startDate`, `endDate`, `from` and `to` are local business calendar dates (`YYYY-MM-DD`) with no timezone.
The backend does not compute “today”; the frontend computes it in `America/Santiago`.
Timestamps use UTC ISO 8601.
`endDate` is the planned finish, not an actual closure timestamp. Dates never automatically close a job.
`closedAt` is always present in JobDetail for every authorized role: management, finance, reader,
supervisor and technician. It is a nullable UTC ISO 8601 timestamp read from `job_closures.closed_at`
when a closure row exists; otherwise it is null, including when a historical job has status `finalizada`.
An open job has `closedAt:null`. Historical closed jobs retain `closure:null` in D12;
no historical evidence is fabricated. D3 detail exposes neither `closedBy` nor the closure snapshot.
`budget:null` means D3 supplies no budget detail; it is not a zero budget or a costing result.

## Job list and filters

`GET /api/jobs` includes both statuses by default, including closed jobs still in the actor's scope.
Management and supervisor list items include only the supervisor identity shown below; no list item
includes technicians, description or `closedAt`:

```json
{
  "items":[{
    "id":31,
    "jobCode":"OBR-001",
    "name":"Instalación Demo Los Aromos",
    "location":"Camino Demo 123, Chillán",
    "client":{"id":41,"name":"Agrícola Los Aromos Demo SpA"},
    "startDate":"2026-11-23",
    "endDate":"2026-12-04",
    "status":"en_proceso",
    "supervisor":{"id":51,"displayName":"Supervisora Demo Uno"},
    "budget":null,
    "version":1
  }],
  "total":1,
  "limit":20,
  "offset":0
}
```

Finance, reader and technician receive the same list fields with the `supervisor` key omitted entirely.

| Parameter | Meaning |
| --- | --- |
| `status` | Exact `en_proceso` or `finalizada`; omission includes both. |
| `clientId` | Exact client ID. |
| `q` | Trimmed, nonblank text, maximum 100 characters; case-insensitive literal substring of job code, job name or linked client's `legalName`. |
| `supervisorId` | Management only; current supervisor assignment to this account ID. |
| `technicianId` | Management only; current technician assignment to this account ID. |
| `from` | Include jobs whose `endDate >= from`. |
| `to` | Include jobs whose `startDate <= to`. |
| `limit`, `offset` | Shared pagination rules below. |

Filters combine with AND; job code/name/client legalName matching inside `q` uses OR.
Escape SQL wildcard characters in `q`; `%` and `_` are literal search characters.
Assignment filters inspect retained current assignments, including inactive accounts, for management review.
Supplying either assignment filter as another role gives 403 before resolving the account.
Well-formed filters with no matches return an empty collection, not 404.

Date filters select inclusive interval overlap, not merely jobs starting inside the window.
Either bound may be omitted; if both exist, `to >= from`.
Every job has a complete date interval.
The fixed order is an explicit status bucket (`en_proceso` first, then `finalizada`),
then `start_date ASC, id ASC`; do not rely on lexicographic status order.
This places open/overdue jobs before old closed jobs. No custom sort parameter exists in MVP.
`jobs_status_start_id_idx` still supports the status buckets and date/ID ordering within each bucket.

All D3 collections default to `limit=20`, `offset=0`; limit is 1–100, offset is 0–2147483647.
Query integers are single digit-only strings; repeated, nested, signed or fractional values fail validation.
Items and total share one database snapshot. Use `EXISTS` for assignment scope to avoid duplicate jobs.
Offset beyond the end preserves the filtered total. Separate requests may observe intervening changes.

```json
{"items":[],"total":0,"limit":20,"offset":0}
```

UI empty copy: “No hay obras para mostrar.” With filters: “No hay obras que coincidan con los filtros.”
An error is not an empty list; show the error and a retry action without presenting a false total of zero.

## PATCH, assignments and versions

`PATCH /api/jobs/:id` accepts only `version`, `name`, `description`, `location`,
`startDate`, `endDate` and `clientId`. Omitted fields remain unchanged.
Only `description` may be cleared: null, empty or whitespace-only text stores null after trim.
Null or blank `name`/`location` gives `VALIDATION_FAILED` / `REQUIRED`, never omission.
Validate the resulting date interval after merging.
`jobCode` is immutable. Assignments change only through their dedicated PUT.

```json
{
  "version":1,
  "name":"Instalación Demo Los Aromos",
  "description":null,
  "location":"Camino Demo 125, Chillán",
  "startDate":"2026-11-23",
  "endDate":"2026-12-04",
  "clientId":41
}
```

200 response:

```json
{
  "id":31,"jobCode":"OBR-001","name":"Instalación Demo Los Aromos",
  "description":null,"location":"Camino Demo 125, Chillán",
  "client":{"id":41,"name":"Agrícola Los Aromos Demo SpA"},
  "startDate":"2026-11-23","endDate":"2026-12-04","status":"en_proceso","closedAt":null,
  "supervisor":{"id":51,"displayName":"Supervisora Demo Uno","role":"supervisor","isActive":true},
  "technicians":[{"id":61,"displayName":"Técnica de prueba","role":"technician","isActive":true}],
  "budget":null,"version":2,
  "createdAt":"2026-11-23T12:00:00.000Z","updatedAt":"2026-11-23T12:05:00.000Z"
}
```

A different `clientId` is allowed only before operational references exist.
Any inventory movement referencing the job, including reversed history, or any associated file blocks it.
The same check includes all persisted D6 service sheets, D8 quotes from creation and D10
receivable documents linked to the job. A linked receivable keeps the current client locked
after full payment. An otherwise editable job returns 409 `JOB_CLIENT_LOCKED` for reassignment.
Holding the job lock through the check and write preserves the customer identity of the linked records.
An unchanged `clientId` is not a reassignment and does not trigger that restriction.

Call `requireActiveClient(manager, clientId)` in the same transaction whenever creating or changing the FK.
Keep its client lock through commit. Its clients-module behavior is unchanged: the helper may still throw
`NOT_FOUND`. On create or PATCH, D3 maps that missing/soft-deleted client to 400 `VALIDATION_FAILED` with
`details:[{"field":"clientId","code":"OUT_OF_RANGE"}]`; other modules retain their behavior.
In D3, 404 `NOT_FOUND` is only for malformed, missing or out-of-scope job IDs.
Clients have no separate `isActive` flag: “active client” means `deleted_at IS NULL`.
The real FK makes client deletion discover the job and return the existing `CLIENT_IN_USE`.

`PUT /api/jobs/31/assignments` replaces the entire current set:

```json
{"version":2,"supervisorId":51,"technicianIds":[]}
```

200 response:

```json
{
  "id":31,"jobCode":"OBR-001","name":"Instalación Demo Los Aromos",
  "description":null,"location":"Camino Demo 125, Chillán",
  "client":{"id":41,"name":"Agrícola Los Aromos Demo SpA"},
  "startDate":"2026-11-23","endDate":"2026-12-04","status":"en_proceso","closedAt":null,
  "supervisor":{"id":51,"displayName":"Supervisora Demo Uno","role":"supervisor","isActive":true},
  "technicians":[],"budget":null,"version":3,
  "createdAt":"2026-11-23T12:00:00.000Z","updatedAt":"2026-11-23T12:10:00.000Z"
}
```

All three PUT fields are mandatory. An empty technician array removes all technicians.
A missing/null supervisor is invalid; replacing the supervisor closes the old assignment and inserts the new one.
Unchanged members retain their assignment rows; removed members receive logical unassignment timestamps.
Reassigning a previously removed account creates a new historical row. Array order has no business meaning.

Every account in the requested final set must exist, be active and have the correct current account role.
This includes retained members: an inactive retained account must be removed or replaced before saving PUT.
A metadata-only PATCH does not force replacement of previously valid assignments that later became inactive.
Deactivation never deletes assignments or changes the job version, but prevents authenticated access immediately.

Use the positive integer `version` returned by detail, following clients rather than inventory bigint versions.
PATCH and PUT share one job version; every effective D3 mutation increments it exactly once.
Every successful PATCH and PUT, including a normalized no-op, returns the JobDetail body containing
the current `version`, so two forms on one page can chain updates.
A valid stale version gives 409 `VERSION_CONFLICT`, including an otherwise valid no-op.
A normalized no-op with the current version returns unchanged data, timestamps and version, without an event.
A PATCH containing only `version` is invalid. Refetch and review conflicts; never silently overwrite.

`version` protects D3 metadata and assignments, not the entire joined representation.
Client/account display changes and D12 closure do not increment it. D12 close only sets
`jobs.status='finalizada'` and inserts `job_closures`; it does not increment `jobs.version` or write
a D3 version bump. A just-closed job is detected on the next D3 write as `JOB_CLOSED`,
not signaled by a version change. D3 checks locked status before version, including for no-ops.
`updatedAt` records the last effective D3 write; `closedAt` supplies the actual closure timestamp when available.

## Agenda and form lookups

`GET /api/agenda` is a lightweight view of current assignments, not a historical calendar or time-slot scheduler.
Technician and supervisor requests use their own account and assignment role.
`status` is required: omission returns 400 `VALIDATION_FAILED` (`query.status/REQUIRED`).
Use `status=en_proceso` for open jobs or `status=finalizada` for closed assigned jobs.
GET `/api/jobs` keeps status optional; omission includes both.
There is no implicit “today” date bound; an overdue open job remains visible.

Accepted parameters are `from`, `to`, `status`, `limit`, `offset`, and management-only `accountId`.
Date overlap, ordering and pagination match the job list. Unsupported filters fail validation.
With a single status requested, the status bucket is a no-op: order is `start_date ASC, id ASC`.
Management without `accountId` sees all matching jobs once; with it, only that account's current assignments.
The selected account must exist, be active and currently be a supervisor or technician;
otherwise return `VALIDATION_FAILED` with `query.accountId/OUT_OF_RANGE`.
For supervisor/technician, any supplied `accountId`, even their own, gives 403 `FORBIDDEN`.

`GET /api/agenda?from=2026-11-23&to=2026-12-04&status=en_proceso` as `tecnico.demo`:

```json
{
  "items":[{
    "id":31,
    "jobCode":"OBR-001",
    "name":"Instalación Demo Los Aromos",
    "client":{"id":41,"name":"Agrícola Los Aromos Demo SpA"},
    "location":"Camino Demo 123, Chillán",
    "startDate":"2026-11-23",
    "endDate":"2026-12-04",
    "status":"en_proceso"
  }],
  "total":1,"limit":20,"offset":0
}
```

Agenda never includes costs, descriptions, `closedAt`, team identities, account details or assignment history.
Use `id` to open detail. Empty copy: “No tienes obras asignadas para este período.”
Management global empty copy: “No hay obras para este período.”
On 404 after opening a stale agenda entry, remove protected detail and offer return to the list.

`GET /api/jobs/assignable-accounts?role=supervisor&limit=20&offset=0`:

```json
{
  "items":[{"id":51,"displayName":"Supervisora Demo Uno","role":"supervisor"}],
  "total":1,"limit":20,"offset":0
}
```

`role` is required and accepts only `supervisor` or `technician`.
Return only active accounts of that current role, ordered by `display_name ASC, id ASC`.
Optional `q` follows the job-list text rules: trimmed, nonblank, maximum 100 characters,
case-insensitive literal substring, with SQL wildcards escaped so `%` and `_` are literal.
Here it matches `displayName` only, never username, email or contact fields.
Pagination is mandatory behavior even for small datasets.
Lookup membership is advisory: creation and PUT revalidate accounts transactionally.

The management client selector reuses `GET /api/clients`, returning full Client records with the existing
finance/management permissions. The frontend may display only `id`, `legalName` and `rut` from each record.
Its optional `q`, defined in the [clients contract](clients-api-contract.md), is trimmed, nonblank,
maximum 100 characters and a case-insensitive literal substring of `legalName` or `rut`,
with the same limit/offset pagination. It is implemented with backend D3 (issue #33).
D3 must not add a new lookup endpoint or duplicate client creation.
An empty account/client selector disables submission with “No hay registros disponibles para seleccionar.”

## Validation and safe errors

All input objects are strict. Text is trimmed; normalized text must not contain control characters.
Required text must not be blank; only `description` may be cleared to null.
Server-generated IDs, timestamps, `budget`, `budgetId`, assignment history and lifecycle fields are not writable.

| Field | Rules |
| --- | --- |
| `jobCode` | Required on create only; after trim, exact `^[A-Z0-9][A-Z0-9_-]{0,39}$`; no automatic uppercasing. |
| `name` | Required on create; 1–200 characters after trim. Null or blank on create/PATCH gives `REQUIRED`, never omission. |
| `description` | Omitted on create stores null; omitted on PATCH leaves it unchanged. Null, empty or whitespace-only text stores null on both; otherwise 1–500 characters after trim. |
| `location` | Required text, 1–500 characters after trim; independent of the client's address. Null or blank on create/PATCH gives `REQUIRED`, never omission. |
| `clientId`, `supervisorId` | Required positive JSON integers, maximum 2147483647. |
| `technicianIds` | Optional on create, default `[]`; required on PUT; 0–100 distinct positive JSON integer IDs. |
| Assignment roles | Supervisor ID must identify a supervisor; technician IDs must identify technicians; no account may occupy both roles. |
| `startDate`, `endDate` | Required real calendar dates, exact `YYYY-MM-DD`, years 0001–9999; `endDate >= startDate`. |
| `from`, `to` | Same date grammar; if both supplied, `to >= from`. |
| `version` | Required on PATCH/PUT, integer 1–2147483647; no string conversion or wrapping. |
| `Idempotency-Key` | Required UUID on create; normalize case. |

D3 error envelopes omit `message`, submitted values, account names, SQL diagnostics and stack traces.
Spanish messages below are frontend mappings, not additional response fields.
For example, sending `{"version":1,"status":"finalizada"}` as a management PATCH returns:

```json
{"code":"VALIDATION_FAILED","details":[{"field":"body","code":"UNEXPECTED_PARAMETER"}]}
```

| HTTP/code | Condition | Suggested Spanish UI message |
| --- | --- | --- |
| 400 `VALIDATION_FAILED` | Field/query/header validation, including missing/soft-deleted `clientId` | “Revisa los campos indicados antes de guardar.” |
| 400 `BAD_REQUEST` | Malformed JSON | “La solicitud no tiene un formato válido.” |
| 401 `SESSION_REQUIRED` | Missing/invalid/expired/revoked session or inactive actor | “Tu sesión terminó. Inicia sesión de nuevo para continuar.” |
| 403 `FORBIDDEN` | Operation/filter forbidden for role | “Tu perfil no tiene permiso para realizar esta acción.” |
| 403 `REQUEST_ORIGIN_REJECTED` | Origin or marker rejected | “No pudimos verificar el origen de la solicitud. Abre Omega desde su dirección habitual.” |
| 404 `NOT_FOUND` | Missing/malformed/out-of-scope job ID only | “La obra no está disponible.” |
| 409 `JOB_CODE_TAKEN` | Existing unique job code | “Este código de obra ya está registrado. Revisa la obra existente.” |
| 409 `JOB_CLOSED` | D3 mutation on closed job | “La obra está finalizada y no permite cambios.” |
| 409 `VERSION_CONFLICT` | Stale D3 version | “Esta obra cambió mientras la editabas. Actualiza los datos y revisa los cambios.” |
| 409 `JOB_CLIENT_LOCKED` | Client change after operational references | “No puedes cambiar el cliente porque la obra tiene registros asociados.” |
| 409 `IDEMPOTENCY_KEY_REUSED` | Successful create key reused with different request | “La solicitud ya se utilizó con otros datos. Actualiza antes de volver a guardar.” |
| 413 `PAYLOAD_TOO_LARGE` | Parser limit exceeded | “La solicitud supera el tamaño permitido.” |
| 415 `UNSUPPORTED_MEDIA_TYPE` | Unsupported media type/encoding | “Envía la solicitud en formato JSON con una codificación admitida.” |
| 500 `INTERNAL_ERROR` | Unexpected database/provider/outbox failure | “No pudimos completar la solicitud. Inténtalo más tarde.” |
| No HTTP response | Offline/timeout; outcome may be uncertain | “No pudimos conectar con Omega. Revisa tu conexión y vuelve a intentarlo.” |
| Unknown code | Future failure | “No pudimos completar la solicitud. Inténtalo de nuevo.” |

Only `VALIDATION_FAILED` has `details:[{field,code}]`. Other D3 errors contain only `code`.
On 401, clear protected content and unfinished forms without saving. A 403 does not end the session.
Keep form input after ordinary validation/conflict errors, subject to session expiry.

| Detail code | Fields/examples | Spanish feedback |
| --- | --- | --- |
| `REQUIRED` | Missing field/key; blank required text or null `name`/`location`; version-only PATCH at `body` | “Completa este campo.” / “Indica al menos un campo para actualizar.” |
| `INVALID_TYPE` | Null required value except `name`/`location`, string body ID, repeated query parameter | “Revisa el tipo de dato de este campo.” |
| `INVALID_FORMAT` | Code/date/UUID grammar or control characters | “Revisa el formato de este campo.” |
| `OUT_OF_RANGE` | Length/range; reversed dates; missing/soft-deleted `clientId`; nonexistent, inactive, wrong-role or conflicting assignee | “Revisa el rango o selecciona un cliente disponible o una cuenta activa del perfil indicado.” |
| `DUPLICATE` | Repeated technician ID, at its later array index | “Esta cuenta ya está incluida en la asignación.” |
| `UNEXPECTED_PARAMETER` | Unknown key, forbidden lifecycle field or GET body | “La solicitud contiene campos no permitidos. Actualiza la página.” |

Use safe paths such as `technicianIds.1`, `endDate`, `query.to`, `query.limit` and `Idempotency-Key`.
For assignee failures, `details.field` always identifies the failing element: `supervisorId` or
`technicianIds.N` (0-based index). Nonexistent, inactive or wrong-role accounts give `OUT_OF_RANGE`
on that path; duplicate technician IDs give `DUPLICATE` at the later index.
If the same account occupies both roles, return `VALIDATION_FAILED` with one detail entry:
`technicianIds.N` / `OUT_OF_RANGE`. The supervisor is valid; the extra technician slot is the conflict.
Unknown keys identify the containing `body` or `query`, never the submitted key/value.
Map only the known job-code unique constraint to `JOB_CODE_TAKEN`; unrelated SQL failures stay internal.

## Concurrency and idempotency

Each effective write uses one PostgreSQL transaction for job data, assignments, version, audit and create receipt.
Use `READ COMMITTED` for mutations and one consistent snapshot for multi-query reads.
Updates and assignment replacement lock the existing `jobs` row `FOR UPDATE`.
After waiting, check authorization, existence, closed status, version and business references.

Lock actor and requested assignment accounts in ascending ID order before business locks;
use locks that prevent activation/role updates through commit, then lock/revalidate the session.
Do not discover and lock additional accounts after locking the job; removals need no target-account mutation.
Create serializes its actor/key before locking the referenced client and inserting the job.
Existing-job mutations lock the job, then any newly referenced client through `requireActiveClient`.
D3 does not modify parties; a future shared-identity edit must preserve clients' party-before-client order.

Inventory retains authorization → inventory actor/key → movement → request, when present →
supplier/job → items → warehouse balances → job balances.
D3 must never acquire movement/request locks after taking the job lock.
Reference checks read inventory rows without locking them; writers already serialize on the job.
D6 and later relation writers must also lock the job before creating references or changing related facts.

If closure commits first, PATCH/PUT return `JOB_CLOSED`; if D3 commits first, closure sees the new state.
Concurrent PATCH/PUT requests with the same version yield one effective write and one `VERSION_CONFLICT`.
Concurrent client deletion/reference creation must preserve both outcomes documented by clients.
Account deactivation either precedes assignment validation and rejects it, or follows a valid committed assignment.
The latter preserves history but removes access. Test these races against PostgreSQL, not only mocked repositories.

Clients and D12 do not require idempotency keys; inventory does. D3 adopts inventory's pattern for create only.
Store a dedicated D3 receipt keyed by `(actor_id, key)`, independent of session, with operation, request hash,
job FK, original status/body/Location. Its namespace is D3; do not reuse inventory's constrained receipt table.
Persist the receipt in the creation transaction and retain successful receipts without automatic expiry in MVP.

Same actor/key and identical method/path/payload replay the original 201 status, body and Location, not 200.
Canonical hashing ignores object key order but preserves array order, scalar values and omitted-versus-null fields.
Different input under a successful key gives `IDEMPOTENCY_KEY_REUSED`; failure does not consume the key.
Replays revalidate session/management permission, do not revalidate old assignment eligibility and write nothing.
A replay may contain the original open state after later closure; GET detail retrieves the current resource.
Different keys with the same `jobCode` produce one creation and one `JOB_CODE_TAKEN`.

PATCH/PUT use `version`, with no replay receipt or required idempotency header.
After an uncertain update, GET detail and compare before proposing another save.
After an uncertain create, reuse the same key and original payload; never generate a fresh key automatically.
If a page reload loses the key because drafts exist only in memory, a retry with a new key and the same
`jobCode` intentionally hits the `JOB_CODE_TAKEN` safety net. Look up the existing job with
`GET /api/jobs?q=<code>`; the client must not keep posting a new create.

## Persistence and migration

Extend the existing `public.jobs`; preserve IDs, unique `job_code`, its regex and both existing statuses.
Use a new migration after existing inventory/files/costing migrations, not edits to deployed migrations.
Production currently has zero jobs. All rows must satisfy the D3 requirements; no separate eligibility flag is used.
The following DDL outlines columns and indexes; trigger requirements below are part of this contract.

```sql
ALTER TABLE public.jobs
  ADD COLUMN client_id integer NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  ADD COLUMN description text CHECK (description IS NULL OR char_length(btrim(description)) BETWEEN 1 AND 500),
  ADD COLUMN location text NOT NULL CHECK (char_length(btrim(location)) BETWEEN 1 AND 500),
  ADD COLUMN start_date date NOT NULL,
  ADD COLUMN end_date date NOT NULL,
  ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN created_at timestamptz NOT NULL,
  ADD COLUMN updated_at timestamptz NOT NULL,
  ADD CONSTRAINT jobs_dates_check CHECK (
    start_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
    AND end_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
    AND end_date >= start_date
  );
CREATE INDEX jobs_client_id_idx ON public.jobs(client_id);
CREATE INDEX jobs_start_id_idx ON public.jobs(start_date, id);
CREATE INDEX jobs_status_start_id_idx ON public.jobs(status, start_date, id);

CREATE TABLE public.job_assignments (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id integer NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
  account_id integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (role IN ('supervisor', 'technician')),
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  assigned_by integer NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
  unassigned_at timestamptz,
  unassigned_by integer REFERENCES public.accounts(id) ON DELETE RESTRICT,
  CHECK (isfinite(assigned_at)),
  CHECK (
    (unassigned_at IS NULL AND unassigned_by IS NULL)
    OR (unassigned_at IS NOT NULL AND unassigned_by IS NOT NULL
      AND isfinite(unassigned_at) AND unassigned_at >= assigned_at)
  )
);
CREATE UNIQUE INDEX job_assignments_current_account_uq
  ON public.job_assignments(job_id, account_id) WHERE unassigned_at IS NULL;
CREATE UNIQUE INDEX job_assignments_current_supervisor_uq
  ON public.job_assignments(job_id) WHERE role = 'supervisor' AND unassigned_at IS NULL;
CREATE INDEX job_assignments_account_id_idx ON public.job_assignments(account_id, job_id);
CREATE INDEX job_assignments_current_scope_idx
  ON public.job_assignments(account_id, role, job_id) WHERE unassigned_at IS NULL;
CREATE INDEX job_assignments_history_idx ON public.job_assignments(job_id, assigned_at, id);
```

The unique supervisor index enforces **at most one**, not exactly one.
Add deferred constraint triggers on job creation and assignment changes requiring exactly one
current supervisor for every job at commit. Replacement may temporarily have none inside its transaction.
Account deactivation does not violate this invariant: “current assignment” and “active account” are distinct.

Protect assignment history with a trigger forbidding DELETE and changes to original identity/assignment fields.
Permit only a one-time transition from null to populated unassignment fields; reopening a row is forbidden.
This logical unassignment model preserves membership periods without copying names or reconstructing audit events.
A cross-table CHECK cannot enforce account activation/role; validate under account locks in the mutation service.
D3 does not expose assignment history over HTTP in MVP. A later paginated history route must be management-only.

Every job requires `client_id`, `location`, `start_date`, `end_date`, `created_at` and `updated_at` as NOT NULL;
`description` may remain nullable, and `version` is NOT NULL with default 1.
New D3 creates set server timestamps and persist the client reference and complete initial assignment set atomically.
The API exposes only complete D3 jobs, including historical test fixtures.

Disposable test databases that still contain inventory-era job stubs with only `id`, `job_code`, `name` and `status`
must be emptied or rebuilt before applying this migration, including dependent test data as needed.

The migration adds no `budget_id`, fake budget table or demo jobs.
The down migration must restore the previous jobs shape while preserving the jobs table and existing foreign keys,
avoiding `CASCADE` onto inventory foreign keys where possible. Test both directions on a disposable database.

## Audit events and delivery

Extend the strict audit allowlist for `module:"jobs"`, `entity:"job"` and these successful actions.
Each event has UUIDv4 `eventId`, UTC `occurredAt`, user actor, positive job `recordId`, and `outcome:"success"`.

| Action | Exact safe details |
| --- | --- |
| `job.create` | `{clientId, supervisorId, technicianIds}` |
| `job.update` | `{clientIdBefore, clientIdAfter}` |
| `job.assign` | `{supervisorIdBefore, supervisorIdAfter, addedTechnicianIds, removedTechnicianIds}` |

Details contain IDs only; technician ID arrays are distinct and sorted.
A create emits one `job.create`, including initial assignment IDs, rather than a second `job.assign`.
An effective metadata edit emits `job.update` even when both client IDs are equal.
Do not copy names, addresses, descriptions, dates, request bodies, cookies or tokens into D3 audit details.

```json
{
  "eventId":"33c466f5-bcd0-49cb-b89e-1381f18fe7bd",
  "occurredAt":"2026-11-23T12:10:00.000Z",
  "actor":{"kind":"user","userId":13},
  "module":"jobs","entity":"job","recordId":31,"outcome":"success","action":"job.assign",
  "details":{"supervisorIdBefore":51,"supervisorIdAfter":51,"addedTechnicianIds":[],"removedTechnicianIds":[61]}
}
```

Insert the validated event into `public.audit_outbox` in the same PostgreSQL transaction as business writes.
Outbox insertion failure rolls everything back. Reads, failures, conflicts, no-ops and replays emit no success event.
The existing worker delivers to Mongo after commit with retries and event-ID deduplication.
Mongo unavailability does not change committed HTTP success; delivery diagnostics never become save errors.
D12 retains its separate `module:"costing"` / `job.close` event and immutable snapshot.

## Impacto en inventario / archivos / D6 / D8 / D10 / D12

| Consumer | Contract and integration responsibility |
| --- | --- |
| Inventory D4/D5 | Keep `kind=jobs` lookup `{id,jobCode,name,status}`, including closed jobs and existing role permissions. Ordinary outputs/returns retain `JOB_CLOSED`; authorized reversals remain possible after closure. |
| Files B5 | Replace the default management-only `WorkAccessPort` provider with D3 scope using the caller's transaction. Preserve Files' own roles, author ownership, immutability and status checks. |
| D6 | Add `canRegisterService`; use the job lock for registration/correction/approval and register sheet references that prevent changing client. |
| D8 | Validate the job and client on quote creation, protect the client from reassignment, and expose `budgetId` after Finance links an approved version. See the [D8 API contract](job-budgets-api-contract.md). |
| D10 | Finance finds a client's jobs with `GET /api/jobs?clientId=N` and can link a receivable to an open or finalized job. For a linked document, D10 locks the job before the client and checks their relationship in the write transaction. |
| D12 | Preserve management-only costs/close, closure conditions, lock order and status transition ownership. D3 never calls a direct status update as a shortcut. |

Keep the existing port signature and token from `src/jobs/work-access.port.ts`:

```ts
canAccessWork(actor: WorkActor, jobId: number, manager: EntityManager): Promise<boolean>;
```

D3 returns true for management and an existing job, or an active actor with the matching current
supervisor/technician assignment for an existing job. Other roles return false.
Use the supplied manager for every query; do not open a separate transaction or trust cached membership.
Wire this implementation into the actual Files provider, not only into D3 controllers or tests.
The port does not lock accounts after business locks and does not itself impose `en_proceso`.

Files continues allowing scoped reads on closed jobs. A technician may upload/link only to an accessible open job;
supervisors read but cannot upload/link. Files retains 404 for its excluded roles and out-of-scope records,
even though D3 uses 403 for roles with no job-reading operation. D3 does not broaden Files permissions.

The minimum future D6 addition is a separate port method
`canRegisterService(actor, jobId, manager): Promise<boolean>` requiring technician scope and `en_proceso`.
D6 first checks existence/scope, returning 404 if absent; then closed status, returning `JOB_CLOSED`.
It must not convert every false boolean into 403. Check under the job lock before persisting a service.
Default D6 costing providers remain `NOT_INTEGRATED` until real sheet integration exists.

The [D8 integration](job-budgets-api-contract.md) retains `budget:null` and adds nullable
`budgetId` to job summary/detail. A quote's job reference protects the client assignment
from creation, while `budgetId` identifies the budget only after Finance links an approved
version. D8 handles link writes and supplies D12's `ApprovedBudgetPort`. Quote amounts
are available through the authorized D8 and D12 contracts.
Client-only D10 documents leave `jobId` null and retain their client reference. A receivable
document blocks [client deletion](clients-api-contract.md) with 409 `CLIENT_IN_USE`.
The D3 register keeps its existing response and role scope. Finance reads receivable details through
`/api/receivables`. Management reads the per-job collections total through [D12](job-costing-api-contract.md).
All downstream ports use the caller's transaction.

## V1 data loading and compatibility

The source of truth remains `test/fixtures/mvp-v1-dataset.json`; its loader format is still a proposal.
Resolve client aliases through their RUT and accounts through their fixture usernames, then use generated IDs.

| Job | Client | Supervisor | Technician | `startDate` | `endDate` | Target state |
| --- | --- | --- | --- | --- | --- | --- |
| OBR-001 | CLI-01, Agrícola Los Aromos Demo SpA | `supervisor.demo` | `tecnico.demo` | 2026-11-23 | 2026-12-04 | `en_proceso` |
| OBR-002 | CLI-02, Frutícola Valle Itata Demo Ltda. | `supervisor2.demo` | `tecnico2.demo` | 2026-11-24 | 2026-12-11 | `en_proceso` |
| OBR-003 | CLI-01 | `supervisor.demo` | `tecnico.demo` | 2026-11-02 | 2026-11-06 | `finalizada` |

Map fixture `plannedEndDate` to API `endDate`; resolve `supervisorUsername` and `technicianUsernames` to IDs.
Use fixture names and explicitly fictitious supplemental locations where the dataset lacks an address.
OBR-001/002/003 are not production seeds and are not assumed to exist in production.

For API loading, create clients through the authorized finance flow, then jobs through management POST.
Create OBR-003 as open; close it only through D12 after satisfying actual closure prerequisites.
Default D6 providers currently make successful closure impossible. Do not weaken D12 to load a fixture.
The API generates `closedAt`; V1's `closedOn=2026-11-09` cannot be submitted as a backdated close.

For isolated scope/closed-job tests before D6, a test-only seed may install OBR-003 as historical closed data,
as a complete, valid D3 job with all required fields and validated client/assignments, without a fabricated D12
closure snapshot. Label that path as fixture setup.
It must refuse production, preserve generated-ID mappings and reset/reconcile deterministically without duplicates.
Historical closed rows may legitimately have no `job_closures` record, as D12 already documents.

## Pruebas de aceptación sugeridas

| Requirement / V1 case | Suggested assertion |
| --- | --- |
| #20 creation and reload | Create OBR-001; reload detail and verify client, location, dates, supervisor, technicians and status. |
| #20 persisted edits | PATCH metadata and PUT assignments; reload and verify one version increment per effective operation. |
| #20 invalid/inactive assignments | Reject missing, duplicate, wrong-role and inactive accounts atomically; no job/assignment/event fragments. |
| #20 list states | Exercise populated, empty, filtered-empty, beyond-end, loading and transport/server-error UI states. |
| CP-10 / B3 #7 | `tecnico.demo` job list includes OBR-001 and OBR-003; swapping detail ID to OBR-002 returns 404. |
| CP-11 / B3 #7 | `supervisor2.demo` sees only OBR-002; direct OBR-001 request returns 404. |
| HU-14 agenda | Technician agenda with `status=en_proceso` includes OBR-001 and excludes closed OBR-003; `status=finalizada` includes OBR-003. Missing status gives 400 `VALIDATION_FAILED`. |
| HU-14 filters | Verify inclusive date overlap, stable tie ordering, scoped totals and rejection of non-management `accountId`. |
| CP-04, CP-08, CP-09 | Deactivation/expiry removes access; mutation without Origin/marker fails; reads never refresh idle activity. |
| CP-12 extension | Reader can read the basic register, receives no assignments, and cannot mutate by direct API call. |
| CP-23, CP-29, CP-40 | Inventory lookup remains compatible; closed output fails; D3 reads do not alter inventory or D12 costs. |
| CP-45 dependency | D6 rejects unassigned OBR-002 with 404 and assigned closed OBR-003 with `JOB_CLOSED`. |
| CP-48 dependency | Files provider denies `tecnico2.demo` access to OBR-001 evidence by ID/content URL. |
| Concurrent editors | PATCH versus PUT with the same version yields one winner; no overwritten assignment set. |
| Closure race | D12 versus PATCH/PUT serializes on the job; no D3 edit commits after successful closure. |
| Client history/races | First operational reference prevents client change; client deletion/reference creation handles both race orders. |
| Account race | Deactivation versus create/PUT follows transactional eligibility rules and preserves assignment history. |
| Retry and audit | Same create key replays once; changed payload conflicts; outbox failure rolls back; Mongo outage preserves success. |
| Migration | Migrate a fresh schema/empty jobs table; empty or rebuild disposable databases containing inventory-era job stubs first. Verify required fields, exactly one current supervisor at commit and down restoration without cascading onto inventory FKs where possible; existing inventory/files/D12 tests retain their behavior. |
| Routing/privacy | Static account lookup resolves correctly; D12 routes retain permissions; errors/audit expose no submitted personal data. |

Record commit, environment, actual result and sanitized evidence during V2.
These are proposed tests, not executed results; D6-dependent cases remain blocked until that integration exists.

## Decisiones acordadas (3-dic-2026)

Francisco approved the nine morning decisions below on 3 Dec 2026. Implementation follows these defaults.
Changing one requires updating schemas, examples, permissions and acceptance tests together.

| Decision | Status | Approved choice |
| --- | --- | --- |
| Supervisor at creation | Approved | Mandatory: exactly one current supervisor for every job. |
| Finance/reader scope | Approved | Basic global register without assignments or agenda; warehouse retains inventory lookup only. |
| Client reassignment | Approved | Allow before references; freeze after inventory/files and future D6/D8/D10 associations. |
| Assignment history | Approved | Logical unassignment with immutable original fields; defer a management-only history endpoint. |
| Assignment size | Approved | Maximum 100 technicians per job in MVP; raise explicitly if a real staffing need exceeds it. |
| Legacy data / migration | Approved | Production has zero jobs. Require complete D3 rows with NOT NULL `client_id`, `location`, `start_date`, `end_date`, `created_at`, `updated_at` and `version` (default 1); only `description` may be nullable. Empty or rebuild disposable databases containing inventory-era job stubs before migration; create no demo jobs. Down restores the previous jobs shape, avoiding `CASCADE` onto inventory FKs where possible. |
| Budget extension | Approved | No D3 FK; `budget:null` now and additive `budgetId` when D8 exists. |
| Create retries | Approved | Adopt inventory-style receipts on `POST /api/jobs`; keep PATCH/PUT optimistic `version` semantics. |
| V1 closed fixture | Approved | Use historical test seed for scope tests now; OBR-003 remains a complete D3 job with required fields and assignments, possibly without a D12 closure snapshot. Separately test real closure once D6/D12 prerequisites exist. |

Francisco also approved these evening decisions after Kesia's review of PR #32 on 3 Dec 2026.

| Decision | Status | Approved choice |
| --- | --- | --- |
| Client selector search | Approved | Add `q` to existing `GET /api/clients` for `legalName`/`rut` with D3 (#33); retain full Client records, permissions and pagination. No new lookup or duplicate creation. |
| Client ID validation | Approved | Missing/soft-deleted client on create/PATCH gives 400 `VALIDATION_FAILED`, `clientId` / `OUT_OF_RANGE`; map the unchanged helper's `NOT_FOUND`. D3 404 is for job IDs only. |
| Status filters | Approved for D3 | List status is optional and omission includes both statuses. Agenda requires explicit `en_proceso` or `finalizada`; omission gives 400 `VALIDATION_FAILED`. |
| List/agenda order | Approved | Explicit `en_proceso` bucket before `finalizada`, then `start_date ASC, id ASC`; no custom sort. Retain shared pagination and `jobs_status_start_id_idx` support. |
| Blank text | Approved | Only description clears to null (null/empty/whitespace); omission stores null on create and preserves on PATCH. Null/blank name or location gives `REQUIRED`. |
| Version and close | Approved | PATCH/PUT always return JobDetail with current version; effective D3 writes increment once, no-ops preserve data/timestamps/version without events. D12 sets status and inserts closure without a D3 version bump; next write detects `JOB_CLOSED`. |
| Mistaken job / annulment | Approved | No delete/cancel/reopen/annulment in this ticket; mistaken jobs remain open when D12 prerequisites are unmet. Follow-up only after D3 merge, management-only and only without operational references, under the rule in Scope and invariants. |
| Supervisor on list | Approved | Only management/supervisor summaries include `supervisor:{id,displayName}`; finance/reader/technician omit it. No technicians on list or team identities on agenda. |
| Assignable account search | Approved | Optional literal, case-insensitive `q` matches displayName only; required role, active accounts and `display_name ASC, id ASC` remain. |
| Assignee error paths | Approved | Use `supervisorId` or 0-based `technicianIds.N`; invalid eligibility gives `OUT_OF_RANGE`, duplicates use the later index, and cross-role conflict produces one technician-slot `OUT_OF_RANGE`. |
| Create retry safety | Approved | Identical same-actor/key replay returns original 201/body/Location. Lost key plus duplicate code gives `JOB_CODE_TAKEN`; look up the existing job instead of posting repeatedly. |
| Reader navigation | Approved | Intended read-only job register entry: list and basic detail, without agenda/create/edit. |
| Detail closure timestamp | Approved | Always-present nullable `closedAt` for every detail role, from `job_closures.closed_at` or null; no fabricated history, closedBy/snapshot, list or agenda field. |
| Job search | Approved | Job-list `q` matches code, name OR linked client legalName with escaped wildcards; exact `clientId` remains. |
| Business dates / today | Approved | startDate/endDate/from/to are local calendar dates without timezone. Backend computes no “today”; frontend uses `America/Santiago`. |
