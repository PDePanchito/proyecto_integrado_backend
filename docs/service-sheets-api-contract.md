# Service sheets API contract (MVP-D6)

Status: D1–D6 implement persistence, draft create/read/PATCH/options, evidence validation/binding,
Files privacy/freezing, idempotent submit/automatic approval and immutable corrections (11 Dec 2026).
C1 registers the persisted current-version D12 adapters in production. Francisco owns backend delivery; Kesia reviews this
contract and integrates frontend #21. FE PR #53 prepares B5 uploads/metadata with simulated
HTTP; it does not implement or demonstrate this workflow against the real API.

Authority: decisiones aprobadas en el issue #40 and FE #21. Follow the existing
[session](login-session-contract.md), [jobs](jobs-assignments-agenda-api-contract.md),
[Files](files-api-contract.md), [items](items-api-contract.md),
[D12](job-costing-api-contract.md) and [audit](audit-api-contract.md) contracts.
Examples are fictitious; placeholder business values are schema illustrations, not deployable catalog entries.

## Transport and access

Paths are relative to `/api`, through the same-origin proxy using `credentials:"same-origin"`
and `__Host-omega_session` (Secure, HttpOnly, SameSite=Lax, Path=/, no Domain).
Every response, including errors/replays/options, has `Cache-Control: no-store`.
Mutations require exact configured `FRONTEND_ORIGIN` (scheme/port included, no path/trailing
slash), `X-Omega-Request: 1` and `Content-Type: application/json` (charset accepted).
Use `src/http/request-origin.ts`; JSON limit is 100 KiB. GET has no body; only the two
collection/options routes accept the named queries below. Objects are strict at every level.
Unknown/repeated/nested query keys and client-supplied server fields fail validation.

Check active PostgreSQL session/account and `roleAtLogin` before service input/resource lookup;
transport guards can run first. Expired/revoked sessions or inactive accounts give 401.
Reads, saves, no-ops and replays never extend inactivity; use explicit auth activity.

| Role | Options | List/detail/history/evidence | Create/PATCH/submit/correct |
| --- | --- | --- | --- |
| `technician` | Yes, without prices | Current technician assignment **and sheet authorship** | Same scope; own sheets on open jobs only |
| `management` (Gerencia) | Yes, without prices | All jobs/sheets, including evidence/history | 403 |
| `supervisor` | Yes, without prices | Current supervisor assignment for the sheet's job | 403 |
| `finance`, `warehouse`, `reader` | 403 | 403 on D6 routes | 403 |

Gerencia's global access is consultation; capture belongs to technicians. No manual approval,
observation, deletion, reopening, offline queue or stock operation is introduced.
An allowed role gets 404 `NOT_FOUND` for malformed/unknown/out-of-scope IDs, a different
author's sheet, or a version not belonging to that sheet. IDs are positive PostgreSQL integers
1–2147483647 without leading zeros. Assignment means `job_assignments.unassigned_at IS NULL`
with actor ID and session role matching. Recheck it on every request/replay; former membership
confers no historical access. Closed jobs retain scoped reads. Apply scope before counting,
pagination and history discovery. D6's excluded-role 403 does not change Files' existing 404.

## Model and lifecycle

A logical `service_sheets` row has stable `id`, `job_id`, technician `author_id`, timestamps,
positive integer concurrency `version` and exactly one `current_version_id`.
`service_sheet_versions` has an independent positive integer ID, `sheet_id`, sequential
`number` (unique per sheet), nullable `replaces_version_id`, payload and lifecycle timestamps.
Only `draft` and `approved` exist. A draft is an editable working version; **approved versions
are immutable**, including payload, evidence references, hours, catalog version and approval time.
There is no `observed` state and no mutable signed historical document.

