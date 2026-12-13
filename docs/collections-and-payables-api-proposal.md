# Receivables (D10) and payables (D11) API proposal

**Status** · The [D10 integration contract](receivables-api-contract.md) specifies the customer
document, payment and history flow for review. The supplier workflow and backlog extensions below
remain proposals for Kesia Riquelme, Moisés Castillo and Francisco. Review the proposed rules and
endpoint shapes before implementation. D10 delivers the first document, payment, balance and history
flow. D11 reuses that flow with supplier-specific references. The examples use fictional MVP data.
[D10 issue](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/25) · [D11 issue](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/26)

## Backlog traceability

Frontend #25 covers customer documents, payment history, balances and pending or overdue status.
Frontend #26 reuses the payment, history and balance flow for supplier documents and adds supplier
reference validation. The earlier `Backlog_Proyecto_Omega_FYAG-4.xlsx`, sheet `Historias de usuario`,
records the following additional requirements. Confirm their scope and acceptance criteria before
including them in D10 or D11.

| Backlog source | Requirement to confirm |
| --- | --- |
| Row 23 · HU-22 · Administration and Finance · D10 | Highlight overdue customer invoices with days past due. Associate proof of payment with the payment. Correct errors through a traceable reversal that preserves the original payment. |
| Row 24 · HU-23 · Finance · D11 | List the month's outstanding supplier payments in due-date order with the supplier and amount. Record manual payments with supporting evidence and use the same traceable reversal pattern. Keep the workflow manual and outside bank integration. |

The V1 fixture labels CP-50–53 as HU-23. This proposal keeps those case IDs and uses the backlog
and issue mapping above for HU-22 receivables and HU-23 payables.

## Shared rules

- Proposed direct access is `finance` for list, detail, history, document registration and payment
  registration. Other authenticated roles receive `403 FORBIDDEN` before document lookup. Missing,
  invalid, expired or revoked sessions receive `401 SESSION_REQUIRED`. Apply these checks on the
  server, including for direct API calls. Confirm separately whether Gerencia needs read-only
  document access. Gerencia retains its existing D12 costing access.
- Use the existing session cookie and `roleAtLogin`. Responses use `Cache-Control: no-store`.
  POST requires the configured `Origin`, `X-Omega-Request: 1`, JSON and an `Idempotency-Key` UUID.
  Accept only documented fields and query parameters. Return stable codes and safe field details.
- Use CLP decimal strings with up to 16 integer digits and two decimal places on input. Reject
  zero, negatives, JSON numbers and exponent notation. Store and calculate with PostgreSQL
  `numeric`, returning two decimal places. For the issue scope, the backend derives
  `paidAmount = SUM(committed payments)` and `balance = amount - paidAmount`. It derives list and
  detail totals from consistent snapshots.
- Store due and payment dates as calendar dates (`YYYY-MM-DD`). Proposed status is `paid` when
  `balance = 0`, `overdue` when `balance > 0` and `dueOn` is before today's date in `America/Santiago`,
  and `pending` for the remaining open documents. A document due today stays pending. Evaluate
  status at read time using one business date per request.
- A payment carries `paidOn`, `amount` and trimmed, nonempty `reference`. The server records
  `registeredAt` and `registeredBy` from the authenticated account. Return the finance-visible
  actor identity (`id`, `username`, `displayName`) in history. Keep payment rows append-only in
  this proposal. Corrections and overpayments need an agreed workflow before they are enabled.
- D10 surfaces overdue documents in the app. D11 records supplier payments through the same
  financial flow. Automated emails and bank or gateway integrations are outside the MVP scope.

## Proposed backlog behavior

- D10 highlights open overdue invoices and displays elapsed calendar days from `dueOn`, using the
  same Chile business date as the status. An invoice due today stays pending. A fully paid invoice
  leaves the overdue view.
- D11 shows documents with a positive balance and a due date within the selected business month,
  sorted by due date, then ID. Show supplier and outstanding amount. Confirm whether to carry
  earlier overdue balances into that view.
- Keep supporting evidence linked to the specific payment alongside its transfer reference.
  Agree on evidence requirements, storage, authorized access and retention before implementation.
- Propose an append-only reversal linked to the original payment on the same document. Show both
  entries in history, with the reversal date, actor and reason. Preserve the original payment
  and its evidence association. Serialize against the document balance and protect the reversal
  from duplicate submission so the same amount cannot be reversed twice. Confirm who may reverse,
  whether partial reversals are allowed, and how the supporting evidence should be handled.

