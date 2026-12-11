# Omega FYAG backend

A modular NestJS application for Omega with process liveness, stable HTTP errors, PostgreSQL warehouses and sessions, the MVP-B4 clients, MVP-D2 items, MVP-D3 jobs/assignments/agenda and MVP-D4/D5 inventory APIs with transactional audit delivery to MongoDB, and the MVP-D15 audit history for management.

## Run locally

Use the Node.js LTS release pinned in `.nvmrc` and Yarn Classic 1.22.22. From the backend repository, run `nvm install` and `nvm use` to select that runtime. If Yarn is missing for this Node installation, run `npm install --global yarn@1.22.22` once.

```sh
yarn install --frozen-lockfile
cp .env.example .env
yarn build
yarn start
```

The server reads `PORT` from the environment or the local `.env` file and defaults to 3000. In another terminal, run `curl -i http://localhost:3000/api/health`. Run `yarn test` to compile in strict mode and exercise the API over loopback HTTP.

## Pull request checks

Run `yarn lint` to check the backend source and tests with zero warnings, and `yarn build` for strict TypeScript compilation. The `Backend PR checks` job installs dependencies from the frozen lockfile, lints, builds and runs the HTTP, audit validation and worker lifecycle tests. It then applies the TypeORM migrations to disposable PostgreSQL 18 and runs the persistence, authentication, authorization, clients, inventory, audit history and outbox suites. Audit storage and history integration run against disposable MongoDB 8. See [disposable local databases](#disposable-local-databases) below to reproduce all suites.

## Deploy on Render

MVP-B6a uses the root [Render Blueprint](render.yaml) for one Node web service:

| Setting | Value |
| --- | --- |
| Name | `fyag-omega-backend` |
| Plan | Free (512 MB RAM) |
| Region | Ohio, alongside the Neon project in AWS `us-east-2` |
| Branch | `master`, with auto-deploy enabled |
| Build command | `yarn install --frozen-lockfile && yarn db:migrate` |
| Start command | `yarn start` |
| Health check | `GET /api/health` |

Node comes from `.nvmrc`. Render provides HTTPS on the service's `onrender.com` URL
and injects `PORT`; do not set it manually. The health check returns HTTP 200 with
`{"status":"ok"}` and covers the process only, not PostgreSQL or MongoDB.

Set these variables in the Render service environment. Secrets live there only,
never in the repository; the Blueprint requests each value with `sync: false`.

| Variable | Required content |
| --- | --- |
| `DATABASE_URL` | Neon direct (non-pooler) connection string for the `production` branch of the `fyag` project, with `sslmode=require`. |
| `MONGODB_URI` | Atlas connection URI including the database name. |
| `FRONTEND_ORIGIN` | Exact HTTPS origin of the Cloudflare frontend from MVP-B6b. `POST /api/auth/*` is rejected until it is set. |
| `SESSION_SIGNING_KEY` | 32 random bytes encoded as 43-character unpadded base64url; use the command below, not Render's generated value. |
| `SUPPLIER_BANK_DATA_KEY` | Another 32-byte key generated the same way. Encrypts supplier account numbers; losing or changing it makes stored numbers unreadable. |

```sh
node -p "require('node:crypto').randomBytes(32).toString('base64url')"
```

Migrations run during the build with `yarn db:migrate`, which also compiles the API,
because free web services have no pre-deploy command. A failed migration fails the
build; the previous deploy keeps serving.

For MVP-B6b, set the frontend's `OMEGA_API_ORIGIN` to the Render HTTPS URL and proxy
`/api/` under the app origin, preserving Origin, Cookie and Set-Cookie. See the
[same-origin note](#login-and-session-routes).

Render free services have no dedicated static IP. In Atlas network access, allow
Render's published Ohio outbound IP ranges from Dashboard > service > Connect >
Outbound ([outbound IP docs](https://render.com/docs/outbound-ip-addresses)), or use
`0.0.0.0/0` with a scoped database user for the course MVP.

Apply the Blueprint to create the service or adopt the existing service by name
([Blueprint reference](https://render.com/docs/blueprint-spec)). A push or merge to
`master` triggers auto-deploy. To deploy manually, use Dashboard > service >
Manual Deploy > Deploy latest commit.

Check Dashboard > service > Events for build/deploy status and Logs for runtime
output. Nest runs with its logger disabled and the API returns error codes without
stack traces, so build logs and migration output are the main source for errors.

The [free plan](https://render.com/docs/free) spins down after 15 minutes without
traffic; the next request takes about a minute to wake it up, so the frontend
should show a loading message. Each workspace gets 750 free instance hours per
month. There is no pre-deploy command, SSH, persistent disk or scaling. The
filesystem is ephemeral; uploads must go to external storage. The login limit is
30 attempts/minute per peer IP, per process: it sees Render's proxy address unless
trusted-proxy handling is configured later, so all users can share one limit.

## PostgreSQL

Set `DATABASE_URL` in the environment or the local `.env` to a PostgreSQL connection string. For Neon, use the direct connection URL for the intended branch and database, including its TLS settings. The migration role needs permission to create tables in the public schema.

Run `yarn db:migrate` to compile the backend and apply pending TypeORM migrations. TypeORM records applied migrations in `public.migrations`. Register new migration classes in `src/database/data-source.ts`. Both schema synchronization and automatic migrations are disabled.

Run `yarn db:revert` to undo the latest migration on the selected database. Some reverts drop the affected tables and their data; use a disposable database to exercise them. Run `yarn db:migrate` to apply it again. The registered SQL migrations are in [src/database/migrations](src/database/migrations), in timestamp order. The single [B4 migration](src/database/migrations/1795651200000-create-parties-and-clients.ts) creates `parties`, `clients` and `audit_outbox`; reverting it drops all three, including pending audit deliveries. It does not revert older auth/warehouse migrations.

The first migration maps the inventory model's `Bodega` to `warehouses`, with a generated integer primary key and a required nonblank name. The D4/D5 migrations add item/job/supplier catalogs and the inventory ledger, balances, reversals, counts, evidence links and idempotency storage, reusing B4 parties and outbox. Set `TEST_DATABASE_URL` to an empty disposable local database and run `yarn test:postgres`. The suites apply pending migrations themselves, verify constraints and reconnection, and exercise client and inventory migration down/up in rolled-back DDL transactions. They also cover inventory HTTP contracts, concurrency and transactional outbox delivery. Migration history and schema remain after the run; discard the database after testing.

### Account and session storage

The MVP-B3 migration adds `accounts` and `auth_sessions`. PostgreSQL generates a unique, trimmed, lowercase username key. The account stores an Argon2id hash, its assigned role, activation state, failed attempts and a temporary lock deadline. TypeORM omits the hash from default reads.

Each browser login can store its own UUID, account ID, role at login, start time, last explicit activity time and revocation time. The approved idle deadline is 30 minutes after the last activity, capped at 8 hours after login. The schema stores the two source timestamps. The session endpoints enforce both deadlines on the server.

Run `yarn test:postgres` against a dedicated database. The persistence suite creates temporary synthetic accounts covering all six roles and two technicians. It verifies username uniqueness, session history and independent revocation across reconnection, then removes its fixtures. Reverting this migration drops both authentication tables and their data.

### Login and session routes

Use the [approved session contract](docs/login-session-contract.md) for login, lookup, activity and logout. Set `DATABASE_URL` and run `yarn db:migrate`. Set `FRONTEND_ORIGIN` to the browser origin (including the development port), and store a 32-byte random base64url `SESSION_SIGNING_KEY` in backend secrets. Generate a key once with `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`. All instances use the same key. Rotating it requires users to sign in again.

Serve the UI and API through the same HTTPS origin. The proxy must preserve Origin, Cookie and Set-Cookie. Mutations require `X-Omega-Request: 1`. The API limits login to 30 attempts per source IP per minute, per process. Behind a proxy the observed IP is the peer address unless trusted proxy handling is configured for that deployment.

PostgreSQL records login outcomes, lock transitions and logout with a timestamp and optional internal account ID in `auth_events`. The lock event is written once in the transaction that starts the lock. MongoDB delivery, the Gerencia notification view and unattended expiry auditing are subsequent B3 work. Run `yarn test:postgres` on a disposable database to exercise the four routes with real Argon2id credentials and PostgreSQL sessions.

### Deactivate or reactivate an account

`POST /api/auth/accounts/:id/deactivate` uses the session cookie, exact frontend Origin and `X-Omega-Request: 1`. Send a positive decimal PostgreSQL account ID and an empty body. The API checks the caller's role at login and the target's current role in the transaction that disables the account. An authorized request returns 204, including a retry on an already inactive target. The database revokes every session for that account and keeps its history.

| Caller | Own account | Other management | Other finance, warehouse, supervisor, technician or reader |
| --- | --- | --- | --- |
| Management | 204 if another active manager remains | 204 if another active manager remains | 204 |
| Finance | 404 | 404 | 204 |
| Warehouse, supervisor, technician, reader | 403 | 403 | 403 |

A management session attempting self-deactivation or deactivation of an active manager receives `409 LAST_ACTIVE_MANAGER` if there is no other active management account. The survivor check uses current account roles and activation state, including when the caller has changed roles since login. Concurrent deactivations lock the affected accounts and possible survivors before checking.

A missing or invalid session returns 401. Allowed operators receive the same 404 for a malformed, nonexistent or out-of-scope ID. A forbidden operation returns 403 regardless of the ID. PostgreSQL records the actor and outcome for authenticated denials and records the affected account once per successful transition in `account_deactivation_events`. Reverting this migration drops that event table and its history.

`POST /api/auth/accounts/:id/reactivate` is implemented (A2, #11). Only management may call it;
finance and the other four roles receive `403 FORBIDDEN`. It uses the same transport checks,
empty body/query, `Cache-Control: no-store`, 401 session requirement and 404 ID validation.
It returns 204, sets only `is_active = true`, and preserves failed attempts and temporary lock
deadlines. An already active account is unchanged and emits no event. Revoked sessions stay
revoked: old tokens/cookies return 401 and the user must log in to obtain a new session.
Accounts lock in ascending ID before the actor session is rechecked, serializing competing
transitions and target login without restoring access through logout.

Migration `1796860800000` records one `reactivated` transition or authenticated `denied` in
`account_deactivation_events`. Its down preserves all events and restores the old constraint with
`NOT VALID`. Applying up again replaces and validates the extended constraint.

Access events also use the D15 outbox. Gerencia can query lock notices through the existing
[audit endpoint](docs/audit-api-contract.md#filters-and-pagination). Migration `1796947200000`
adds the durable claim used by the expiry sweep. See [B3 integrated acceptance](docs/login-session-contract.md#integrated-acceptance-a6)
for the remaining frontend, proxy and storage checks and the frontend lock-notice integration.

## Clients API

The [clients API contract](docs/clients-api-contract.md) is the reference for Kesia’s frontend #16
and the D1/D2 example module: endpoints and JSON, pagination, PATCH merging, versions, soft deletion,
all six roles, Spanish error copy, audit delivery and future relation rules. Finance manages clients;
management reads the full ficha and edits contacts. Shared parties retain unique normalized RUTs,
including after client deletion. D1 supplier fichas reuse these parties; D3 reference writes must
use `requireActiveClient` in their transaction so they cannot reference deleted clients.

Clients share the lazy PostgreSQL connection with authentication. Apply the B4 migration before
using the routes. Set `DATABASE_URL`, `FRONTEND_ORIGIN` and `SESSION_SIGNING_KEY`; set `MONGODB_URI`
to enable background audit delivery. Client success and one outbox event commit atomically;
MongoDB outages do not fail a committed HTTP save. Reads, normalized no-ops and rejected writes
produce no client success event.

The Nest outbox worker enables itself when both database URIs are nonblank. It drains persisted
events at startup and every five seconds, claiming due rows with `FOR UPDATE SKIP LOCKED` for
multiple instances. Successful Mongo append removes the row. Failures retain the same event ID
and payload, increment attempts, store a safe error code and back off from five seconds to five
minutes without an attempt limit. Configuration/schema/conflict failures remain queued for repair;
there is no silent discard. A restart resumes delivery without a new HTTP request. A crash between
Mongo append and PostgreSQL acknowledgement replays the event safely through Mongo idempotency.
Shutdown awaits in-flight delivery before closing connections. If either URI is absent, the worker
stays idle; health-only startup requires neither database. See the contract for event fields and
the PII allowlist.

## Suppliers API

The [items API contract](docs/items-api-contract.md) (D2) defines `GET /api/items`,
`GET /api/items/:id`, `POST /api/items` and `PATCH /api/items/:id`. Management manages the catalog;
warehouse reads it without prices. PATCH uses `expectedVersion`, and items are deactivated with
`isActive` rather than deleted. Stock remains per warehouse through inventory lookups/balances;
the catalog form cannot change it. Apply the D2 migration to add location/description/version and
allow zero list prices. Existing item data is preserved; rollback caveats are in the contract.
Effective changes use the transactional audit outbox with `item.create` / `item.update`.

The [suppliers API contract](docs/suppliers-api-contract.md) (D1) is the
reference for frontend #18 and the supplier selector of D9 and D11. Finance manages suppliers;
management reads the ficha and edits contacts; warehouse reads it. Only finance receives bank
data, and lists never include it. Suppliers reuse the shared parties of the clients module, so one
RUT can be client and supplier (V1 CP-17); an identity edit from either ficha advances the version of
the other. Suppliers are deactivated with `isActive:false`; there is no DELETE.

Apply the D1 migration before using the routes; it refuses to run if `public.suppliers` already
has rows. Set `SUPPLIER_BANK_DATA_KEY` with the same command as `SESSION_SIGNING_KEY`, using a
different value. The account number is stored only as AES-256-GCM ciphertext bound to the
supplier's party. Without a valid key, suppliers without bank data keep working and any operation
that needs an account number returns 500 without saving. Supplier successes use the clients audit
outbox; a bank change only sets `bankAccountChanged`, never the bank values.

## Jobs, assignments and agenda (D3)

The [D3 contract](docs/jobs-assignments-agenda-api-contract.md) defines the seven jobs/agenda
routes, role projections and errors. Management creates and edits jobs with exactly one supervisor;
supervisors/technicians read their current assignments, finance/reader receive basic job detail,
and warehouse keeps its inventory lookup. `GET /api/agenda` requires `status`; `GET /api/jobs`
includes both statuses when omitted. Dates are civil `YYYY-MM-DD` strings. Collections order open
jobs first, then start date and ID. Jobs search code/name/client; clients search legal name/RUT;
assignable accounts search display name. Search uses literal case-insensitive substrings.

Apply `AddJobsAssignmentsAgenda1796428800000` after `CreateJobCosting1796083200000` with
`yarn db:migrate`. It extends existing jobs, adds assignment history and create receipts, and
protects the required supervisor with deferred constraints. It locks and refuses a nonempty legacy
jobs table; production's zero-row jobs/clients baseline was verified for this phase. No invented
backfill or seed is supplied. Disposable fixtures must create complete jobs and teams atomically.

Create requires a UUID `Idempotency-Key`; same actor/key/raw payload replays the stored 201 body
and exact `/api/jobs/<id>` Location, including after later edits/closure. PATCH/PUT share an integer
version, preserve normalized no-ops and reject closed jobs before version checks. Inventory history
and all associated files block client reassignment. D12 owns closure, changes neither D3 version
nor update timestamp, and supplies detail's nullable `closedAt`. Production D6 providers read
persisted current versions; drafts/corrections block closure. Annulment is outside D3.

Verification is local against real PostgreSQL and MongoDB, followed by production verification
after merge; this phase has no staging environment. Run `yarn lint`, `yarn build`, `yarn test`,
`yarn db:migrate`, `yarn test:postgres`, and `yarn test:mongo` with the disposable settings below.
The D3 suites cover schema rollback, exact Location/replay, role scope, Files' real assignment access,
search/order/dates, versions, lock races including D12, transactional rollback, and audit retry/restart/
deduplication. On the supplied local workstation, `/workspace/fyag-d3/run-all.sh` resets the disposable
PostgreSQL database and runs those checks (the test commands also compile).

Rollback should normally retain the additive D3 schema. `yarn db:revert` removes D3 metadata,
assignment history and receipts while preserving job IDs/status and consumer FKs; populated rollback
cannot be automatically reapplied without reconciling jobs. A later build/deploy failure does not undo
committed migrations. Preserve queued D3 audit events during application rollback until a compatible
worker resumes. `job.create`, `job.update` and `job.assign` use the shared transactional outbox and
strict ID-only details; no-op/replay/read/rejected writes emit no success event.

## Inventory API

The [MVP-D4/D5 inventory API contract](docs/inventory-api-contract.md) covers movements,
reversals, physical counts, lookups and balances, pagination, idempotency, Spanish error copy
and extension rules. Bodega records movements/counts and requests reversals; Gerencia reads
costs and authorizes or rejects requests/counts. Other roles receive 403. Bodega supplies purchase
unit costs but never receives costs or amounts, including on replay.

Purchases update the current list price; outputs, returns, losses and count adjustments snapshot
the locked price. Reversals copy original costs and opposite deltas without editing the original.
Counts compute expected quantity on the server; a stale authorization leaves the count pending
for explicit rejection and a new count. D12 sums signed delivery costs including reversals.
Inventory reuses B4’s transactional outbox and shared worker: ledger, balances, prices, decisions,
events and idempotency commit together; MongoDB outages do not fail committed HTTP saves.
Apply the inventory migrations and configure the same database/session/origin variables as clients.

Run `yarn lint` and `yarn test`, then `yarn test:postgres` with the disposable local database
settings below. It includes `inventory-persistence.test.mjs`, `inventory-http.test.mjs` and
`inventory-audit-outbox.test.mjs`: migration invariants, all roles, V1 M01–M15 (stocks 23/1/48,
OBR-001 cost 117.500 CLP), ledger reconciliation, races, rollback and audit delivery.
For a focused run after `yarn build`, use:

```sh
node --env-file-if-exists=.env --test --test-concurrency=1 test/postgres/inventory-*.test.mjs
```

Run `yarn test:mongo` to verify real audit storage and event-ID replay for inventory and existing
modules. D7 owns alert UI, B5 owns evidence uploads, and D6 service sheets must not deduct stock.

## Private files API

The [MVP-D6 service sheets contract](docs/service-sheets-api-contract.md) defines the new draft,
automatic submission, immutable corrections, evidence privacy and D12 adapters, implemented by
D1–D6/C1. Costing consumes only current approved versions and frozen signatures using the caller's
transaction; a pending correction contributes zero hours. D8 budgets and D10 collections remain
`NOT_INTEGRATED`; estimated margin/collections are unavailable, never fabricated as zero.

D7 extends [sheet-costing-http.test.mjs](test/postgres/sheet-costing-http.test.mjs):
correction/PATCH and correction/submit run in both lock orders on drafts and approved sheets;
submit/DELETE covers evidence freezing versus deletion. Existing real HTTP closure races are
strengthened, including the exact approval snapshot and rejection for pending corrections.
Barriers delegate to real operations, verify PostgreSQL blockers/ungranted locks and time out
after five seconds. Full persisted rows before the waiting participant proceeds and after its
rejection must match (versions, materials, photos, files, receipts, outbox and closure).
Files writes serialize on the author account before business locks; sheet/closure races verify
the job lock. Existing service-sheets tests retain role/authorship/assignment, session-expiry,
storage-failure and outbox-rollback coverage. No production catalog entry is enabled by these tests.

The [MVP-B5 files contract](docs/files-api-contract.md) covers photo, signature and PDF uploads,
authenticated content streams, job links, deletion, limits, idempotency and the D3/D6 hooks.
Only technicians upload and manage their own drafts. Management reads associated files globally;
technicians and supervisors require a current D3 assignment matching their session role. The production
access provider uses the caller's transaction; unassignment revokes scope immediately, while closure preserves read scope. Finance, warehouse and reader receive 404 on
every file route. Inventory has a real nullable attachment FK but no evidence HTTP endpoints.

Apply the files migrations. In addition to the existing database/session/origin configuration,
private R2 storage uses `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`
and `R2_ENDPOINT`; `R2_REGION` and `FILES_STORAGE` are optional. Configure values only in private
environment settings. The Blueprint declares these names with `sync: false`. Complete R2
configuration is validated without connecting at startup; partial/invalid configuration prevents
startup. Without R2 configuration, other modules still start and authorized file mutations that
need storage return 503 `STORAGE_NOT_CONFIGURED`.

Files persist in private R2, never on Render disk or in PostgreSQL binary columns. The API is the
only download path; it exposes no storage keys, public URLs or signed URLs. Upload metadata,
idempotency receipts and audit outbox events commit together. The hourly cleanup worker expires
unattached files after 24 hours and removes author-deleted objects after a 24-hour retention period.
Use `FakeFilesStorage` for tests, selected explicitly through `FILES_STORAGE` or injected internally;
absent R2 variables alone select unconfigured storage. Fake storage is rejected in production/Render.
Run `yarn lint`, `yarn test`, then the disposable PostgreSQL and MongoDB suites below; file tests
never connect to real R2. Follow the [manual V4 backup procedure](docs/files-backup-v4.md) before
real evidence is used: Francisco retains the encrypted local database/object backup outside the
repository and Render. Bucket creation, private access configuration and the live smoke test
remain deployment tasks for Francisco.

## Audit history API

The [MVP-D15 audit history API contract](docs/audit-api-contract.md) covers the read-only
`/api/audit` routes: event list and detail, filters by date range, actor, module, action, entity,
record and movement type, pagination, the actor list, Spanish error copy and the events still
pending. It shows the events of the inventory, items, clients, suppliers, jobs, costing and files modules. Only
Gerencia reads the history; other roles receive 403 and write methods receive 405. History reads
never extend the idle session.

The routes read MongoDB `audit_events` through `MONGODB_URI` and name references from PostgreSQL:
account display names, warehouse names, movement folios, and job and item codes. Responses are
allowlisted views: client changes list field names only, and the system actor (“Sistema”) has no
ID or name. Without `MONGODB_URI`, or while MongoDB is unreachable, the routes answer 503 and
committed writes keep their events queued in the outbox. The first read creates the history indexes.

`yarn test` covers filter validation and view redaction. `yarn test:postgres` includes
`audit-http.test.mjs`: all roles, invalid sessions, validation before the 503, immutability and
the actor list. `yarn test:mongo` includes `audit-history.test.mjs`: a D4 output and a D3 job
creation through HTTP and the outbox worker into the history, job, costing and file events, system
and user actors, filters, pagination, exclusive end dates, indexes and storage failures.

### Environment variables

Keep values in the process environment or backend secrets. No secret values are needed in the
repository or documentation. The names are also listed in [.env.example](.env.example).

| Variable | Required for / behavior |
| --- | --- |
| `PORT` | Optional HTTP port; defaults to 3000. |
| `DATABASE_URL` | Application PostgreSQL connection and CLI migration target. Required for auth/client/inventory/audit history operations and outbox storage. |
| `FRONTEND_ORIGIN` | Exact public HTTP(S) frontend origin, including development port, without path/trailing slash. Required for mutations. |
| `SESSION_SIGNING_KEY` | 32 random bytes encoded as unpadded base64url, shared by API instances. Required for signed sessions; keep secret. |
| `SUPPLIER_BANK_DATA_KEY` | 32 random bytes encoded as unpadded base64url, shared by API instances. Required to save or read supplier bank accounts; keep secret. |
| `MONGODB_URI` | Audit database URI with a database name. Required for audit delivery and history reads; paired with `DATABASE_URL` to start the worker. |
| `TEST_DATABASE_URL` | Disposable local PostgreSQL target for `yarn test:postgres`; never a shared/remote database. |
| `TEST_MONGODB_URI` | Disposable local MongoDB target for `yarn test:mongo`; database name must end in `_test`. |

Integration tests generate their own signing and encryption keys and synthetic credentials in memory. They do
not require production accounts, keys or a production fixture loader.

### Disposable local databases

Use the Node version pinned in `.nvmrc` and Yarn Classic. These Docker containers have no mounted
volumes and expose only loopback ports. PostgreSQL trust authentication below is confined to this
disposable local test instance; the application uses normal deployment credentials elsewhere.

```sh
docker run --rm -d --name omega-b4-pg-test -p 127.0.0.1:55432:5432 \
  -e POSTGRES_USER=omega_test -e POSTGRES_DB=omega_test \
  -e POSTGRES_HOST_AUTH_METHOD=trust postgres:18
docker run --rm -d --name omega-b4-mongo-test -p 127.0.0.1:57017:27017 mongo:8.0
```

Wait for each readiness command to succeed before running tests:

```sh
docker exec omega-b4-pg-test pg_isready -U omega_test -d omega_test
docker exec omega-b4-mongo-test mongosh --quiet --eval 'db.adminCommand({ping:1}).ok'
```

Run in a subshell so these test settings do not replace your application settings. Explicit
environment values take precedence over any `.env` loaded by the integration scripts. No `.env`
file is required or changed. Keep `MONGODB_URI` empty here so PostgreSQL-only HTTP tests retain
their outbox rows; the Mongo suite configures its writer from `TEST_MONGODB_URI`.

```sh
(
  export TEST_DATABASE_URL=postgresql://omega_test@127.0.0.1:55432/omega_test
  export TEST_MONGODB_URI=mongodb://127.0.0.1:57017/omega_audit_test
  export DATABASE_URL="$TEST_DATABASE_URL"
  export MONGODB_URI=
  export FRONTEND_ORIGIN=https://omega.example.test
  export SESSION_SIGNING_KEY=
  yarn lint
  yarn build
  yarn test
  yarn test:postgres
  yarn test:mongo
)
```

`yarn test` exercises loopback HTTP, strict audit validation, history filters and views, and worker
lifecycle without database access. `test:postgres` runs serially and includes client/supplier/inventory
migrations, HTTP permissions and validation (including the audit routes), V1 inventory
balances/costs, concurrency, ledger reconciliation, session locks, incoming FK discovery and
outbox rollback/retry/replay using a stubbed Mongo writer. `test:mongo` verifies real
storage/reconnection, identical/conflicting retries for warehouse, client, inventory and D3 job
actions, and the management history over real events. All fixtures are fictitious. These suites
are for disposable databases: they can create/drop tables and leave schema or queued synthetic
events behind.
Suites that start the app never write to the development audit database from `.env`: PostgreSQL
suites unset `MONGODB_URI`, and MongoDB suites write only to `TEST_MONGODB_URI`.

Remove both containers and their data after testing:

```sh
docker stop omega-b4-pg-test omega-b4-mongo-test
```

## MongoDB audit events

Set `MONGODB_URI` to the audit database URI in the backend environment. For Atlas, allow the backend host's IP, create a database user with scoped privileges, and use the Node.js driver URI with the database name before the query string. Keep credentials in the ignored `.env` or deployment secrets. The writer connects on first use and writes to `audit_events`.

Import `AuditModule` and inject `AuditService` in a backend module. For a warehouse creation, call `append(event)` with trusted actor information and a UUID and timestamp generated once for that operation. Keep the same event for each retry. MongoDB enforces uniqueness on the UUID in `_id`. An identical retry resolves successfully. Reusing the UUID with a different payload raises `AUDIT_ID_CONFLICT`. Retry an unavailable audit write separately from the completed PostgreSQL operation.

```ts
const event: AuditEvent = {
  eventId: randomUUID(), occurredAt: new Date(), actor: { kind: 'system' },
  module: 'inventory', action: 'warehouse.create', entity: 'warehouse',
  outcome: 'success', recordId: 41, details: {},
};
await audit.append(event);
const stored = await audit.findById(event.eventId);
```

A user actor carries a positive integer `userId`. A successful creation requires a record ID and empty details. A failed attempt can use a null record ID and must give a reason of `validation_failed` or `permission_denied`. Extend the strict event schema when a new operation needs other fields. Unknown fields, raw payloads and free-form detail values fail validation before insertion. Lookup returns null for an unknown UUID. The writer is internal to Nest; Gerencia reads events through the [audit history API](docs/audit-api-contract.md).

Set `TEST_MONGODB_URI` to a separate database whose name ends in `_test` and run `yarn test:mongo`. The suite writes synthetic events, closes and reopens the connection, exercises concurrent retries and conflicts, and removes its own test IDs. The history suite also checks its indexes. The test role needs read, insert, delete and index creation access.

## Local HTTP contract

`GET /api/health` accepts no query parameters. A live process responds with HTTP 200, `Cache-Control: no-store`, and `{"status":"ok"}`. This check covers the API process only.

For example, `GET /api/health?extra=1` returns HTTP 400 with the following JSON.

```json
{
  "code": "VALIDATION_FAILED",
  "details": [{ "field": "query", "code": "UNEXPECTED_PARAMETER" }]
}
```

The client can switch on the top-level `code`, then on each validation detail's `field` and `code`. Here `query` identifies the query string as a whole. Only validation failures include `details`. Other responses use a single code, for example `{"code":"NOT_FOUND"}`.

| HTTP | Code | Tested condition | Suggested Spanish UI copy |
| --- | --- | --- | --- |
| 400 | VALIDATION_FAILED | Unexpected query parameters on the health check | Quita los parámetros de la consulta y vuelve a intentar. |
| 400 | BAD_REQUEST | Malformed JSON | Revisa el formato de la solicitud y vuelve a enviarla. |
| 404 | NOT_FOUND | Unknown route | Revisa la dirección e inténtalo de nuevo. |
| 413 | PAYLOAD_TOO_LARGE | JSON body exceeds the parser limit | Reduce el tamaño de los datos y vuelve a enviarlos. |
| 415 | UNSUPPORTED_MEDIA_TYPE | Unsupported request encoding | Revisa el formato y la codificación antes de reenviar la solicitud. |
| 500 | INTERNAL_ERROR | Unexpected server exception | No pudimos completar la solicitud. Inténtalo más tarde. |

Clients should allow for additional codes and use a Spanish fallback when a code is unknown. The API omits exception messages, stack traces, submitted values and request URLs from these errors.

## Manual backups

A complete manual copy has three parts from the same maintenance window: PostgreSQL, the MongoDB audit database and the private files under the R2 `b5/` prefix. [MVP-V4 manual backups](docs/manual-backups.md) describes how to copy both databases with Docker into a new private folder per copy, check them and record them. The [private files backup](docs/files-backup-v4.md) copies the R2 objects with their own PostgreSQL dump while the backend is stopped. Copies and connection files never go into the repository. These procedures are an interim manual alternative to HU-42, without automatic scheduling, alerts or a full restore test.