Creation installs version number 1 as current, in `draft`. PATCH edits only that draft.
Submit validates the stored draft and atomically makes it `approved`, with server-generated
`submittedAt = approvedAt`, `approvalOrigin:"automatic"`. Failure preserves the draft.
Only an approved current version can be corrected: create a new current draft numbered N+1,
linked to its predecessor. Copy service/checklist answers, description, hours and materials;
clear all photo/signature references and approval/submission timestamps. Require new uploads.
The original stays approved and unchanged, but immediately stops contributing to D12.
An existing current draft must be edited, not replaced by another correction.

Persist FKs to jobs/accounts, versions to their logical sheet, predecessor to the same sheet,
and current pointer to a version of that sheet; enforce these relationships in the database.
Reject physical deletion and UPDATE/DELETE of approved versions with database protection.
Switching the logical pointer must not update the predecessor. Extend
`src/jobs/job-relations.ts`: even a draft without files is an operational reference preventing
client reassignment (`JOB_CLIENT_LOCKED`). Use a new migration; do not edit deployed migrations.

## Persistence (D1)

Implemented tables: `service_sheets`, `service_sheet_versions`, `service_sheet_materials`
and `service_sheet_photos`. A mandatory deferred composite FK selects exactly one current
version; composite FKs enforce sheet/job, predecessor/sheet and file/version/job consistency.
Materials use rows to retain item FKs and declared units/quantities without prices or inventory
links. Checklist answers use strict JSONB (exact keys/types, known IDs, no duplicates): this
keeps the small fixed checklist simple without sacrificing validation. Catalog/checklist
versions are retained per version. Triggers protect approved payloads and child rows and reject
physical sheet/version deletion. D5 owns submission validation and atomic evidence freezing;
C1 will register the D12 adapters over the caller-manager repository queries.
D2 implements draft creation and scoped list/detail/history reads, with actor/key receipts in
`service_sheet_receipts`; D5 reuses that table for submit's 200 body (null Location), and D6
for correction's 201 body and version Location.
The placeholder remains disabled for API writes in every environment;
minimal drafts can be captured without a service/checklist pair until the real catalog is approved.
Material/photo arrays in returned versions are ordered by item/file ID ascending.

## Fixed versioned catalog and material selector

`GET /service-sheet-options?limit=20&offset=0&q=ART` returns 200. `q` applies only to materials:
trimmed nonblank text, max 100 characters, literal case-insensitive substring of code OR name.
Catalog entries are fixed in code, changed by deployment, never a business CRUD endpoint.
Each service type identifies its checklist version; persist the pair and answers per version.
Retain old definitions for historical rendering and saved drafts; never reinterpret old answers
against a new checklist. Changing type/version in a draft requires an explicit pair and a new
answer set. Corrections initially retain their predecessor's catalog pair.

For an isolated demonstration, set `SERVICE_SHEET_DEMO_CATALOG=true` before `yarn start`
from the built checkout. The catalog loads at process startup and uses the exact types,
labels, checklist versions and required answers in the [trial fixture](../test/fixtures/service-sheet-trial-catalog.json).
These two `(prueba)` types appear in options and are accepted by the existing draft and
submission validators. Standard assignment, evidence and applicable labor-rate rules still
apply. Unset the variable and restart to restore the default disabled placeholder.
Turning it off preserves stored IDs, answers and approved history. A correction still copies
the prior pair into its new draft. Keep the demo catalog enabled in the demo instance while
editing or submitting drafts that use these types.

No explicit service-type catalog was found in the reviewed repo, FE #21 or prototype.
Prototype job names (e.g. “Mantención cámara de frío”) are job examples, not an approved type enum.
`PLACEHOLDER_SERVICE_TYPE_1` below must be replaced after question 1 is answered.
The three checklist labels **do** exist in prototipo FYAG, `js/app.js:128`
(`checkLabels`), required in `sheetForm` at line 140; API IDs/version/type mapping are proposals.