## Proposed endpoints

Paths are relative to `/api`. `:collection` is `receivables` or `payables`. IDs identify persisted
records. Human document numbers and payment references are display and reconciliation fields.

| Method and path | Contract |
| --- | --- |
| `GET /:collection` | Filter by optional `status` and paginate with `limit` and `offset`. Return `{items,total,limit,offset}` with each document's ID, human reference, linked IDs, `currency:"CLP"`, amount, paid amount, balance, due date and status. Sort by `dueOn`, then `id`, both ascending. |
| `POST /:collection` | Register the document. Return 201 with the document and its initial balance. |
| `GET /:collection/:id` | Return the current document and balance. |
| `GET /:collection/:id/payments` | Return paginated committed payments ordered by `paidOn DESC, id DESC`, with reference and actor. |
| `POST /:collection/:id/payments` | Append a payment. Return 201 with `{payment,balance}` as of the write. GET detail returns the current balance after subsequent payments. |

Use D3's `limit=20`, `offset=0` defaults and ranges. Unknown or malformed document IDs return
`404 NOT_FOUND` after authorization. Invalid inputs return `400 VALIDATION_FAILED`. While the
overpayment policy is open, reject amounts above the locked current balance with `409`
`PAYMENT_EXCEEDS_BALANCE` and save nothing. An exact payoff is valid and produces `paid`.

## D10 customer documents

`POST /receivables` accepts `{clientId, jobId?, documentNumber, amount, dueOn}`. `clientId` identifies
an active B4 client. `jobId` may be omitted to support client-only receivables such as CXC-03. If
present, lock the D3 job and verify it belongs to the supplied client in the same transaction.
Proposed uniqueness is normalized `documentNumber` within `clientId`. Confirm whether a document
type or series is part of the identity. CXC-01 is linked to the finalized OBR-003, so the proposal
allows finance to register and settle receivables on open and finalized jobs.

