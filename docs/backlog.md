# PTO / Vacation Calendar App Backlog

## CLI and MCP delivery

The [#246 delivery plan / ADR](agent-access-delivery-plan.md) records the complete
serial order, prerequisites and approved parallel waves.

**#419** — The [local Compose stack](../README.md#running-with-docker-all-in-one)
supports opt-in token authentication and writes for CLI and MCP testing.

**#413, #414, #415 and #420** — **API access** offers separate agent prompts for
the [native CLI and MCP](tools.md) and [Docker MCP](mcp-docker.md).
The agent asks users to choose read-only or read/write access before setup.
Check anonymous downloads and image pulls before changing the release in the prompts.

**17 December 2026 · #409** — [Manual OCI rollback](deploy.md#application-rollback)
requires the exact tag and proof of a successful prior deployment. New tags
keep the current CI checks.

**18 December 2026 · #403 and #269** — [Production acceptance](agent-access-rollout.md)
covered `v3.0.1` with authentication and scoped writes enabled. The maintainer
confirmed the CLI and MCP in production. Publishing a new Docker MCP image
requires a separate [tools release](tools.md).

**Owner update (2026-12-16)** — The owner closed #247 and removed it as a
prerequisite for #269 and #386. [Independent image review](image-risk-acceptance.md)
follows the deployed and `master` digests. Release approval is still required.

**Historical checkpoint (2026-11-15)** — Master `2a4ed0f` included #273 via PR #276, #248 via PR #274
(Node 24.22.3), and #235 via PR #272. #227 remains draft PR #275; #236 is under
implementation, not merged; #237 and the other original issues remain pending.
At that checkpoint #247 was open. All 11 existing #227–#237 deliverables plus #270
still precede #249–#269 agent work.
The older MVP epics below are not the scheduling authority for this initiative.
Each issue is one deliverable/PR; closing without delivering does not clear the
backlog gate. Update the roadmap with merged PR/commit and acceptance evidence on
delivery, or record explicit owner-approved deferral/supersession without claiming
it was implemented. This documentation marks no new agent feature complete.

## 1. Epics
- Epic 1: Authentication and user management
- Epic 2: PTO request management
- Epic 3: Shared calendar experience
- Epic 4: Authorization and security
- Epic 5: Quality, testing, and deployment

## 2. Epic 1: Authentication and User Management

### Story 1.1: User can log in
**As** a team member
**I want** to log in to the app
**So that** I can manage and view PTO information

#### Acceptance Criteria
- User can enter email and password
- Valid seeded-user email/password credentials create an HTTP-only cookie session
- Passwords are verified with bcrypt
- Invalid credentials show an error message
- Unauthenticated users cannot access protected pages

#### Tasks
- Design login page UI
- Implement login API endpoint
- Add bcrypt password verification
- Add HTTP-only cookie session handling
- Add route protection middleware
- Add logout flow

### Story 1.2: App identifies team lead vs member
**As** the system
**I want** each user to have a role
**So that** permissions can be enforced

#### Acceptance Criteria
- Users have a persisted role field
- Allowed roles are `member` and `team_lead`
- Role is available in backend auth context
- Role is available to frontend session state

#### Tasks
- Add role field to schema
- Include role in auth response
- Add role-based helper functions

## 3. Epic 2: PTO Request Management

### Story 2.1: User can create PTO
**As** a logged-in user
**I want** to create a PTO entry
**So that** my team can see when I will be off

#### Acceptance Criteria
- User can select start and end dates on weekdays only
- User can save a valid PTO request
- A multi-day PTO may include weekends between valid weekday start/end dates
- PTO is associated to authenticated user
- PTO appears in calendar after save
- User cannot create PTO that overlaps their existing PTO

#### Tasks
- Build PTO form UI
- Implement create PTO API
- Persist PTO record in database
- Refresh calendar after create

### Story 2.2: Single-day PTO supports half-day selection
**As** a logged-in user
**I want** to choose morning, evening, or all day for a one-day PTO
**So that** my availability is accurately shown

#### Acceptance Criteria
- If start date equals end date, day-part selector is shown
- Allowed values are `morning`, `evening`, `all_day`
- Request cannot be saved without day part when single-day
- Saved PTO displays selected day part

#### Tasks
- Add conditional day-part field in form
- Add frontend validation
- Add backend validation
- Add rendering labels for half-day PTO

### Story 2.3: Multi-day PTO is treated as full-day range
**As** a logged-in user
**I want** multi-day PTO to cover all selected days
**So that** my full absence is visible

#### Acceptance Criteria
- If start date differs from end date, PTO is treated as full-day range
- Morning/evening options are not accepted for multi-day PTO
- Multi-day PTO is stored with `day_part = all_day`
- Calendar shows PTO on every day in range, including weekends
- Weekend dates cannot be selected as the start or end date

#### Tasks
- Add form rules for multi-day case
- Normalize day part in backend
- Expand PTO across covered dates in UI

### Story 2.4: User can edit own PTO
**As** a logged-in user
**I want** to edit my own PTO entries
**So that** I can correct mistakes or update plans

#### Acceptance Criteria
- Owner can open edit UI for own PTO
- Owner can update dates, day part, and note
- Updated PTO is revalidated, including weekend start/end and overlap rules, and persisted
- Calendar reflects changes immediately after save

#### Tasks
- Add edit action in PTO details
- Implement update PTO API
- Add owner permission checks in UI
- Refresh month data after update

### Story 2.5: User can delete own PTO
**As** a logged-in user
**I want** to delete my own PTO entries
**So that** I can remove canceled plans

#### Acceptance Criteria
- Owner can delete own PTO entry
- Delete action requires confirmation
- Deleted PTO no longer appears in calendar

#### Tasks
- Add delete action in PTO details
- Implement delete PTO API
- Add confirmation dialog
- Refresh month data after delete

## 4. Epic 3: Shared Calendar Experience

### Story 3.1: Logged-in users can view all PTOs in a monthly calendar
**As** a logged-in user
**I want** to see everyone’s PTO on a month calendar
**So that** I can plan team availability

#### Acceptance Criteria
- Main page is a monthly calendar view
- Calendar displays PTOs for all users
- Days show who is off
- Calendar handles empty and populated days correctly

#### Tasks
- Build calendar page layout
- Implement month grid component
- Fetch PTO data for the full visible calendar grid range, including adjacent-month days
- Render PTO labels/chips in day cells

### Story 3.2: User can navigate between months
**As** a logged-in user
**I want** to move to past and future months
**So that** I can inspect upcoming PTO plans

#### Acceptance Criteria
- Previous and next month controls are available
- Selecting a new month refreshes PTO data
- Current month label updates correctly

#### Tasks
- Build calendar header controls
- Add selected month state
- Trigger data refetch on month change

### Story 3.3: Calendar uses different colors for different people
**As** a logged-in user
**I want** PTOs to have person-specific colors
**So that** I can quickly identify who requested time off

#### Acceptance Criteria
- Each user has a stable assigned color
- PTO entries display using that user’s color
- A legend or tooltip helps identify the person

#### Tasks
- Store color code per user
- Add PTO chip styling
- Add optional legend or hover details

## 5. Epic 4: Authorization and Security

### Story 4.1: Team lead can modify any PTO
**As** a team lead
**I want** to edit or delete any team member’s PTO
**So that** I can keep the shared calendar accurate

#### Acceptance Criteria
- Team lead can access edit/delete actions for any PTO
- Backend authorizes team lead override
- Audit log entry is created for **all** PTO update and delete actions (owner self-edits and team-lead edits alike), capturing actor, target, action, and timestamp

#### Tasks
- Add team lead authorization rules
- Surface lead actions in UI
- Add audit logging hooks for update/delete actions
- Verify audit logs are written for both owner and team-lead updates/deletes

### Story 4.2: Non-owners cannot modify others’ PTO
**As** a logged-in user
**I want** permissions enforced consistently
**So that** PTO ownership is protected

#### Acceptance Criteria
- Members cannot edit/delete PTO entries they do not own
- Unauthorized API calls return 403
- UI hides unauthorized controls

#### Tasks
- Add centralized authorization helper
- Enforce 403 in update/delete endpoints
- Hide forbidden actions in frontend

### Story 4.3: All protected routes require authentication
**As** the system
**I want** all sensitive pages and APIs to require login
**So that** PTO data remains internal

#### Acceptance Criteria
- Unauthenticated requests to protected APIs return 401
- Unauthenticated page access redirects to login
- Session expiration is handled gracefully

#### Tasks
- Add auth middleware
- Add frontend guard/navigation handling
- Add unauthorized error handling

## 6. Epic 5: Quality, Testing, and Deployment

### Story 5.1: Core business rules are covered by tests
**As** the team
**I want** critical PTO logic tested
**So that** regressions are reduced

#### Acceptance Criteria
- Validation logic has unit tests
- Authorization logic has unit tests
- PTO API flows have integration tests
- Calendar rendering scenarios have UI tests

#### Tasks
- Add unit test setup
- Add integration test setup
- Add UI/e2e test setup
- Write tests for happy path and permission edge cases

### Story 5.2: App is deployable for internal use
**As** the team lead
**I want** the app to be deployable internally
**So that** the team can start using it

#### Acceptance Criteria
- Environment variables are documented (DB connection string, session secret, cookie flags)
- Database schema can be created in the target environment via Prisma migrations
- Backend can run in production mode (build + start scripts)
- Frontend can be built and served as static assets behind the backend or via a reverse proxy
- Basic deployment steps are documented in the README

#### Tasks
- Create production `.env.example` template
- Add DB migration step to deployment runbook
- Add deployment documentation (local Docker compose + internal host instructions)
- Validate build and startup scripts end-to-end against a clean environment
- Audit `package.json` files for unused dependencies and remove them (per `technical-spec.md` §13.4 dep hygiene rule: prune any dependency that is not imported anywhere in `src/` or `tests/`, except config-only packages like `eslint`/`oxfmt`/`husky`/`lint-staged`)

### Story 5.3: CI pipeline runs all checks on every PR
**As** the team
**I want** every pull request to run lint, typecheck, unit, integration, and E2E tests automatically
**So that** regressions are caught before merge

#### Acceptance Criteria
- GitHub Actions workflow runs on every PR and push to `master`
- Pipeline includes: lint, typecheck, backend unit, backend integration (with ephemeral Postgres), frontend unit/component, build, Playwright E2E
- Required status checks block merge when any job fails
- Pipeline runs in under 15 minutes for typical PRs

#### Tasks
- Add `.github/workflows/ci.yml`
- Configure Postgres service container for integration jobs
- Configure Playwright with `webServer` for E2E
- Cache `node_modules` and Playwright browsers
- Configure branch protection required status checks

### Story 5.4: Coverage gates enforced on critical paths
**As** the team
**I want** automated coverage gates on authorization, validation, and core services
**So that** critical logic cannot silently lose test coverage

#### Acceptance Criteria
- Vitest coverage thresholds configured in `vitest.config.ts`
- `AuthorizationService`, PTO validation, `PTOService`, `CalendarQuery`, `AuditLogService`, `UserService`, and `AuthService` enforce ≥80% line coverage
- `PTOService` enforces ≥90% lines/statements/functions coverage (≥80% branches)
- `services/{auth,pto}/schemas.ts`, `middleware/requireAuth.ts`, and `lib/lifecycle.ts` enforce 100% across all metrics
- `middleware/{cookieSession,errorHandler}.ts` enforce ≥80%
- Frontend critical components (`PTOFormModal`, `DayCell`, `CalendarPage`) enforce ≥80% line coverage
- PR fails if any blocking path drops below its threshold
- Coverage diff posted as a PR comment

#### Tasks
- Configure `c8`/`@vitest/coverage-v8` thresholds per path
- Add coverage diff PR comment step to CI
- Document thresholds in `testing-strategy.md` (already done) and link from README

### Story 5.5: Playwright E2E covers critical user journeys
**As** the team
**I want** automated end-to-end tests for the most important user flows
**So that** full-stack regressions are caught even when unit/integration tests pass

#### Acceptance Criteria
- Playwright suite covers: login, single-day PTO create, multi-day PTO create, weekend rejection, overlap rejection, edit own PTO, delete own PTO, permission enforcement (member vs team lead), month navigation
- Tests run in CI against a freshly seeded test database
- Traces and videos uploaded as artifacts on failure
- Suite is stable (no known flaky tests)

#### Tasks
- Add Playwright config with `webServer` and ephemeral DB
- Implement critical journey specs listed in `testing-strategy.md` §8.2
- Wire Playwright into GitHub Actions with artifact uploads

## 7. Prioritized Delivery Plan

### Sprint 1
- Story 1.1 User can log in
- Story 1.2 App identifies team lead vs member
- Story 4.3 All protected routes require authentication
- Story 2.1 User can create PTO
- Story 2.2 Single-day PTO supports half-day selection

### Sprint 2
- Story 2.3 Multi-day PTO is treated as full-day range
- Story 2.4 User can edit own PTO
- Story 2.5 User can delete own PTO
- Story 4.2 Non-owners cannot modify others’ PTO

### Sprint 3
- Story 3.1 Logged-in users can view all PTOs in a monthly calendar
- Story 3.2 User can navigate between months
- Story 3.3 Calendar uses different colors for different people
- Story 4.1 Team lead can modify any PTO

### Sprint 4
- Story 5.1 Core business rules are covered by tests
- Story 5.3 CI pipeline runs all checks on every PR
- Story 5.4 Coverage gates enforced on critical paths
- Story 5.5 Playwright E2E covers critical user journeys
- Story 5.2 App is deployable for internal use

## 7b. Epic 6: Production Hardening (Shipped)

All 8 stories below were implemented and merged during the post-MVP hardening sprint. PRs reference the GitHub issue numbers and merge commits; each story closes an issue via the PR body footer.

### Story 6.1: Backend security headers and rate limiting — #28
**Status:** Shipped (PR #44)
**Summary:** `helmet` mounted globally for canonical security headers (CSP, HSTS, `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, COOP/CORP/OAC). Stricter login limiter on `POST /auth/login` (5 failed/15min/IP, `skipSuccessfulRequests: true`); broader global limiter across the rest of the API (100/15min/IP). Both respond with `{ error: { code: 'RATE_LIMITED', message } }` + `Retry-After`. Limits are env-driven (`RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX`); CI bumps them so the e2e suite doesn't trip. #253 keeps this address-based pair as the emergency high-water and adds the per-caller personal-token quotas (failed bearer verification before the credential lookup, verified-user and verified-token traffic budgets, and separate token issuance and issuance password budgets) on namespaced shared Redis counters whose counts and compensations are atomic and bound to their own window. The address high-water still binds first with the conservative defaults, so every limiter value is an operator override in the Compose files; the tuning table and the alert signals live in `docs/deploy.md` §8.1.

### Story 6.2: Graceful shutdown — #31
**Status:** Shipped (PR #45)
**Summary:** SIGTERM/SIGINT triggers `shutdown(server, prisma)` — drains `server.close()`, calls `server.closeAllConnections()` (Node 18+), then `prisma.$disconnect()`. `SHUTDOWN_TIMEOUT_MS` (default 10s) fallback force-exits 1 if drain hangs. `uncaughtException` and `unhandledRejection` handlers log `logger.fatal` and call `process.exit(1)`. Lifecycle extracted to `backend/src/lib/lifecycle.ts` and unit-tested at 100% (10 tests).

### Story 6.3: Liveness and readiness probes — #33
**Status:** Shipped (PR #46)
**Summary:** `GET /health` is a no-DB liveness probe (always 200 + `{ status: 'ok' }`); `GET /ready` runs `prisma.$queryRaw\`SELECT 1\`` with a `READY_TIMEOUT_MS` (default 5s) race-timer — 200 + `{ status, db, uptime }` on success, 503 + `{ error: { code: 'NOT_READY', details } }` on failure/timeout. Both unauthenticated, registered before `authRouter`/`ptoRouter`. Covered by `server.test.ts` (7 tests including DB-throw and DB-hang cases).

### Story 6.4: Request logging with correlation IDs — #29
**Status:** Shipped (PR #47)
**Summary:** `pino-http` mounted globally between `express.json` and `cookieSession`. Every response echoes an `X-Request-Id` header (UUID v4 generated by `crypto.randomUUID()`, or the inbound `X-Request-Id` if the client supplied one and it matches the safe character class). Inbound `X-Request-Id` values containing control characters or whitespace are replaced with a fresh UUID to prevent log injection. One structured log line per non-probe request (`req.{id,method,url}`, `res.statusCode`, `responseTime`); `/health` and `/ready` are skipped via `autoLogging.ignore`. `errorHandler` middleware logs `reqId` with any unhandled error. The base `pino` logger applies a `redact` configuration covering `req.headers.cookie`, `req.headers.authorization`, `res.headers["set-cookie"]`, `password`, `passwordHash`, `token`, and `secret` (at the top level and under any object), with `[REDACTED]` as the censor; custom `req`/`res` serializers drop the `headers` field entirely so cookie / `Set-Cookie` / `Authorization` values never reach stdout.

### Story 6.5: Centralized note-visibility authorization — #30
**Status:** Shipped (PR #48)
**Summary:** `GET /pto/:id` uses the shared `canViewNote(actor, pto)` helper from `services/authorization/AuthorizationService` (delegates to `canModifyPTO`) to decide whether to redact the `note` field. The route no longer carries a local `isOwnerOrLead` helper — note-visibility logic flows through the authorization service only.

### Story 6.6: Shared Zod schemas between routes and validation — #32
**Status:** Shipped (PR #49)
**Summary:** Zod schemas are defined once per domain — `services/pto/schemas.ts` (`CreatePtoSchema`, `RangeQuerySchema`, `IdParamSchema`, `DayPartSchema`, `ISO_DATE`) and `services/auth/schemas.ts` (`LoginSchema`). Both route files import from these and infer request types directly (no `as` casts). `validation.ts` re-uses `ISO_DATE` and `CreatePtoInput` from the same source. Both modules are unit-tested at 100% coverage (11 + 4 tests).

### Story 6.7: Direct unit coverage for middleware — #34
**Status:** Shipped (PR #50)
**Summary:** `cookieSession.ts`, `errorHandler.ts`, and `requireAuth.ts` each have a dedicated unit suite (5 + 5 + 4 tests, 100% on `requireAuth`, 80% on the others). The middleware layer is no longer covered only via the server-level integration tests.

### Story 6.8: Direct unit coverage for `PTOService` create + overlap — #27
**Status:** Shipped (PR #51)
**Summary:** `createPto` and `findOverlapping` now have direct unit tests (10 new tests in `PTOService.test.ts`), bumping the per-file threshold from 80% to 90% (lines/statements/functions; branches stay at 80% due to a small uncovered defensive branch in the update path).

### Sprint 5 — Production Hardening
- Story 6.1 Helmet + rate limiting
- Story 6.2 Graceful shutdown
- Story 6.3 Liveness + readiness probes
- Story 6.4 Request logging + correlation IDs
- Story 6.5 Centralized note-visibility authorization
- Story 6.6 Shared Zod schemas
- Story 6.7 Middleware unit coverage
- Story 6.8 `PTOService` create + overlap unit coverage

## 8. Definition of Done
A backlog item is done when:
- Code is implemented
- Acceptance criteria are met
- Tests are added or updated
- Code is reviewed
- Documentation is updated where needed
- Feature works in a deployed test environment
- Production hardening (helmet, rate limiting, graceful shutdown, liveness + readiness probes, request logging with `X-Request-Id`, shared Zod schemas, centralized `canViewNote`, direct unit coverage for all middleware and the `PTOService` create path) is live and reflected in the docs
- Boot-time env validation: `SESSION_SECRET` must be ≥32 chars, must not be a known placeholder, and must have Shannon entropy ≥ 3.5 bits/char; `NODE_ENV=production` additionally requires `COOKIE_SECURE=true` and `BCRYPT_ROUNDS>=10`. Comma-separated `SESSION_SECRET` values are supported for graceful key rotation. `backend/src/config/env.ts` and `backend/src/config/sessionSecret.ts` carry the rules; `backend/src/config/env.test.ts` covers every branch.
- Login timing-equalization: `AuthService.login` runs a dummy `bcrypt.compare` against a module-level precomputed hash on the unknown-email, empty-password, and `passwordHash == null` branches so the response time does not leak which branch fired. The error payload is byte-identical across all three branches. New `AuthService.test.ts` cases assert the unknown-email and empty-password paths stay within a 50ms differential of the bad-password path.
- `requireAuth` revalidates every session user against the database. The role lookup uses a per-process cache (`AUTH_USER_CACHE_TTL_MS`, default 15s), while `session_version` is checked directly on every authenticated request so password reset/setup revokes old cookies immediately across instances. Login stores the current version in the signed session; stale versions receive 401. New unit tests cover version mismatch in addition to cache hit/miss, role demotion, deleted-user 401, negative-cache TTL, and DB error forwarding.
- `/ready` no longer leaks the underlying Prisma error message to the client. The 503 response body returns only `{ db: 'unreachable' }`; the original error is logged via `logger.warn({ err }, 'Readiness check failed')` and stays in the server log. Test in `backend/src/server.test.ts` and `backend/tests/integration/health.test.ts` assert no `reason` field is present in the response body.
- Graceful shutdown now calls `server.closeIdleConnections()` before awaiting `server.close()`, so idle keep-alive peers drop within the grace window instead of waiting for the kernel keep-alive timeout. `server.closeAllConnections()` is still invoked after the close callback to terminate any stragglers. `backend/src/lib/lifecycle.ts` carries the change; `backend/src/lib/lifecycle.test.ts` asserts the call order.
- Login form input caps: `frontend/src/pages/LoginPage.tsx` sets `maxLength={254}` on the email input (RFC 5321 practical cap) and `maxLength={72}` on the password input (bcrypt's hard cap). This mirrors the server's `LoginSchema.email.max(254)` and prevents a minor DoS surface (oversized payloads) and a password-truncation footgun. `tests/unit/LoginPage.test.tsx` asserts the attributes; `docs/technical-spec.md` §7.1 notes the client-side caps.
- Dev-toolchain bump: `vite ^6.0.3 → ^7.3.6`, `vitest ^2.1.8 → ^3.2.6`, `@vitest/coverage-v8 ^2.1.8 → ^3.2.6` (frontend `package.json` + lockfile). `npm audit` (with devDeps) now reports `0 vulnerabilities` (was 6: esbuild dev-server cross-origin, vite `.map` path traversal, vite `server.fs.deny` Windows bypass, vitest UI arbitrary file read, plus transitive duplicates). Production bundle is unaffected (`npm audit --omit=dev` = 0 before and after). All frontend unit, e2e, lint, typecheck, and build gates stay green.
- Dev-toolchain security patch: `vitest ^3.2.7 → ^4.1.12`, `@vitest/coverage-v8 ^3.2.7 → ^4.1.12`, `vite ^7.3.6 → ^7.3.7`, `concurrently ^10.0.4 → ^10.0.6`, `lint-staged ^15.2.10 → ^17.6.0`, `js-yaml ^4.3.1 → ^4.3.2`, plus the resolved `tinypool` (removed with Vitest 4), `shell-quote 1.12.0`, `braces` (removed with lint-staged 17), `brace-expansion` and `source-map-js` patches. This clears the critical `tinypool` worker-option prototype-pollution RCE (`GHSA-5gmw-xhrv-c9v3`, `GHSA-85c8-ppgw-ccpr`), the `@vitest/mocker` dev-server file-read and code-injection advisories (`GHSA-82fw-gwwq-j7x9`, `GHSA-qxg6-89mg-rqv8`), the `shell-quote` command injection (`GHSA-pqg4-j6r4-53mv`), the Vite dev-server advisories, and the `braces`/`brace-expansion`/`js-yaml`/`source-map-js` denial-of-service findings. `npm audit` reports `0 vulnerabilities` for the whole graph again. Vitest 4 removed `poolOptions`, so the integration config uses the top-level `fileParallelism: false` and `isolate: true` in place of `poolOptions.forks.singleFork`, and the new V8 coverage provider counts defensive fallback branches, which are covered by new specs for `usePtoList`, `AuthContext`, `PTOViewModal` and `CalendarPage` rather than by relaxing a threshold. The readiness route in `backend/src/routes/health.ts` no longer carries an unreachable null check on its timeout handle.
- Release-pipeline vulnerability scanning: a new `security` CI job audits the locked production and development npm graphs (`infra/security/audit.mjs`) and scans the pinned production base images for OS and runtime vulnerabilities (`infra/security/production-images.mjs` plus Trivy, targeting `linux/arm64` because that is the production platform). High or critical findings with a published fix fail the job; a scanner failure is a failure rather than a clean result. The CI workflow also runs on a weekly schedule so an advisory published after a release is noticed against the unchanged lockfile and digests. `.github/dependabot.yml` opens reviewed pull requests for npm, Docker and GitHub Actions updates without ever editing a digest or an action pin, and repository vulnerability alerts are enabled. The job name is part of the required-check list in both the CI policy and the OCI deployment workflow.
- Production dependency patch: `express ^4.21.1 → ^4.22.3`, `body-parser ^1.20.6 → ^1.20.9`, plus the resolved `qs 6.16.1`, `proxy-addr 2.0.8` and `fast-copy 4.2.0` in the lockfile. This clears the `proxy-addr` IP-spoofing advisory (`GHSA-jqcg-44mw-7w3h`, critical), the `qs` parsing advisories (`GHSA-4mjr-xmp4-gh2g`, `GHSA-x5fp-wj9c-mxmx`) and the `fast-copy` stack-exhaustion advisory (`GHSA-jggr-w7fw-pc2j`). `npm audit --omit=dev` reports `0 vulnerabilities` for the production graph. `pino-pretty` stays a production dependency because the all-in-one demo compose runs the backend with `NODE_ENV=development` and the `pino-pretty` transport must resolve in the slim image.
- Trust-proxy + distributed rate limiting: `TRUST_PROXY_HOPS` defaults to `0` in dev/test and retains the generic single-hop production default of `1` for compatibility. The OCI production Compose file explicitly sets it to `2` for Caddy -> nginx -> backend. `createApp()` calls `app.set('trust proxy', N)` when `N > 0`; the limiter key uses Express's trusted `req.ip` rather than a raw forwarding-header value. Production requires `RATE_LIMIT_REDIS_URL` and stores login/global counters in shared Redis prefixes; dev/test use the in-memory store. OCI uses the existing Upstash TLS URL; the global limiter `skip`s `/health` and `/ready` so health probes don't consume the user-facing bucket. `backend/src/config/env.ts` carries the schema; `backend/src/lib/rateLimit.ts` carries the limiters.
- OCI production topology: Caddy terminates TLS and owns HSTS, nginx serves the static SPA and proxies API routes, and PostgreSQL runs in a persistent internal container. The single custom hostname uses `COOKIE_SAME_SITE=lax`, `COOKIE_SECURE=true`, an empty `COOKIE_DOMAIN`, and exact `CORS_ORIGIN`; `csrfOriginMiddleware` remains enabled. Encrypted PostgreSQL backups are uploaded to private OCI Object Storage. Legacy deployment automation/runbooks are retired in #223; the local `frontend/nginx.conf` continues to support `docker-compose.app.yml`.
- Harden `frontend/src/api/client.ts` `apiRequest`: safe-JSON parse (throws `ApiError(0, { code: 'BAD_RESPONSE' })` on malformed body, no more uncaught `SyntaxError` leaking to callers), default 15s timeout (`VITE_API_TIMEOUT_MS` + per-request `timeoutMs` option) enforced via `Promise.race` with a `clearTimeout` in `finally` (no leaked timers), caller `signal` forwarded to `fetch` and reported as `ApiError(0, { code: 'ABORTED' })` on abort, network failures reported as `ApiError(0, { code: 'NETWORK' })`. `vite-env.d.ts` documents the new `VITE_API_TIMEOUT_MS`; `frontend/.env.example` documents it; unit tests in `tests/unit/apiClient.test.ts` cover the four error paths. The `AuthContext` `/auth/me` effect keeps the `cancelled`-flag cleanup pattern (the AbortController-based pattern runs into a vitest+jsdom+undici `AbortSignal` instanceof mismatch; documented in the file's docblock).
- Use `apiRequest` consistently + encode URL segments: `PTOViewModal.loadDetail` was the only remaining raw `fetch(` call site; rewrote to `apiRequest<PTO & { user }>` with `encodeURIComponent(pto.id)`. `usePtoList` builds the `/pto?start=…&end=…` query via `URLSearchParams` (not string concatenation) and encodes `id` in the `update` and `remove` paths. `frontend/eslint.config.js` adds a `no-restricted-syntax` rule that bans raw `fetch(` outside `src/api/client.ts` and the `apiClient` test, with a helpful error message pointing to `apiRequest`; the `PTOFormModal` overlap test was using a raw `fetch(` in a mock `onSubmit` and was rewritten to `apiRequest` via dynamic import.
- Top-level `ErrorBoundary` (`frontend/src/components/ErrorBoundary.tsx`): a React class component (with `getDerivedStateFromError` + `componentDidCatch`) that wraps the route tree in `App.tsx`, so a render-time throw — a malformed server payload cast to the wrong shape, a `new Date(invalidString)`-style NaN, etc. — shows a user-facing fallback with a "Back to calendar" button instead of unmounting the whole app to a blank screen. `componentDidCatch` logs to `console.error` (no raw error body in the fallback — no info leak). Unit tests in `tests/unit/ErrorBoundary.test.tsx` cover the four paths: no-error render, fallback render on child throw, no raw-error echo in the fallback, and the Reload button → `window.location.assign('/calendar')`.
- Self-service account setup (Issue #62): `POST /users` (team_lead only) creates a member with `passwordHash: null`, a one-time setup token (sha256-hashed in the DB, TTL `SETUP_TOKEN_TTL_MS` default 24h), and returns `{ user, setupToken, expiresAt }`. `POST /auth/setup-account` (public) atomically claims the token, hashes the password, increments `session_version`, clears the token columns, starts a session, and returns the user. `POST /users/:id/reset-password` (team-lead only, no self-reset, no resetting the only team_lead) increments `session_version` and issues a fresh token, revoking existing sessions. `Role` enum is widened to `member | team_lead | admin` (`admin` is a forward-compatible role used by `canManageUsers` / `canModifyPto`; today the team_lead gate is the active one). The `Prisma User` table gets nullable `password_hash`, `setup_token_hash VARCHAR(64)`, `setup_token_expires_at`, and `session_version INTEGER NOT NULL DEFAULT 0`. New setup links use `/setup-account#token=...`; legacy query-token links are scrubbed on load. The frontend exposes `/setup-account#token=...` (`SetupAccountPage`) and a team-lead-only `/admin/users` page (`AdminUsersPage` with a list + "Add user" form + "Reset password" buttons). The new `Role.admin` enum value is in the Prisma schema and 4 TS files (cookieSession, AuthorizationService, frontend permissions, frontend types/api) plus `docs/openapi.yaml` and `docs/schema.sql` (per the issue's implementation-gaps list). `docs/openapi.yaml` adds the `Password`, `SetupAccountRequest`, `CreateUserRequest`, `CreateUserResponse`, `ResetPasswordResponse` schemas and `POST /auth/setup-account`, `GET /users`, `POST /users`, `POST /users/{id}/reset-password` paths with FORBIDDEN 403 documentation. Unit tests in `backend/src/services/users/UserService.test.ts` cover every branch (14 cases). Integration tests in `backend/tests/integration/users.test.ts` cover the routes end-to-end (17 cases, including session revocation and concurrent token redemption). Frontend unit tests in `SetupAccountPage.test.tsx` (7 cases) and `AdminUsersPage.test.tsx` (2) cover the new pages. The setup-account route is rate-limited by the existing login limiter. Audit-log entries are written for `create_user` and `reset_user_password` actions.
- Production first-run team-lead bootstrap (Issue #67): `npm run db:bootstrap` runs `backend/prisma/bootstrap.ts` and creates a single `team_lead` user with a one-time setup token (reusing `generateSetupToken` from #62). Env: `LEAD_EMAIL` (required), `LEAD_NAME` (default `"Team Lead"`), `LEAD_COLOR_CODE` (default `#3B82F6`), `APP_PUBLIC_BASE_URL` (or `--base-url` flag, default `http://localhost:5173`). Prints the setup link to stdout. Idempotent: if the lead already has a password, it's a no-op; if the lead exists with no password, the token is regenerated and the new link is printed. `backend/.env.example` documents all four envs. `backend/tests/integration/bootstrap.test.ts` (5 cases) covers the validation, fresh-create, `--base-url` override, no-op idempotency, and token-regeneration paths.

### Story 6.9: Public holiday support — #112
**Status:** Shipped
**Summary:** New `Holiday` Prisma model (`id`, `date`, `name`, `countryCode?`, `createdById`, `createdAt`, `updatedAt`; UNIQUE `(date, country_code)` + INDEX `(date)`). `HolidayService` (`listInRange`, `listAll`, `create`, `remove`, `seedDefaults`) with shared Zod schemas in `services/holidays/schemas.ts` and JSON presets under `services/holidays/presets/{US,MX}.json` for federal-holiday seeds. Routes mounted at `/holidays` (`GET ?start=&end=`, `GET /all`, `POST`, `DELETE /:id`, `POST /seed`); all writes gated by `canManageUsers` (team_lead or admin). `AuditLogService.record` is invoked on every write with `action ∈ {create_holiday, delete_holiday, seed_holidays}`. `npm run db:seed-holidays -- --country=US` is a CLI wrapper that calls the same `seedDefaults` with the first team_lead as actor (or `LEAD_EMAIL=...` to pick a specific one). Frontend: `useHolidays(start, end)` parallel-fetches with PTOs; `CalendarPage` threads the result into `MonthGrid` → `DayCell` which renders a `HolidayBadge` (corner ribbon + flag + name on hover) per matching `(date, countryCode)`. New `/admin/holidays` page (team_lead only) lists holidays, has an "Add holiday" form, and a "Seed defaults" dropdown. New `--color-holiday` design tokens (purple) added to the `@theme` block. Audit-log enum widened to include the three new actions. Vitest coverage: `HolidayService` joins the existing critical-path tier at ≥80% lines (achieved 92%); `services/holidays/schemas.ts` hits 100% across all metrics; `routes/holidays.ts` joins the existing routes tier at ≥80% (achieved 90%). Integration suite stays at ≥90% All-files lines (achieved 93.6%). e2e suite adds `frontend/e2e/holidays.spec.ts` (2 specs): a team_lead reaches `/admin/holidays` from the calendar, adds a holiday, and sees it on the calendar; a non-team_lead sees no nav link and gets 403 on direct API call. `frontend/vite.config.ts` and `frontend/nginx.conf` add a `/holidays` proxy pass. The e2e suite is now **40 specs**, all green. Added Colombia (CO, 42 entries) and Chile (CL, 37 entries) preset support in #114 — the `SUPPORTED_COUNTRY_CODES` allowlist in both backend and frontend is now `['US','MX','CO','CL']`, the frontend `COUNTRY_FLAG` map adds 🇨🇴 and 🇨🇱, and the admin page's "Seed defaults" section exposes one button per country. The e2e suite grows to 41 specs.
## 7. Epic 7: Cloud Deployment and Operations

The only supported production target is the OCI VM deployment. The legacy
stories below are historical records, not pending work or an operational
fallback. Their original implementation/runbooks remain in Git history.

### Story 7.1: Document Cloud Run, Firebase, and Supabase deployment - #128

**Status:** Historical; legacy runbooks retired by #223

**Summary:** Original deployment documentation is retained in Git history.
`docs/deploy.md`, `docs/plan.md`, `README.md`, and `docs/technical-spec.md`
describe the supported OCI architecture.

### Story 7.2: Make cookie sessions and Prisma safe for split-origin deployment - #130

**Status:** Implemented in this change

**Acceptance criteria:** `COOKIE_SAME_SITE` is configurable, production can
use `SameSite=None; Secure`, state-changing requests validate Origin/Referer,
and local tests continue to pass.

### Story 7.3: Deploy the API to Cloud Run - #125

**Status:** Historical; deployment workflow retired by #223

**Historical acceptance criteria:** GitHub Actions builds and pushes the backend image,
runs migrations once using a direct Supabase URL, deploys with minimum
instances `0`, caps maximum instances, injects Secret Manager values, and
smoke-tests `/health` and `/ready`.

### Story 7.4: Deploy the SPA to Firebase Hosting - #127

**Status:** Historical; deployment workflow/config retired by #223

**Historical acceptance criteria:** Firebase Hosting served `frontend/dist`, preserved SPA
routing and security headers, builds with `VITE_API_BASE_URL`, and verifies a
real Firebase-origin login flow against Cloud Run.

### Story 7.5: Back up and restore Supabase Free PostgreSQL - #124

**Status:** Historical; scheduled workflow retired by #223

**Historical acceptance criteria:** An encrypted public-schema dump was uploaded
to private GCS storage. Ongoing OCI daily backups and disposable/production
restore procedures are now documented in `docs/database-backups.md`.

### Story 7.6: Retire Deno and OCI production infrastructure - #129

**Status:** Superseded by OCI reactivation issue #166

**Historical acceptance criteria:** Deno entry-point files and the original OCI
production scripts were removed while GCP was primary. The local Docker/Podman
stack remained supported. OCI is reintroduced in the post-audit flow tracked by
#166.

### Story 7.7: Validate the production cutover and disaster recovery drill - #126

**Status:** Historical; legacy drill retired by #223

**Summary:** The original deployment cutover and rollback drill is retained in
Git history. `docs/cutover-drill.md` now records OCI release acceptance and
recurring recovery evidence; it does not route traffic to a stale legacy DB.

### Story 7.8: Reactivate OCI production deployment - #166

**Status:** Shipped; OCI deployment accepted

**Acceptance criteria:** The current post-audit application is deployable to
an ARM64 OCI VM with Caddy, nginx, PostgreSQL, and Upstash Redis. The final
Supabase database backup restores into the OCI PostgreSQL container without
development seed data. Encrypted OCI Object Storage backups and a production
restore drill are documented. The OCI tag workflow deploys only tested exact
refs. The temporary manual GCP fallback has since been retired in #223. A
release tag records the complete deployment and recovery flow.

### Story 7.9: Sunset legacy deployment automation and GitHub configuration

**Tracking:** #224 (cloud-independent disposable restore), #223 (repository
retirement), #222 (operational GitHub cleanup).

**Acceptance criteria:** Legacy deploy/backup workflows and supporting files
are removed; OCI guards, daily backups, restore safety, local development, and
all CI checks remain. Runbooks describe only OCI operations and retain the
four OCI recovery-secret copies. After repository merge and recorded scheduled
backup/previous-restore evidence, remove only the 3 legacy repository secrets
and 14 variables listed in `docs/deploy.md` section 9. Cloud resources, the
Firebase redirect, historical tags, and retained archives/keys are unchanged.