| Proposed checklist ID | Exact source UI label | Source |
| --- | --- | --- |
| `safety` | Revisé las condiciones de seguridad | `js/app.js:128`, first `checkLabels` entry |
| `operation` | Comprobé el funcionamiento del equipo | `js/app.js:128`, second entry |
| `cleanup` | Dejé el área de trabajo limpia | `js/app.js:128`, third entry |

Illustrative options response (one matching active, fictitious item):

```json
{
  "catalogVersion":1,
  "serviceTypes":[{"id":"PLACEHOLDER_SERVICE_TYPE_1","label":"PLACEHOLDER_SERVICE_TYPE_1",
    "checklistVersion":1,"checklist":[
      {"id":"safety","label":"Revisé las condiciones de seguridad","required":true},
      {"id":"operation","label":"Comprobé el funcionamiento del equipo","required":true},
      {"id":"cleanup","label":"Dejé el área de trabajo limpia","required":true}]}],
  "materials":{"items":[{"id":102,"itemCode":"ART-002","name":"Tubo de cobre demo","unit":"M"}],
    "total":1,"limit":20,"offset":0}
}
```

Options additionally expose `units:["UN","M"]` and `enabledInProduction:false` on the
placeholder service type; it remains unavailable for API writes in every environment.
Only the materials subcollection is paginated; types/checklists are always complete.
Defaults/ranges: `limit=20` (1–100), `offset=0` (0–2147483647), decimal digit strings, single occurrence.
Materials are active items ordered by `name ASC,id ASC`, with count/rows in one snapshot.
Return exactly `{id,itemCode,name,unit}`; omit prices, costs, balances and warehouse details.
This **new D6 projection** authorizes technician selection; calling `/items` or inventory still
returns their existing 403 (`src/items/items.service.ts`). Do not broaden those endpoints.
`UN`/`M` come from `src/items/item-input.ts`; the fictitious item comes from the items contract.

## Routes and JSON

| Request | Input | Success |
| --- | --- | --- |
| `POST /jobs/:jobId/service-sheets` | Optional draft fields; `{}` is valid; idempotency key | 201 Sheet; `Location: /api/service-sheets/:id` |
| `GET /jobs/:jobId/service-sheets` | Only `limit`, `offset` | 200 `{items,total,limit,offset}` |
| `GET /service-sheets/:id` | No query/body | 200 Sheet with current version/history IDs |
| `PATCH /service-sheets/:id` | `expectedVersion` plus at least one draft field | 200 Sheet |
| `POST /service-sheets/:id/submit` | Exactly `{expectedVersion}`; idempotency key | 200 approved Sheet |
| `POST /service-sheets/:id/corrections` | Exactly `{expectedVersion}`; idempotency key | 201 Sheet; `Location: /api/service-sheets/:id/versions/:versionId` |
| `GET /service-sheets/:id/versions/:versionId` | No query/body | 200 Version (including preserved predecessors) |
| `GET /service-sheets/:id/versions/:versionId/evidence` | No query/body | 200 saved evidence metadata |

List uses the pagination defaults/ranges above, `createdAt DESC,id DESC` for logical sheets,
one repeatable-read snapshot, and summaries with exactly
`{id,jobId,author,version,currentVersionId,status,createdAt,updatedAt}`; status derives from current.
Empty/beyond-end pages return `items:[]` and the full scoped total, never historical versions.
`author` is `{id,displayName}` from the account, without username or credentials.

The evidence route returns `{sheetId,versionId,revision,photos,signature}` for current and historical
versions. `revision` is the logical sheet version in the same snapshot as the evidence. A client
editing a current draft can compare it with the parent sheet before using the selection. `photos`
contains the saved, available photos ordered by ID. `signature` contains the saved, available file
or `null`. Each object uses the existing [Files metadata view](files-api-contract.md).

The existing D6 session, job assignment and ownership checks authorize this read. Files must match
the version, job and sheet author. Deleted files and files left bound after deselection are omitted.
The client can compare the saved IDs on the Version with the returned metadata to identify deleted
evidence and let the technician update the selection. File content still uses the authenticated
`GET /api/files/:id/content` route.

