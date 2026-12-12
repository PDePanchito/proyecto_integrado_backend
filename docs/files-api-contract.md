# Files API contract (MVP-B5)

Reference for the implemented B5 Files API and its D3 job scope and D6 sheet integration.
The [D6 contract](service-sheets-api-contract.md) owns draft evidence selection, submission,
approval and correction history. The inventory evidence FK protects referenced files. Inventory
evidence has no HTTP workflow in this contract. Authentication follows the
[login/session contract](login-session-contract.md).

## Transport and session

Serve `/api` through the frontend's same-origin proxy. Use the existing
`__Host-omega_session` cookie with `credentials: "same-origin"`; never read or store the
session JWT in JavaScript. Preserve Origin, Cookie and Set-Cookie at the proxy.
Every file response, including errors, has `Cache-Control: no-store`.

All mutations require the exact configured `FRONTEND_ORIGIN` as Origin and
`X-Omega-Request: 1`, checked through the shared `requestOrigin()` helper. Uploads use
`multipart/form-data` with a boundary; let the browser set that Content-Type for FormData.
Links and deletion require `application/json` (a charset parameter is accepted).
The JSON parser remains limited to 100 KiB. GET requests have no body and need no mutation
headers. Only the list accepts query parameters; other queries and GET bodies are rejected.

Session and role checks run before file parsing, IDs, queries or object access. Missing,
invalid, expired or revoked sessions and deactivated accounts give 401 `SESSION_REQUIRED`.
The session role is `roleAtLogin`; requests never extend idle activity. Transactions revalidate
the session/account before completion, including after processing/storage waits. Use the
explicit auth activity endpoint for user activity.

## Endpoints

| Request | Input | Success |
| --- | --- | --- |
| `POST /api/files` | Multipart: exactly one binary `file`; required `uploadId`, `slot`; optional `jobId` | 201 File; `Location: /api/files/:id` |
| `GET /api/files/:id` | No query or body | 200 File |
| `GET /api/files/:id/content` | No query or body | 200 authenticated content stream |
| `GET /api/files` | Required `jobId`; optional `limit`, `offset`; no body | 200 `{items,total,limit,offset}` |
| `POST /api/files/:id/links` | JSON `{"jobId":31}` only; no query | 200 File; `Location: /api/files/:id` |
| `DELETE /api/files/:id` | JSON `{}` only; no query | 204, no body |

Only upload and link responses carry Location. The numeric example is fictitious.
Path IDs are positive PostgreSQL integers, 1–2147483647, without leading zeros; malformed,
unknown, deleted or inaccessible IDs return the same 404 `NOT_FOUND` after role authorization.

The list returns active files for the authorized job, including any sheet-associated files;
it has no sheet filter. It orders by `createdAt DESC, id DESC`. `limit` defaults to 20 and accepts
1–100; `offset` defaults to 0 and accepts 0–2147483647. An offset beyond the result returns an
empty `items` array with the full `total`. There is no list of unattached files; use their IDs.

## File DTO

Every File has exactly these read-only fields. Nullable fields remain present as null.
The server records authorship and timestamps; content and authorship cannot be replaced.

| Field | Type and meaning |
| --- | --- |
| `id` | Positive integer file ID. |
| `kind` | `photo`, `signature` or `document`, derived from the slot. |
| `slot` | `before`, `during`, `after`, `signature` or `document`. |
| `jobId` | Positive integer or null for an unattached file. |
| `sheetId` | Positive ID of the concrete `service_sheet_versions` row after D6 binding, or null. B5 uploads set null. |
| `contentType` | Stored MIME: `image/jpeg`, `image/png`, `image/webp` or `application/pdf`. |
| `byteSize` | Stored byte length, after any photo processing. |
| `checksumSha256` | Lowercase 64-character SHA-256 of the stored bytes. |
| `uploadedBy` | Integer account ID of the author. |
| `createdAt` | ISO 8601 UTC timestamp. |
| `immutableAt` | ISO 8601 UTC approval timestamp after D6 freezes selected evidence, or null. B5 uploads set null. |

There is no `storageKey`, bucket, original filename, download token or URL field. The client
constructs the relative `/api/files/:id/content` path from `id`. No route redirects to R2 or
returns a public URL or signed URL. A copied API path has no independent expiry or authority:
every access requires a current session and permissions.

