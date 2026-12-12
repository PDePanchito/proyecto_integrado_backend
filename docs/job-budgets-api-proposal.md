# Job budgets API proposal (MVP-D8)

**Status** — Draft for Kesia’s review and [frontend #23](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/23). The API surface, workflow, permissions and calculation choices below are proposals for agreement. D3 and D12 define the existing integration interfaces.

## Scope

Create and review a job budget associated with its customer. A budget contains priced material and labor lines. The backend calculates the net subtotal, VAT and gross total. An authorized approval or rejection records the version, actor, decision time and reason. Approved versions remain available for comparison with actual costs. SII invoicing and payment gateways are out of scope.

## Proposed workflow and access

- One budget per job, with stable budget and version IDs. The D8 create operation takes `jobId` and `clientId`, checks the job belongs to that client and persists the association with foreign keys under the D3 job lock. The association is fixed, including after rejection. Every persisted D8 association extends D3’s `JOB_CLIENT_LOCKED` check. D3 exposes an additive nullable `budgetId` on summary/detail and preserves `budget: null`. D8 owns budget writes and D12 owns the transition to `finalizada`. [D3 contract](jobs-assignments-agenda-api-contract.md#impacto-en-inventario--archivos--d6--d8--d10--d12)
- Start with `management` for D8 reads, drafts and decisions. Confirm whether `finance` should prepare drafts and whether the reviewer must differ from the author. Reuse same-origin session transport, `roleAtLogin`, `Cache-Control: no-store`, mutation origin/JSON checks and authorization before lookup. D3 job access grants only its existing projection.
- Allow one editable `draft` version at a time. Approval and rejection are terminal decisions for that version. Persist the server-resolved account ID, database timestamp and required reason with the immutable decided version. Require the draft’s current write version on edit and decision. Return a conflict for stale writes so the browser reloads before resubmitting.
- Create a new draft to revise a decided version. A draft or rejection leaves the previous approved version in effect. Approval atomically advances `approvedVersionId` to the newly approved version and keeps prior versions readable. Use the D3 job lock before budget/version locks for D8 writes so client changes and D12 closure serialize with them. Proposed closed-job policy is to allow reads only once a job is `finalizada`.

## Proposed API for frontend #23

| Request | Body or result |
| --- | --- |
| `POST /api/budgets` | `{jobId,clientId,lines}` creates the association and initial draft, returns 201 with budget and draft. A duplicate association returns 409. |
| `GET /api/budgets/:id` | Returns `{id,jobId,clientId,latestVersionId,approvedVersionId}`. `approvedVersionId` is nullable. |
| `GET /api/budgets/:id/versions/:versionId` | Returns the scoped version, its status, write version, lines, totals and decision when recorded. |
| `POST /api/budgets/:id/versions` | `{baseVersionId,lines}` starts a revision from the latest decided version, returns 201. |
| `PUT /api/budgets/:id/versions/:versionId` | `{version,lines}` replaces the line set of the current draft and returns the recalculated version. |
| `POST /api/budgets/:id/versions/:versionId/decision` | `{version,decision,reason}` with `decision` equal to `approve` or `reject`, returns the decided version. |

A saved line takes `kind` (`material` or `labor`), a nonblank `description`, `quantity` and net `unitPrice`. The response adds `lineSubtotal`. The editor’s `QuoteDraftLine.id` is a local row key and stays in the browser. The editor may keep blank or incomplete text while typing. On save, send one or more complete lines and normalize a decimal comma to a point without using floating-point arithmetic. For example, `1,250` is entered as `"1.250"` on the wire. The server validates plain decimal strings with digits on both sides of any decimal point. Empty values, grouping separators, exponents and excess precision such as a unit price of `"12500.005"` fail validation. [Frontend #69](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/69)

Staff supply the proposed commercial prices. D5 ledger prices and D12 labor rates continue to value actual costs independently. The budget version returns `currency`, `subtotal`, `vatRate`, `vatAmount`, `total` and nullable `decision` with its `actorId`, `decidedAt`, `outcome` and `reason`.

## Proposed calculation and D12 integration

Use PostgreSQL `numeric` and decimal strings in JSON. Propose CLP with up to three fractional digits for positive quantities and two for nonnegative unit prices. Reject inputs with excess precision or overflow. Compute `lineSubtotal = round(quantity × unitPrice, 2)`, then `subtotal = sum(lineSubtotal)`, `vatAmount = round(subtotal × vatRate, 2)` and `total = subtotal + vatAmount`. `round` means nearest cent, with ties rounded up for these nonnegative amounts. The backend selects the VAT rate and retains the applied rate and totals with the decided version. Confirm the applicable rate, exemptions and rounding scale before implementation. The frontend sends line inputs and renders the returned totals.

D12’s existing `ApprovedBudgetPort.total(jobId, manager)` uses its caller’s transaction and reads the effective approved version only. Propose returning the **net subtotal** as `{status:"available",data:{budgetKey,versionKey,amount}}` because D12 real costs and estimated margin are net CLP. Keys remain stable opaque strings and the amount must fit the existing 16 integer digits and two fractional digits. Without an approved version, use the existing unavailable source `{status:"unavailable",reason:"NOT_INTEGRATED"}`. D8’s own response distinguishes a draft or rejection from an approved version. The D12 UI can display the budget as unavailable. Approval changes neither collections nor job status. D12 closure conditions and historical snapshots keep their existing semantics, including when there is no approved budget. [D12 contract](job-costing-api-contract.md#integration-ports-and-downstream-consumers)

## Acceptance example under the proposed rules

1. Associate an open test job with its existing customer and enter a material line of `2.500 × 12000.01` and a labor line of `3.000 × 18000.00`. With a fixture VAT rate of `0.1900`, expect line subtotals `30000.03` and `54000.00`, net subtotal `84000.03`, VAT `15960.01` and gross total `99960.04`. A mismatched customer and browser-supplied totals fail validation. D3 client reassignment now returns `JOB_CLIENT_LOCKED` and D12 still shows the budget and margin as unavailable.
2. An authorized reviewer approves version 1 with the reason `Scope and prices verified`. Reload and verify the same actor ID, decision timestamp, reason, line prices and totals. A user without decision permission receives 403. Version 1 cannot be edited after approval. D12 returns `budget.amount: "84000.03"` for that version. With complete actual costs of `"70000.00000"`, estimated margin is `"14000.03000"`.
3. Draft and reject version 2 with a reason. Its rejection stays readable, D12 still points to approved version 1, and a subsequent approval of version 3 advances D12’s current approved version. Close the job after it meets the existing D12 conditions and verify that the closure snapshot keeps version 3 and its net subtotal. A later D8 write to that job is refused under the proposed closed-job policy.
