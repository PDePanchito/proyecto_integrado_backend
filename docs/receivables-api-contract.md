# Customer receivables (MVP-D10)

Integration contract for [frontend #25](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/25).
Check the deployed revision before connecting the forms.
The [shared proposal](collections-and-payables-api-proposal.md) tracks D11, evidence attachments,
payment reversals and any future link to a quote. Those operations are outside this contract.

## Access and document identity

Only `finance` reads and writes these routes, including history. Use the [session contract](login-session-contract.md),
same-origin cookie, `Cache-Control: no-store`, configured Origin and `X-Omega-Request: 1` on JSON
POSTs. Validate session and role before document lookup. Return 401 `SESSION_REQUIRED` or
403 `FORBIDDEN` as applicable. Gerencia's separate D12 access grants no document access.

Finance selects an active client and may select one of its jobs via [D3](jobs-assignments-agenda-api-contract.md)
using `GET /api/jobs?clientId=12`. Omit `jobId` for client-only documents. An open or finalized job
is valid. Existing V1 examples include a finalized job and a document without a job. No budget ID
or automatic invoice creation is required in this cut. The server checks the relationship on write.
The document number is unique per client after trimming and case normalization. Keep the trimmed
display number. Trim numbers and payment references to nonblank text of at most 200 characters.
A transfer reference may occur on several documents. It is not the retry key.

## Operations

| Route under `/api` | Success |
| --- | --- |
| `POST /receivables` | 201 with the document below, initially paid amount zero and balance equal to amount |
| `GET /receivables?status=overdue&limit=20&offset=0` | 200 with a document page, ordered by `dueOn` then `id` ascending |
| `GET /receivables/41` | 200 with the current document |
| `POST /receivables/41/payments` | 201 with the payment receipt below |
| `GET /receivables/41/payments?limit=20&offset=0` | 200 with a page of payment objects, ordered by `paidOn` then `id` descending |

Both pages use `{items,total,limit,offset}`, including when empty. Default limit 20 (1–100),
offset 0 (0–2147483647). Omit status for all documents. Otherwise use exactly `pending`,
`overdue` or `paid`. Compute status and apply its filter before pagination. Read one consistent
snapshot per request. Load client and job labels and payment counts in bulk, then fetch history
only for an opened document. A missing history page does not imply zero payments.

Example document submission with fictional IDs:

```json
{"clientId":12,"jobId":31,"documentNumber":"FV-1041","amount":"100000.00","dueOn":"2026-12-05"}
```

Example payment submission to document 41 using a **different** key from document creation:

```json
{"paidOn":"2026-12-04","amount":"30000.00","reference":"TR-4012"}
```

Payment receipt:

```json
{
  "payment": {
    "id":73,"documentId":41,"paidOn":"2026-12-04","amount":"30000.00","reference":"TR-4012",
    "registeredAt":"2026-12-04T16:00:00.000Z",
    "registeredBy":{"id":8,"username":"finance.demo","displayName":"Finanzas Demo"}
  },
  "balance":"70000.00"
}
```

Document on December 12 in Santiago after that payment:

```json
{
  "id":41,"documentNumber":"FV-1041","clientId":12,"clientName":"Cliente de ejemplo",
  "jobId":31,"jobName":"Obra de ejemplo","currency":"CLP","amount":"100000.00",
  "paidAmount":"30000.00","balance":"70000.00","paymentCount":1,
  "dueOn":"2026-12-05","status":"overdue"
}
```

When there is no job, both job fields are null. Path IDs are positive PostgreSQL integers.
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
- Lock the job before the active client when creating a linked document. Check the client match
  under that lock. D3 rejects later reassignment with `JOB_CLIENT_LOCKED`, even after settlement.
  Preserve the client reference for client-only documents as well.
- For payments serialize actor/key, then lock the document and sum committed payments in the
  transaction. Check the remaining balance before appending. Two different keys for 50,000 against
  70,000 leave 20,000 and one rejected request. The server sets actor and timestamp. Audit only
  safe identifiers and actions, excluding money and free text.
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
| Invalid or missing path ID or missing referenced record | 404 `NOT_FOUND`. Reload the selection. |
| Invalid amount, date, input field, filter or key | 400 `VALIDATION_FAILED` with [D3 field errors](jobs-assignments-agenda-api-contract.md). Reject unknown fields, including supplied totals, balance or actor. |
| Duplicate document number for the client | 409 `DOCUMENT_NUMBER_DUPLICATE`. Inspect the existing document. |
| Inactive client or mismatched job | 409 `CLIENT_INACTIVE` or `JOB_CLIENT_MISMATCH`. Refresh the choices. |
| Payment exceeds the locked balance | 409 `PAYMENT_EXCEEDS_BALANCE`. Refresh the document. An exact payoff is valid. |

## Verification and D12

Use [V1 CP-50 through CP-53](mvp-v1-test-data-and-cases.md) plus the [shared concurrency cases](collections-and-payables-api-proposal.md).
Verify the example above, replay the payment, then attempt zero, negative and excess payments.
The balance must remain 70,000 with one entry. Repeating the same document key must likewise keep
one document. Verify authorization on all five operations. Check a due-today balance and a full payoff.
Recheck after a reload with the API running. The in-memory component example resets on reload.

For [D12](job-costing-api-contract.md), only committed customer payments linked to the requested
job contribute to collections. Exclude open balances, client-only receipts and supplier payments.
Use the caller's EntityManager for the aggregate. Collections remain independent of estimated
margin and the historical closure snapshot.

For this demo, the proposed collections figure is the exact CLP amount received. D10 has no
tax breakdown. It neither adds VAT to a payment nor estimates its pre-tax value. The aggregate
allows 26 integer digits and two decimals. The per-payment limit remains 16 integer digits
and two decimals. This convention requires review before integration and does not establish
a commercial VAT policy.

The [integrated closure case](../test/postgres/sheet-costing-http.test.mjs) uses a linked
net quote of 75,600.03 and a document for 89,964.04. The first payment contributes 30,000.01.
After closure, the remaining 59,964.03 brings collections to 89,964.04. Replaying either
receipt must leave exactly two payments, the original quote, margin and closure unchanged.