Protect the relationship in both directions. Use the job lock before the active-client lock,
following D3's order. Extend D3's client-reassignment reference check to count any persisted
job-linked receivable, even when fully paid. After a receivable commits, reassignment returns
`409 JOB_CLIENT_LOCKED`. If reassignment commits first, the previous client fails association
validation. D3 job detail remains a basic projection for Finance.
[D3 job reference rules](jobs-assignments-agenda-api-contract.md#impacto-en-inventario--archivos--d6--d8--d10--d12)

Proposed D10 creation is manual from client and optional job. The D8 dependency in #25 remains
open for review. Confirm whether finance must select an approved D8 budget when registering a
document and how that relationship would coexist with client-only documents.

## D11 supplier documents

The [D11 MVP API contract](payables-api-contract.md) defines the implemented slice. The wider
source-reference proposal below is for future review.

`POST /payables` proposes `{supplierId, documentNumber?, purchaseOrderId?, amount, dueOn}` with at
least one verified source reference. Use an active D1 supplier at registration. Resolve a D9
`purchaseOrderId` to an existing order for the same supplier and show its `orderNumber`. For a
supplier document number, the proposed MVP source is a persisted D4 purchase receipt matching
that supplier and document. Several receipts for one invoice represent one document, as with CXP-02.
If both references are supplied, each must be valid for the supplier and any recorded order reference
on the receipt must agree with the selected order. CXP-01 is valid from receipt M03 without an order.

Payment posts use the persisted payable ID and the shared payment input. A receipt's transfer
reference cannot select a supplier document. Unknown payables, unknown source documents such as
`FAC-DEMO-9999` and supplier mismatches must fail before any payment can be recorded. Keep D11
dependent on the agreed D10 behavior and the confirmed D9 relationship. Review how to identify
the same obligation across order-only records and later invoices, split invoices, and which
supplier documents can be registered without a D4 receipt before setting uniqueness or migrating.
[D9 contract under review](https://github.com/PDePanchito/proyecto_integrado_backend/pull/51)

## Retries, concurrency and audit

Reuse the D3 receipt pattern with a D10/D11 namespace. Serialize by `(actorId, key)` and store
the operation, target, normalized request hash and original successful response in the same
transaction as the write. Same actor, key and request replay the original 201 without writing;
same key with a different target or input returns `409 IDEMPOTENCY_KEY_REUSED`. Recheck current
authorization before replay. Failed attempts leave the key available. Retain successful receipts
through the MVP. The browser keeps the same key and payload for an uncertain retry. If it loses
either, reload the document and payment history before deciding whether to submit again.

In a `READ COMMITTED` payment transaction, revalidate the session and role before taking
business locks. Serialize the key, lock the financial document `FOR UPDATE`, recalculate its
current committed balance, validate the amount, then append the payment. Distinct keys cannot
spend the same balance concurrently. Payment references can be
shared by a bank transfer allocated to several documents. Agree on any business-duplicate rule
for independently entered records before defining a reference uniqueness constraint.

Propose using the existing audit outbox in the transaction that commits the document or payment
and receipt. Record actor, resource ID and action with allowlisted metadata. Keep payment
amounts, free-text references and banking data out of audit details. A blocked write or replay
emits no additional success event.

## D12 collected amount

D10 supplies `CollectedAmountPort.total(jobId, manager)` through the existing D12 injection token.
Read the sum of committed customer payments for receivables with that `jobId` using exactly the
supplied `EntityManager` and its snapshot. If reversals are approved, subtract each committed
reversal from the original payment's contribution once. Use the same net payment total for
the receivable's balance and retain both entries in history. Exclude client-only receivables
and D11 supplier payments. When integrated, a job with no net collections returns `{status:"available",data:
{amount:"0.00"}}`. Until integration, keep `NOT_INTEGRATED`. Confirm the mapping from actual
settlement amounts to D12's net CLP basis if customer documents include VAT before enabling the
adapter. Preserve exact decimal arithmetic and the port's 16-integer-digit/two-decimal limit.

Collected amount represents cash received for the job. Document balance is the unpaid portion of
a receivable. D12 continues using its separate budget, real cost and margin. Collections do not
gate closure, and later payments leave the immutable closure snapshot intact.
[D12 costing contract](job-costing-api-contract.md#integration-ports-and-downstream-consumers)

## Acceptance checks

| Case | Verify |
| --- | --- |
| CP-14 | Technician and warehouse direct requests receive 403 with no financial projection. Test payment POSTs as well as reads. |
| CP-50–52 | Post `30000.00` against the `100000.00` CXC-01. History shows one payment with its date, reference and finance actor, and detail shows `70000.00`. Replay the exact request, then reject zero and negative amounts. History and balance stay the same. |
| CP-53 | Run with the documented date window, or freeze the business date inside it. CXC-01 is overdue at `70000.00`; CXC-02 is pending at `50000.00`; CXC-03 is paid at `0.00`. If the due-date proposal is approved, also test due today with a positive balance. |
| CP-54–56 | Post `20000.00` against the `80000.00` CXP-01 and verify `60000.00` plus the dated history. Replay, then try a negative payment and a nonexistent source document/target. Verify one payment and the same balance. |
| Concurrent writes | Send the same payment key in parallel and verify one payment. Reuse the key with a different amount and verify 409. With `70000.00` remaining, send two payments of `50000.00` using different keys. Verify one commit, one balance conflict and `20000.00` remaining. |
| D3 and D12 | Race client reassignment against receivable registration and verify one consistent relationship. For OBR-003, the fixture's `30000.00` paid contributes to the collected sum, subject to the agreed CLP basis. Its `70000.00` remaining, client-only CXC-03 and supplier payments contribute nothing. |

Add the following cases if the backlog extensions are approved. They are separate from the
existing issue acceptance checks.

| Backlog case | Verify |
| --- | --- |
| HU-22 · overdue days | Freeze the business date at 2026-12-12. Highlight CXC-01 with 17 days past due, keep a positive-balance invoice due that day pending, and exclude the paid CXC-03 from overdue results. |
| HU-23 · monthly queue | Show December CXP-01 and CXP-02 with their suppliers and outstanding amounts. Add an earlier due document in December, one outside the month and one settled document. Verify due-date order and the agreed treatment of prior overdue documents. |
| HU-22 and HU-23 · evidence and reversal | Record a manual payment with agreed evidence, reverse it and verify both entries remain visible with their link, actor, date and reason. For the CXC-01 example, a full reversal restores `100000.00` outstanding and reduces OBR-003's net collections to `0.00` if this was its only receipt. For CXP-01, it restores `80000.00` outstanding without changing D12. Repeat the reversal request and verify balances change only once. |

These are proposed verification steps. Existing execution status remains in the
[MVP fixtures and cases](mvp-v1-test-data-and-cases.md#e-cobros-y-pagos).
