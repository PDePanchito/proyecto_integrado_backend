# MVP-B3 login and session contract

**Approved November 15, 2026.** Francisco owns the backend API and Kesia owns the frontend integration. [Backend issue #11](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11) · [Frontend integration #13](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/13)

## What FYAG already specified

| Source | Behavior both implementations must preserve |
| --- | --- |
| November design report, §§ 6.2–6.4, pp. 31–32 | Individual accounts, passwords of at least 15 characters stored with Argon2id, signed expiring JWTs, generic login failures and authorization on each request for both the operation and the record. Logout and deactivation invalidate access. Audit records exclude credentials and tokens. |
| Functional specification, Annex C, pp. 15 and 18 | Users sign in with individual credentials. Access depends on the assigned profile. Inactive sessions lock. |
| Omega backlog, HU-37 | Record rejected logins. After five consecutive incorrect attempts, the next attempt temporarily locks the account and alerts an administrator. |
| Omega backlog, HU-38 | Six profiles. A role change takes effect on the next login and is audited. Deactivation immediately removes access while preserving history. |
| Omega backlog, HU-39 | Idle expiry requires a new login, records the time and clears unfinished forms without saving or displaying partial data. |

## Approved decisions

| Decision | Approved default | Reason |
| --- | --- | --- |
| Login identifier | A unique, administrator-assigned username. Trim surrounding whitespace and match case-insensitively. Preserve the password exactly as entered. | Field staff can sign in without a company email address. |
| Session length | 30 minutes idle, 8 hours absolute from login. Reauthentication starts a fresh session. | Allows a work shift with an upper bound even during continuous use. |
| Temporary lock | 15 minutes from the sixth attempt. Alert Gerencia once per lock through a restricted in-app notification. | Keeps recovery predictable and gives administrators notice without an external delivery dependency. |
| Browser transport | One host-only, HTTP-only cookie carrying a signed JWT. The browser uses the app origin for the API. | Supports mobile, reloads and server-rendered routes without exposing a bearer token to JavaScript. |
| Revocation and devices | PostgreSQL tracks each login. Logout ends that browser session. Deactivation revokes all sessions, including those on other devices. | Independent device sessions support field work while preserving immediate revocation. |

## HTTP contract

Serve the browser API under the app origin at `/api`. In development, proxy this path to Nest. In production, the frontend host must forward it to the backend and preserve cookie headers. Hosted verification is tracked under [A6](#integrated-acceptance-a6). Every response below uses `Cache-Control: no-store`. Success bodies and validation errors use JSON. Dates are UTC ISO 8601 strings.

| Request | Success | Behavior |
| --- | --- | --- |
| `POST /api/auth/login` with the JSON below | `200`, session view and `Set-Cookie` | Verify credentials and create a fresh session ID. Revoke the previous session presented by this browser on successful replacement. |
| `GET /api/auth/session`, no body | `200`, session view | Load the current user and deadlines on initial navigation or reload. Reading session state leaves the idle deadline unchanged. |
| `POST /api/auth/session/activity`, no body | `200`, session view | Extend an active session on user interaction, including editing a long form. Cap the idle deadline at absolute expiry. |
| `POST /api/auth/accounts/:id/deactivate`, no body/query | `204`, empty body | Management deactivates any account while preserving the last active manager; finance deactivates other non-management accounts. Revoke all target sessions. |
| `POST /api/auth/accounts/:id/reactivate`, no body/query | `204`, empty body | Only management reactivates any account. An already active account is an unchanged, unaudited success. Require a fresh login; never restore revoked sessions. |
| `POST /api/auth/logout`, no body | `204`, empty body and cookie deletion | Revoke the current session before responding. Repeating logout, including after expiry, returns the same success. |

Example login request using a fictitious account. The password here is a test example only.

```json
{"username":"tecnico.demo","password":"synthetic example passphrase"}
```

Example session view returned by login, session lookup and activity. The positive integer user ID is consistent with the B1 audit actor. The role is one of the six identifiers below. The browser needs only this view to render the authenticated shell.

```json
{
  "user": {"id": 41, "displayName": "Técnica de prueba", "role": "technician"},
  "idleExpiresAt": "2026-11-16T12:30:00Z",
  "expiresAt": "2026-11-16T20:00:00Z"
}
```

Set `__Host-omega_session=<signed JWT>; Path=/; Secure; HttpOnly; SameSite=Lax` over HTTPS with no Domain attribute. Expire the cookie on logout using the same attributes and `Max-Age=0`. The server enforces the deadlines even if a cookie survives a browser restart. No refresh token or refresh route is needed for the fixed shift limit.

For browser mutations, including login, activity, logout and both account transitions, require an exact configured frontend `Origin` and the custom header `X-Omega-Request: 1`. Reject missing or unexpected origin/header before any side effects. Login accepts only JSON. The proxy preserves the browser Origin and restricts upstream requests to the configured API. The API must not grant credentialed cross-origin access to other origins. For SSR session lookup, forward only this request’s session cookie to that trusted upstream. Protect authenticated HTML and loader responses from shared caching. [OWASP CSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) · [OWASP session guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)

## Failures and Spanish UI behavior

For authentication routes, extend the B1 error envelope with a safe, human-readable English `message`. The frontend selects Spanish feedback from the HTTP status and stable `code`. All four credential rejection cases below return HTTP 401 with `{"code":"INVALID_CREDENTIALS","message":"Invalid username or password."}`. An unexpected server exception returns HTTP 500 with `{"code":"INTERNAL_ERROR","message":"The server could not complete the request."}`. A missing route can return 404. When the device cannot reach the API, the browser handles the connection failure.

Only validation failures carry field details, for example `{"code":"VALIDATION_FAILED","message":"Check the submitted fields.","details":[{"field":"username","code":"REQUIRED"}]}`. Never echo submitted values or internal diagnostics. Password creation enforces the 15-character minimum. Login validates presence and type and treats an incorrect nonempty password as a credential failure.

| HTTP and code | When | Spanish UI response |
| --- | --- | --- |
| 400 `VALIDATION_FAILED` | Missing, blank username, empty password, wrong type or unknown field. Use `REQUIRED`, `INVALID_TYPE` or `UNEXPECTED_PARAMETER`. | Show a field-specific message, e.g. “Ingresa tu usuario.” / “Ingresa tu contraseña.” |
| 401 `INVALID_CREDENTIALS` | Wrong password, unknown username, disabled account or account under temporary lock. Same public status, body and comparable processing time. | “No pudimos iniciar sesión. Revisa tu usuario y contraseña. Si el problema continúa, contacta a la persona administradora.” |
| 401 `SESSION_REQUIRED` | Missing, invalid, expired or revoked session on a protected request. | On initial anonymous load show login. If previously signed in, clear protected state and show “Tu sesión terminó. Inicia sesión de nuevo para continuar.” |
| 403 `FORBIDDEN` | Signed in but operation forbidden for this role. | “Tu perfil no tiene permiso para realizar esta acción. Solicita acceso a la persona administradora.” Keep the session. |
| 404 `NOT_FOUND` | Record absent or outside the user's permitted scope; malformed account-transition ID (positive decimal PostgreSQL integer required). | “El registro no está disponible. Vuelve a la lista y selecciona un registro al que tengas acceso.” |
| 403 `REQUEST_ORIGIN_REJECTED` | Origin or custom header check failed. | “No pudimos verificar el origen de la solicitud. Abre Omega desde su dirección habitual y vuelve a intentarlo.” |
| No HTTP response | Offline or transport failure. Session state is unknown. | Show the existing Spanish connection or timeout message. Recheck the session after reconnection before restoring protected content. |

Retain the existing B1 responses for malformed JSON, unsupported media types and unexpected server errors. An account-specific lock must never be identifiable by a distinct status, message, response header or publicly visible alert.

## Server and browser responsibilities

- **Lock boundary.** Count incorrect credentials atomically per normalized account. Attempts 1–5 fail normally. Attempt 6 starts the lock and denies login even with the correct password. During the lock, additional attempts neither extend it nor send more alerts. After 15 minutes the counter resets. Successful login before threshold resets the counter. Keep the public response for unknown accounts indistinguishable. Apply a separate abuse limit independent of whether the username exists.
- **Server authority.** Validate the JWT signature, allowed algorithm, issuer, audience and expiry. Bind its subject and session ID to a PostgreSQL session row. Check account activation, revocation and both deadlines on every protected request. At or after either deadline, deny access. Update activity atomically so a concurrent request cannot revive an expired or revoked session. Reactivation requires a fresh login. Store the role at login per HU-38 and check current record assignments on every operation.
- **Activity.** The activity endpoint is the explicit idle-clock update. Send at most once a minute when a visible tab receives user input or an intentional navigation. Passive polling, tab focus alone and background loads never extend the session. Share updated deadlines and logout signals across tabs without exposing the JWT. At the deadline, hide sensitive content immediately, including offline or after device sleep. On resume, check the server before redisplay. Never autosave unfinished forms on expiry.
- **Client integration.** Reuse the shared HTTP client with an explicit `credentials: "same-origin"` override for the session and protected API. With a base ending in `/api/`, pass relative paths such as `auth/session`. Decode one session view per root load and reuse it across child routes. Keep session data in memory. Clear credentials from the login form, protected loaders, client state and unsaved edits on logout or expiry. If logout cannot reach the server, hide local data, explain that logout could not be confirmed and retry on reconnection before restoring the shell.
- **Audit and alerts.** Extend the strict B1 audit schema for login success/failure, lock, logout, idle expiry, deactivation, role changes and denied access. Use time, outcome, a known internal user ID or system actor, and an allowlisted reason. Exclude submitted credentials, raw tokens and cookies. Record idle expiry at its actual deadline even if the browser never returns. Persist one lock notification and one expiry event per transition and retry delivery without repeating the security operation.

## Role and record checks

The frontend uses the session role to select navigation and screens. The API authorizes each operation and record. This matrix summarizes implemented boundaries and links to the owning contracts.

| Role | Authorized scope or operation | Direct API boundary |
| --- | --- | --- |
| `management` | Account transitions, associated job files and sheet history, job costing and audit. | Only management may reactivate accounts (204). All five other roles receive 403 regardless of target ID. Deactivation preserves the last active manager under concurrent requests (409 `LAST_ACTIVE_MANAGER`). Files and sheets allow consultation and reject capture mutations. [Files](files-api-contract.md#permissions-and-job-scope) · [D6](service-sheets-api-contract.md#transport-and-access) · [D12](job-costing-api-contract.md#transport-and-permissions) · [D15](audit-api-contract.md#endpoints-and-permissions) |
| `finance` | Client/supplier operations, job reads and restricted account deactivation. | Self-deactivation and deactivation of management return 404. Reactivation and D6/D12 reads return 403. B5 returns 404. [Account authorization tests](../test/postgres/account-authorization.test.mjs) · [D3](jobs-assignments-agenda-api-contract.md) · [Files](files-api-contract.md#permissions-and-job-scope) |
| `warehouse` | Inventory reads with the warehouse projection, movement creation and reversal requests. | Inventory costs stay hidden. Correction approval and D6/D12 reads return 403. B5 returns 404. [Inventory](inventory-api-contract.md#endpoints-and-permissions) · [D6](service-sheets-api-contract.md#transport-and-access) · [Files](files-api-contract.md#permissions-and-job-scope) |
| `supervisor` | Reads for currently supervised jobs, associated files and sheet history. | An out-of-scope job or evidence ID returns 404. D12 and sheet capture mutations return 403. [D3](jobs-assignments-agenda-api-contract.md) · [D6](service-sheets-api-contract.md#transport-and-access) · [Files](files-api-contract.md#permissions-and-job-scope) |
| `technician` | Assigned jobs and own sheets, with Files capture and evidence selection within server scope. | An assigned peer's sheet and version-linked files return 404. D12 reads return 403. [D6](service-sheets-api-contract.md#transport-and-access) · [Files](files-api-contract.md#permissions-and-job-scope) · [D12](job-costing-api-contract.md#transport-and-permissions) |
| `reader` | Authorized D3 job reads. | D3 writes and D6/D12 reads return 403. B5 returns 404. [D3](jobs-assignments-agenda-api-contract.md) · [D6](service-sheets-api-contract.md#transport-and-access) · [Files](files-api-contract.md#permissions-and-job-scope) |

## MVP-B3 status (issue #11)

PRs #5/#6 delivered the contract and account/session persistence. PR #8 added login,
session/activity/logout, lockout and both expiry deadlines. PR #9 added role authorization,
deactivation and session revocation. PR #35 added the job assignment scope used by Files.

**A2** added management-only reactivation without restoring sessions. It preserves
`failed_attempts` and `locked_until`; the temporary lock expires through the normal login flow.
Both transitions lock accounts by ascending ID with `for_no_key_update`, then revalidate the
actor with `activeSession`. Concurrent transitions/login serialize; logout retains revocation.
A revoked token or cookie remains unusable after reactivation, including after a fresh login.
[Backend PR #50](https://github.com/PDePanchito/proyecto_integrado_backend/pull/50)

The backend queues login, logout, lock and account-transition events to the D15 outbox within
the same PostgreSQL transaction as the security operation. The worker delivers them after commit.
A PostgreSQL sweep runs every minute and records natural expiry once at the earlier of the idle
and absolute deadlines, even when a browser never returns. Sessions revoked before that deadline
are excluded. The audit projection includes the internal account ID, expiry time and reason.
Broader role-change and permission-denial auditing outside account transitions remains pending.
[Backend PR #52](https://github.com/PDePanchito/proyecto_integrado_backend/pull/52)

The integrated frontend has the Spanish login form and a session boundary that checks the cookie-backed
session after hydration, masks suspended workspaces and unmounts protected content on expiry or logout.
`AccountLockNotice` appears on Gerencia's **Resumen** (`/panel/summary`). It reads the last 15 minutes
from `GET /api/audit/events?module=auth&action=auth.account_locked` on mount or after session suspension
ends. When a recent event exists, it displays the count, the latest affected account and a link to
`/panel/audit?bloqueos=1`. Other roles have no **Resumen** notice entry and the audit API enforces its
management-only scope. [Frontend PR #65](https://github.com/PDePanchito/proyecto_integrado_frontend/pull/65) ·
[Notice tests](https://github.com/PDePanchito/proyecto_integrado_frontend/blob/7c96889/app/features/audit/audit-history.test.tsx) ·
[Audit contract](audit-api-contract.md#filters-and-pagination)

### Integrated acceptance (A6)

Use [the V1 test cases](mvp-v1-test-data-and-cases.md) with synthetic accounts and the hosted frontend,
same-origin HTTPS proxy and Nest API. Record the role, frontend/backend revisions, environment,
actual result and evidence for each case. [Backend CI](https://github.com/PDePanchito/proyecto_integrado_backend/actions/runs/48995199556)
ran HTTP, PostgreSQL and MongoDB suites against disposable services. The frontend suites use
controlled responses. The published API rehearsal and browser readback cover selected integrated
paths in the table.

| Area | Automated coverage | Published evidence | Remaining A6 evidence |
| --- | --- | --- | --- |
| Session and browser transport | [Session HTTP](../test/postgres/session-http.test.mjs), [frontend session boundary](https://github.com/PDePanchito/proyecto_integrado_frontend/blob/7c96889/app/features/auth/session-boundary.test.tsx) and [Worker proxy tests](https://github.com/PDePanchito/proyecto_integrado_frontend/blob/7c96889/tests/api-proxy.test.ts) cover passive reads, activity, deadlines, guarded navigation, local form cleanup and header forwarding. | [Authenticated browser readback](https://github.com/PDePanchito/proyecto_integrado_frontend/issues/21#issuecomment-7655188694) shows Gerencia reading both D6 versions after reload. [Chrome with a technician](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11#issuecomment-7655626078) verified protected cookie attributes, unchanged deadlines on reload and opening a second tab, idle-only renewal on input, a 403 on direct cost access, and logout clearing both tabs followed by a 401. [CP-09 and explicit logout](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11#issuecomment-7656989778) cleared both unsent filters and protected results. After 1,810 seconds without input, the session endpoint returned 401 with the cookie still present. Back navigation after logout did not restore the filters. | Verify the natural eight-hour deadline and account deactivation with unfinished forms. Both tabs reported visible in headless Chrome. OS suspension and restoration from the back-forward cache remain unverified. |
| Lockout, account transitions and audit | [Session HTTP](../test/postgres/session-http.test.mjs), [all-role account checks](../test/postgres/account-authorization.test.mjs), [audit authorization](../test/postgres/audit-http.test.mjs) and the frontend notice test cover locks, transitions, feed access and notice rendering. [Assigned job regression](../test/postgres/jobs-http.test.mjs) checks two independent sessions before deactivation, after it, after reactivation and after a fresh login. | [The second technician](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11#issuecomment-7655773695) received 403 on the management lockout feed. | Verify the lockout notice and recovery with isolated fixtures. Check revocation across physical devices, management-only reactivation with a fresh login, the last-manager rule and role change on next login. |
| Operation and record scope | [Jobs](../test/postgres/jobs-http.test.mjs), [Files](../test/postgres/files-http.test.mjs) and [D6](../test/postgres/service-sheets-http.test.mjs) cover assignments, direct IDs and sheet authorship. | [D6 API rehearsal](https://github.com/PDePanchito/proyecto_integrado_backend/issues/40#issuecomment-7655138482) records submission, corrections and evidence readback. [Published permissions and costs](https://github.com/PDePanchito/proyecto_integrado_backend/issues/16#issuecomment-7655296097) record selected role denials and Gerencia's checks on the synthetic job. [Peer technician exercise](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11#issuecomment-7655773695) confirmed 404 outside the team, 200 for the assigned job with 404 for the other technician’s sheet, evidence and file content, then 404 for the job after removal. | Cover the remaining role fixtures and browser upload, retry and content handling on supported devices. [Files acceptance notes](files-api-contract.md#integrated-flows-and-verification) |

The linked evidence is partial A6 coverage. Track the remaining checks in [issue #11](https://github.com/PDePanchito/proyecto_integrado_backend/issues/11).
Password recovery is tracked separately in [#22](https://github.com/PDePanchito/proyecto_integrado_backend/issues/22).

## Account directory

`GET /api/auth/accounts` requires a live management session and returns active
and inactive accounts without caching. The response is `{ items, total, limit, offset }`.
Only `id`, `username`, `displayName`, `role` and `isActive` are returned per
account. Use the username to distinguish accounts with the same display name.
Results are ordered by account ID. The default `limit` is 20 (maximum 100)
and the default `offset` is 0.

The directory reflects changes made with the existing deactivation and
reactivation endpoints on the next read.

## Assisted password recovery

The directory exposes `recoveryAvailable` without returning phone numbers.
After verifying the person's identity, an active Management account with a
Management session can call `POST /api/auth/accounts/:id/password-recovery`
for another active account. The response contains its verified work phone, the
single-use token and its 15-minute expiration. Management sends the link to
that phone in a private WhatsApp chat. A second Management account handles
Management recovery. When unavailable, FYAG must use its designated backup
process to verify identity and restore an authorized operator.

`POST /api/auth/password-recovery/complete` accepts JSON with `token` and
`newPassword`. It consumes the token, replaces the password and revokes existing
sessions in one transaction. Audit events record issuance and completion without
the phone, link or password. Issuing a new link, changing the recovery phone or
deactivating the account invalidates previous links.

An authorized database operator provisions the phone after checking it against
the verified FYAG staff roster. After building and applying migrations, use
`node --env-file-if-exists=.env scripts/set-recovery-phone.mjs USERNAME --verified`
with the international number on standard input. Use `USERNAME --clear` for a
lost or retired number. Avoid putting numbers in command arguments or committing
the roster. Accounts without a verified phone cannot receive a link.