Content is opened only after authorization. A successful stream has the stored Content-Type
and Content-Length, `X-Content-Type-Options: nosniff`, and `Content-Disposition: inline` for
images or `attachment; filename="file-<id>.pdf"` for documents. Client disconnection cancels
the read. The server checks object metadata before streaming and byte length/SHA-256 while
streaming. A preflight storage failure gives 503; failure or integrity mismatch after headers
closes the connection. Clients must treat an interrupted download as failed.

## Permissions and job scope

| Role | Read associated file / list job | Read unattached file | Upload | Link / delete |
| --- | --- | --- | --- | --- |
| `technician` | Accessible jobs only | Own only | Unattached, or accessible open job | Own only; associated files also require job scope |
| `supervisor` | Supervised jobs only | Own only, if one exists | 403 | 403 |
| `management` | All existing jobs | Own only, if one exists | 403 | 403 |
| `finance` | 404 | 404 | 404 | 404 |
| `warehouse` | 404 | 404 | 404 | 404 |
| `reader` | 404 | 404 | 404 | 404 |

The three excluded roles receive 404 before inspecting IDs or payloads. Management's global
read access applies to associated files; it does not reveal another author's unattached file.
An allowed technician trying to mutate another author's file gets 404.

The internal D3 hook is `WorkAccessPort`, injected with `WORK_ACCESS_PORT`:

```ts
type WorkActor = { id: number; role: AccountRole };
canAccessWork(actor: WorkActor, jobId: number, manager: EntityManager): Promise<boolean>;
```