Create a minimal draft with `POST /api/jobs/31/service-sheets`, the transport headers above and
`Idempotency-Key: 84e4fa68-8067-435d-8a3e-a29056100ec7`, body `{}`. Example 201 Sheet:

```json
{
  "id":71,"jobId":31,"author":{"id":41,"displayName":"Técnica Demo"},
  "version":1,"currentVersionId":501,"versionIds":[501],
  "createdAt":"2026-12-11T12:00:00.123456Z","updatedAt":"2026-12-11T12:00:00.123456Z",
  "currentVersion":{
    "id":501,"sheetId":71,"number":1,"replacesVersionId":null,"status":"draft",
    "serviceTypeId":null,"checklistVersion":null,"answers":[],"description":null,"hours":null,
    "materials":[],"photoFileIds":[],"signatureFileId":null,
    "createdAt":"2026-12-11T12:00:00.123456Z","updatedAt":"2026-12-11T12:00:00.123456Z",
    "submittedAt":null,"approvedAt":null,"approvalOrigin":null
  }
}
```

`currentVersion` is the complete Version shape returned by the historical route. Reads use one
transaction for scope/payload; nullable fields stay present. `versionIds` sorts by number ASC.
After B5 uploads/linking, `PATCH /api/service-sheets/71` can send:

```json
{
  "expectedVersion":1,"serviceTypeId":"PLACEHOLDER_SERVICE_TYPE_1","checklistVersion":1,
  "answers":[{"itemId":"safety","checked":true},{"itemId":"operation","checked":true},
    {"itemId":"cleanup","checked":true}],
  "description":"Revisión ficticia del equipo y limpieza del área.","hours":"3.000",
  "materials":[{"itemId":102,"unit":"M","quantity":"2.000"}],
  "photoFileIds":[801,802,803],"signatureFileId":804
}
```

200 returns the same Sheet shape with these fields stored, logical `version:2` and new
`updatedAt` on the sheet/draft; other fields stay unchanged. Submit with a **new** UUID key
and `{"expectedVersion":2}`. Its 200 returns that Sheet with `version:3`, current status
`approved`, `submittedAt`/`approvedAt`/both `updatedAt` values set to, for example,
`2026-12-11T12:10:00.654321Z`, and `approvalOrigin:"automatic"`. It remains version ID 501.
GET reloads the same stored result; file content is read only via authenticated B5 paths.

Correct with another UUID and `{"expectedVersion":3}`. Its 201 returns the Sheet with
`version:4`, `currentVersionId:502`, `versionIds:[501,502]`; Version 502 has `number:2`,
`replacesVersionId:501`, `status:"draft"`, copied fields, empty photos/null signature and null
submission/approval fields, plus its own server timestamps. GET version 501 still returns
the original approved 3-hour payload. PATCH 502 via the logical sheet, then submit its current
revision to approve, for example, `"4.000"` hours with new file IDs.

## Draft and submission validation

Creation defaults omitted scalar fields to null and collections to `[]`. PATCH omission
preserves values; supplied arrays replace whole arrays. Null clears only nullable scalars;
empty/whitespace description normalizes to null. Type/checklist are both null or both a known
pair; clearing the pair requires empty answers. Reject unknown catalog/checklist IDs, unknown
answer IDs, duplicate answer/material/photo IDs, invalid JSON types and malformed decimals
even in drafts. Answers are exactly `{itemId,checked:boolean}`; missing/false answers are draftable.

Hours/quantities are unsigned decimal **strings**, no exponent/comma/sign, at most 15 integer
and 3 fractional digits; return three fractional digits without floating-point conversion
(D12 `numeric(18,3)`). A draft may omit hours or store zero. Submit requires non-null hours;
zero is representable under D12 and does not satisfy D12's positive-cost closure condition.
Business minimum/maximum/step remain question 3; do not silently enforce the prototype's values.
Description is trimmed, permits line breaks but no other control characters; submit requires
nonblank text. Additional business length limits remain question 4; the transport cap still applies.

