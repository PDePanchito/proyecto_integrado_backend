# Suppliers API contract (MVP-D1)

Proposal for review by Francisco, dated 6 Dec 2026. It covers the backend for
[frontend #18](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/18) (D1) and is
the supplier reference for D9 purchase orders and D11 payables. It extends the
[clients API contract](clients-api-contract.md) (B4) and keeps its transport, session, validation
and error conventions; this document lists only what is specific to suppliers. Examples use the V1
dataset (PRV-01 / TER-03 and PRV-03 / TER-05). IDs and timestamps are illustrative.

Fields, the permission matrix and bank-data handling are proposals until Francisco approves them.
The points to confirm are listed at the end.

## Transport and session

Identical to clients: same-origin `/api` proxy, the `__Host-omega_session` cookie, the
`Origin` / `X-Omega-Request: 1` / `Content-Type: application/json` headers on POST and PATCH,
the 100 KiB JSON limit, `Cache-Control: no-store` on every response (including failures), session
revalidation on every request and inside each mutation transaction after business locks.
Only the list accepts query parameters; GET requests have no body.

## Endpoints and permissions

| Request | Input | Success |
| --- | --- | --- |
| `GET /api/suppliers` | Optional `q`, `isActive`, `limit`, `offset`; no body | 200 list envelope |
| `GET /api/suppliers/:id` | No query or body | 200 Supplier |
| `POST /api/suppliers` | CreateSupplier JSON | 201 Supplier; `Location: /api/suppliers/:id` |
| `PATCH /api/suppliers/:id` | `version` and at least one mutable key | 200 Supplier |

There is no DELETE. Suppliers are referenced by inventory purchases and, later, purchase orders
and payables, so they are deactivated with `isActive:false` instead of being removed. Path IDs follow
the clients rules: positive decimal PostgreSQL integers without leading zeros; anything else is 404
after authorization.

| Role | List and detail | `bankAccount` in detail | Create | Edit contact | Edit other fields |
| --- | --- | --- | --- | --- | --- |
| `finance` | Yes | Yes | Yes | Yes | Yes |
| `management` | Yes | No (key omitted) | 403 | Yes | 403 |
| `warehouse` | Yes | No (key omitted) | 403 | 403 | 403 |
| `supervisor` | 403 | 403 | 403 | 403 | 403 |
| `technician` | 403 | 403 | 403 | 403 | 403 |
| `reader` | 403 | 403 | 403 | 403 | 403 |

Warehouse can read the ficha because it receives purchases (D4) and may need the supplier contact.
Management PATCH may contain only `version` and `contact`; any other key gives 403 before field
validation, as for clients. Bank data is removed by the API serializer, not hidden by the screen:
for roles other than `finance` the `bankAccount` key does not exist in the response. Lists never
include bank data for any role.

## Create, detail and list JSON

`POST /api/suppliers` request (PRV-01):

```json
{
  "supplierCode": "PRV-01",
  "rut": "66.666.666-6",
  "legalName": "Refrigeración Sur Demo SpA",
  "businessLine": "Venta de insumos de frío (ficticio)",
  "contact": {
    "name": "Contacto Compras Demo",
    "email": "compras@refrigeracion-sur.example",
    "phone": "+56 9 0000 0001"
  },
  "paymentDays": 30,
  "paymentTerms": null,
  "bankAccount": {
    "bank": "Banco Demo",
    "accountType": "corriente",
    "accountNumber": "DEMO-0000-0001"
  }
}
```

201 response for `finance`, with `Location: /api/suppliers/21`. `GET /api/suppliers/21` returns the
same Supplier:

```json
{
  "id": 21,
  "partyId": 17,
  "supplierCode": "PRV-01",
  "rut": "66666666-6",
  "legalName": "Refrigeración Sur Demo SpA",
  "businessLine": "Venta de insumos de frío (ficticio)",
  "contact": {
    "name": "Contacto Compras Demo",
    "email": "compras@refrigeracion-sur.example",
    "phone": "+56900000001"
  },
  "paymentDays": 30,
  "paymentTerms": null,
  "bankAccount": {
    "bank": "Banco Demo",
    "accountType": "corriente",
    "accountNumber": "DEMO-0000-0001"
  },
  "isActive": true,
  "version": 1,
  "createdAt": "2026-12-06T12:00:00.000Z",
  "updatedAt": "2026-12-06T12:00:00.000Z"
}
```

`management` and `warehouse` receive the same object without the `bankAccount` key. For `finance`,
`bankAccount` is always present and is null when the supplier has no account. `contact.email`,
`contact.phone` and `paymentTerms` are always present and may be null.

POST inserts or reuses the party with the normalized RUT, then adds the supplier ficha, exactly like
client creation: an existing party keeps its ID, identity and timestamps, and the submitted
`legalName` / `businessLine` are validated but the stored values are returned. V1 TER-05
(`99.999.999-9`) therefore gets one party linked to client CLI-03 and supplier PRV-03 (CP-17).
A party that already has a supplier gives `rut` / `DUPLICATE`; a code already in use gives
`supplierCode` / `DUPLICATE`. When both happen, both details are returned. Concurrent creates with
the same RUT produce one party, one supplier and one create event. New suppliers are active.

`POST /api/suppliers` has no `Idempotency-Key` and no replay. Resending a confirmed create repeats
validation and returns 400 `VALIDATION_FAILED` with `rut` / `DUPLICATE` (and `supplierCode` /
`DUPLICATE` when the code also repeats), not the original 201. Uniqueness prevents duplicate rows but
is not idempotent replay, so after an uncertain response look the supplier up by `rut` or
`supplierCode` before retrying.

`GET /api/suppliers?limit=1&offset=0` returns
`{"items":[Supplier without bankAccount],"total":1,"limit":1,"offset":0}`-style envelopes with the
same rules as clients: `limit` 1–100 (default 20), `offset` 0–2147483647 (default 0), a fixed order
`legal_name ASC, id ASC`, and count and items from one snapshot. Optional `q` (trimmed, nonblank,
at most 100 characters) is a case-insensitive literal substring of `legalName`, `rut` or
`supplierCode`; escape SQL wildcards so `%` and `_` stay literal. For the `rut` match only, a
complete dotted RUT matching `/^\d{1,2}\.\d{3}\.\d{3}-[\dkK]$/` has its dots removed and `k`
uppercased, so `66.666.666-6` also finds `66666666-6`; `legalName` and `supplierCode` keep the
original trimmed `q`, and anything that is not a complete dotted RUT is left unchanged. Optional
`isActive` is exactly `true` or `false`; without it the list includes active and inactive
suppliers. D9 can use `?isActive=true&q=...` for its supplier selector.

## PATCH, versions and deactivation

Finance may PATCH any CreateSupplier field except `supplierCode`, plus `isActive`; management may
PATCH `contact` only. Both send the last received `version`; a stale version gives 409
`VERSION_CONFLICT`, including on a no-op. Omitted fields stay unchanged, `contact` merges by leaf,
explicit null clears nullable leaves, and the merged contact must keep an email or phone.
`bankAccount` replaces the whole object (all three keys required) or accepts null to remove it.

Every effective PATCH increments `version` once and updates `updatedAt`. Normalized no-ops return
the unchanged Supplier without an audit event. A body with only `version` is invalid.
`supplierCode`, `id`, `partyId` and `createdAt` are never writable; sending `supplierCode` in PATCH
fails validation as an unexpected key.

Deactivate PRV-01 with `PATCH /api/suppliers/21` and `{"version":1,"isActive":false}`; reactivate
with `isActive:true`. An inactive supplier remains in lists, details and inventory lookups for
history, and inventory already rejects new purchase entries for it (`OUT_OF_RANGE`).

Identity edits (`rut`, `legalName`, `businessLine`) change the shared party. The transaction locks the
party first, then the supplier, and advances the version and `updatedAt` of the linked active client
ficha (TER-05). Client identity edits do the same for the linked supplier. A stale client or
supplier form therefore receives `VERSION_CONFLICT` instead of overwriting an identity change made
from the other ficha. A RUT owned by another party gives `rut` / `DUPLICATE`; on a PATCH that changes
the RUT the colliding party may hold only a client ficha (parties are shared, CP-17), so the
collision does not prove that a supplier already uses that RUT. The detail code is unchanged and the
edit copy stays neutral.

## Validation

All objects reject unknown keys. Text is trimmed; populated values cannot be blank or contain
control characters. Required create fields: `supplierCode`, `rut`, `legalName`, `businessLine`,
`contact.name`, one contact method and `paymentDays`.

| Field | Rules |
| --- | --- |
| `supplierCode` | Create only. Trimmed and uppercased, then `^[A-Z0-9][A-Z0-9_-]{0,39}$` (the existing D4 column rule). Unique. |
| `rut`, `legalName`, `businessLine` | Same as clients. |
| `contact.name`, `contact.email`, `contact.phone` | Same as clients (name up to 150, email up to 254, international phone). |
| `paymentDays` | Integer 0–365. Days of credit from the invoice date; 0 means cash. D11 can use it for due dates. |
| `paymentTerms` | Nullable descriptive text, maximum 500. |
| `bankAccount.bank` | Text, maximum 100. |
| `bankAccount.accountType` | `corriente`, `vista` or `ahorro`. |
| `bankAccount.accountNumber` | Spaces removed and uppercased, then `^[0-9A-Z][0-9A-Z-]{3,29}$` (4–30 characters). |
| `isActive` | PATCH only, JSON boolean. |
| `q` | Like clients (the complete dotted-RUT normalization applies to the `rut` match); also matches `supplierCode`, which keeps the original `q`. |
| `isActive` (query) | Exactly `true` or `false`. |
| `version` | Required for PATCH; positive JSON integer, maximum 2147483647. |

Structural validation runs before any uniqueness check: the API reports every independently
detectable field error together in `details`, and a create or PATCH whose structure is invalid never
reaches the `rut` or `supplierCode` duplicate lookup. As in clients, a malformed JSON body is
rejected by the transport as 400 `BAD_REQUEST` and a wrong content type as 415
`UNSUPPORTED_MEDIA_TYPE`, both before validation, so neither returns `VALIDATION_FAILED` details.

## Bank data storage

The model calls the column `numero_cuenta_cifrado`, and the security standard requires sensitive data
to be encrypted before it reaches the database. The account number is stored only as AES-256-GCM
ciphertext: the persisted string is `v1:` followed by the base64url of the IV, the 128-bit tag and
the ciphertext concatenated in that order. Each save uses a fresh random 96-bit IV, and the UTF-8
string `omega:supplier-bank-account:<partyId>` is the additional authenticated data, so a ciphertext
copied to another supplier's row fails to decrypt. `v1:` is a storage-format version, not a key
identifier. Bank name and account type are stored in plain text. The key is `SUPPLIER_BANK_DATA_KEY`:
32 random bytes as 43-character unpadded base64url, shared by all API instances and held in backend
secrets. It is a separate secret from `SESSION_SIGNING_KEY`; changing it without re-encrypting the
stored rows makes every saved number unreadable, and restoring a backup needs the key that wrote it.

Without a valid key, suppliers without bank data still work; creating or editing an account, or a
finance detail or edit of a supplier that has one, returns 500 `INTERNAL_ERROR` and saves nothing. A
missing, malformed or wrong key, a corrupt ciphertext and any GCM authentication failure all fail the
same closed way, and a decrypt failure is never masked as `bankAccount: null`. Finance receives the
full number, including in create and PATCH responses; management and warehouse never receive the
number or the key, and their reads and management contact edits never touch it. Rotating the key
requires re-encrypting existing rows; the `v1:` prefix leaves room for that, but automated rotation is
outside the MVP. Bank values never appear in logs, errors or audit events.

## Failures and Spanish UI behavior

Error bodies, status codes and detail codes are the same as for clients. Supplier-specific copy:

| HTTP and code | Suggested Spanish UI response |
| --- | --- |
| 404 `NOT_FOUND` | “El proveedor no está disponible. Vuelve a la lista y selecciona otro registro.” |
| 409 `VERSION_CONFLICT` | “Este proveedor cambió mientras lo editabas. Actualiza los datos y revisa los cambios antes de guardar.” |
| `rut` / `DUPLICATE` on create | “Este RUT ya está registrado como proveedor. Revisa el proveedor existente.” |
| `rut` / `DUPLICATE` on PATCH | “Este RUT pertenece a otro registro. Revisa el RUT antes de guardar.” |
| `supplierCode` / `DUPLICATE` | “Este código ya está asignado a otro proveedor.” |
| `supplierCode` / `INVALID_FORMAT` | “Usa letras, números, guion o guion bajo, sin espacios (por ejemplo PRV-01).” |
| `paymentDays` / `OUT_OF_RANGE` | “Ingresa un número entero de días entre 0 y 365.” |
| `bankAccount.accountNumber` / `INVALID_FORMAT` | “Ingresa el número de cuenta con números, letras o guiones (4 a 30 caracteres).” |

Detail paths include `supplierCode`, `paymentDays`, `bankAccount.bank`, `bankAccount.accountType`,
`bankAccount.accountNumber`, `query.isActive` and the client paths for shared fields.

## Audit events

Each effective mutation inserts one validated event into `public.audit_outbox` in the same
transaction, with the same delivery rules as clients. All supplier events have a user actor,
`module:"suppliers"`, `entity:"supplier"`, the supplier ID as `recordId` and `outcome:"success"`.

| Action | Exact details |
| --- | --- |
| `supplier.create` | `partyId`, `version` |
| `supplier.update` | `partyId`, `versionBefore`, `versionAfter`, `changes`, `bankAccountChanged` |
| `supplier.contact.update` | `partyId`, `versionBefore`, `versionAfter`, contact-only `changes` |

The diff allowlist is `rut`, `legalName`, `businessLine`, `contact.name`, `contact.email`,
`contact.phone`, `paymentDays` (integer values), `paymentTerms` and `isActive` (boolean values).
Bank fields never enter `changes`: a change to the account only sets `bankAccountChanged:true`,
so the audit history shows that the account changed without exposing it. An update may have empty
`changes` only when `bankAccountChanged` is true. The linked client's version bump after a supplier
identity edit is recorded by the supplier event; it does not emit a client event.

The D15 audit history (backend #28, still in review) lists events by module and action. Whichever
of #28 and this change merges second adds the `suppliers` module and these three actions to it.

## Migration

The migration adds the ficha columns to `public.suppliers` with database checks matching these
rules. It takes an `ACCESS EXCLUSIVE` lock and aborts if `public.suppliers` already holds any row,
because it cannot invent contacts or payment days for existing records. That table is not new to D1:
the D4 inventory migrations create it and reference it (inventory rows carry a foreign key to
`public.suppliers`), so the absence of a supplier HTTP API does not prove it is empty. Before
deploying, run `SELECT count(*) FROM public.suppliers` on production; if it returns more than zero,
stop and agree on a data migration that fills the new columns while preserving the existing IDs and
references, rather than letting this migration fail. The guard rejects the migration only; it does not
restrict the HTTP creates that run afterward. Existing D4 test fixtures are updated to create complete
suppliers.

## Points to confirm with Francisco

1. Fields: `paymentDays` required, `paymentTerms` optional, one optional bank account per supplier
   with bank, type and number. The model also has account holder, payment email and several
   accounts per supplier; they are left out of the MVP.
2. `supplierCode` is entered by finance (PRV-01) and cannot be changed later.
3. Permission matrix above, especially warehouse read access and bank data only for finance.
4. Deactivation instead of deletion.
5. Encryption with `SUPPLIER_BANK_DATA_KEY`, which must be added to the Render secrets before deploy.
