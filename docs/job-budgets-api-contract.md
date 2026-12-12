# Job budgets API contract (D8)

D8 stores and versions quotes for existing jobs. Finance prepares a quote, marks a version
sent, records the customer's response, and explicitly links an approved version to the job.
The [HU-19/HU-20 proposal](job-budgets-api-proposal.md) preserves the original requirements
and assumptions. This contract covers the first backend integration.

Mobile quote requests, PDF generation, automatic delivery, validity dates, expiry notices and
customer self-service are outside this integration. Quote lines record estimates. They do
not create stock movements, purchases or invoices, apply a D12 labor rate, or close a job.

## Transport and permissions

Use the same-origin `/api` proxy and the [B3 session cookie](login-session-contract.md).
Only `finance` can read or write D8. Other signed-in roles receive 403 `FORBIDDEN`, including
Gerencia. Gerencia reads the linked net amount through its existing [D12 costs endpoint](job-costing-api-contract.md).
An invalid or expired session receives 401 `SESSION_REQUIRED`. D8 requests do not extend
session activity.

Responses use `Cache-Control: no-store`. POST and PUT require the configured `Origin`,
`X-Omega-Request: 1`, and `Content-Type: application/json`. The JSON limit is 100 KiB.
GET accepts no body. Only the collection GET accepts a query, and it requires exactly one
`jobId`. IDs and write versions are positive PostgreSQL integers, up to `2147483647`.

## Endpoints

Paths are relative to `/api`. Write bodies are strict. Response types are defined below.

| Request | Input | Success |
| --- | --- | --- |
| `POST /budgets` | `{jobId,clientId,lines,discountRate?}` | 201 `{budget,version}`, `Location: /api/budgets/:id` |
| `GET /budgets?jobId=N` | Reference job ID, including before linking | 200 `Budget` |
| `GET /budgets/:id` | No query or body | 200 `Budget` |
| `GET /budgets/:id/versions/:versionId` | No query or body | 200 `Version` |
| `POST /budgets/:id/versions` | `{baseVersionId,lines,discountRate?}` | 201 `{budget,version}`, `Location: /api/budgets/:id/versions/:versionId` |
| `PUT /budgets/:id/versions/:versionId` | `{version,lines,discountRate?}` | 200 `Version` |
| `POST /budgets/:id/versions/:versionId/send` | `{version}` | 200 `Version` |
| `POST /budgets/:id/versions/:versionId/decision` | `{version,decision,reason?}` | 200 `Version` |
| `POST /budgets/:id/versions/:versionId/link` | `{version}` | 200 `Budget` |

`Budget` has the following fields. For a newly created budget:

```json
{
  "id": 51,
  "referenceJobId": 31,
  "clientId": 41,
  "jobId": null,
  "latestVersionId": 101,
  "approvedVersionId": null,
  "linkedVersionId": null,
  "versionIds": [101]
}
```

`referenceJobId` identifies the job from creation. `jobId` identifies the formal
association and is null until linking. `latestVersionId` identifies the current workflow
version, `approvedVersionId` the last approved version, and `linkedVersionId` the one
explicitly linked. The three IDs can differ.

Each `Version` has `id`, `budgetId`, `number`, `version`, `status`, `currency`, `lines`,
`subtotal`, `discountRate`, `discountAmount`, `netSubtotal`, `vatRate`, `vatAmount`, `total`,
`sentAt` and `decision`. `number` is the version's position in the quote history. `version`
is its optimistic write revision. `currency` is `CLP`. A line has `kind`, `description`,
`quantity`, `unitPrice` and server-calculated `lineSubtotal`.

`sentAt` is null before sending. A recorded `decision` has
`{actorId,decidedAt,outcome,reason}`. Otherwise `decision` is null. Dates are UTC timestamps.
`decision` in the POST body and `outcome` in the response use `approve` or `reject`.
A rejection requires a nonblank reason. Approval may omit it, in which case the saved
`reason` is null.

## Workflow and conflicts

1. Create one budget for an existing job and its current client. The first version is
   `draft`. A job reference already prevents client reassignment under D3.
2. Replace the latest draft's lines and discount with PUT. The server calculates the
   amounts on each save. Use the current write revision when editing or changing state.
3. Mark the latest draft `sent`. The saved quote becomes read-only. This records a
   delivery performed through the existing business channel.
4. Record the customer's response against the sent version. The server records the
   signed-in Finance actor and decision time. Approval and rejection preserve the sent
   prices and totals. Approval updates `approvedVersionId`.
5. Start a new draft from the latest decided version by sending its ID as `baseVersionId`
   and supplying the new lines. Earlier versions remain readable.
6. Link the latest approved version explicitly. A later draft, sent version or rejection
   leaves the last approval eligible for linking. Once another version is approved,
   linking an older approval returns `VERSION_CONFLICT`. An existing link remains
   effective until Finance explicitly replaces it.

PUT, send and decision advance the write revision. Linking checks the approved version's
revision and leaves its history intact. D8 writes use uniqueness and revision preconditions
and require no `Idempotency-Key`. If a response is lost, read the budget and its versions
before trying the write again.

