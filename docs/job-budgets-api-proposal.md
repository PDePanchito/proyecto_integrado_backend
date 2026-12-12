# Job budgets API proposal (MVP-D8)

**Status** — Draft for Kesia’s review. Requirements below trace to the October backlog `Backlog_Proyecto_Omega_FYAG-4.xlsx`, sheet `Historias de usuario`, rows 20–21. The proposed API and decision rules require agreement. The existing D3 and D12 contracts govern integration.

For the first backend integration, see the [D8 API contract](job-budgets-api-contract.md).
This proposal retains the original requirements and API candidates for reference.

## Requirements and frontend scope

| Story | Required behavior |
| --- | --- |
| HU-19, row 20 | A field technician requests a quote from mobile with a customer, work description and estimated materials, referencing an existing job when applicable. Administration and Finance prepares the material and labor lines, applies one simple overall discount, itemizes VAT and generates a PDF with materials, labor, discount, VAT and total. |
| HU-20, row 21 | Administration records the customer’s response to a sent quote. Approval makes the quote eligible for job association. Rejection requires a reason visible in history. Staff can identify pending and expired quotes and receive an expiry notice based on validity. |

The customer responds through the existing business channel. Administration records that response in Omega. A customer portal, SII invoicing and payment gateways are out of scope.

