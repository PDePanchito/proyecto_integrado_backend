# Supplier payables (MVP-D11)

Integration contract for [frontend #26](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/26).
Check the deployed revision before connecting the forms.
## Access and document identity

Only `finance` reads and writes these routes, including history. Use the [session contract](login-session-contract.md),
same-origin cookie, `Cache-Control: no-store`, configured Origin and `X-Omega-Request: 1` on JSON
POSTs. Validate session and role before document lookup. Return 401 `SESSION_REQUIRED` or
403 `FORBIDDEN` as applicable. Gerencia's separate D12 access grants no document access.

Finance supplies an active D1 supplier and an invoice number verified against a persisted D4
`ingreso_compra` for that supplier. At least one matching receipt must be unreversed when the
payable is created. Match the invoice by its trimmed, case-normalized number and keep the trimmed
display number. The invoice is unique per supplier. Several eligible receipts for the same invoice
represent one obligation. Finance supplies the amount and due date. Purchase order references
alone cannot create a payable.

Trim invoice numbers and payment references to nonblank text of at most 200 characters.
A transfer reference may occur on several documents. Use the idempotency header for retries.

## Operations

| Route under `/api` | Success |
| --- | --- |
| `POST /payables` | 201 with the document below, initially paid amount zero and balance equal to amount |
| `GET /payables?status=overdue&limit=20&offset=0` | 200 with a document page, ordered by `dueOn` then `id` ascending |
| `GET /payables/41` | 200 with the current document |
| `POST /payables/41/payments` | 201 with the payment receipt below |
| `GET /payables/41/payments?limit=20&offset=0` | 200 with a page of payment objects, ordered by `paidOn` then `id` descending |

Both pages use `{items,total,limit,offset}`, including when empty. Default limit 20 (1–100),
offset 0 (0–2147483647). Omit status for all documents. Otherwise use exactly `pending`,
`overdue` or `paid`. Compute status and apply its filter before pagination. Read one consistent
snapshot per request. Load supplier names and payment counts in bulk, then fetch history
only for an opened document. A missing history page does not imply zero payments.

Example document submission with fictional IDs:

```json
{"supplierId":12,"documentNumber":"FAC-DEMO-2001","amount":"80000.00","dueOn":"2026-12-20"}
```

Example payment submission to document 41 using a **different** key from document creation:

```json
{"paidOn":"2026-12-12","amount":"20000.00","reference":"TR-4012"}
```

Payment receipt:

```json
{
  "payment": {
    "id":73,"documentId":41,"paidOn":"2026-12-12","amount":"20000.00","reference":"TR-4012",
    "registeredAt":"2026-12-12T16:00:00.000Z",
    "registeredBy":{"id":8,"username":"finance.demo","displayName":"Finanzas Demo"}
  },
  "balance":"60000.00"
}
```

Document on December 12 in Santiago after that payment:

```json
{
  "id":41,"documentNumber":"FAC-DEMO-2001","supplierId":12,"supplierName":"Proveedor de ejemplo",
  "currency":"CLP","amount":"80000.00",
  "paidAmount":"20000.00","balance":"60000.00","paymentCount":1,
  "dueOn":"2026-12-20","status":"pending"
}
```

Path IDs are positive PostgreSQL integers.
Use JSON integers for submitted IDs. The UI converts its selected string IDs at the API boundary.
Map `PaymentSubmission.documentId` to the path, `date` to `paidOn`, and `idempotencyKey` to
the header. For display map `registeredBy.displayName` to `recordedBy` and `dueOn` to `dueDate`.
Keep the canonical balance for PaymentEntry separately from the localized display value.
Pass through calendar dates as YYYY-MM-DD without time-zone conversion.

## Writes, reads and retries

- Require a UUID `Idempotency-Key` on each POST, including document creation. Normalize amounts
  and trim text before hashing the request. Bind a receipt to actor and key across both operations.
  Store operation, target, hash and successful response atomically with the mutation and audit outbox.
  Reauthorize before replay. The same submission returns its original 201 even if later payments
  changed the balance. A conflicting use returns 409 `IDEMPOTENCY_KEY_REUSED`. Failures consume no key.
- When creating a payable, lock the supplier before checking active status and matching D4
  receipts. D4 purchases and purchase reversals use the same supplier lock. The database enforces
  one payable per supplier and normalized invoice number. A later inventory reversal does not
  alter a registered payable or its payment history.
- For payments serialize actor/key, then lock the document and sum committed payments in the
  transaction. Check the remaining balance before appending. Two different keys for 50,000 against
  60,000 leave 10,000 and one rejected request. The server sets actor and timestamp. Audit only
  safe identifiers. D15 records `payable.create` with `supplierId` and `payable.payment` with
  `supplierId` and `paymentId` in the `payables` module.
- Accept positive CLP decimal strings with at most 16 integer and two fractional digits. Reject
  JSON numbers, signs, exponents, zero and extra precision. Use exact numeric arithmetic and return
  two decimals. Balance equals document amount minus committed payments. Zero balance means paid.
  Otherwise a due date before today's calendar date in America/Santiago means overdue. Today and
  future dates are pending. Use one business date throughout a request.
- If the response is lost, lock the form and retry the original request with the same key.
  Verify the receipt against the original submission. Refresh the document and payment history
  after confirmation. If the key was lost, reconcile from history before any further submission.

| Failure | Response and handling |
| --- | --- |
| Invalid path ID, missing payable or supplier, or no eligible D4 invoice for the supplier | 404 `NOT_FOUND`. Reload the selection. |
| Invalid amount, date, input field, filter or key | 400 `VALIDATION_FAILED` with [D3 field errors](jobs-assignments-agenda-api-contract.md). Reject unknown fields, including supplied totals, balance or actor. |
| Duplicate invoice number for the supplier | 409 `DOCUMENT_NUMBER_DUPLICATE`. Inspect the existing document. |
| Inactive supplier | 409 `SUPPLIER_INACTIVE`. Refresh the choices. |
| Payment exceeds the locked balance | 409 `PAYMENT_EXCEEDS_BALANCE`. Refresh the document. An exact payoff is valid. |

## Verification

Use [V1 CP-54 through CP-56](mvp-v1-test-data-and-cases.md) and the [shared concurrency cases](collections-and-payables-api-proposal.md).
Register CXP-01 from M03 for 80,000 and append a payment of 20,000. Replay the payment
and attempt zero, negative and excess payments. The balance stays at 60,000 with one payment.
Verify M01 and M02 can produce only one CXP-02 payable. A different eligible invoice for the same
supplier can be registered independently. A wrong supplier, unknown invoice or invoice with only
reversed receipts returns 404. Verify access on all five operations, the due-today status and a
full payoff.