Valid writes to a budget for a closed job return `JOB_CLOSED`. Finance can still read the
budget and its historical versions. D8 serializes job-related writes with D3 and D12 under
the job lock. D3 exposes the formal association as nullable `budgetId` on the job summary
and detail, and retains the existing `budget: null` placeholder.

| HTTP/code | Meaning |
| --- | --- |
| 400 `VALIDATION_FAILED` | Invalid input. A client that differs from the job's client produces `clientId` / `OUT_OF_RANGE`. An omitted rejection reason produces `reason` / `REQUIRED`. A subtotal or total above the supported amount produces `lines` / `OUT_OF_RANGE`. |
| 401 `SESSION_REQUIRED` | The session is unavailable or expired. |
| 403 `FORBIDDEN` | The role cannot use D8. |
| 403 `REQUEST_ORIGIN_REJECTED` | The mutation Origin or request marker failed verification. |
| 404 `NOT_FOUND` | The resource is absent, the job has no budget, or the version does not belong to the budget. |
| 409 `VERSION_CONFLICT` | Stale write revision, obsolete `baseVersionId` or superseded approval. Reload the budget or version. |
| 409 `BUDGET_ALREADY_EXISTS` | The job already has a budget. Read it by reference job ID. |
| 409 `BUDGET_STATE_CONFLICT` | The version cannot make this transition, or the requested link already exists. |
| 409 `JOB_CLOSED` | The referenced job is closed. |
| 413 / 415 | The request exceeds the JSON size limit or uses an unsupported media type. |

Validation details contain field paths and stable codes. Financial values, customer details,
and storage or database diagnostics are not included in errors.

## Amounts and frontend integration

Send 1–100 complete lines with `kind` (`material` or `labor`), `description`, `quantity`
and net `unitPrice`. Descriptions are required and limited to 500 characters after trimming.
Decision reasons are limited to 1000 characters after trimming. Both fields reject control
characters.

| Field | Input |
| --- | --- |
| `quantity` | Positive decimal string, up to 15 integer digits and three fractional digits. |
| `unitPrice` | Nonnegative decimal string, up to 16 integer digits and two fractional digits. |
| `discountRate` | Fraction from 0 to 1, with up to four fractional digits. Omission uses `"0.0000"`, including on PUT replacement. |

Use a point as the decimal separator, without signs, exponent notation or grouping
separators. Responses use exactly three decimals for quantities, four for rates, and two
for prices and calculated monetary amounts. The maximum supported subtotal and total is
`"9999999999999999.99"`.

The [frontend preview](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/69)
keeps incomplete draft text and stable local row IDs. Send only the four input fields
per line. Normalize decimal text without passing it through a JavaScript number, and
render official totals from the saved version. In the history UI, display the linked version
from `linkedVersionId` and retain the write revision of the specific version the user reviews.

The integration uses a fixed `vatRate` of `"0.1900"` for the demo. It rounds nonnegative
amounts to two decimals, with ties rounded up, in this order:

1. Round each `quantity × unitPrice` to get `lineSubtotal`, then sum the line subtotals.
2. Calculate the discount from that subtotal. Subtract the rounded discount to get
   `netSubtotal`.
3. Calculate and round VAT on `netSubtotal`, then add it to obtain `total`.

For example, send the following lines and discount when creating a quote:

```json
{
  "jobId": 31,
  "clientId": 41,
  "lines": [
    {"kind":"material","description":"Filter","quantity":"2.500","unitPrice":"12000.01"},
    {"kind":"labor","description":"Installation","quantity":"3.000","unitPrice":"18000.00"}
  ],
  "discountRate":"0.1000"
}
```

| Calculation | CLP |
| --- | ---: |
| Material line, rounded from 30000.025 | 30000.03 |
| Labor line | 54000.00 |
| Subtotal | 84000.03 |
| Discount | 8400.00 |
| Net subtotal | 75600.03 |
| VAT | 14364.01 |
| Total | 89964.04 |

Example IDs are illustrative. Use the IDs of an existing open job and its client in an
isolated demo. The demo calculation has no tax exemptions or validity policy.

## Audit and the D12 adapter

D8 records Finance actions through the audit outbox. Budget events identify the budget,
job and version. Quote lines, amounts and decision reasons belong in version history.

`ApprovedBudgetPort.total(jobId, manager)` reads the linked approved version using the
caller-provided transaction manager. It returns stable string budget and version IDs as
`budgetKey` and `versionKey`, with `netSubtotal` as `amount`. D12 compares that amount
against net actual costs. A job without a linked version returns
`{status:"unavailable",reason:"NOT_INTEGRATED"}`. A new approval leaves the previously
linked amount effective until Finance links the new version.

After linking the example, D12 has `budget.amount: "75600.03"`. With a complete actual cost
of `"70000.00000"`, its estimated margin is `"5600.03000"`. Budget availability remains
independent of closure eligibility, and a closure snapshot retains the budget values it
recorded at closing.