[Frontend #23](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/23) and [PR #69](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/69) cover the quote line editor. The editor keeps local draft text. Mobile request intake, persisted drafts and totals, PDF generation, sending, response history, validity notices and job association are separate HU-19/HU-20 integration work.

## Proposed workflow and access

- Give the `technician` role mobile request intake. Keep estimated materials in the request. Commercial pricing, quotes, PDFs and customer decisions require staff authorization. Confirm a scoped customer and job selector for intake, including where the request has no existing job.
- Use the existing `finance` role for Administration and Finance to prepare and review commercial quotes, generate PDFs, record sent state and validity, and record customer responses. Confirm the mapping of both business responsibilities to that role. Gerencia reads the approved, linked amount through its existing D12 permission. D8 authorizes each operation independently of D3 job access and reuses the session and mutation transport conventions.
- Keep one editable `draft` per quote. The sent version retains the lines, applied discount and VAT, official totals and validity. Record approval or rejection against that sent version with a server-resolved staff actor, database timestamp and the customer outcome. A rejection requires a nonblank reason retained in history. If a later revision is needed, create a new draft and keep the prior versions readable. A draft or rejection leaves the previous effective approval in place. Confirm sent-version transition rules, validity length and cutoff, expiry notice delivery, and handling of a late response.
- A request can reference an existing job before the quote is approved. After approval, a D8 association operation can formally link the quote and job. Validate the job/customer match and persist the association under the D3 job lock. The proposed MVP has one effective approved association per job. A formal association participates in D3’s `JOB_CLIENT_LOCKED` check. The existing D3 extension calls for an additive nullable `budgetId` on summary/detail and preserves `budget: null`. Confirm whether approval should automatically link an already referenced job and which role can link a quote. D12 owns the transition to `finalizada`. [D3 contract](jobs-assignments-agenda-api-contract.md#impacto-en-inventario--archivos--d6--d8--d10--d12)

Require the current write version for draft edits and state transitions. A stale version returns HTTP 409 so the caller can reload before retrying. For operations involving a formal job association, acquire the D3 job lock before the D8 quote and version locks. This serializes D8 writes with D12 closure. Preserve the contents of sent versions and recorded decisions as immutable history. The proposed closed-job policy allows only reads of the linked quote once the job is `finalizada`.

## Draft API candidates

These candidate routes support the editor and versioned review. Request intake, sending, PDF retrieval, alerts and post-approval association still need their own API shapes.

| Request | Body or result |
| --- | --- |
| `POST /api/budgets` | `{requestId,lines,discountRate?}` prepares a commercial draft from an intake request, returns 201. |
| `GET /api/budgets/:id` | Returns `{id,clientId,jobId,latestVersionId,approvedVersionId}`. Here `jobId` represents the formal association and is nullable until linked. `approvedVersionId` is nullable until approved. |
| `GET /api/budgets/:id/versions/:versionId` | Returns the scoped version, its state, write version, lines, totals, validity and decision when recorded. |
| `POST /api/budgets/:id/versions` | `{baseVersionId,lines,discountRate?}` starts a new draft from the latest decided version, returns 201. |
| `PUT /api/budgets/:id/versions/:versionId` | `{version,lines,discountRate?}` replaces the current draft’s line set and discount, and returns recalculated totals. |
| `POST /api/budgets/:id/versions/:versionId/decision` | `{version,decision,reason?}` records `approve` or `reject` for a sent version and returns it. Rejection requires `reason`. |

A saved line takes `kind` (`material` or `labor`), a nonblank `description`, `quantity` and net `unitPrice`. The response adds `lineSubtotal`. `QuoteDraftLine.id` stays local. The editor can keep incomplete text while typing. To save, send complete lines with plain decimal strings and a point separator. For example, normalize `1,250` to `"1.250"` without floating-point conversion. The server validates the format and precision and computes the official amounts.

## Proposed calculation and D12 integration

Use PostgreSQL `numeric` and decimal strings. Propose CLP with up to three fractional digits for positive quantities and two for nonnegative unit prices. Round each `quantity × unitPrice` to two decimals and sum those line subtotals into `subtotal`. Apply one quote-wide `discountRate`, a fraction from 0 to 1 with zero as the default. Compute `discountAmount = round(subtotal × discountRate, 2)`, `netSubtotal = subtotal − discountAmount`, `vatAmount = round(netSubtotal × vatRate, 2)` and `total = netSubtotal + vatAmount`. Round ties up for nonnegative amounts. Confirm the discount representation and limits, applied VAT rate and exemptions, and precision and rounding policy. The PDF and UI use the server’s saved figures for the same version.

The D8 adapter to `ApprovedBudgetPort.total(jobId, manager)` uses the caller’s transaction and returns the effective approved, linked version. Propose passing the **net subtotal after discount and before VAT** as `amount` because D12 compares against net actual costs. Preserve the existing `{status:"available",data:{budgetKey,versionKey,amount}}` shape, stable opaque keys and maximum 16 integer digits and two fractional digits. Without an effective approved link, use the existing `{status:"unavailable",reason:"NOT_INTEGRATED"}` source. D8 exposes its more detailed quote state separately. Customer approval and job association leave D12 closure conditions and historical closure snapshots governed by the existing contract. [D12 contract](job-costing-api-contract.md#integration-ports-and-downstream-consumers)

## Acceptance example under the proposed rules

1. A technician requests a quote with the job’s customer, work description and estimates, and references an existing job. Finance prepares a material line of `2.500 × 12000.01` and a labor line of `3.000 × 18000.00`. **This example uses zero discount** and a fixture VAT rate of `0.1900`. Expect line subtotals `30000.03` and `54000.00`, discount `0.00`, net after discount `84000.03`, VAT `15960.01` and total `99960.04`. The PDF shows those saved amounts. D12 shows the budget and margin as unavailable before approval and formal linking.
2. Finance marks the version sent and records the customer’s approval. Verify the staff actor, decision timestamp and exact sent values after reload. Link it to the matching job and verify D3’s `JOB_CLIENT_LOCKED` behavior on reassignment. D12 now returns `budget.amount: "84000.03"`. With complete actual costs of `"70000.00000"`, its estimated margin is `"14000.03000"`.
3. Record rejection of a subsequent sent version with a reason and verify it in history. D12 still points to the prior approved linked version under the proposed revision policy. An unanswered sent quote appears as pending while within validity and as expired with a notice after the validity cutoff.
