# Omega FYAG backend

A modular NestJS application for Omega. This implementation of [MVP-B1](https://github.com/PDePanchito/ev3_frontend/issues/1) includes process liveness, an HTTP error format and a PostgreSQL migration for warehouses.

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

Run `yarn lint` to check the backend source and tests with zero warnings. The `Backend PR checks` job installs dependencies from the frozen lockfile, lints, builds and runs the HTTP tests. It then applies the TypeORM migrations to a disposable PostgreSQL 18 database and runs the warehouse persistence test against that same database.

## PostgreSQL

Set `DATABASE_URL` in the environment or the local `.env` to a PostgreSQL connection string. For Neon, use the direct connection URL for the intended branch and database, including its TLS settings. The migration role needs permission to create tables in the public schema.

Run `yarn db:migrate` to compile the backend and apply pending TypeORM migrations. TypeORM records applied migrations in `public.migrations`. Register new migration classes in `src/database/data-source.ts`. Both schema synchronization and automatic migrations are disabled.

Run `yarn db:revert` to undo the latest migration on the selected database. Reverting the warehouse migration drops the table and its rows. Run `yarn db:migrate` to apply it again.

The first migration maps the inventory model's `Bodega` to `warehouses`, with a generated integer primary key and a required nonblank name. To reproduce the persistence check, create an empty test database, set `TEST_DATABASE_URL` to its connection string and run `yarn test:postgres`. The test uses the TypeORM warehouse repository to save a fictitious warehouse and read it back after reconnecting and rerunning migrations. It checks invalid names and removes the test row. The schema and migration history remain available for inspection.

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

## Remaining B1 work

Verify the migration and warehouse read/write round trip on the designated Neon development branch. Implement the reusable Atlas audit writer with an allowlist for event details and verify event retrieval using fictitious data. Add the corresponding environment configuration, operation-specific validation and setup instructions with those slices.
