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

`GET /api/suppliers?limit=1&offset=0` returns
`{"items":[Supplier without bankAccount],"total":1,"limit":1,"offset":0}`-style envelopes with the
same rules as clients: `limit` 1–100 (default 20), `offset` 0–2147483647 (default 0), a fixed order
`legal_name ASC, id ASC`, and count and items from one snapshot. Optional `q` (trimmed, nonblank,
at most 100 characters) is a case-insensitive literal substring of `legalName`, `rut` or
`supplierCode`. Optional `isActive` is exactly `true` or `false`; without it the list includes
active and inactive suppliers. D9 can use `?isActive=true&q=...` for its supplier selector.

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
from the other ficha. A RUT owned by another party gives `rut` / `DUPLICATE`.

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
| `q` | Like clients; also matches `supplierCode`. |
| `isActive` (query) | Exactly `true` or `false`. |
| `version` | Required for PATCH; positive JSON integer, maximum 2147483647. |

## Bank data storage

The model calls the column `numero_cuenta_cifrado`, and the security standard requires sensitive data
to be encrypted before it reaches the database. The account number is stored only as AES-256-GCM
ciphertext (`v1:` prefix, random 96-bit IV, 128-bit tag), bound to the supplier's party ID as
associated data so a value copied to another row does not decrypt. Bank name and account type are
stored in plain text. The key is `SUPPLIER_BANK_DATA_KEY`: 32 random bytes as 43-character unpadded
base64url, shared by all API instances, kept in backend secrets like `SESSION_SIGNING_KEY`.

Without a valid key, suppliers without bank data still work; creating or editing an account, or a
finance detail or edit of a supplier that has one, returns 500 `INTERNAL_ERROR` and saves nothing.
Management and warehouse reads and management contact edits never use the key. Rotating
the key requires re-encrypting existing rows; the `v1:` prefix leaves room for that, but rotation is
outside the MVP. Bank values never appear in logs, errors or audit events.

## Failures and Spanish UI behavior

Error bodies, status codes and detail codes are the same as for clients. Supplier-specific copy:

| HTTP and code | Suggested Spanish UI response |
| --- | --- |
| 404 `NOT_FOUND` | “El proveedor no está disponible. Vuelve a la lista y selecciona otro registro.” |
| 409 `VERSION_CONFLICT` | “Este proveedor cambió mientras lo editabas. Actualiza los datos y revisa los cambios antes de guardar.” |
| `rut` / `DUPLICATE` | “Este RUT ya está registrado como proveedor. Revisa el proveedor existente.” |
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
rules. Like D3, it refuses to run if `public.suppliers` already has rows, because it cannot invent
contacts or payment days; production has no supplier API yet, so the table is expected to be empty.
Existing D4 test fixtures are updated to create complete suppliers.

## Points to confirm with Francisco

1. Fields: `paymentDays` required, `paymentTerms` optional, one optional bank account per supplier
   with bank, type and number. The model also has account holder, payment email and several
   accounts per supplier; they are left out of the MVP.
2. `supplierCode` is entered by finance (PRV-01) and cannot be changed later.
3. Permission matrix above, especially warehouse read access and bank data only for finance.
4. Deactivation instead of deletion.
5. Encryption with `SUPPLIER_BANK_DATA_KEY`, which must be added to the Render secrets before deploy.
