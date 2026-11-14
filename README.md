# Omega FYAG backend

A modular NestJS application for Omega. This first slice of [MVP-B1](https://github.com/PDePanchito/ev3_frontend/issues/1) provides process liveness and the HTTP error format. Database connections, migrations, audit persistence and business endpoints are pending.

## Run locally

Use the Node.js LTS release pinned in `.nvmrc` and Yarn Classic 1.22.22. From the backend repository, run `nvm install` and `nvm use` to select that runtime. If Yarn is missing for this Node installation, run `npm install --global yarn@1.22.22` once.

```sh
yarn install --frozen-lockfile
cp .env.example .env
yarn build
yarn start
```

The server reads `PORT` from the environment or the local `.env` file and defaults to 3000. In another terminal, run `curl -i http://localhost:3000/api/health`. Run `yarn test` to compile in strict mode and exercise the API over loopback HTTP.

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

Choose the PostgreSQL migration tool and agree on the first entity from the delivered model. Verify a migration and a read/write round trip on Neon. Implement the reusable Atlas audit writer with an allowlist for event details and verify event retrieval using fictitious data. Add the corresponding environment configuration, operation-specific validation and setup instructions with those slices.