Material lines are exactly `{itemId,unit,quantity}`: existing active item, matching current unit,
strictly positive quantity, unique item ID. Validate item/unit under item locks after the job lock
on writes (including copied correction lines) and recheck at submit. Retain item FK and declared unit/quantity in the immutable payload;
subsequent catalog edits never rewrite it. No prices or inventory movement IDs are accepted.
Empty materials are valid, including at submit. This is a declaration, not delivery or costing:
never call inventory mutations, reserve/decrement stock or add declarations to D12 material cost.

Submit requires a known service/checklist pair, every required checklist item checked true,
description, hours, **at least three distinct valid photo IDs**, and one valid signature file ID.
All evidence must be active, uploaded by this sheet's author, on this job and linked to this
concrete version. Photos must have B5 `kind:"photo"` and `before`/`during`/`after` slots;
PDFs and signature files never count. A signature must have `kind/slot:"signature"`, valid
stored PNG/WebP bytes under B5 rules; a name/checkbox alone is insufficient. No image AI or
legal identity verification is implied. Distinctness is by file ID, not visual content.
Three photos need no distribution across stages until question 2 is decided (CP-43 illustrates
one per stage; FE #21 requires only three). Corrections cannot reuse predecessor files/signature.

Also require a global `labor_rates` row with greatest `effective_from <= approvedAt`.
Gerencia must create the first rate through D12; no seed/fallback or prototype $15,000 rate.
Serialize approval with rate creation using its existing advisory lock `(1796083200,1)`,
then sample one database instant **after waits** for approval and selection. Preserve PostgreSQL
microseconds through DTOs/ports; do not round through JS Date milliseconds. Future rates cannot
repair a missing historical rate; no applicable row gives 409 `LABOR_RATE_NOT_CONFIGURED`.
No per-sheet price snapshot/capture hook is introduced; D12 selects the immutable historical rate.

## Files, atomicity and closure concurrency

B5 uploads still accept `uploadId` multipart, not `Idempotency-Key` or `sheetId`.
Create a draft, upload evidence for its job (or link an own unattached file using B5), then
save selected IDs. D6 binds previously unbound `files.sheet_id` to **version ID**, never logical
sheet ID; `File.sheetId` retains that meaning if the DTO name is kept. Add a restrictive version
FK and database-enforced same-job consistency. Existing file context cannot move/unlink.
Deselecting a draft file does not clear its version context; it may be author-deleted while
unapproved, but cannot be reused by another version. Revalidate selected IDs at submission.

`requireUsableFiles(manager,actor,jobId,fileIds)` and
`markFilesImmutable(manager,fileIds,approvedAt)` are available on `FilesService` (D4).
Both require the caller’s active transaction; `approvedAt` is a database timestamp string to
preserve microseconds. Repeating the same freeze instant is a no-op; changing it gives `FILE_IMMUTABLE`.
The first locks storage keys then reloads/locks file rows, checking ownership/scope/context/deletion,
kind/slot, and stored object existence/type/size/integrity using B5 processing/storage rules.
The D6 caller additionally validates/binds the target version; another version is rejected.
Invalid/inaccessible evidence uses internal `fileIds.N/OUT_OF_RANGE`, mapped by D6 to
`photoFileIds.N` or `signatureFileId`; any accessible frozen evidence gives `FILE_IMMUTABLE`.
The second freezes only the validated selected evidence, setting `immutable_at = approvedAt`
inside the caller transaction. It cannot clear/change an existing immutable timestamp.

All D6 mutations run in one PostgreSQL transaction with shared authorization locks first, actor/key
receipt lock for POSTs, then `jobs FOR UPDATE`, logical sheet/version, sorted item locks,
file key/row locks in B5 order; rate lock precedes sampling approval time. Use the supplied
manager throughout; never acquire new account locks after business locks. Revalidate held
session/account and current assignment after waits/storage checks and before writes/commit.
Scope is checked before closed status. Reject `finalizada` with `JOB_CLOSED`, even for PATCH
no-ops. D12 closes under the same job lock: if D6 wins, closure sees its new current facts;
if closure wins, D6 makes no change. D3 assignment/client updates serialize on that row too.

Approval state/time/origin, evidence bindings/immutability, logical revision, idempotency receipt
and audit outbox commit or roll back together. Missing objects or outbox failure never approve
partially. Objects are uploaded beforehand; R2 is not part of a distributed transaction.
Coordinate delete/cleanup through B5 key/row locks; a failed submit leaves prior draft saves intact.

**Required Files privacy extension:** for non-null `sheet_id`, resolve version → logical sheet
and enforce technician assignment **and author**, supervisor assignment, or management read scope.
Apply before storage access to detail, content, job list/count, mutation and upload replay.
Two technicians assigned to the same job cannot read each other's sheet files by ID/copied path.
Files without `sheet_id` keep B5's job-level rules; do not infer authorship restrictions for them.
Approved/history attachments remain private and immutable (`FILE_IMMUTABLE` on mutation).

## Concurrency and retries

`expectedVersion` is a required positive JSON integer (max 2147483647) on PATCH/submit/correct;
compare to the **logical sheet revision**, not version ID/number. Effective PATCH, submit and
correction increment once. A normalized PATCH no-op preserves revision/time and emits no event,
but still checks expected revision. Stale values give 409 `VERSION_CONFLICT`; refetch and let
the user reconcile. PATCH never silently overwrites approved content (`SHEET_IMMUTABLE`).
Correcting a current draft gives `SHEET_NOT_APPROVED`; submitting approved content with a new
key gives `SHEET_IMMUTABLE` after the revision check.

Create/submit/correct require `Idempotency-Key`, a UUID normalized lowercase. Scope receipts
by actor/key; fingerprint method + concrete path + canonical complete JSON (including
expectedVersion; object key order irrelevant, array order significant). Same key with a
different path/payload gives 409 `IDEMPOTENCY_KEY_REUSED`. Lock absent receipts too.
After session/role and original-resource scope checks, a matching receipt replays original
status/body/Location before expectedVersion/state checks, including after correction/closure.
It performs no new writes or events and never restores lost assignment access.
Failures consume no key. Commit receipt with domain/outbox; retain it with sheet history.
For timeouts/double clicks, retain the same key/body; after a validation failure edit then retry.
PATCH has no receipt: after an uncertain response GET current data before deciding to save again.
Missing/malformed keys use `VALIDATION_FAILED`, field `Idempotency-Key`, `REQUIRED`/`INVALID_FORMAT`.

## Audit and D12 integration

Extend `src/audit/audit-event.ts`, filter allowlists and both history-view switches for
`module:"service_sheets"`, `entity:"service_sheet"`, logical `recordId`, `outcome:"success"`:

| Action | Actor | Exact safe details |
| --- | --- | --- |
| `service_sheet.create` | User author | `{jobId,versionId}` |
| `service_sheet.update` | User author | `{jobId,versionId,versionBefore,versionAfter}` |
| `service_sheet.correct` | User author | `{jobId,versionId,replacesVersionId}` |
| `service_sheet.submit` | User author | `{jobId,versionId}` |
| `service_sheet.approve` | `{kind:"system"}` (UI: Sistema) | `{jobId,versionId,submissionEventId}` |

Use UUIDv4 event IDs and server UTC time. Submit/automatic approval emit two linked events in
the same outbox transaction; preserve technician author/origin/time in domain, never invent
a System account. No names, signatures/photos, bytes, URLs, hours, materials, prices, description,
free text, credentials or payload snapshots in events. D15 projects the safe details, sheet
record (null label), related job reference and System actor; history remains management-only.
Reads, failures, conflicts, no-ops and replays emit no successful D6 event. Mongo downtime does
not undo a committed write; the existing outbox worker retries/deduplicates by event ID.
New file-version bindings also emit B5 `file.attach` with `{jobId,sheetId:versionId,slot}` atomically.

Register real production implementations of both tokens in `src/costing/costing-ports.ts`
through `CostingModule.register(...)`; test overrides alone do not integrate D6.
Both methods use **exactly the caller's EntityManager/transaction** for all reads:

| Port/method | Available result and semantics |
| --- | --- |
| `ApprovedLaborPort.currentApproved(jobId,manager)` | `{status:"available",data:[{sheetKey:"71",versionKey:"501",approvedAt:"2026-12-11T12:10:00.654321Z",hours:"3.000"}]}`; only current approved versions of this job, one per logical sheet. Stable opaque keys are decimal IDs as strings (1–128 chars); hours nonnegative, max 15 integer/3 fractional digits; preserve exact approval instant and referenced versions. |
| `SheetClosureFactsPort.facts(jobId,manager)` | `{status:"available",data:{approvedSignedCount:1,pendingCount:0,observedCount:0}}`; count current approved versions with valid frozen signature; current drafts are pending; observed is a real zero because no such state exists. |

A job without sheets returns available `[]` and zero counts, not `NOT_INTEGRATED`.
Provider/schema/database failures propagate; do not fabricate zero or deduplicate bad results.
An approved sheet → current correction draft → approved correction contributes **1 → 0 → 1**
labor rows (3h → 0h → 4h), never 7h or “last approved” fallback. Facts similarly go
`(1,0,0) → (0,1,0) → (1,0,0)`. Drafts block closure; approval never closes a job.
D8 budget and D10 collections stay separate `NOT_INTEGRATED` sources until their own adapters.
D12 still requires positive labor/material **costs** and no pending inventory reversals;
materials > 0 for closure is the approved interim assumption, pending FYAG confirmation.
Sheet material declarations cannot satisfy it; see [D12 guidance](job-costing-api-contract.md#integration-status-and-dashboard-guidance-d13d14).

## Stable errors and Spanish UI mapping

Errors use `{code}` only; validation adds `details:[{field,code}]`, never submitted values,
PII, SQL/R2 diagnostics or raw messages. Use existing detail codes `REQUIRED`, `INVALID_TYPE`,
`INVALID_FORMAT`, `OUT_OF_RANGE`, `DUPLICATE`, `UNEXPECTED_PARAMETER`. Paths use zero-based
indices, e.g. `answers.0.checked`, `materials.0.unit`, `photoFileIds.1`, `expectedVersion`;
unknown keys identify the containing object. Invalid/inaccessible evidence is field
`OUT_OF_RANGE` without revealing ownership; duplicates identify the later index.
Example: `{"code":"VALIDATION_FAILED","details":[{"field":"signatureFileId","code":"REQUIRED"}]}`.

| HTTP/code | Spanish UI message |
| --- | --- |
| 400 `VALIDATION_FAILED` | Revisa los campos indicados antes de enviar. |
| 400 `BAD_REQUEST` | La solicitud no tiene un formato válido. |
| 401 `SESSION_REQUIRED` | Tu sesión terminó. Inicia sesión de nuevo. |
| 403 `FORBIDDEN` | Tu perfil no tiene permiso para realizar esta acción. |
| 403 `REQUEST_ORIGIN_REJECTED` | Abre Omega desde su dirección habitual e inténtalo de nuevo. |
| 404 `NOT_FOUND` | La hoja, obra o evidencia no está disponible. |
| 409 `VERSION_CONFLICT` | La hoja cambió. Actualiza los datos y revisa los cambios. |
| 409 `JOB_CLOSED` | La obra está finalizada y no admite cambios de hojas. |
| 409 `IDEMPOTENCY_KEY_REUSED` | La operación ya se usó con otros datos. Revisa la hoja antes de continuar. |
| 409 `SHEET_IMMUTABLE` (new) | La hoja aprobada está protegida. Crea una corrección. |
| 409 `SHEET_NOT_APPROVED` (new) | Continúa el borrador actual antes de crear otra corrección. |
| 409 `FILE_IMMUTABLE` | La evidencia aprobada no se puede modificar ni reutilizar. |
| 409 `LABOR_RATE_NOT_CONFIGURED` (new D6 use) | Falta una tarifa aplicable. Solicita a Gerencia que la configure. |
| 413 `PAYLOAD_TOO_LARGE` | La solicitud supera el tamaño permitido. |
| 415 `UNSUPPORTED_MEDIA_TYPE` | Envía la solicitud en formato JSON. |
| 503 `STORAGE_NOT_CONFIGURED`, `STORAGE_UNAVAILABLE` | No se pudo verificar la evidencia almacenada. Inténtalo más tarde. |
| 500 `INTERNAL_ERROR` / unknown or no response | No pudimos completar la operación. Revisa la conexión y vuelve a intentarlo. |

At submit, `photoFileIds/OUT_OF_RANGE` for fewer than three maps to “Agrega al menos tres fotos
válidas”; `signatureFileId/REQUIRED` maps to “Agrega la firma del cliente”; missing checklist
answers use `REQUIRED`, unchecked required answers `OUT_OF_RANGE`. Keep the draft on rejection;
401 clears protected forms/session state. Never display unrecognized server diagnostics.

## Acceptance evidence to produce

Use [V1 CP-41–CP-49](mvp-v1-test-data-and-cases.md#cp-41--hoja-con-dos-fotos) with real D6:
two photos/no signature remain drafts; complete submission approves once without stock changes;
correction preserves original and needs new evidence/signature; failed third upload cannot approve.
Test all six roles and two technicians on the **same** job, lost assignment, direct Files paths,
scoped totals/history/replays, stale revisions, missing rate/object, outbox rollback, concurrent
same/different keys and uncertain response replay. Exercise both lock orders against D12 closure,
assignment/client updates, rate creation and file deletion/cleanup; assert 1→0→1 real adapter rows.
These are implementation acceptance requirements, not tests executed by this documentation PR.

## Open questions for Kesia / FYAG

1. Supply the actual service-type IDs/Spanish labels and type → checklist mapping. Replace
   `PLACEHOLDER_SERVICE_TYPE_1`; confirm the three sourced prototype checklist labels/required flags.
   No placeholder may be enabled as a production business choice.
2. Must the three photos include one per `before`/`during`/`after` stage? Is distinct file ID
   sufficient, or is content deduplication required? Until decided, FE #21's three-ID rule applies.
3. Confirm business hour limits/zero/step and any daily aggregate limit. Prototype `sheetIssue`
   (`js/app.js:132`) uses 0.5–16 in half-hour steps; D12 supports three decimals/nonnegative hours.
   This contract preserves D12 representation without adopting that unapproved business limit.
4. Confirm description length (prototype 8–1200, `js/app.js:131,140`) and whether signer name/
   consent must accompany the required B5 signature file (prototype name 3–100 and optional trace,
   `js/app.js:134,142`). Current D6 requires the stored signature, not the demo's name-only fallback.
5. Confirm per-version evidence/material-line limits beyond B5/100 KiB, whether `UN` quantities
   must be whole numbers (prototype `js/app.js:147`), and treatment of deactivated declared items.
   Pending confirmation: decimal positive quantities, active items on save/submit, preserved history.
6. Confirm labor-only jobs: Francisco's decision 14 retains **positive ledger material cost**
   for D12 closure as an assumption pending FYAG. Empty sheet declarations remain valid; allowing
   closure with zero materials requires an explicit D12 rule/contract/test change.