The **current production provider**, `src/jobs/default-work-access.ts` (D3, PR #35), uses the
caller's transaction to check an existing job and active account. Management has global job
scope; technicians/supervisors need a matching current assignment (`unassigned_at IS NULL`).
Unassignment revokes scope; closure preserves scoped reads. There is no HTTP scope override.
Excluded roles never reach this port. D6 additionally requires sheet authorship for technician
access to version-linked files. [D6 transport and access](service-sheets-api-contract.md#transport-and-access)

Job status is checked separately. `finalizada` blocks new associated uploads and new links
with 409 `JOB_CLOSED`; existing files remain readable with scope. Job closure does not itself
make files immutable: an author can still delete an accessible, unapproved file on a closed job.
A successful upload replay creates nothing, and an existing same-job link remains a no-op
even after closure (unless immutable).

## Inputs, processing and limits

| Input | Validation |
| --- | --- |
| `file` | Exactly one multipart binary field with this name. Missing gives `file/REQUIRED`; empty bytes give `file/INVALID_FORMAT`. |
| `uploadId` | Required UUID string, normalized to lowercase; scoped to the actor. |
| `slot` | Required exact enum. `before`/`during`/`after` derive `photo`; other slots derive their matching kind. |
| Multipart `jobId` | Optional decimal digit string, integer range 1–2147483647; omission creates an unattached file. |
| JSON `jobId` | Required positive JSON integer, maximum 2147483647; strings and null are rejected. |
| List query numbers | Decimal digit strings within the documented ranges. Repeated values are rejected. |

Objects are strict. Unknown/repeated multipart fields, additional binary fields, unexpected
query/body keys and client-supplied metadata are rejected. In particular `kind`, `sheetId`,
`immutableAt`, author and checksum are not HTTP inputs. A correction requires a new file.

| Aspect | Implemented behavior |
| --- | --- |
| Input size | At most 8 MiB (8,388,608 bytes) per file. |
| Multipart bounds | Envelope at most 8 MiB + 16 KiB, streamed counting independent of Content-Length; parser caps 8 text fields, 10 parts, 100 bytes per text value and 30 bytes per field name. The accepted schema still permits only its named fields and one file. Parsing times out after 30 seconds. |
| Detection | Magic bytes and structure determine acceptance; filename extension and declared part MIME do not establish the format. |
| Photos | Static JPEG/PNG/WebP, fully decoded by `sharp`. JPEG without orientation/metadata, at most 900 px on the longer side and 2 MiB, retains its bytes. Other accepted photos normalize orientation, resize without enlargement to at most 900 px, flatten transparency on white, strip metadata and become JPEG quality 70. |
| Stored photos | Maximum 2 MiB (2,097,152 bytes); reject if still larger after processing. No repeated quality reduction. |
| Signatures | Static PNG/WebP, fully decoded, original bytes preserved without resize or JPEG conversion; at most 8 MiB. JPEG signatures are unsupported. |
| Documents | PDF header and basic object/xref/trailer structure checked; original bytes preserved without recompression; at most 8 MiB. This is not a full PDF renderer or content sanitizer. |
| Image safety | Reject animation, truncation, decode failure and more than 40 million pixels. Image processing timeout is 10 seconds. |
| Concurrency | At most four accepted multipart requests in flight and two simultaneous image processors per process; saturation gives `FILE_PROCESSING_BUSY`. Storage operations have 30-second deadlines. |
| Counts | At most 10 active unattached files per author and 10 active job files with no sheet per job, checked under locks. Deleted files do not count. There is no sheet-level upload/capacity API yet. |

The frontend may prepare photos at 900 px and JPEG quality 0.7; server validation always runs.
B5 enforces no three-photo minimum and no mandatory signature. D6 owns sheet completeness.

## Idempotency, linking and failures

Use the same `uploadId` for retries after timeouts or double clicks. It is independent of
`X-Omega-Request`; this API does not require an `Idempotency-Key` header. Input validation
still applies on replay. After that, the actor/UUID and SHA-256 of **received, unprocessed**
bytes identify the upload:

- Same actor, UUID and bytes: replay 201, the initial File snapshot and original Location,
  without another object, row or success event. Other valid fields on a retry do not change
  the original operation. The snapshot can still show null `jobId` after a later link;
  use GET for current metadata.
- Same actor/UUID with different bytes: 409 `IDEMPOTENCY_KEY_REUSED`.
- Failed upload: no receipt is consumed; retry can reuse the UUID.
- Replay rechecks access to the original file. Deleted or now inaccessible files return 404;
  a receipt never bypasses authorization.

An upload writes the object before committing metadata, receipt and outbox events in one
PostgreSQL transaction. Nothing usable is returned before commit. A known rollback compensates
the object write. After an uncertain commit, the service checks committed receipt/file state
before deleting; inability to confirm leaves cleanup to retry safely. PostgreSQL query failure
is never interpreted as proof that an object is unreferenced.

Linking is author-only, requires source/target scope and an open target with capacity, and checks
the object exists with matching size/type. An unattached file can acquire one job; it cannot move
to another job. Repeating the same link returns 200 and current File without another event.
An immutable file gives `FILE_IMMUTABLE` even for a same-job link; another job otherwise gives
`FILE_ALREADY_ATTACHED`. There is no unlink or content replacement endpoint.

## Deletion, retention and D6

Deletion is logical. It requires the technician author and, if associated, job scope. Immutable
files give 409 `FILE_IMMUTABLE`; any `inventory_evidence_links.attachment_id` reference gives
409 `FILE_IN_USE`. This real nullable FK references `files(id)` with `ON DELETE RESTRICT`;
the service additionally protects against logical deletion. Inventory evidence HTTP is still
absent, and `warehouse` retains 404 on file routes; see the
[inventory extension rules](inventory-api-contract.md#extension-rules).

After deletion, detail/content return 404 and lists exclude the file; a repeated DELETE returns
404. Rows and upload receipts remain as history. Content, authorship and creation metadata
cannot change; database triggers prevent physical row deletion, restoration, context replacement
and changes to approved files.

`FilesCleanupWorker` runs at startup and hourly when database configuration enables it, without
overlapping sweeps. Unattached, unapproved files without inventory references expire at age
24 hours, receive logical deletion and a system audit event, then become eligible for object
removal after that commit. Author-deleted objects remain for 24 hours from deletion. Unreferenced
objects in the managed `b5/` prefix can be removed at age 24 hours after key locking and a fresh
successful database check. Attached/approved/referenced active files do not expire. Storage
failures retry on later sweeps; physical deletion is acknowledged only after success. Without
configured storage, logical orphan expiry can still run but physical cleanup remains inactive.
See the [manual V4 backup procedure](files-backup-v4.md).

D1 makes `sheet_id` reference a concrete `service_sheet_versions.id`, with a restrictive
composite FK enforcing the same job. `immutable_at` requires `sheet_id`, cannot coexist
with deletion and cannot be cleared or changed after approval. B5 HTTP uploads set neither.
D4 exposes `FilesService.requireUsableFiles(manager, actor, jobId, fileIds)` and
`markFilesImmutable(manager, fileIds, approvedAt)` for caller-owned active transactions;
`approvedAt` is a database timestamp string preserving microseconds. Key locks precede
sorted file row locks, after the caller's job/sheet/version/item locks. These hooks validate
ownership/scope/deletion, photo/signature kind/slot and stored bytes/type/size/checksum;
D6 validates the target version and selection-specific slot, then binds atomically with outbox.
Frozen evidence gives `FILE_IMMUTABLE`; an identical freeze instant is a no-op.
D4 PATCH allows incomplete evidence and replacement/deselection without clearing file context.
Direct Files reads/list/replay/mutations enforce technician sheet authorship as well as job scope.
The [D6 contract](service-sheets-api-contract.md#files-atomicity-and-closure-concurrency)
defines the D5 submission transaction that freezes the selected files and approves the version.

## Errors

Non-auth file errors have `{code}` only, with no `message`, request values, SDK diagnostics,
storage keys or traces. Validation alone adds `details`:

```json
{"code":"VALIDATION_FAILED","details":[{"field":"file","code":"INVALID_FORMAT"}]}
```

| HTTP | Code | Meaning |
| --- | --- | --- |
| 400 | `VALIDATION_FAILED` | Invalid input/query; see detail codes below. |
| 400 | `BAD_REQUEST` | Malformed JSON/multipart or interrupted/malformed upload transport. |
| 401 | `SESSION_REQUIRED` | Missing/invalid/expired/revoked session or inactive account. |
| 403 | `FORBIDDEN` | Supervisor/management mutation. |
| 403 | `REQUEST_ORIGIN_REJECTED` | Missing/incorrect Origin or request marker. |
| 404 | `NOT_FOUND` | Excluded role, invalid/absent/deleted file, wrong author for mutation, nonexistent/out-of-scope job or another author's unattached file. |
| 409 | `FILE_IMMUTABLE` | Approved file cannot be linked or deleted. |
| 409 | `FILE_LIMIT_REACHED` | Active author/job capacity reached. |
| 409 | `FILE_ALREADY_ATTACHED` | Attempt to link to another job. |
| 409 | `FILE_IN_USE` | Inventory evidence protects against logical deletion. |
| 409 | `JOB_CLOSED` | New associated upload/link to a finalized job. |
| 409 | `IDEMPOTENCY_KEY_REUSED` | Successful actor/UUID reused with different input bytes. |
| 413 | `PAYLOAD_TOO_LARGE` | File, processed photo, multipart field/envelope/parser count or JSON exceeds its bound. |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Wrong transport/encoding, unsupported magic bytes, or format incompatible with slot. |
| 503 | `STORAGE_NOT_CONFIGURED` | Operation needs storage but R2 is absent. |
| 503 | `STORAGE_UNAVAILABLE` | Storage failure/timeout or active metadata with missing/inconsistent object. |
| 503 | `FILE_PROCESSING_BUSY` | Multipart/image processing capacity exhausted. |
| 500 | `INTERNAL_ERROR` | Unexpected failure, including transactional persistence/outbox failure. |

Unsupported binary formats give 415; recognized but corrupt/animated/oversized-pixel images
and incoherent PDFs give `VALIDATION_FAILED`, `file/INVALID_FORMAT`. Size caps give 413.
Detail codes are `REQUIRED`, `INVALID_TYPE`, `UNEXPECTED_PARAMETER`, `INVALID_FORMAT`,
`OUT_OF_RANGE` and `DUPLICATE`. Fields include `file`, `uploadId`, `slot`, `jobId`, `query.jobId`,
`query.limit` and `query.offset`; unknown keys identify the containing `body` or `query`.
Choose UI feedback by stable status/code and preserve the upload UUID on uncertain outcomes.

## Audit and deployment

The shared transactional outbox emits `module: files`, `entity: file`, `recordId`,
`outcome: success` and these strict action details:

| Action | Details |
| --- | --- |
| `file.upload` | `kind`, `slot`, `contentType`, `byteSize`, nullable `jobId`, nullable `sheetId` |
| `file.attach` | `jobId`, nullable `sheetId`, `slot` |
| `file.delete` | Nullable `jobId`, nullable `sheetId`, `reason` (`author` or `orphan_expired`) |

Associated upload emits both upload and attach in the same transaction. User mutations use
the author actor; only orphan expiry uses a system actor. Reads, replays, rejected operations
and later physical object removal emit no additional success event. No bytes, filenames,
storage keys, URLs, credentials or tokens enter the audit payload. MongoDB downtime does not
fail committed HTTP writes; the existing worker retries the same event ID every five seconds
with backoff capped at five minutes and no discard.

Storage configuration uses only these names: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
`R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_ENDPOINT`, optional `R2_REGION` and `FILES_STORAGE`.
Region defaults internally to `auto`. Missing R2 uses `UnconfiguredFilesStorage`; partial or
invalid configuration fails startup with variable names only. Complete configuration performs
no R2 connection at startup. `FakeFilesStorage` is for tests/development and is rejected in
production/Render; absence of R2 alone does not select fake storage. File bytes persist only in
private R2, never Render disk or PostgreSQL binary columns. Review storage scope, private credentials,
quota and the [manual V4 backup procedure](files-backup-v4.md) before accepting real evidence. The
verification below concerns synthetic evidence.

## Integrated flows and verification

- **Job files.** From job detail, Gerencia, the assigned supervisor and assigned technicians can
  open **Fotos y archivos**. Technicians can explicitly upload one photo or PDF at a time on an
  open job. An uncertain upload can be retried with the same bytes and `uploadId` while the form
  remains mounted. Current metadata is paginated. Authenticated content opens in a separate
  tab, and delete is offered to the technician author for mutable files. The API still enforces
  job scope, author checks and inventory references. [Integrated job-file tests](https://github.com/PDePanchito/proyecto_integrado_frontend/blob/7c96889/app/features/files/job-files.test.tsx)
- **Sheet evidence.** The technician selects stored job photos and captures a signature separately
  from the job-file picker. Explicit draft save binds the selection to one version. The editor
  reads saved photo/signature metadata through `GET /api/service-sheets/:sheetId/versions/:versionId/evidence`.
  The history view uses authenticated content links for each version. Submission requires
  at least three distinct valid photos and a signature. Automatic approval freezes those files,
  and a correction starts with a fresh evidence selection while preserving the original version.
  The [B5 processing limits](#inputs-processing-and-limits) still apply, including the 8 MiB input
  cap, 2 MiB stored-photo cap, allowed formats and the limits for files without a sheet binding.
  [Backend PR #53](https://github.com/PDePanchito/proyecto_integrado_backend/pull/53) ·
  [Integrated evidence UI tests](https://github.com/PDePanchito/proyecto_integrado_frontend/blob/7c96889/app/features/sheets/sheet-evidence-ui.test.tsx)

| Evidence | Verified scope | Limit |
| --- | --- | --- |
| [Backend CI](https://github.com/PDePanchito/proyecto_integrado_backend/actions/runs/48995199556) | [Files HTTP](../test/postgres/files-http.test.mjs), [Files persistence](../test/postgres/files-persistence.test.mjs), [D6 HTTP](../test/postgres/service-sheets-http.test.mjs) and [outbox/cleanup](../test/postgres/files-audit-outbox.test.mjs) exercise strict upload limits, role/assignment and author boundaries, stream integrity, replay, rollback, frozen evidence and retention. | The suites use disposable databases and test storage. [Sheet-costing HTTP tests](../test/postgres/sheet-costing-http.test.mjs) exercise job closure in PostgreSQL. |
| [Published D6 API rehearsal](https://github.com/PDePanchito/proyecto_integrado_backend/issues/40#issuecomment-7655138482) | Synthetic linked evidence, rejection for insufficient photos or missing signature, unchanged drafts after rejected submissions, replay, automatic approval and correction with new evidence. | The rehearsal covers one job and its two approved versions. |
| [Published permissions and costs](https://github.com/PDePanchito/proyecto_integrado_backend/issues/16#issuecomment-7655296097) | Gerencia checked authenticated content for all eight frozen files in the two versions and matched each byte count and SHA-256. Bodega received 404 from Files and 403 from D6. Bodega and Técnico received 403 from D12 costs and rates. | The published QA job remained open. |

For [B3 A6](login-session-contract.md#integrated-acceptance-a6), finish the hosted same-origin
browser checks with separate authors, a same-job peer and an out-of-scope job, including direct
metadata/content after unassignment. Exercise real picker or camera, upload timeout/retry and
interrupted authenticated downloads on the supported devices. Keep evidence for the synthetic
role, revision and environment of each check.
