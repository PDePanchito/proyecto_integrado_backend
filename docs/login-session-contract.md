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

Serve the browser API under the app origin at `/api`. In development, proxy this path to Nest. In production, the frontend host must forward it to the backend and preserve cookie headers. This deployment dependency should be tested before connecting the hosted login. Every response below uses `Cache-Control: no-store`. Success bodies and validation errors use JSON. Dates are UTC ISO 8601 strings.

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

Use the role identifiers already consumed by frontend navigation. The API owns the authorization decision. These are representative B3 checks to exercise when the corresponding operation exists.

| Role | Authorized scope or operation | Boundary to exercise |
| --- | --- | --- |
| `management` | Manage access, authorize inventory corrections and close jobs | Only management may reactivate accounts (204); all five other roles receive 403 regardless of target ID. Self-deactivation requires another currently active management account. Deactivation must preserve the last active management account, including during concurrent requests. A rejected transition returns 409 `LAST_ACTIVE_MANAGER`. |
| `finance` | Commercial and financial operations, limited access administration | Deny reactivation, self-deactivation and deactivation of management. Prevent escalation to management. |
| `warehouse` | Inventory and material movements, request corrections | Deny financial views and correction approval. |
| `supervisor` | Assigned team and jobs | Deny financial data and out-of-team records. |
| `technician` | Assigned jobs and their service sheets | Deny another technician’s record even when its ID is supplied directly. |
| `reader` | Explicitly authorized records | Deny writes. |

## Parallel delivery

1. **Backend, Francisco.** Deliver TypeORM account/session migrations and synthetic account setup, then login/lookup/logout, lock notifications, activity/expiry and guards in focused PRs. Extend the B1 error filter and validation-detail types for the codes above. Test concurrent failures and expiry with a controlled clock.
2. **Frontend, Kesia.** Build the Spanish HeroUI login and root session loader against test-only examples from this contract. Follow with expiry, protected navigation and logout. Test failure, retry and keyboard focus at mobile and desktop widths. Keep the production login connected to the real API when enabled.
3. **Joint acceptance.** Use two distinct synthetic technicians plus fixtures for the other five roles. Verify login and reload, attempt 6, one admin alert, lock expiry, multi-tab logout, idle expiry with a partially filled form, the 8-hour boundary during activity, role change on next login and immediate deactivation across devices. Exercise direct forbidden requests and swapped record IDs with the real guards. Record live browser/API results separately from fixture-based checks on the story.

## MVP-B3 status (issue #11)

At master `4a65452`, PRs #5/#6 deliver the contract and account/session persistence; #8 adds
Argon2id login, signed JWT/cookie, session/activity/logout, lockout and 30-minute idle/8-hour
absolute expiry. #9 adds role authorization, deactivation and immediate session revocation;
#35 supplies real job assignment scope, also consumed by Files. These are backend results,
not evidence of deployment or real frontend acceptance. Consolidate backend #7's remaining
acceptance checks into #11; administrative closure of #7 must not imply all B3 work is complete.

A2 now implements **management-only reactivation** without restoring sessions. It preserves
`failed_attempts` and `locked_until`; the temporary lock expires through the normal login flow.
Both transitions lock accounts by ascending ID with `for_no_key_update`, then revalidate the
actor with `activeSession`. Concurrent transitions/login serialize; logout retains revocation.
A revoked token or cookie remains unusable after reactivation, including after a fresh login.

The backend queues login, logout, lock and account-transition events to the D15 outbox within
the same PostgreSQL transaction as the security operation. Gerencia can query one notice per
temporary lock through `GET /api/audit/events?module=auth&action=auth.account_locked`.
The audit worker delivers notices after the transaction commits. The frontend notification
still needs integration with this feed.

A PostgreSQL sweep runs every minute and records natural expiry at the earlier of the idle and
absolute deadlines. It can recover due expirations for sessions retained in PostgreSQL. Sessions
revoked before that deadline are excluded. The audit projection contains the internal account ID,
expiry time and reason. Broader role-change and permission-denial auditing remains pending.

### Integrated acceptance (A6)

Use [the V1 test cases](mvp-v1-test-data-and-cases.md) with synthetic accounts and the real frontend,
HTTPS proxy and Nest API. Record the frontend and backend versions, environment, actual result
and evidence for each case.

1. Sign in, reload the protected shell and confirm the cookie attributes. Check that a passive
   reload preserves the deadline and explicit input extends it within the absolute limit.
2. Leave an unfinished form open in two tabs. Verify expiry clears both tabs without submitting
   the form, then repeat the tab check with explicit logout and account deactivation.
3. Check the sixth failed sign-in, repeated attempts during the lock, and successful sign-in after
   the lock expires. Verify one lock notice as Gerencia and HTTP 403 from the same feed as other roles.
4. Use two different technicians assigned to the same job and another job outside their scope.
   Check job scope, [sheet authorship](service-sheets-api-contract.md) and direct
   [file metadata and content](files-api-contract.md#deletion-retention-and-d6) with both accounts and Gerencia.
   Repeat after unassignment, and use attachments stored by the deployed configuration.

The HTTP backend suites cover session transitions, role checks and D6 scope. V1 evidence from the
deployed frontend, HTTPS proxy and storage remains pending. Issue #11 stays open for that acceptance.
Password recovery is tracked separately in [#22](https://github.com/PDePanchito/proyecto_integrado_backend/issues/22).
