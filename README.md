# Omega FYAG backend

A modular NestJS application for Omega. This implementation of [MVP-B1](https://github.com/PDePanchito/ev3_frontend/issues/1) includes process liveness, an HTTP error format a PostgreSQL migration for warehouses and a MongoDB audit writer.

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

Run `yarn lint` to check the backend source and tests with zero warnings. The `Backend PR checks` job installs dependencies from the frozen lockfile, lints, builds and runs the HTTP and audit validation tests. It then applies the TypeORM migrations to a disposable PostgreSQL 18 database and runs the warehouse persistence test against that same database. It runs the audit integration test against disposable MongoDB 8.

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

Run `yarn db:revert` to undo the latest migration on the selected database. Reverting the warehouse migration drops the table and its rows. Run `yarn db:migrate` to apply it again.

The first migration maps the inventory model's `Bodega` to `warehouses`, with a generated integer primary key and a required nonblank name. To reproduce the persistence check, create an empty test database, set `TEST_DATABASE_URL` to its connection string and run `yarn test:postgres`. The test uses the TypeORM warehouse repository to save a fictitious warehouse and read it back after reconnecting and rerunning migrations. It checks invalid names and removes the test row. The schema and migration history remain available for inspection.

### Account and session storage

The MVP-B3 migration adds `accounts` and `auth_sessions`. PostgreSQL generates a unique, trimmed, lowercase username key. The account stores an Argon2id hash, its assigned role, activation state, failed attempts and a temporary lock deadline. TypeORM omits the hash from default reads.

Each browser login can store its own UUID, account ID, role at login, start time, last explicit activity time and revocation time. The approved idle deadline is 30 minutes after the last activity, capped at 8 hours after login. The schema stores the two source timestamps. The session endpoints enforce both deadlines on the server.

Run `yarn test:postgres` against a dedicated database. The persistence suite creates temporary synthetic accounts covering all six roles and two technicians. It verifies username uniqueness, session history and independent revocation across reconnection, then removes its fixtures. Reverting this migration drops both authentication tables and their data.

### Login and session routes

Use the [approved session contract](docs/login-session-contract.md) for login, lookup, activity and logout. Set `DATABASE_URL` and run `yarn db:migrate`. Set `FRONTEND_ORIGIN` to the browser origin (including the development port), and store a 32-byte random base64url `SESSION_SIGNING_KEY` in backend secrets. Generate a key once with `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`. All instances use the same key. Rotating it requires users to sign in again.

Serve the UI and API through the same HTTPS origin. The proxy must preserve Origin, Cookie and Set-Cookie. Mutations require `X-Omega-Request: 1`. The API limits login to 30 attempts per source IP per minute, per process. Behind a proxy the observed IP is the peer address unless trusted proxy handling is configured for that deployment.

PostgreSQL records login outcomes, lock transitions and logout with a timestamp and optional internal account ID in `auth_events`. The lock event is written once in the transaction that starts the lock. MongoDB delivery, the Gerencia notification view and unattended expiry auditing are subsequent B3 work. Run `yarn test:postgres` on a disposable database to exercise the four routes with real Argon2id credentials and PostgreSQL sessions.

### Deactivate an account

`POST /api/auth/accounts/:id/deactivate` uses the session cookie, exact frontend Origin and `X-Omega-Request: 1`. Send a positive decimal PostgreSQL account ID and an empty body. The API checks the caller's role at login and the target's current role in the transaction that disables the account. An authorized request returns 204, including a retry on an already inactive target. The database revokes every session for that account and keeps its history.

| Caller | Own account | Other management | Other finance, warehouse, supervisor, technician or reader |
| --- | --- | --- | --- |
| Management | 204 if another active manager remains | 204 if another active manager remains | 204 |
| Finance | 404 | 404 | 204 |
| Warehouse, supervisor, technician, reader | 403 | 403 | 403 |

A management session attempting self-deactivation or deactivation of an active manager receives `409 LAST_ACTIVE_MANAGER` if there is no other active management account. The survivor check uses current account roles and activation state, including when the caller has changed roles since login. Concurrent deactivations lock the affected accounts and possible survivors before checking.

A missing or invalid session returns 401. Allowed operators receive the same 404 for a malformed, nonexistent or out-of-scope ID. A forbidden operation returns 403 regardless of the ID. PostgreSQL records the actor and outcome for authenticated denials and records the affected account once per successful transition in `account_deactivation_events`. Reverting this migration drops that event table and its history.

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

A user actor carries a positive integer `userId`. A successful creation requires a record ID and empty details. A failed attempt can use a null record ID and must give a reason of `validation_failed` or `permission_denied`. Extend the strict event schema when a new operation needs other fields. Unknown fields, raw payloads and free-form detail values fail validation before insertion. Lookup returns null for an unknown UUID. The service is internal to Nest.

Set `TEST_MONGODB_URI` to a separate database whose name ends in `_test` and run `yarn test:mongo`. The suite writes synthetic events, closes and reopens the connection, exercises concurrent retries and conflicts, and removes its own test IDs. The test role needs read, insert and delete access.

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
