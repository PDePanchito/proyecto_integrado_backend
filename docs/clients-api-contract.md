# Clients HTTP API (MVP-B4, milestone 2)

All routes use the existing `__Host-omega_session` cookie and return `Cache-Control: no-store`.
Sessions must remain active in PostgreSQL. These requests never advance session activity.
Mutation transactions revalidate the account and session after acquiring business locks.

| Route | Roles | Success |
| --- | --- | --- |
| `GET /api/clients?limit=20&offset=0` | finance, management | 200 `{items,total,limit,offset}` |
| `GET /api/clients/:id` | finance, management | 200 Client |
| `POST /api/clients` | finance | 201 Client, `Location: /api/clients/:id` |
| `PATCH /api/clients/:id` | finance; management contact only | 200 Client |
| `DELETE /api/clients/:id` | finance | 204, empty body |

All other roles receive 403 on every route. Management can read the whole resource, including
payment terms. Any PATCH key other than `contact` and `version` gives management 403 before
field validation, even when the value is unchanged.

POST, PATCH and DELETE require the exact configured `FRONTEND_ORIGIN` in `Origin`,
`X-Omega-Request: 1`, and `Content-Type: application/json`. Queries are accepted only on the list
route; read routes accept no body. The JSON parser limit is 100 KiB.

List defaults are `limit=20`, `offset=0`. Limits range from 1 to 100; offsets range from 0 to
2147483647. Query values must be single strings of decimal digits.
Repeated, nested and unknown parameters fail validation. Items and total use one database
snapshot, exclude deleted clients, and order by `legal_name ASC, id ASC`. An offset past the end
returns an empty array and the full total. IDs are positive decimal PostgreSQL integers without
leading zeros; malformed, missing and deleted IDs return 404 after authorization.

Create input:

```json
{
  "rut": "77.777.777-7",
  "legalName": "Agrícola Los Aromos Demo SpA",
  "businessLine": "Agroindustria (ficticio)",
  "address": {"line": "Camino Demo 123", "commune": "Chillán", "region": "Ñuble"},
  "contact": {"name": "Contacto Demo", "email": "contacto@aromos.example", "phone": "+56 9 0000 0001"},
  "representative": null,
  "paymentTerms": "30 días"
}
```

Client responses contain these fields plus integer `id`, `partyId`, `version` and UTC ISO
`createdAt`/`updatedAt`. Nullable fields always appear: `address.postalCode`, `contact.email`,
`contact.phone`, `representative`, `paymentTerms`, and `representative.rut` when a representative
exists. Responses omit `deletedAt` and `rutKey`. RUTs are canonical (`77777777-7`); phones use E.164
(`+56900000001`). Representative objects require `name`.

Inputs reject unknown keys at every level, wrong types, control characters, blank strings and
overlong values. Text is trimmed. Maximum lengths are 200 for legal name/business line, 250 for
address line, 100 for commune/region, 20 for postal code, 150 for contact/representative names,
254 for email, and 500 for payment terms. RUT input is at most 32 characters, removes dots and
spaces, uppercases K, requires the hyphen and no leading zeros, and validates modulo 11.
Representative RUT follows the same rules. Phones remove spaces and must match
`^\+[1-9][0-9]{7,14}$`. Contact requires a name and at least one non-null email or phone.
Optional fields can be omitted or null; clearing uses null.

POST reuses a party with the same `rut_key` without changing its stored identity or timestamps.
The submitted identity fields remain required and validated; the response returns the stored
identity. An active or deleted ficha for that party is a duplicate. Concurrent same-RUT creates
produce one ficha; the loser receives the duplicate validation error.

PATCH requires a positive integer `version` (maximum 2147483647) and at least one mutable key.
Address and contact merge by leaf; representative replaces the entire object or accepts null.
The resulting contact must retain an email or phone. An effective edit increments the client
version once, including identity-only changes, and retains both IDs. A normalized no-op retains
version and timestamps. Changing a RUT never merges or reassigns parties.

DELETE accepts only `{"version":1}`. A stale version conflicts before relation checks. Incoming
FKs discovered from the PostgreSQL catalog block deletion regardless of delete action, including
composite references. Successful deletion increments version and sets matching `deleted_at` and
`updated_at` timestamps; both party and ficha remain stored. Repeated deletion returns 404.
Future D3 reference mutations must call exported `requireActiveClient(manager, clientId)` within
their transaction and hold its client lock through commit.

Errors omit `message` and internal diagnostics. Auth routes retain their existing envelopes.

| HTTP | Code |
| --- | --- |
| 400 | `VALIDATION_FAILED`, `BAD_REQUEST` |
| 401 | `SESSION_REQUIRED` |
| 403 | `FORBIDDEN`, `REQUEST_ORIGIN_REJECTED` |
| 404 | `NOT_FOUND` |
| 409 | `VERSION_CONFLICT`, `CLIENT_IN_USE` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 415 | `UNSUPPORTED_MEDIA_TYPE` |
| 500 | `INTERNAL_ERROR` |

Validation errors add `details`, for example
`{"code":"VALIDATION_FAILED","details":[{"field":"rut","code":"DUPLICATE"}]}`.
Detail codes are `REQUIRED`, `INVALID_TYPE`, `UNEXPECTED_PARAMETER`, `INVALID_FORMAT`,
`OUT_OF_RANGE`, and `DUPLICATE`. Only the known party-RUT/client-party unique constraints map to
duplicate validation errors. Other database errors remain internal errors.

`test/postgres/clients-http.test.mjs` exercises this contract on a disposable local PostgreSQL
database through real HTTP. Client audit events and outbox delivery belong to milestone 3.
`ClientsService.insertMilestone3OutboxRows` is the single seam for transactional insertion;
milestone 2 performs no client audit/outbox writes.
