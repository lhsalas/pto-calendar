# PTO / Vacation Calendar App — Testing & Automation Strategy

## 1. Purpose
This document defines the testing and automation strategy for the PTO calendar MVP. It complements the high-level testing references in `plan.md` §14, `technical-spec.md` §14, and the quality stories in `backlog.md` Epic 5 by specifying tooling, test data, coverage targets, CI/CD automation, and merge policy.

## 2. Quality Goals
- Permission rules are never bypassed (authorization is the highest-risk surface).
- Calendar rendering is correct for every supported edge case (single-day half-day, multi-day crossing weekend, overlapping attempts, adjacent-month bleed).
- The team can refactor backend services with confidence that regressions are caught automatically.
- The MVP is deployable to an internal environment with a single command.

## 3. Test Pyramid

```
       /\
      /  \      E2E (Playwright) — small, focused on critical journeys
     /----\
    /      \    Integration (Vitest + Supertest + ephemeral Postgres)
   /--------\
  /          \  Component (Vitest + React Testing Library)
 /------------\
/              \  Unit (Vitest) — pure logic, no I/O
```

## 4. Tooling Matrix

| Layer | Framework | Notes |
|---|---|---|
| Backend unit | Vitest | Matches Vite/TS stack; faster than Jest |
| Backend integration | Vitest + Supertest | Boots Express app in-process |
| Frontend unit/component | Vitest + React Testing Library | `@testing-library/user-event` for interactions |
| Shared API client unit | Vitest | Runtime-neutral Node suite; service-free loopback fixtures only |
| Local agent credential unit | Vitest | Fake store/terminal ports, private Linux temporary directories; never a real user keychain |
| CLI unit and command process | Vitest | Compiled entry point, isolated loopback service and temporary home, synthetic tokens and private terminal |
| Local MCP unit and protocol process | Vitest | Classic initialization over actual stdio, loopback-only fake API, synthetic credentials |
| API mocking in component tests | MSW | Reuses OpenAPI schemas where possible |
| E2E | Playwright | Strong cookie/session support, trace viewer, cross-browser |
| Coverage | `@vitest/coverage-v8` | `text`, `lcov`, `json-summary` reporters |
| Lint | Oxlint | Native TypeScript rules plus pinned React Hooks JS plugin and local fetch guard |
| Format | Oxfmt | Hooked via lint-staged |
| Type check | `tsc --noEmit` | Backend, frontend, API client, agent credentials, CLI and MCP in CI |
| Mutation (post-MVP) | Stryker | Optional, not enforced for MVP |

React and React DOM use the same 19.x runtime line in the frontend and root
test dependency graph. Their type packages also share the 19.x line; component
tests must not resolve a second React runtime. Toast provider tests exercise
batched pushes, duplicate refresh, dismissal, eviction and expiry under Strict
Mode, including cleanup of timers on unmount.

## 5. Coverage Targets

Coverage targets are declared in `vitest.config.ts`. The backend unit CI job runs
`npm run test:coverage -w backend` and enforces its configured thresholds. Its
`backend-unit-coverage` artifact comes from `backend/coverage-unit`, separate
from integration's `backend-coverage` (`backend/coverage`), frontend's
`frontend-coverage`, `api-client-coverage`, `agent-auth-coverage` and
`cli-coverage`. For local
security changes, run that direct unit coverage command with a fake test-only
environment; a plain `npm test` does not enforce the coverage thresholds.

**Shared API client (#259):** `packages/api-client` is a third workspace with
its own gate in `packages/api-client/vitest.config.ts`. The package totals
require at least **90%** lines, statements and functions and at least **80%**
branches. The security-sensitive surfaces — origin binding, the sanitized
error envelope, the transport and retry policy, the wire parser and input
validation — require **100%** on every metric. Only test files are excluded
from the report; no source file is exempt. The CI artifact is
`api-client-coverage` (`packages/api-client/coverage`), produced by the
`Frontend tests` job and required by the `Coverage gate` job.

**Local agent credentials (#260):** `packages/agent-auth` adds matching root
scripts and the `agent-auth-coverage` (`packages/agent-auth/coverage`)
artifact. Its single instrumented unit run executes in the existing
`Frontend tests` job, next to the frontend and #259 API-client runs; unlike the
API client's separate test and coverage invocations, the credential workspace
has one coverage-enforcing run. Its report is downloaded and summarized by the
existing `Coverage gate` job; no job, required status check or existing
artifact is renamed or replaced. Module totals require at least 90% lines,
statements and functions and 80% branches. Credential selection, validation,
file permissions, keyring transport and secret-entry paths require 100%
TypeScript unit coverage on every metric. The existing backend, frontend and
#259 API-client coverage floors are unchanged.

The independent #260 provider rehearsal compiled the workspace and exercised
exact-scope create/read/update/remove and locked refusal on disposable Gnome
Keyring 51.1 on Fedora 45, with libsecret 0.21.8.2, PyGObject 3.58.1,
Python 3.15.2 and a private D-Bus. It used no HTTP, desktop keychain, or real
credentials. This tests one Linux provider combination; it does not replace
the CI gates or certify other hosts or production.

**CLI (#261, #262):** `npm run test:coverage -w cli` first builds the
private dependencies and executable, then runs command validation, credential
safe execution, output, and direct child-process suites. Required coverage
is 100% for parsing/validation, credential execution, command entry,
confirmation, create-intent storage, write execution and output sanitization,
and at least 90% lines, statements and functions and 80% branches overall. The existing
`Frontend tests` job produces `cli-coverage` (`cli/coverage`); the existing
`Coverage gate` verifies and summarizes it with the earlier artifacts. Local
verification additionally uses a disposable pseudo-terminal and a compiled
backend with synthetic session-generated PATs: verify cookie-free CLI reads
and 401s after revoke and expiry, with no production access.

Write process tests cover default-off invocation policy, PTY confirmation and
cancellation, exact record targeting and version headers, and preserving or
explicitly clearing a note. Journal tests verify synchronization ordering and
that flush errors prevent dispatch. The disposable compiled CLI/backend proof
also checks the server write flag, lead self-scope denial, same-key create
recovery after a lost response, stale PATCH and DELETE, and one audit per
committed write under overlap and replay.

**Local read-only MCP (#263):** `npm run test:coverage -w mcp` first builds the
private dependencies and versioned stdio executable. It tests advertised and
runtime schemas, bounded tool calls, notes and credential handling, request
cancellation and closure, and negotiation with the pinned classic SDK across
real local processes. Framing, validation, launch and credential handling
require 100% of all four metrics; package totals require at least 90% lines,
statements and functions and 80% branches. The `Frontend tests` job
uploads `mcp-coverage` and the existing `Coverage gate` verifies it. Local
verification also connects to a compiled disposable backend with
session-issued PATs to test owner filtering, authorized note access and
rejection after revocation or expiry without a reconnect. Actual user-client
installation and approval certification remain separate work.

**Local writable MCP (#264):**
`npm run test:coverage -w mcp` covers the three mutation tools on the same
private stdio executable and SDK. Validation/authorization paths require 100%
unit coverage across metrics; package totals keep at least 90% lines,
statements and functions and 80% branches. The contract under test is
exact `PTO_MCP_WRITES=1` default-off enablement, strict `preview | apply`
schemas with a `previewId` only on `apply`, canonical dates/day-part/version
arguments and a closed nonempty `changes` object, preview-only no-mutation
proof, scope/live-role denial, flag-off refusal, idempotent create replay,
version-conflict refusal, note preserve versus explicit `null`/`""` clear
without raw-note output, expired/unknown-result reconciliation with only the
same credential/payload/key inside the proven window, and no blind
`PATCH`/`DELETE` retries. Separate compiled-process suites use a fresh
private `HOME`, a loopback-only mock and synthetic credentials to check tool
advertisement, metadata/text parity, strict extra-key rejection, accurate
not-read-only/additive/destructive hints, per-call authorization and
revocation, `Retry-After` guidance, redaction and one request per `apply`.
Cancelled stdio calls are tested before dispatch and after a committed
fixture write; the latter does not imply rollback. A restarted server with
a lost create response and no usable preview ID must refuse without any
API traffic and require reconciliation. Independent unit cases
test expiry at dispatch, cross-operation target exclusion, create-key binding
across previews, and exact effective PATCH changes.
Injection payloads in notes/names and protocol/log secret checks are
covered. The owning lanes run the real compiled MCP/backend/PostgreSQL proof
against an identity-validated disposable lease with both API rollout modes
and the existing reset procedure, checking exact row/version/audit effects,
rollback or no-op on denial, update/delete concurrency and one committed
create/audit under a lost response and replay; the baseline read probe stays
intact. These tests do not certify a host permission flow. Actual per-call
host approve/reject evidence belongs to #266–#268, and production stays closed.

**Known baseline diagnostic (2026-11-15):** the coordinator reproduced
`npm run test:coverage -w backend` failure on unchanged master `156cc6f` and the
documentation-only #246 candidate, with no backend/frontend/package/CI source
diffs. All **269 unit tests pass**, but authorization has **66.66% lines / 60%
branches**, user services **85.24% lines / 87.5% branches**, and `requireAuth`
**90% branches**, below declared 100% targets (other metrics also fail).
This was an additional diagnostic failure, **not a #235/#246 regression**.
#270 adds behavioral coverage and enables the unit coverage command in CI.
Passing integration/aggregate coverage does not substitute for unit thresholds.

The test toolchain is pinned to a supported, patched line: `vitest` and
`@vitest/coverage-v8` are on the matching 5.1.x line, `vite` is on the patched 8.3.x
line, and `concurrently` and `lint-staged` are on patched releases.

Oxlint 1.97.0 runs the frontend's previous core and TypeScript rule baseline.
All 16 `eslint-plugin-react-hooks@7.1.1` recommended rules, including compiler
diagnostics, run through Oxlint's JavaScript-plugin API under the
`react-hooks-js` alias; the 14 overlapping native React rules stay disabled.
The local `pto/no-restricted-fetch` rule preserves issue #77's bare-`fetch()`
selector, message, and three exemptions. `npm run test:lint-config` exercises
these compatibility paths through normal Oxlint config discovery, and CI runs
it in the existing **Lint** job. JavaScript plugins are alpha, so both Oxlint
and the Hooks plugin remain exactly pinned.

`eslint-plugin-react-hooks` still declares ESLint as a peer. npm therefore
keeps `eslint@10.16.0` in the lockfile even though no direct ESLint dependency
or ESLint config remains; `npm explain eslint` shows that peer resolution.
Do not add a peer override to hide it.

All six workspaces declare TypeScript `~6.0.3`, resolving one 6.0.x compiler.
The former typescript-eslint peer constraint is retired with the ESLint
configs, but TypeScript 7 is not independently validated and remains blocked
by Dependabot's `>=7` ignore rule. Keep the strict compiler settings,
NodeNext/backend and Bundler/frontend module resolution, explicit global types,
and backend build
`rootDir` unchanged. Do not suppress migration errors with `ignoreDeprecations`
or broaden `skipLibCheck`; the matcher declaration regression below must also
typecheck with `skipLibCheck: false`. See the
[TypeScript 6.0 release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html)
for the changed compiler defaults.

Both the root and each workspace declare the runner and coverage provider.
Keep their versions aligned: `npm ls vitest @vitest/coverage-v8` must show a
single resolved version of each, with exactly matching runner/provider versions.
The root declarations keep the provider resolvable from the hoisted runner and
prevent a second Vitest copy from receiving the frontend's matcher augmentation.
`frontend/tests/setup.ts` registers the standalone jest-dom matchers with
`expect.extend`. `frontend/tests/vitest.d.ts` augments Vitest 5's `Matchers<R, T>`
interface because jest-dom 7.0.1's bundled adapter still uses the old
`Assertion<T>` interface. The frontend typecheck includes this declaration and
`vitestMatchers.test.ts`, which checks both synchronous (`void`) and asynchronous
(`Promise<void>`) matcher return types without loading the Jest-global types.

Vitest 4 removed `poolOptions`, so the integration suite uses the top-level
`fileParallelism: false` and `isolate: true` instead of the old
`poolOptions.forks.singleFork`. The specs share one database, so they must run
sequentially, and each file needs its own module registry so a file that
disconnects the shared Prisma client does not break the next one. The
integration config also sorts the spec files by path, because Vitest otherwise
orders them by cached duration, which differs between a workstation and CI.

Vitest 4's V8 coverage provider counts defensive fallback branches that an
earlier version did not. Those branches are covered by tests rather than by
relaxing a threshold: `usePtoList` has a dedicated spec that exercises the
non-`Error` fallback by mocking the API boundary, and the `AuthContext` and
`PTOViewModal` specs cover the remaining conditional paths.

| Path | Lines | Branches | Functions | Statements | Notes |
|---|---|---|---|---|---|
| `src/services/authorization/**` | 100% | 100% | 100% | 100% | Highest-risk surface; centralized note-visibility + modification logic |
| `src/services/tokens/**` | 100% | 100% | 100% | 100% | Token parsing, scopes, validity and lifecycle |
| `src/routes/tokens.ts` | 100% | 100% | 100% | 100% | Session-only credential-management HTTP adapter |
| `src/routes/auth.ts`, `src/routes/pto.ts` | 100% | 100% | 100% | 100% | Cookie/PAT identity and every PTO HTTP method |
| `src/middleware/patAuth.ts`, `src/middleware/csrf.ts` | 100% | 100% | 100% | 100% | Credential selection, rollout and verified-only CSRF exemption |
| `src/middleware/tokenManagement.ts` | 100% | 100% | 100% | 100% | Early no-store/session boundary and safe errors |
| `src/lib/logSanitizers.ts` | 100% | 100% | 100% | 100% | Correlation IDs, credential-path redaction and the HTTP logging pipeline |
| `src/lib/logRedaction.ts` | 100% | 100% | 100% | 100% | Credential-safe payload, message, argument and error scrubbing |
| `src/services/audit/**` | 100% | 100% | 100% | 100% | Attribution vocabulary, audit rows and native-transaction audit writes |
| `src/services/pto/validation.ts` | 100% | 100% | 100% | 100% | All PTO business rules |
| `src/services/pto/schemas.ts` | 100% | 100% | 100% | 100% | Shared Zod schemas (route ↔ validation) |
| `src/services/auth/schemas.ts` | 100% | 100% | 100% | 100% | Shared Zod login schema |
| `src/services/auth/**` | 100% | 100% | 100% | 100% | `AuthService` + login schema |
| `src/services/users/**` | 100% | 100% | 100% | 100% | `UserService` |
| `src/middleware/requireAuth.ts` | 100% | 100% | 100% | 100% | Auth gate |
| `src/middleware/cookieSession.ts` | 80% | 80% | 80% | 80% | Cookie-session factory |
| `src/middleware/errorHandler.ts` | 80% | 80% | 80% | 80% | Centralized error formatter |
| `src/lib/lifecycle.ts` | 100% | 100% | 100% | 100% | Documented target only; no explicit unit threshold is currently configured or enforced |
| `src/services/pto/PTOService.ts` | 90% | 80% | 90% | 90% | CRUD + overlap checks; create/overlap paths have direct unit coverage |
| `src/services/calendar/CalendarQuery.ts` | 80% | 80% | 80% | 80% | Overlap SQL + expansion |
| `src/services/audit/AuditLogService.ts` | 100% | 100% | 100% | 100% | Required for audit correctness; the whole `src/services/audit/**` directory is enforced at 100% |
| Other backend services | tracked | tracked | tracked | tracked | Reported, not blocking |
| Frontend critical pages (`pages/CalendarPage.tsx`) | 80% | tracked | tracked | tracked | Reported and blocking |
| Frontend critical components (`components/pto/PTOFormModal.tsx`, `components/calendar/DayCell.tsx`) | 80% | tracked | tracked | tracked | Reported and blocking |
| Other frontend | tracked | tracked | tracked | tracked | Reported, not blocking |

`lib/rateLimit.ts` is measured by integration coverage, including synthetic Redis
command tests that exercise the actual limiter and store without a Redis service.
These tests do not certify behavior against a real Redis deployment.

Token foundation tests include synthetic successful/failing persistence with
`DEBUG=prisma:client` and `DEBUG=*`, without opening a socket. They check that
native token operations do not expose a digest or raw token in diagnostics or
exception causes. Pool tests cover transaction isolation, rollback, release,
owned/borrowed cleanup and fail-closed errors. Written PostgreSQL tests cover
concurrent issuance, invalidation and UTC round-trips across process timezones;
these require a separate identity-verified disposable-database run before
claiming database-backed guarantees.

> **Coverage partition.** Service-layer files (`lib/lifecycle.ts`, `services/pto/**`, `services/audit/**`, `services/calendar/**`) are measured by the **unit** run (`backend/vitest.config.ts`) and excluded from integration. User/health/holiday routes and `lib/rateLimit.ts` remain measured by the **integration** run and excluded from unit coverage. Token/auth/PTO routers are deliberately included in both runs, each with a 100% unit floor. New route/security code is never blanket-excluded; the rollout schema lives in the instrumented auth service rather than excluded env wiring. Existing config/session-secret exclusions are unchanged. The sets are not strictly disjoint: for example, `lib/prismaClient.ts` and holiday services can appear in both reports. The PR-comment backend summary uses integration coverage only; configured path thresholds in each run are separate gates.

Token-management tests exercise all-role ownership, fresh password/version
proof, failed-auth limiting, bearer/mixed denial, CSRF, no-store and correlation
headers on parser/auth/limiter failures, show-once metadata/error redaction,
concurrent HTTP cap enforcement, reset/setup and application-owned pool cleanup.
Mocked in-process unit transport is separate from the disposable PostgreSQL
integration suite; written tests alone do not certify a database-backed result.

#252 adds three layers of audit evidence.

- **Unit** — `src/services/audit/auditContext.test.ts` pins the attribution
  vocabulary and the rule that a credential type is derived from verified
  server state; `src/services/audit/nativeAudit.test.ts` pins the native audit
  statement, the empty-batch no-op and the public-ID-only values;
  `src/services/audit/AuditLogService.test.ts` pins the stored attribution
  columns and the NULL fallbacks. `src/services/pto/PTOService.test.ts` and
  `src/services/tokens/tokenService.test.ts` pin that each mutation writes its
  audit row in the same transaction, that a denied or invalid change writes
  none, and that a repeated revocation writes no duplicate row.
- **Logger capture** — `src/lib/logRedaction.test.ts` covers the scrubbing
  helper, and `src/lib/logger.test.ts` builds pino from the **production**
  `LOGGER_OPTIONS` and `createPinoHttpOptions` and captures real output on the
  success, failure and debug paths: new credential field names, arbitrarily
  nested and cyclic shapes, passwords, `Authorization`, raw tokens, digests and
  setup-token hashes must never appear, while the fixed endpoint label and the
  safe correlation ID must survive. The regression cases are the production
  shapes that leaked before: a credential bound to a child logger at any depth,
  an error whose `name` carries a personal token, and a request- or
  error-shaped value interpolated into a message. The `pino-http` child is
  exercised through the same factory, so the request pipeline uses the
  credential-safe error serializer.
- **Integration (disposable PostgreSQL)** — `tests/integration/credentialAudit.test.ts`
  asserts the real rows: attribution columns, note-text absence, one row per
  public token ID, no row for a no-op, history that survives token deletion,
  legacy rows that are never backfilled, the CHECK constraints, and a
  constraint-trigger rollback that leaves no committed mutation and no audit
  row. It also drives the **real HTTP surface**: a cookie session and a
  verified personal token each produce a persisted row with the right
  credential type, source token ID, target owner and correlation ID, and a
  denied request produces none. Native mutations, credential-version changes
  and PTO update/delete each roll back when their audit row cannot be written,
  two independent native connections produce exactly one row per changed
  public ID, and a temporary custom schema proves that the quoted table names
  and the audit row live in the same schema and transaction. Every assertion is
  scoped to the generated fixture actors, owners and entities, and the
  temporary trigger and schema are always removed.
  `tests/integration/credentialLogging.test.ts` captures the **production**
  logger options through the real request pipeline and asserts that a submitted
  password, an `Authorization` credential and a rejected request body never
  reach a log line while the endpoint label and the correlation ID do. The file
  creates and clears audit rows in FK-safe order (audit rows before users).
  Written tests alone do not certify a database-backed result.

#253 adds three layers of quota evidence.

- **Unit** — `src/middleware/agentQuota.test.ts` pins the bounded policy and
  its defaults, the namespaced keys of every counter, the compensation of a
  verified attempt, the fail-closed behavior of an unavailable or uninitialised
  shared store, the rejection envelope with its `Retry-After`, draft-7 headers
  and correlation id, and the process-local counter's window and floor.
  `src/lib/rateLimit.test.ts` pins the shared connection lifecycle (one
  connection per store URL, released with the last application, a connection
  that cannot be closed cleanly) next to the existing address-key behavior.
  `src/middleware/patAuth.test.ts` proves that a repeated failed verification
  is refused **before** the credential lookup and that a verified secret is
  given its budget back; `src/middleware/requireAuth.test.ts` proves the
  verified-session traffic budget; `src/routes/tokens.test.ts` proves the
  issuance and issuance-password budgets, including that a rejected issuance
  writes neither a token row nor an audit row and that the password budget
  covers every verification rather than only the failed ones.
  `tests/unit/applicationCleanup.test.ts` pins the per-application cleanup:
  a repeated release must not take a connection another live application
  still owns. `tests/unit/rateLimitComposeConfig.test.ts` pins that every
  limiter value reaches the container as an explicit bounded operator
  override whose default equals the schema default.
- **Integration (disposable PostgreSQL)** — `tests/integration/agentQuota.test.ts`
  asserts the real HTTP behavior: two verified users behind one address keep
  independent budgets, two verified tokens of one owner keep independent token
  budgets, an invalid bearer flood stops before the credential lookup (proved
  through the untouched usage timestamp of a valid token), a verified secret
  never consumes the failure budget, issuance password failures are bounded
  without locking the browser login, the password budget bounds the bcrypt
  comparisons themselves (proved with a spy over the real comparison, so no
  further comparison runs once the budget is used, including after a request
  that was denied for its scope), token creation is bounded separately from
  ordinary reads, one owner budget stays apart from another owner and from
  ordinary reads, a budget restarts when its window elapsed, a rejection never
  exposes a credential or a store address and reports the remaining delay of
  the rejecting window, and an unavailable shared store fails closed instead of
  running unmetered.
- **Real-Redis certification** — `tests/integration/rate-limit-real-redis.test.ts`
  runs against an explicit disposable fixture (`RATE_LIMIT_TEST_REDIS_URL`).
  The file fails with a clear error when the fixture is missing; it never falls
  back to an ambient store, never uses a process-local substitute and never
  skips. It proves that the counter lives in the store (an independent
  connection reads and extends it), that two running application instances
  share one budget, that an application restart continues the same counter,
  that concurrent attempts are counted exactly once, and that the counter
  expires with its window. It also pins the compensation semantics against a
  real store: a compensation that is held across a window expiry leaves the
  new window's count and expiry untouched, the same attempt is compensated
  only once, and a compensation whose window is gone never creates a counter.
  Cleanup removes only the fixture's own keys. The CI backend-integration job
  starts an isolated Redis service and exports that fixture so the
  certification actually runs.

`scopedPatAuth.test.ts` adds the three-role × own/other × ten-scope-profile
matrix on list/detail/POST/legacy PUT/DELETE, including impossible member/team
credentials failing closed. Notes are checked on every note-bearing response.
It covers strict/duplicate/mixed credentials, default-deny routes and methods,
both rollout flags, cross-instance revocation/expiry/password/version/role
invalidation, an actual PostgreSQL missing-relation verifier failure, and
production-mode cookies/CSRF. Production tests substitute only Redis's
external store adapter with an in-memory store while retaining real limiters
and PostgreSQL; they do **not** certify real Redis. Pino output is captured at
trace level for HTTP credential-redaction checks, not every possible external
production diagnostic configuration.
Unit fixtures also exercise the shared parser at its browser and verified-PAT
positions, invalid bearer/mixed requests before parser errors and IP limiting,
and denied-request URL and correlation-ID redaction.

#255 adds unit coverage for query validation and signed cursors, plus a YAML
contract test for legacy arrays, bounded pages, and null-only list notes.
`pto-pagination.test.ts` uses disposable PostgreSQL to traverse 1,050
matching rows, verify pre-limit owner filtering and sort-key ties, and check
deletion or movement between pages. It also checks cursor errors and
correlation IDs, the 366-day bound, and note redaction across credential types.
The existing Chromium tests still exercise the unchanged browser response.

A coverage run fails if a **blocking** path falls below its configured threshold.
The local integration requirement remains All files lines ≥90%; since #313 the CI
`Coverage gate` job also enforces a **workspace floor** of 95% lines, branches
and functions on the six published artifact pairs (see §10.1b). Integration
route thresholds remain enforced by its Vitest run.

## 6. Backend Test Conventions

### Express 5 migration baseline (#229)

Express **5.3.0**, body-parser **2.4.0** and Express types **5.0.6** replace the
4.x runtime/types together. The direct body-parser declaration stays aligned
with Express's compatible 2.x dependency; `express.json({ limit: '100kb' })`
remains the application's parser. That migration did not change route paths,
payloads, query-parser setting, limiter versions or middleware order; later PAT
selection defers that same parser only for Authorization requests. See the
[official migration guide](https://expressjs.com/en/guide/migrating-5.html).

`server.test.ts` characterizes the same HTTP outcomes before/after the upgrade:
missing/unsupported bodies produce 400 validation errors; malformed/oversized
JSON without Authorization retains the existing generic 500 envelope without a
request ID because parsing precedes logging. This documents the baseline, not a new parser-error
policy. Scalar/reordered range queries retain bounds/date validation; duplicate
and bracket-form required parameters remain invalid despite the framework's
simple query-parser default. Async rejection tests cover explicit `next(err)`
and Express 5 automatic forwarding with one JSON response and one error log.

Request-serializer and captured pino-http tests verify fixed URL labels and the
constant fallback for unknown or dynamic paths, including malformed and
multiply encoded synthetic PATs in denied requests. Logs must omit secrets,
authority, query and fragment without relying on route metadata.

`index.test.ts` invokes a mocked listen callback, never a real occupied port:
successful binding logs readiness; bind errors are rethrown into the already
installed fatal exception lifecycle and cannot log false readiness. Existing
lifecycle tests retain the nonzero fatal-exit contract. Password-reset integration
tests retain member/other-lead/sole-lead/self/unknown-user permissions, session
invalidation and audit coverage. The #237 note omission/clear/set and browser
regressions, #281 readiness tests, and all coverage thresholds remain unchanged.

### 6.1 Unit tests
- Cover pure functions and helpers: `validatePtoPayload`, `canModifyPTO`, `canViewNote` (note-visibility helper that delegates to `canModifyPTO`), `createPto`, `findOverlapping`, `expandPTOToDates`, `isWeekend`, `normalizeDayPart`.
- Cover every shared Zod schema in `services/pto/schemas.ts` and `services/auth/schemas.ts` with accept/reject path tests (schemas are the contract between routes and the validation layer).
- Cover the middleware layer (`cookieSession`, `errorHandler`, `requireAuth`) at the unit level by mocking the relevant module boundaries — these are no longer covered only transitively through the server test.
- Cover `lib/lifecycle.ts` (`installShutdown` + `shutdown`) directly: SIGTERM/SIGINT drain path, uncaughtException/unhandledRejection force-exit path, `SHUTDOWN_TIMEOUT_MS` grace timer via `vi.useFakeTimers`, `prisma.$disconnect` rejection path, and `server.closeAllConnections()` (Node 18+) guard.
- No DB or network access.
- Use table-driven tests for boundary cases.
- Tests must not mutate `process.env` directly without restoring it. Cache env state via `beforeAll`/`afterAll` (capture the original values, set required vars in `beforeAll`, restore originals in `afterAll`), calling `resetEnvForTests()` (or the equivalent env-cache reset helper) after setting and after restoring so the `loadEnv()` cache doesn't leak between files. This prevents one test file's env from influencing another's cached configuration.

### 6.2 Integration tests
- Spin up an ephemeral PostgreSQL container per CI job (GitHub Actions service container).
- Apply Prisma migrations on test setup.
- Reset between tests with `TRUNCATE ... CASCADE`.
- Use Supertest to hit Express routes with a real session cookie.
- The shared rate-limit certification (#253) needs a disposable Redis as well:
  the integration suite reads the explicit fixture `RATE_LIMIT_TEST_REDIS_URL`
  and fails with a clear error when it is missing. CI and the opt-in local
  runner provision it automatically. When supplying your own fixtures, point
  the variable at a disposable Redis instance.
- Cover at minimum:
  - Authenticated member creates own PTO
  - Member edits/deletes own PTO
  - Member cannot edit/delete another user's PTO (403)
  - Team lead edits/deletes another user's PTO (200/204)
  - Unauthenticated requests return 401
  - State-changing requests from an untrusted Origin return `403 CSRF_REJECTED`
  - Same-day PTO without `dayPart` is rejected
  - Multi-day PTO is normalized to `all_day`
  - PTO starting or ending on a weekend is rejected
  - Multi-day PTO crossing a weekend is accepted and persisted
  - Overlapping PTO for the same user is rejected (409)
  - Visible-range endpoint returns only overlapping PTOs
  - Audit log entry is written for every update and delete

### 6.3 Authorization tests
- One parameterized test per role × action matrix cell (member, team_lead) × (own PTO, other's PTO).

## 7. Frontend Test Conventions

### 7.1 Component tests
- Test components in isolation with React Testing Library.
- Mock API with MSW handlers that mirror `openapi.yaml`.
- Cover at minimum:
  - `LoginPage` shows error on invalid credentials
  - `CalendarPage` loads current month by default
  - `CalendarHeader` prev/next buttons dispatch correct month change
  - `DayCell` renders PTO chips with user color and day-part label
  - `PTOFormModal` toggles day-part selector on same-day range
  - `PTOViewModal` shows edit/delete only when allowed
  - `Delete` action requires confirmation
  - Submitting an invalid range shows validation error inline
  - `SignedInHeader` offers the destinations the signed-in role may visit (member, team lead, admin), marks the current destination with `aria-current="page"`, keeps one control order and renders the **Back to calendar** link only on the secondary routes

### 7.2 Accessibility checks (post-MVP)
- `axe-playwright` smoke check on `LoginPage` and `CalendarPage`.

## 8. End-to-End Tests (Playwright)

### 8.1 Scope
Keep the E2E suite small and focused on critical user journeys. Heavy logic coverage belongs in integration tests.

### 8.2 Critical journeys
1. **Login flow**: seeded member logs in, lands on calendar, sees their previous month PTO.
2. **Create single-day PTO**: select date, pick `morning`, save, see chip on correct day with correct color.
3. **Create multi-day PTO**: select Mon–Fri range, save, see chips across all weekdays.
4. **Reject weekend start**: attempt to start on Saturday, see inline error, request not sent.
5. **Reject overlap**: create a PTO that conflicts with an existing one, see 409 surfaced as error.
6. **Edit own PTO**: open detail, change date, save, see update reflected.
7. **Delete own PTO**: open detail, confirm, see entry removed.
8. **Permission enforcement**: member sees no edit/delete on another member's PTO; team lead does.
9. **Month navigation**: prev/next buttons refetch and update grid.

Additional shipped journeys (frontend enhancements #18–#26):
- **Default start date** (`e2e/default-start-date.spec.ts`): create modal pre-fills with the 1st of the viewed future month (or today for current/past month) in grid view, and today in list view.
- **Click-to-create** (`e2e/click-to-create-pto.spec.ts`): clicking a weekday cell in grid view opens the create modal pre-filled with that day; weekend cells are non-interactive; chip clicks bubble-stop to the view modal.
- **Today highlight** (`e2e/critical-journeys.spec.ts`): today's cell is rendered with a filled accent circle on the day number, and the "Today" nav button is disabled on the current month.
- **List view** (`e2e/list-view.spec.ts`): list mode shows today through today + 90 days, grouped by month; 90-day window shifts with Next/Previous/Today.
- **Focus rings** (`e2e/focus-rings.spec.ts`): Tab focus produces a visible `box-shadow` ring on inputs, buttons, chips, calendar cells, and the modal close button.
- **Mobile smoke** (`e2e/mobile-smoke.spec.ts`): 375px viewport — page padding shrinks, header wraps, calendar scrolls inside its own container with a sticky weekday header, modal opens and locks body scroll, ≥44px tap targets.
- **Dark mode** (`e2e/dark-mode.spec.ts`): System theme resolves correctly and toggling persists across reloads with no FOUC.
- **Favicon** (`e2e/smoke.spec.ts`): `<link rel="icon">` href ends with `/favicon.svg`.
- **Admin users surface** (`e2e/admin-users.spec.ts`, chromium-only): the team-lead link from the calendar reaches `/admin/users`, the user list renders, "Create user" surfaces the one-time setup link, and the "Back to calendar" link returns to the calendar. The spec cleans up created users in `test.afterAll` via `PrismaClient` using the `e2e-admin-users-` email prefix.
- **Own personal access tokens** (`e2e/token-settings.spec.ts`, chromium-only, 6 tests): a normal member reaches `/settings/tokens` through the calendar **API access** entry and is redirected to `/login` when signed out; issues a token through the dialog — the expiry default (90 days) is read after the form is open — and copies the one-time secret; sees the secret cleared when the dialog is dismissed and after navigating away and back; revokes one token (`Revoke <token name>`) and every token (`Revoke all tokens`) without being asked for a password; and a freshly issued token authorizes `GET /auth/me` with a bearer header and **no browser cookie** (200 before revocation, 401 after revoke-one and after revoke-all). The same spec covers the keyboard path (Tab to the revoke control, `Enter` to open the dialog, `Escape` to close it, focus returned to the trigger), the focus indicator on the focused control, and the page in dark mode at a 360 px viewport with a populated token list, checked for horizontal overflow the same way `e2e/mobile-smoke.spec.ts` does (`scrollWidth <= clientWidth + 1`). The local-target guards and their refusals are asserted in the same file; see §9.5.
- **Versioned PTO writes** (`e2e/critical-journeys.spec.ts`, chromium-only, 3 tests): a fresh edit and a fresh delete carry the expected version as one canonical quoted strong `If-Match` value (`"1"`, `"2"`, …) and the response carries the incremented version. A record that changed after the browser read it is refused: the stale update answers `412 STALE_WRITE`, is attempted exactly once (no silent retry), leaves the newer record untouched and is followed by an explicit recovery — reopening the form loads the current record. The stale delete answers `412 STALE_WRITE` as well and the record survives. The journeys use the real browser against the disposable development database; the direct fixture request is a controlled own request that always states the expected version, and it refuses to run against anything but a loopback origin. See §9.6.
- **Signed-in header** (`e2e/signed-in-header.spec.ts`, chromium-only, 12 tests): the shared top menu of the four signed-in routes. A member sees only the **API access** destination, a team lead reaches **Holidays**, **Manage users** and **API access**, and the current destination is marked with `aria-current="page"` — also when the route is opened with a trailing slash, which addresses the same route. A direct visit to a secondary route still offers the **Back to calendar** link, and the Calendar has none. Sign-out returns to the sign-in form from every signed-in route, and the theme survives the navigation between them. At a 1440 px viewport the header spans the page width on every route and its title shares one row with the controls. The header keeps one control order (theme, navigation, identity, sign out), every control meets the 44 px touch target and carries the shared focus ring, the keyboard reaches the controls in the DOM order, the focused control shows the focus ring and a focused link is activated with the keyboard alone, and a long signed-in name wraps at 360 px without clipping the header or overflowing it horizontally, in light and dark mode, on all four routes. Every theme option paints its focus indicator **inside** its segment, because the switcher clips its overflow; the check reads the accent tokens from the theme instead of a fixed color, and expects the lighter `accent-100` on the unselected dark segment. The long name is a **read-only fixture**: the exact `GET /auth/me` read is intercepted in that one test, the real request is still made with the real session, and only the displayed name is replaced — the identity, its role and the session stay real, nothing is written, and no account is created. The header is measured on its own, so the page-body widths tracked in #319 cannot hide a header that does not fit.
- **Signed-in page layout** (`e2e/signed-in-page-layout.spec.ts`, chromium-only, 7 tests): at 360, 768, and 1440 px in both themes, the banner, main area, and a primary section share the reference gutters (16/24/32 px) without horizontal overflow. Narrow-page checks cover empty and populated lists, long names and addresses, both setup-link fields with their **Copy** buttons, and reachable **Reset password** and **Revoke** actions. The **CLI and local MCP setup** link still scrolls to its section. The layout tests use synthetic API responses and reject unexpected requests; existing workflow tests still exercise the real backend.

### 8.3 Configuration
- `playwright.config.ts` uses a `webServer` block that boots only the Vite frontend (`npx vite` on :5173). The backend is started separately by CI (via `npm run dev -w backend` in the background, polling `/health`) and locally via the two explicit terminals below. Stop any already-running Vite/dev server first and let the Playwright `webServer` boot its own: `reuseExistingServer` reuses a live `:5173` server, so a stale server pointed at another API keeps its old baked target and the fixture guard refuses the run.
- Disposable local run — use the same explicit `DATABASE_URL` in both terminals. Direct Playwright does not load `frontend/.env` into its process, so export `VITE_API_BASE_URL` even if the file already names that URL. Override the regular `backend/.env.example` default (`pto`) to point the backend at the same disposable database. Keep the API on `localhost:3000` and the Playwright UI on `localhost:5173` so the browser session cookie stays same-site. Never point test writes or a reset at production, an SSH-forwarded database, or any shared server.
  - One-time disposable `pto_test` setup (existing repo conventions only; never `migrate dev` here):
     ```bash
     npm run db:up
     # Wait for `pg_isready -h 127.0.0.1 -p 5432 -U pto -d pto` to report ready.
     PGPASSWORD=pto psql -h 127.0.0.1 -U pto -d pto -tc "SELECT 1 FROM pg_database WHERE datname='pto_test'" | grep -q 1 || PGPASSWORD=pto psql -h 127.0.0.1 -U pto -d pto -c "CREATE DATABASE pto_test;"
    DATABASE_URL='postgresql://pto:pto@127.0.0.1:5432/pto_test?schema=public' npx prisma migrate deploy --config=backend/prisma.config.ts
    DATABASE_URL='postgresql://pto:pto@127.0.0.1:5432/pto_test?schema=public' npm run db:seed -w backend
    PGPASSWORD=pto psql -h 127.0.0.1 -U pto -d pto_test -c "TRUNCATE pto_requests, audit_logs RESTART IDENTITY CASCADE;"
    ```
  - Terminal 1 — disposable API (purpose-built local credential only; generate with `openssl rand -base64 32`, never a shared or production secret):
    ```bash
    export DATABASE_URL='postgresql://pto:pto@127.0.0.1:5432/pto_test?schema=public'
    export SESSION_SECRET="$(openssl rand -base64 32)"
     export NODE_ENV=development PORT=3000 CORS_ORIGIN=http://localhost:5173
     export PAT_AUTH_ENABLED=true PAT_WRITES_ENABLED=false BCRYPT_ROUNDS=4
     export RATE_LIMIT_MAX=10000 AUTH_RATE_LIMIT_MAX=1000 RATE_LIMIT_BEARER_FAILURE_MAX=1000
     export RATE_LIMIT_USER_QUOTA_MAX=10000 RATE_LIMIT_TOKEN_QUOTA_MAX=10000
     export RATE_LIMIT_TOKEN_ISSUANCE_MAX=1000 RATE_LIMIT_TOKEN_PASSWORD_MAX=1000
     npm run dev -w backend
     # Wait for `curl -fsS http://localhost:3000/health` to succeed before starting terminal 2.
     ```
  - Terminal 2 — disposable browser run from the repo root (same `DATABASE_URL`; the API export overrides any Vite `.env` value):
    ```bash
    export DATABASE_URL='postgresql://pto:pto@127.0.0.1:5432/pto_test?schema=public'
     export VITE_API_BASE_URL='http://localhost:3000'
    npm exec -w frontend -- playwright test --project=chromium --workers=1 e2e/primary-button-bg.spec.ts e2e/list-view.spec.ts
    # Full desktop suite:
    npm exec -w frontend -- playwright test --project=chromium --workers=1
    ```
- `npm run test:e2e -w frontend` only prepends `DATABASE_URL=postgresql://pto:pto@localhost:5432/pto_test?schema=public` (default `localhost:5432`) before `playwright test`. It does not provide `VITE_API_BASE_URL` and does not start or retarget the backend: still export `VITE_API_BASE_URL` explicitly and run the matching disposable backend above on the same database and API origin. The regular `backend/.env.example` default (`…/pto…`) does not match that override, so a backend started from the file default writes to the wrong database.
- The disposable E2E backend runs with `PAT_AUTH_ENABLED=true` and `PAT_WRITES_ENABLED=false`, set on the backend start step only. The token-settings spec depends on bearer authentication being enabled: it asserts that a freshly issued token authorizes `GET /auth/me` and is rejected with 401 once it is revoked. It never skips when a flag is unset — an unset flag fails the assertion instead.
- Two projects:
  - `chromium` (Desktop Chrome) — runs every `e2e/*.spec.ts` and is the only project that drives state-changing flows (create/edit/delete PTO).
  - `mobile-chrome` (Pixel 5) — `testMatch` is whitelisted to `e2e/mobile-smoke.spec.ts`, `e2e/focus-rings.spec.ts`, and `e2e/smoke.spec.ts` only. The whitelist keeps the mobile run from racing against desktop tests that share the dev `pto` database (since the mobile project reuses the same DB).
- `workers=1` in CI to keep the shared Postgres deterministic; the disposable local run above also passes `--workers=1` for the same reason.
- Reuses seeded fixtures from `tests/fixtures/`.
- Auth state stored in `storageState` to skip re-login between tests within a file.
- Trace + video captured on failure, uploaded as CI artifacts.

## 9. Test Data Strategy

### 9.1 Fixtures
- `tests/fixtures/users.ts` — seeded users (one `team_lead`, one `member`) with known bcrypt hashes.
- `tests/fixtures/pto.ts` — sample PTOs covering: single-day morning, single-day evening, single-day all_day, multi-day, multi-day crossing a weekend, conflict attempt.
- `tests/fixtures/calendar.ts` — visible grid ranges including adjacent-month bleed.

### 9.2 Database lifecycle
- Managed local integration uses `npm run test:integration:local -w backend -- --coverage`.
  Testcontainers provisions a fresh PostgreSQL 16 and Redis 7 for each worktree invocation
  on operating system-assigned loopback ports. The runner applies committed Prisma migrations
  to `pto_test` before running the existing suite. Vitest arguments follow `--` and coverage
  uses `backend/coverage`. The backup tests use `pto_test` and `pto_restore_test` on the same
  owned instance and stream client commands through the selected runtime CLI. The runner
  supplies its own session secret and fixture URLs, skips loading `backend/.env`, and keeps
  ordinary application rate limits in memory. The real-Redis spec opts into its fixture.
- External-fixture integration keeps `npm run test:integration -w backend` and
  `npm run test:integration:coverage -w backend` with explicit disposable database and Redis
  endpoints. Set `BACKUP_TEST_SOURCE_URL` and `BACKUP_TEST_TARGET_URL` when using a non-default
  PostgreSQL port. CI retains service containers and the existing coverage gate.
- CI: GitHub Actions service container `postgres:16` with health check.
- Local: `npm run db:up` (calls `node bin/container.mjs compose up -d db`, auto-detects podman or docker) for developers; the dev compose file is `docker-compose.yml` and is documented in `README.md`
- Local: `npm run app:up` (calls `node bin/container.mjs compose -f docker-compose.app.yml up --build`) for the development-only all-in-one stack (db + migrate + backend + frontend, only localhost port 5173) when a contributor has Docker or Podman but not Node.js — exercise this path before merge when the all-in-one compose changes. See `docs/podman.md` for the Podman-specific notes
- CI: `docker-smoke` job in `.github/workflows/ci.yml` runs `docker compose -f docker-compose.app.yml up --build -d` directly (GitHub Actions runners ship with Docker; no `bin/container.mjs` wrapper needed), polls `/health` for up to 90 s, logs in as `lead@example.com`, asserts `GET /holidays/all` returns the expected US/MX/CO/CL counts (proves the auto-seed via `seedHolidays.ts --all` worked), and asserts `POST /holidays/seed {"countryCode":"CO"}` returns `{inserted:0, skipped:42, errors:[]}` (proves the runtime JSON-asset bundling works in the production backend binary). Always tears down with `down -v` even on failure.
- Playwright's `cleanupCreatedUsers()` helper (`frontend/e2e/admin-users.spec.ts`) reads `DATABASE_URL` first and falls back to `postgresql://pto:pto@localhost:5432/pto_test?schema=public`. The `npm run test:e2e -w frontend` script prepends `DATABASE_URL=…/pto_test…` (default `localhost:5432`) so a fresh local clone targets the disposable database (CI does the same via the job's `env:` block), but it does not supply `VITE_API_BASE_URL` and does not start the backend: the disposable run still requires an explicitly exported `VITE_API_BASE_URL` and the matching disposable backend from §8.3 on the same database and API origin. The hardcoded fallback deliberately points at `pto_test`, not `pto` (the dev DB and the `backend/.env.example` default), so a missing env var doesn't silently target the wrong DB — and a backend left on the file default does not match the script override.
- Prisma migrations run on test setup. Assumes the baseline migration has been generated and committed under `backend/prisma/migrations/` before the first integration test run (see `plan.md` Phase 0). CI runs `prisma migrate deploy`, never `migrate dev`.
- `TRUNCATE pto_requests, audit_logs RESTART IDENTITY CASCADE;` between tests (keep `users` seeded once). The seed script itself must be **idempotent including password hashes** — re-running it updates each user's `passwordHash` to match the seed definition, so test fixtures stay reproducible across re-seeds.

### 9.3 Frontend mocking
- MSW handlers mirror `openapi.yaml` response shapes.
- Reuse handlers between component tests and Storybook (post-MVP).

MSW is on **3.0.6** (#228), following the
[official v3 migration guide](https://mswjs.io/docs/migrations/2.x-to-3.x).
The shared Node interceptor uses `onUnhandledFrame: 'error'`; do not replace it
with warnings, bypasses or catch-all responses. Match `/holidays` exactly,
without its query string, and read `new URL(request.url).searchParams` to verify
both range bounds independently of query ordering. `/holidays/all` remains a
separate administration route. `mswSetup.test.ts` covers default matching,
unhandled API rejection and override reset; calendar tests retain the 42-cell
render and PTO/holiday navigation-range assertions.

The installed MSW 3.0.6 metadata requires Node >=22.12 and optional TypeScript
>=5.9/Vite >=6 peers, met by Node 24.23.0, TypeScript 6.0.3 and Vite 8.3.4.
Vitest's 5.1.0 mocker accepts MSW `^2.4.9 || ^3.0.0`; React remains 18.
Root `http`/`HttpResponse` exports are still present in published 3.0.6, so this
migration preserves those imports and existing handler bodies/set. No Vite
plugin or browser worker is introduced; keep #227's matcher setup and coverage
targets unchanged.

### 9.4 Parallel issue work: exclusive disposable-test lease

For the [approved #246 execution plan](agent-access-delivery-plan.md), worktrees
do **not** isolate DBs, ports, Compose container names or volumes. Shared-service
integration/E2E/Docker gates and any migrations/truncation/teardown need an
exclusive coordinator-issued disposable-test lease: holder, commit/worktree,
verified non-production DB/service targets, reset scope and cleanup/release.
Never infer the target from a default `.env` or a test script's DB fallback.
Static/unit checks without shared services may run in isolated worktrees.

### 9.5 Disposable token-settings fixture (`e2e/token-settings.spec.ts`)

- **Explicit local targets, no ambient fallback.** The spec reads `DATABASE_URL` and `VITE_API_BASE_URL` from the environment and refuses to start when either is missing: there is no built-in default URL, so a run can never drift onto an unintended database or API. The database URL must use the `postgres`/`postgresql` scheme, one of the literal hosts `127.0.0.1`, `::1` or `localhost` (a DNS name such as `127.example.com` is refused, not treated as a loopback address), the exact database `pto` or `pto_test`, and at most the optional `?schema=public` parameter — a `?host=`/`?port=` override or any other parameter is refused. The API URL must be http(s), on one of the same literal hosts, and carry no URL credentials. The refusals are covered by negative assertions inside the spec.
- Every test creates its own randomized, non-admin member — `e2e-token-settings-<uuid>@example.com`, role `member`, a bcrypt-hashed throwaway password — through `createPrismaClient`, and removes it in `test.afterEach`: the owned token rows first, then the audit rows that actor wrote, then the user row. The reference is cleared before the next setup runs, so a failed setup cannot leave a stale account behind for the cleanup hook. Nothing shared is touched, no seeded account is revoked, and `revoke all` only ever runs against the account the test itself created.
- The bearer probes use a standalone Playwright `APIRequestContext` (`playwright.request.newContext`), never `browserContext.request`: the context has no browser cookie jar (the spec asserts `storageState().cookies` is empty) and talks to the explicit loopback API base with `maxRedirects: 0`, so a synthetic credential probe never follows a redirect to another endpoint. Reading the owned metadata for the scope/expiry assertions uses a second, separately logged-in context, so the probe context stays cookie-free.
- The issued secret is never printed, logged or asserted literally. Every assertion on it compares a derived boolean, so a failure message carries no token value. The clipboard is read back through the real Clipboard API with granted `clipboard-read`/`clipboard-write` permissions, and the comparison happens inside the page, so only the boolean leaves the browser.
- Failure artifacts (trace, video, screenshot) follow the unchanged global artifact policy and may contain the disposable secret. The account is deleted right after the test, so the credential cannot be used afterwards, and no artifact rule is changed to hide a failure.

### 9.6 Versioned-write fixture (`e2e/critical-journeys.spec.ts`)

- The versioned-write journeys create their own record through the real Add PTO form and remove exactly that record in a `finally` block. The cleanup reads the current version first and then deletes with it, so it works whether the journey already deleted the record or the browser bumped its version.
- The record that changes underneath the browser is a **controlled own request**: the same signed-in member changes it through the app's own API with the expected `If-Match` version. No second account, no bearer token and no production credential is involved, and the request always states the version it expects.
- The journeys refuse to run against anything but a loopback origin: the direct fixture request derives the origin from the Playwright base URL and throws on any other host.
- The stale paths are exercised for real: the browser's own write is let through with the precondition it computed, the server refuses it with `412 STALE_WRITE`, and the test then proves that the newer record is neither overwritten nor deleted and that the write was attempted exactly once.
- The existing note journeys in `e2e/note-visibility.spec.ts` keep their assertions; only their cleanup call changed, because a delete now states the expected version.

## 10. CI/CD Automation (GitHub Actions)

### 10.1 Pipeline layout

The test gate is `.github/workflows/ci.yml`. Production deployment is kept in
separate workflows so the CI gate never receives production credentials. The
OCI tag workflow (`deploy-oci.yml`) is gated by CI through the
`workflow_run` trigger (it fires when the CI workflow completes for a tag
push), or a manual `workflow_dispatch` that verifies the exact target commit's
CI checks. There is no direct tag-push trigger in the deploy workflow and no
legacy deployment or backup workflow.

Jobs (run in order, with `needs:` dependencies):

| # | Job | Runs on | Needs | Steps |
|---|---|---|---|---|
| 1 | `lint` | ubuntu-latest | — | install, Oxfmt check, Oxlint across six workspaces, lint-config regression tests |
| 2 | `typecheck` | ubuntu-latest | — | install, `tsc --noEmit` across all workspaces |
| 3 | `test-backend-unit` | ubuntu-latest | — | backend unit suite with coverage and separate unit artifact |
| 4 | `test-backend-integration` | ubuntu-latest + postgres + redis services | — | vitest run backend integration suite, coverage |
| 5 | `test-frontend` | ubuntu-latest | — | frontend and private workspace suites; includes compiled CLI/MCP process tests and API client, agent-auth, CLI and MCP coverage artifacts |
| 6 | `build` | ubuntu-latest | lint, typecheck | build backend + frontend + api-client + agent-auth + CLI + MCP |
| 7 | `deployment-config` | ubuntu-latest | lint, typecheck | validate OCI Compose/Caddy headers, deployment scripts, workflow guards, retirement isolation, supply-chain pins, and the Node.js runtime baseline |
| 8 | `security` | ubuntu-latest | — | audit the locked npm graphs, scan the pinned production base images for OS and runtime vulnerabilities |
| 9 | `e2e` | ubuntu-latest + postgres service | build | playwright install, playwright test, upload trace/video on failure |
| 10 | `docker-smoke` | ubuntu-24.04-arm | build | verify Node and Alpine package versions in each stage, start the all-in-one Compose stack, check health, sign in, verify seed data and reseeding, tear down with `-v` |
| 11 | `coverage-gate` | ubuntu-latest | 3, 4, 5 | check the integration/frontend/api-client/agent-auth/CLI/MCP reports; test the coverage-gate parser; enforce the 95% workspace floor; publish the coverage table in the job summary and post the same text as a PR comment |

The `build` job runs `npm run agent:pack:check` after `npm run build`. The
check runs archive contract tests, verifies checksums, and uses the
root install's cache to install the packed tools offline in an isolated
prefix. It verifies both installed bins and performs classic MCP stdio
and `list`/`get` checks against a synthetic loopback fixture. It is
fail-closed and adds no job, artifact upload, release, or threshold
change. See [the install and rollback guide](agent-artifacts.md).

The API client (#259), agent credentials (#260) and CLI (#261) are
verified inside the existing `Frontend tests` job rather than in new jobs,
preserving all existing job names, artifacts and status checks. The API client
keeps separate test and coverage invocations; agent-auth and CLI each have an
instrumented run. The `api-client-coverage`, `agent-auth-coverage` and `cli-coverage`
artifacts are downloaded and summarized by the existing `Coverage gate` job
alongside the backend and frontend reports. The #259 API-client gate and the
original backend and frontend gates keep their existing thresholds and per-path
floors.

### 10.1a Node.js runtime baseline

`.nvmrc` is the single source of truth for the supported Node.js runtime. It
pins a release on the Node.js LTS line, and the same value is used by:

- `actions/setup-node` in every workflow, via `node-version-file: '.nvmrc'`, so
  a cached runner can never silently fall back to an older release;
- the version in the Docker Official Node Alpine image tag in
  `backend/Dockerfile` and `frontend/Dockerfile`, pinned by digest;
- the `engines.node` floor in the root `package.json` and root lockfile metadata.

`npm run node:baseline:check` (`infra/tests/node-baseline.test.mjs`) asserts
these stay in sync and that the pinned version is at least **26.15.0**. Its
daemon-free runtime-checker regression tests reject older/newer
patches, other majors, malformed versions and a floor override.

The native ARM64 Docker smoke job builds and executes `backend:build`,
`frontend:build` and `backend:runtime` from the actual Dockerfiles, then runs
`infra/tests/node-runtime-check.mjs` with an exact `.nvmrc` match. Backend build
is also the all-in-one migration/production bootstrap target; backend runtime
is the production migration/API target. Each Node stage installs the signed
Alpine OpenSSL and BusyBox fixes before it builds the app. The job also checks
the all-in-one backend and migration services. The security job scans the
pinned upstream image on `linux/arm64`.

Bump `.nvmrc`, the `MINIMUM_SUPPORTED_VERSION` constant in
`infra/tests/node-version.mjs`, root engine/lock metadata and the container
digests together whenever a newer LTS release is adopted. Preserve exact
alignment; a newer or other-major container runtime must not silently pass.

### 10.1b Workspace coverage floor (#313)

The `Coverage gate` job enforces a **workspace floor** on the six artifact
pairs it already downloads. Every workspace must independently reach **95%
lines, 95% branches and 95% functions**; a strong result in one workspace never
offsets a miss in another, and no metric is averaged with another.

Report sources — the exact paths the job downloads. Both files of a row must
come from the *same* workspace coverage artifact; each is required and they
are cross-checked against each other:

| Workspace | LCOV report | JSON summary | Produced by |
|---|---|---|---|
| `backend` | `backend/coverage/lcov.info` | `backend/coverage/coverage-summary.json` | the backend **integration** run (`npm run test:integration:coverage -w backend`) |
| `frontend` | `frontend/coverage/lcov.info` | `frontend/coverage/coverage-summary.json` | the frontend unit/component run |
| `api-client` | `packages/api-client/coverage/lcov.info` | `packages/api-client/coverage/coverage-summary.json` | the API-client coverage run |
| `agent-auth` | `packages/agent-auth/coverage/lcov.info` | `packages/agent-auth/coverage/coverage-summary.json` | the agent-credential coverage run |
| `cli` | `cli/coverage/lcov.info` | `cli/coverage/coverage-summary.json` | the CLI coverage run |
| `mcp` | `mcp/coverage/lcov.info` | `mcp/coverage/coverage-summary.json` | the MCP coverage run |

The backend row is the integration report only. The backend **unit** report
(`backend/coverage-unit`) keeps its own separate gate and is not part of this
floor. The coverage provider, the instrumented file scopes and every existing
per-path threshold are unchanged; this floor is additive.

The gate is implemented by `infra/coverage/check_lcov.py`, a standard-library
Python script that the CI job runs against the checkout root:

```
python3 infra/coverage/check_lcov.py . --report "$RUNNER_TEMP/pto-coverage-summary.md"
```

It is independent of the pull request comment: the enforcing step carries no
condition, so the floor applies to pull requests, `master` pushes, release tags
and the scheduled run alike, and the comment only publishes the summary of the
same measurement. The summary is written to
`$RUNNER_TEMP/pto-coverage-summary.md`, outside the checkout, so a stale file
in the working tree can never be published.

**Summary calculation.** Every `SF:` source record of a report contributes its
six summary counters to the workspace total, so a workspace line count is the
sum of `LF` over its records and the covered count is the sum of `LH`. The
published percentage is `covered / total` for display only; the floor is
decided by the integer test `covered * 100 >= 95 * total`.

**Paired-artifact validation.** The provider writes `lcov.info` and
`coverage-summary.json` from the same run, and either one alone can be stale
or truncated. The gate therefore requires both files and validates them
together before measuring the floor:

- The recognized source sets must be exactly equal after path normalization.
  A complete LCOV record that is missing while the JSON summary still lists it
  (or the reverse) rejects the workspace; so do a substituted, extra or
  per-source counter mismatch.
- Every per-source `lines`, `branches` and `functions` `covered`/`total` pair
  in the JSON must equal the matching LCOV record, and the JSON aggregate
  `total` entry must equal both the sum of its own per-source entries and the
  LCOV aggregate.
- Vitest writes absolute JSON keys under the workspace
  (`<checkout>/<workspace>/src/...`), while LCOV writes `src/...`. The
  checkout prefix is not assumed and no source file is opened: each JSON key
  is matched against the exact recognized LCOV inventory using the workspace
  directory as the anchor. The raw validated LCOV path is the identity, so a
  local snapshot and a hosted-run artifact are both recognized and two
  genuinely distinct long paths cannot collide. A path that is not absolute,
  uses `.`/`..` or empty segments, is outside the workspace, or matches more
  than one known source is rejected; the last case is an ambiguous
  normalization collision.
- A JSON file with a repeated key at any nesting level is rejected. The
  standard JSON decoder would otherwise silently keep the last value.

This cross-check is deliberately corroborative, not tamper-proof: if both
files are coordinated or replaced together, their counters can still agree.
It detects a truncated, stale or malformed single artifact when its source
inventory or counters no longer corroborate the other file, which is the
realistic failure mode for separately uploaded coverage files. The coverage
provider, test scopes and per-path thresholds are unchanged.

**Decision rules**

- The comparison uses the raw LCOV counters with integer arithmetic
  (`covered * 100 >= 95 * total`). A value such as 94.995% is rejected; a miss
  is never rounded up into a pass.
- A report or summary that is missing, empty, malformed or incomplete is
  rejected. A malformed artifact is never reported as covered and never claims
  100%.
- A workspace whose metric denominator is zero is rejected instead of being
  counted as 100%. A zero metric **inside one file** is normal and allowed: a
  file with no instrumented item simply carries no `DA`, `FN` or `BRDA` record.
- A report that repeats a source or a total, or that reports more hits than
  totals, is rejected as malformed. Two `DA` records with the same line, or
  two `BRDA` records with the same `(line, block, branch)` identity, are
  rejected even when the duplicated rows have success-shaped summary counters.
- A counter or a `DA`/`FN`/`FNDA`/`BRDA` detail entry outside an active source
  record is rejected, as is a source record without a source name.
- The detail entries of a record must agree with its summary counters: the
  `DA` entries must match `LF`/`LH`, the `BRDA` entries must match `BRF`/`BRH`,
  and the `FN` declarations and `FNDA` executions must match `FNF`/`FNH`. The
  `FN` and `FNDA` name multisets must also match, so an unmatched execution
  name is rejected while legitimately repeated function names stay legal.
- A counter value that is not an unsigned integer, or that carries more digits
  than a real counter, is rejected, and a report that is not valid UTF-8 is
  rejected with a sanitized workspace diagnostic. An unknown record type is
  never echoed back into the published summary.
- Report-provided paths are sanitized and truncated only when they are placed
  in a diagnostic or the published summary. Identity and counter comparisons
  always use the raw validated path.
- Every rejection names the workspace, the metric and the raw counters, for
  example `` `frontend` branches: 1034/1196 covered (86.45%) is below the 95%
  floor ``.

**Published output.** The script writes a six-row Markdown table — one row per
workspace, with the lines, branches and functions counters — plus the
diagnostics. The job appends that text to the GitHub Actions job summary, and
the pull request comment is the same generated text. No actor, title, branch
name or other untrusted value is interpolated into the comment.

**Local verification.** The focused tests and the gate itself need no
database, no network and no credential:

```
python3 -B -m unittest discover -s infra/coverage -p 'test_check_lcov.py'
python3 infra/coverage/check_lcov.py <checkout-root>
```

The `Coverage gate` job runs the first command before it enforces the floor.
The gate script reads only the six artifact pairs above, so it can also be
pointed at a saved coverage snapshot.

### 10.2 Triggers
- `pull_request`: all PR checks except the authorized PR-only `Security scan` skip below.
- `push` to `master`: full pipeline.
- `push` of a semver `v*.*.*` tag: full pipeline for release gating.
- `schedule` (Mondays, 06:30 UTC): full pipeline, so a newly disclosed advisory
  in the unchanged lockfile or in a pinned image is noticed without a commit.
- **Weekly security report** (Fridays, 23:15 `America/Bogota`): an independent
  scan of the same locked npm graphs and pinned Linux ARM64 images on `master`.
  Runs with findings open one `area:security` issue per run, most severe first.
  A rerun refreshes that issue, including if the findings clear, and links to
  the exact attempt's report. A clean run without an existing issue files none.
  The run retains the full sanitized report; only public advisory identifiers
  and repository-known package names are listed. Possible secrets show only
  their severity and image, not values, paths, code, or raw logs. Missing or
  invalid evidence fails the run without an issue. Verified findings can still
  be published when policy rejects them or expires; the separate status job
  preserves the failing scan result.
  This workflow does not replace the Monday sweep, CodeQL, or the release scan.
- Production database backups run daily at 03:00 UTC on the OCI VM via
  `pto-calendar-backup.timer`, not GitHub Actions.

The disposable restore helper is tested with real encrypted local archives and
a recording `psql` executable: checksum tampering, missing/symlink inputs,
unexpected archive members, wrong/weak keys, SQL failure, temporary-file cleanup,
and explicit plaintext retention are covered without cloud credentials. The
PostgreSQL backup roundtrip integration test remains the real database check.

**Backup/restore coverage for the exclusion constraint (#257):**
`backend/tests/integration/backupRestore.test.ts` dumps with the very same
arguments the production backup uses (public schema, no owner, no ACL and the
`btree_gist` extension **only when the source has it**), and both dumps read
**one exported PostgreSQL snapshot**, exactly like the production backup: a
migration that commits between the two dumps can no longer produce a schema
without the constraint next to a data file with a finished migration marker.
The roundtrip proves that the restored database

- carries the `btree_gist` extension and the named
  `pto_requests_no_owner_overlap` exclusion constraint,
- keeps the restored row's dates, day part, note and `version` identical to
  the source, and
- really refuses an overlapping PTO for the same owner (the insert fails with
  the exclusion violation and the row count does not change).

The restored schema and the restored data must also agree about the #257
migration: the data file records the migration as applied exactly when the
schema file carries the constraint it installed. The same file keeps the
pre-existing baseline tests intact (the encrypted roundtrip and the sanitizer
rules) and adds focused checks: a database without the extension is still
dumped without it, so an older backup is never blocked, and a schema dump
that carries the constraint without the extension is the shape the backup
script must refuse.

The script itself needs the container and the object store, so its behaviour is
checked against a recording stand-in that answers with a fixed snapshot:
both dumps must name the **same** snapshot, the exporting session must be open
while both dumps run and closed afterwards, an archive whose schema does not
match the snapshot or records an unfinished migration must be refused
**without an upload**, a failing dump must still close the exporter, and a database that predates the migration must
still be backed up. The guard the script adds (the fixed existence queries,
the narrow extension selection, the fail-closed rules and the unchanged
encryption/upload settings) is asserted statically as well. The
database-backed tests keep the existing conditional local skip; CI requires
them.
The missing-ledger regression test runs the backup script's snapshot query
against real disposable PostgreSQL. An empty `public` schema can be backed
up for recovery; a schema containing an object with no migration ledger is
refused before dumping or uploading.

**Create-replay verification (#258):** Real PostgreSQL tests hold a claim
transaction and observe the second writer's database lock. They assert
one committed PTO/audit for two identical calls, recovery after the first
rolls back, and recovery after commit without a successful first reply.
They also cover credential/payload isolation, expired keys after cleanup,
authorization changes during the wait, and a note changed or removed after
creation. Existing overlap, audit and browser compatibility cases remain.

### 10.3 Caching
- Cache `node_modules` and Playwright browsers keyed on lockfile hashes.

### 10.4 Required status checks
PR checks `lint`, `typecheck`, `test-backend-unit`, `test-backend-integration`,
`test-frontend`, `build`, `deployment-config`, `e2e`, `docker-smoke`, and
`coverage-gate` must pass before merge to `master`, as must all other
reported checks, including CodeQL and `Verify Security scan route`. All
eleven original CI jobs still run on `master` pushes, release tags, and Mondays.
OCI release verification still requires `Security scan` to pass on the exact
release commit.

**PR-only Security scan waiver (#334 / PR #335).** The owner authorized
skipping only `jobs.security` (`Security scan` in `.github/workflows/ci.yml`)
in `lhsalas/pto-calendar` on pull requests going forward, starting with #335,
to allow source merges while surfacing findings in the Friday report. The
permissionless route job requires a positive numeric PR merge ref; missing,
malformed, or failed validation leaves the scan on.
Failed or missing route validation also fails the named `Security scan`
check after scanning, even if the scanners themselves pass, so existing
release verification does not accept an inconclusive result.
The verified failure on #335 before this change was the same 35 HIGH image findings
tracked in #247; the npm audit and CodeQL passed. No finding is excluded.
A skip produces no scan evidence for that PR and must not be called a pass.
No expiry or restoration condition was set; loss of this pre-merge scan
remains an open security item. No release or deployment was authorized.

**Security scan restored in the #294 candidate — the PR #293 owner waiver is
withdrawn and the full job runs again.** The explicit owner waiver that
disabled the entire job named `Security scan` repository-wide for
`lhsalas/pto-calendar` was granted in PR #293 because the then-active
`picomatch` advisory GHSA-fc5q-39xc-vjpf blocked the development dependency
graph. GitHub withdrew that advisory on 2026-11-18, and the advisory that was
live in this graph is the `effect` ReDoS GHSA-7589-6fvf-x4pw
(CVE-2026-121707), which is fixed in `effect` 3.22.1. `@prisma/config` 7.10.1
pins `effect` 3.20.0, and 7.10.1 is still the latest stable release of that
package (the 8.x line is only a release candidate), so the npm half of the job
is remediated by a narrowly scoped npm root override that replaces only that
transitive dependency:

```json
"overrides": {
  "@prisma/config@7.10.1": {
    "effect": "3.22.1"
  }
}
```

The override is scoped to the parent version, so it applies to
`@prisma/config@7.10.1` and to nothing else. Prisma and `@prisma/config` stay
at 7.10.1, and the `allowScripts` entries, the engines and the schema are
unchanged. Remove the override as soon as Prisma publishes a `@prisma/config`
release that pins a non-vulnerable `effect` (3.22.1 or later), and update it
whenever the pinned parent version or the patched `effect` version changes;
never widen it into a global `effect` override, and never edit a pinned
dependency's declared requirement in the lockfile to simulate the fix. The
locked production graph audits clean and the development graph keeps eight
moderate findings in the `testcontainers`/`archiver`/`glob`/`minimatch` chain,
which are reported and do not block; neither graph has a high or critical npm
finding.

**Historical PostgreSQL exception (#294):** `CVE-2026-86144` was explicitly
accepted for the retired `f46107955874…` digest's `libxml2 2.13.9-r2` only.
The verified PostgreSQL replacement installs `2.13.9-r5` and carries none
of those exceptions. Tests preserve the historical tuple as a fixture to
continue rejecting wrong advisory, version, path, severity and digest matches.

#325, #326, and #328 addressed earlier npm and production-base-image blockers.
The unchanged `Security scan` still audits both locked graphs and scans the
exact ARM64 production digests whenever it runs.
The only remaining temporary risk is the unchanged Caddy scope, expiring
**2026-12-15 at 00:00 UTC**. Neither the acceptance criteria nor deployment
guards are relaxed. No deployment or release accompanies this change.

**Historical tag-only `Security scan` pause (#309, owner-authorized 2026-11-21
— NOT remediation, NOT a fix).** This describes older revisions only. #334
replaces that job condition and no longer reads `PTO_TAG_ONLY_SECURITY_SCAN`.
The owner requested a non-tag CI pause to
continue source delivery while waiting for verified fixes in #247. A skipped
non-tag scan is not release evidence. The pause does not enforce the
production release gate.
The mode is default-off: only when the repository variable
`PTO_TAG_ONLY_SECURITY_SCAN=true` does CI skip solely `jobs.security`
(`Security scan` in `.github/workflows/ci.yml`, repository
`lhsalas/pto-calendar`) on this repository's known non-tag CI routes (its own
PRs, `master` pushes, scheduled runs). Forks and unknown contexts keep the
full scan, and every tag ref runs the entire unchanged scanner job — both npm
audits and all four image scans — whether or not the mode is on. That tag
invariant is scoped, not retroactive: it applies only to tagged revisions
that contain the #309 tag-always-scan guard (or a later independently
verified restored scan) under the existing configured `v*.*.*` tag trigger —
not to older revisions (for example ancestor `82cfc73`, whose candidate
skipped the whole job) nor to arbitrary tags. All other
jobs, checks, triggers, permissions and policies are unchanged, and no #308
code or claim is reused: the rejected exact-head proposal stays unmerged. The
prior #294/#262 `libxml2` exception and its expiry are historical background
only, not extended or renewed here.

The pause is justified by two independently verified findings, both HIGH
`CVE-2026-97054` in Go `stdlib`: `usr/bin/caddy` at installed `v1.26.8` in
`caddy:2-alpine@sha256:eb4d35b7452d1ab617fbdbe8d9275b2301dad6dad92115d91fb9b24d510f`,
and `usr/local/bin/gosu` at installed `v1.24.6` in
`postgres:16-alpine@sha256:f4610795587492cd4fb887c2dc3de301b813278bb6f616992061141b5f15ac36`
([verified scan evidence](https://github.com/lhsalas/pto-calendar/issues/247#issuecomment-7065745045)).
The waiver skips the entire job on eligible non-tag runs. Those runs produce
no npm audit or image-scan results and cannot detect new findings from those
scanners. Nothing is excluded from either scanner, and the image scan still
fails locally. Before publishing each candidate under the waiver, run both
unchanged npm audits and the full image scan against the exact source. Stop
publication if anything other than the two known findings fails. Report a
skipped job as `skipped`, never as a passing scan.

Dated restoration: clear `PTO_TAG_ONLY_SECURITY_SCAN` and read it back unset
at the end of this run, at actual #247 remediation, or at **2026-12-15 00:00
UTC**, whichever comes first, without renewal or reuse in a later run absent
explicit approval. Already-queued runs may retain captured configuration, but
no skip from those runs counts as new approval. In the verified #247
remediation, remove the dormant conditional and restore normal scan
assertions.

Production stays closed: #247 natively blocks #269, and the approved OCI
automation switch remains `false` (including for older workflow revisions).
The release gate checks the exact security job and its required steps.
Before any re-enable, verify the #247 fix
and independently confirm all checks on the exact release tag, ref and SHA,
including successful execution of both audits and the image scan. Old,
absent, skipped, failed or non-tag results do not count. Re-enabling also
requires separate explicit owner approval. No release tag, manual dispatch,
direct-host recovery or production action is authorized during this hold.

### 10.5 Secrets
- `DATABASE_URL` for the Postgres service container (set per job, never from repo secrets).
- OCI deployment uses `OCI_HOST`, `OCI_DEPLOY_USER`, `OCI_PRODUCTION_DEPLOY_ENABLED`,
  `OCI_KNOWN_HOSTS`, `OCI_SSH_HOST` and `OCI_SSH_PRIVATE_KEY`. Within the release
  workflow only the approved `production` step for private pins receives `GHCR_PULL_TOKEN`.
  The read-only verifier receives no secrets. The deploy job has no token permissions.
- The separate [manual marker check](deploy.md#verify-private-marker-access)
  uses the same environment after approval and requires deployment to be disabled.
  `npm run deploy:scripts:check` exercises its inline code against synthetic GitHub
  responses and SSH and Docker stubs. It rejects wrong scopes, missing expiry,
  public or replaced packages, stale revisions, failed pulls and incorrect ARM64
  configurations. A live marker check requires separate authorization.
- `npm run deploy:scripts:check` tests the release blob responses and executes
  the actual SSH step and trusted deployment script with a local Git origin,
  fake SSH, fake Docker and a synthetic token. It checks the old checkout,
  stale workflow, moved tag, missing credentials, denied pull, failed build,
  broken pipe and cleanup before startup. It checks checkout restoration before
  migrations, public rollback and two-argument recovery. These tests do not prove
  live package access or authorize a deployment.
- `OCI_DB_PASSWORD`, `OCI_SESSION_SECRET`, `OCI_RATE_LIMIT_REDIS_URL`, and
  `OCI_BACKUP_ENCRYPTION_KEY` remain recovery copies in GitHub, not workflow
  inputs. The application and daily backup timer read the VM's protected `.env`.
- `npm run deployment:sunset:check` rejects retired files and legacy
  deployment credential/tool references in active workflows while requiring
  OCI recovery assets to remain. Local encrypted-archive restore tests and the
  real PostgreSQL backup roundtrip remain mandatory.
- No real user data in CI; seed only.

### 10.6 Vulnerability scanning

The `security` job runs two read-only checks. Neither needs a secret, so it is
safe on a pull request from a fork.

1. **npm dependency audit** — `node infra/security/audit.mjs` audits the
   production graph (`--omit=dev`) and the development graph separately from
   the lockfile. A high or critical finding fails the job in either graph;
   lower severities are printed. A scanner failure (registry unreachable,
   unreadable lockfile, malformed report) fails the job rather than passing
   silently, because a scan that did not run is not a clean result.
2. **Container image scan** — `node infra/security/scan-production-images.mjs`
   runs Trivy 0.76.2 against each pinned production base image
   (`node infra/security/production-images.mjs` reads the digests out of the
   Dockerfiles and the production compose file, so the list cannot drift from
   what is deployed). The scan targets `linux/arm64`, which is the production
   platform. Findings that are high or critical and have a published fix fail
   the job; unfixed findings are reported but do not block, because there is
   nothing to upgrade to. The runner retains unfiltered JSON before applying
   reviewed policy, attempts later images after individual failures and blocks
   scanner, conversion, enumeration and malformed-report errors.

The strict inventory requires the exact empty `.trivyignore.yaml` and empty
advisory lists. All #273 exceptions expired at 2026-12-15 00:00 UTC. Historical
fixtures exercise the original policy on both sides of the deadline. Current
scans reject all fixable HIGH/CRITICAL findings, all unexpected suppressions
and unreviewed digests. Required package and target checks remain active.

For the proposed temporary private pins, the [controller scan](image-risk-acceptance.md#private-controller-scan)
keeps the same ARM64 evaluation in the private repository. Release CI and the
weekly report independently verify a fresh, signed result for their own attempt.
Run `node --test infra/tests/private-scan.test.mjs` for the offline two-repository
fixture. It uses temporary keys and simulated Trivy and GitHub responses. It
checks changed evidence, stale or forged signatures, missing credentials, strict
inventory coverage, credential isolation and public report redaction. It also
checks that the scanner uses only the publisher's approved action revisions
and the native AMD64 proof's Trivy archive checksum. The offline key check
rejects mismatched keys, malformed input, incorrect algorithms and private
or multiple keys in the public pin without creating a scan result. Tests
run the controller's revision and artifact checks against simulated GitHub
responses and exercise the signing step with disposable keys. They reject
changed workflow bytes, mismatched report digests, reruns, bad keys, and
replays across application attempts. A key pairing check and authenticated
reads of the two inert GHCR markers cannot qualify a release. The exact
production digests and operator relay require a separate rehearsal.

[Adoption checks](../infra/runtime-base-images/candidates/README.md#rehearse-image-adoption)
build the proposed Dockerfiles from the npm-free base on both native runners.
Compare the npm tree to the scanned builder, validate the rendered Compose
commands and run migrations without npm against the independently verified
PostgreSQL rebuild with krb5-libs 1.22.4-r0. The signed BusyBox pins
are r34 on AMD64 and r32 on ARM64. Compare the BusyBox and ssl_client binaries
and the /bin/sh link in Caddy, both Node images and the rebuilt database.
Dry runs and staging verify all three BusyBox packages against each native
source revision. The schema 3 receipt records the BusyBox version observed
in both scanned archives. Check it again before loading and before login.
Tests reject swapped, missing and unreviewed versions even with a matching
receipt hash. A shared source recipe requires a reviewed change to the pins.
Run `node --test infra/tests/image-adoption.test.mjs` for offline checks of
first-attempt tags, index digests, platform types and isolation from production.
Reject marker digests and reuse of any active production digest.
The native proof runs the rendered Compose health check directly with
`pg_isready` before migration. The controller verifier checks synthetic raw
and converted reports for all four ARM64 images, including retained Nginx.
Tests reject missing, duplicate or unexpected BusyBox packages and sources.
They reject either missing r32 advisory and simulate each at fixable HIGH
severity even with a passing summary. A stale database fixture must fail
before key parsing and leave no signed status file. A live
authenticated scan and reconciliation with Alpine remain separate gates.

[Candidate verification](../infra/runtime-base-images/candidates/README.md)
runs on native Linux AMD64 and ARM64 for affected pull requests. It tests
the replacement archives and an isolated application stack without publishing.
Compare the official and rebuilt Caddy flags and linked Go dependencies in
addition to the Caddy module list. Verify the 358 embedded dependency files
and the Alpine source archive digest. Match Go source credits to the native
build list. Verify the pinned Node executable, matching Rust release credits
and Node dependency notices separately from the private npm builder.
Check all three locked notices and the Node license as UID 1000 and again
in the reconstructed archives. Match the Debian network data and Caddy
distribution assets to the reviewed sources. Compare
the original and reconstructed APK databases with the reviewed Alpine source
index. Match every inherited layer to its pinned donor. Check the independent
vendor, Git revision, notice path and Alpine archive digest in both saved
configurations. On each native Caddy candidate, repeat an internationalized
hostname request with the original libraries and with modified libidn2 and
libunistring built offline. Verify both modified libraries actually load.
Changes to Alpine inputs or the rebuild tooling also run
[isolated download and package rebuilds](../infra/runtime-base-images/candidates/README.md#rebuild-alpine-packages)
on both native architectures. Run `python3 -I -B infra/tests/test_alpine_packages.py`
for the offline comparisons. On each platform require the [alternate builds](../infra/runtime-base-images/candidates/README.md#investigate-binary-differences)
of BusyBox r31, apk, libapk, curl and libcurl to match their installed payloads.
The ARM64 updates job separately builds BusyBox r34 offline. Check both
patched source hashes, enforce the native package and shell-link comparison
against r32, and exercise the rebuilt ash and awk. The job discards its
locally signed APKs. It cannot change the release inventory or sign a scan.
For libzstd, replay the compiler profile, compare dynamic interfaces and run
cross-decoding and truncated-frame checks. Inspect reported hash differences and verify
recipient access to the matching sources before redistribution. The
[redistribution review](../infra/runtime-base-images/candidates/README.md#license-files-and-remaining-review)
remains open even when these checks pass.
The private Node builder runs npm pack, clean installs, npx and diff without external
networking. Loopback fixtures cover staged package downloads and node-gyp
header extraction, including missing manifests and checksum mismatches.
Both probes run as UID 1000 under the native job's restrictive build umask.
Test the private builder and npm-free backend with separate fresh databases.
Run the latter's Prisma migration with Node directly as UID 1000. Compare
its base executable and libraries with the original and private images,
check every layer for npm paths including whiteouts, and reject unexpected
language packages in either runtime scan. Only Caddy and the npm-free runtime
enter the clean reload and receipt checks. The PR dry run cannot upload the archives. The separate
[manual workflow](../.github/workflows/candidate-publisher.yml) defaults to
the same dry run. Only the [private controller](../infra/runtime-base-images/candidates/README.md#private-ghcr-design)
may transfer archives or write packages for an explicitly approved application
commit. Verify private repository and package IDs, visibility, credential isolation
and failures between writes. Reject conflicting repository metadata and require
a fresh owner review bound to the application SHA for an omitted link. Test
both marker digests and nonzero Docker exits even with valid output. For anonymous
pulls, require a token-free `401 UNAUTHORIZED` or `403 DENIED` response and
reject mismatched status and error codes. Before adoption, use a separate
read-only identity to pull both architectures by digest from a clean image store.
Run `node --test infra/tests/candidate-images.test.mjs`,
`python3 -I -B infra/tests/test_candidate_notices.py` and
`python3 -I -B infra/tests/test_candidate_publisher.py` for the daemon-free
checks, including archive tampering, stale attempts and simulated registry responses.
The production scan still evaluates the current pinned images independently.

The dated [#248 Node review](node-security-review-2026-11-15.md) documents the
retired Node 24.22.3 acceptance; none of its tuples transfers to a new image.
Final CI refreshes advisory data and rejects unexpected blocking findings.

The `production-image-security` artifact and job summary retain raw reports,
legacy-filtered reports with suppressed rows, logs, `summary.json` and
`accepted-risk.md`, including on failure. `npm run deploy:scripts:check` also
runs daemon-free exact-match, expiry, scan-aggregation and failure regressions.
[#247](https://github.com/lhsalas/pto-calendar/issues/247) remains **OPEN,
priority:high**. See [the acceptance/removal runbook](image-risk-acceptance.md)
for the exact inventory, evidence, weekly official-candidate review, #248
new-digest review and prompt removal procedure. No silent renewal.

The historical exception generator cannot authorize new exceptions. Keep the
reviewed empty list and the strict inventory in sync.

The scheduled run repeats both checks against the unchanged lockfile and the
unchanged digests, which is what catches an advisory that is published after a
release.

`.github/dependabot.yml` opens reviewed pull requests for npm, Docker and
GitHub Actions updates. Dependabot never publishes a release and never edits a
digest or an action pin on its own: the pipeline still requires images to be
pinned by digest and release actions to be pinned to a commit SHA.

The Node.js runtime uses the 26.x LTS line.
The patch level is pinned in `.nvmrc`, the container base image tag has to
match it, and `@types/node` is held to the same major. Dependabot may propose
a rebuild of the same image tag and a patch or minor update inside the LTS
line, but not a move to the current release line, because that line is not an
LTS release. The static deployment checks assert that the update rule still
ignores exactly the next major, so the rule has to be moved deliberately when
the runtime moves to the next LTS line.

Repository vulnerability alerts are enabled, so the advisory database is
watched in the GitHub UI as well.

Any exception to the policy names the advisory or image, the actual exposure
assessment, an owner and an expiry date.

## 11. Pre-commit & Local Hooks

- `lint-staged` runs Oxfmt on staged files matching the existing extension glob; Oxlint runs through `npm run lint`.
- `husky` pre-commit hook invokes `lint-staged`.
- `npm run test:lint-config` runs the Oxlint compatibility regressions used by CI.
- Local `npm run test:ci` mirrors CI jobs for fast feedback.

### npm scripts
```
"test":            "vitest run"
"test:watch":      "vitest"
"test:coverage":   "vitest run --coverage"
"test:e2e":        "playwright test"
"test:ci":         "npm run lint && npm run typecheck && npm run test:coverage && npm run test:e2e"
"lint":            "oxlint ."
"test:lint-config": "node --test infra/tests/oxlint-config.test.mjs"
"format":          "oxfmt \"**/*.{ts,tsx,js,jsx,json,md,yml,yaml,css}\""
"prod:config:check": "node infra/tests/prod-headers.test.mjs"
"deploy:scripts:check": "node infra/tests/deploy-scripts.test.mjs"
```

The root `lint`, `typecheck`, `test`, `test:coverage` and `build` scripts run
the backend, frontend, API client (`packages/api-client`), agent
credentials (`packages/agent-auth`), `cli`, and `mcp` in turn. The
per-workspace form is `npm run <script> -w <workspace>`.

## 12. Reporting & Artifacts

- Coverage uploaded as `lcov`; CI posts a Markdown diff comment on PRs.
- CI artifacts: `backend-unit-coverage` (`backend/coverage-unit`),
  `backend-coverage` (`backend/coverage`), `frontend-coverage`
  (`frontend/coverage`), `api-client-coverage`
  (`packages/api-client/coverage`), `agent-auth-coverage`
  (`packages/agent-auth/coverage`), `cli-coverage` (`cli/coverage`) and
  `mcp-coverage` (`mcp/coverage`).
- The `Coverage gate` job requires the integration, frontend, API client,
  agent-auth, CLI and MCP `lcov.info` plus `coverage-summary.json` artifact
  pairs, cross-checks each pair, enforces the 95% workspace floor on them and
  summarizes their totals in the job summary and in the PR comment. The backend
  unit job separately requires its own report. See §10.1b.
- Playwright `trace.zip`, `video.webm`, and `junit.xml` uploaded on failure.
- JUnit reports surfaced in the GitHub Actions UI summary.
- Nightly coverage trend stored as artifact (post-MVP).

## 13. Test Categorization Backlog (mapped to `backlog.md`)

| Backlog Story | Test requirement |
|---|---|
| 1.1 Login | E2E journey #1; component test for `LoginPage`; integration test for `/auth/login` |
| 1.2 Roles | Unit test for role helper; integration test for `/auth/me` returning role |
| 2.1 Create PTO | E2E #2, #3; integration tests for create + weekend + overlap |
| 2.2 Single-day half-day | E2E #2; component test for day-part toggle; unit test for `normalizeDayPart` |
| 2.3 Multi-day | E2E #3, #4; integration test for weekend-mid-range; unit test for `expandPTOToDates` |
| 2.4 Edit own | E2E #6; integration test for owner update |
| 2.5 Delete own | E2E #7; integration test for owner delete |
| 3.1 Calendar view | E2E #1; component test for `CalendarPage` |
| 3.2 Month navigation | E2E #9; component test for `CalendarHeader` |
| 3.3 Color coding | Component test for `DayCell` color binding |
| 4.1 Team-lead override | E2E #8; integration test for team-lead update/delete of others |
| 4.2 Non-owner protection | E2E #8; integration test for 403 cases |
| 4.3 Auth required | Integration test for 401 on all PTO endpoints |
| #18 Default start date | E2E `default-start-date.spec.ts` |
| #19 Click weekday to create | E2E `click-to-create-pto.spec.ts` |
| #21 Today highlight | E2E `critical-journeys.spec.ts` (today cell) |
| #22 Design tokens | Smoke-rendered component tests (no separate spec) |
| #23 Mobile a11y + modal a11y | E2E `mobile-smoke.spec.ts` (Pixel 5); unit tests for `useModalA11y` (8) |
| #24 Editorial palette + motion | E2E `dark-mode.spec.ts`; visual assertions via chip color sampling |
| #25 Focus rings | E2E `focus-rings.spec.ts` (chromium + mobile-chrome) |
| #26 Favicon | E2E `smoke.spec.ts` (link tag check) |
| #28 B1 Helmet + rate limit | Unit test for helmet header set; integration test for 429 on login; env override used in CI |
| #31 B2 Graceful shutdown | Unit test for `lib/lifecycle.ts` (10 tests): SIGTERM/SIGINT, uncaughtException, fake-timer timeout |
| #33 B3 `/health` + `/ready` | Integration tests in `server.test.ts` (7): success, DB throw, DB hang, warning log, autologging skip |
| #29 B4 Request logging | Integration tests in `server.test.ts` (7): `X-Request-Id` echo, inbound passthrough, structured line per request |
| #30 B5 `canViewNote` | Integration test for note redaction when requester is neither owner nor team lead |
| #32 B6 Shared Zod schemas | Unit tests for `services/pto/schemas.ts` (11) + `services/auth/schemas.ts` (4) |
| #34 B7 Middleware unit coverage | Unit tests for `middleware/cookieSession.ts` (5) + `errorHandler.ts` (5) + `requireAuth.ts` (4) |
| #27 B8 `PTOService` create + overlap unit coverage | Unit tests for `createPto` + `findOverlapping` in `PTOService.test.ts` (10 new tests) |
| #361 Clicks during an exit | E2E `motion-exit-pointer.spec.ts`: real pointer clicks on the departing PTO form and toast while the animation timeline is held through CDP |

## 14. Flaky-Test Policy

- Any test that fails twice in a 14-day window is quarantined (skipped with a tracking issue) until fixed.
- Playwright tests must not depend on time-of-day; always pass explicit dates.
- No `sleep` calls in tests; use Playwright auto-waiting and `expect.poll` for async assertions.

## 15. Out of Scope for MVP

- Performance/load testing.
- Mutation testing (Stryker).
- Visual regression testing.
- Contract testing against `openapi.yaml` (the OpenAPI spec is treated as documentation; integration tests validate actual behavior).
- Accessibility audits beyond an `axe` smoke check.

## 16. Open Decisions

- None for MVP. All tooling choices above are confirmed.

## 17. Planned agent-access acceptance (#246)

**#246 integration checkpoint (2026-11-15):** master `2a4ed0f` includes #273
via PR #276, #248 via PR #274 (Node 24.22.3), and #235 via PR #272.
The [landed policy/runbook](image-risk-acceptance.md) and note regressions are
retained unchanged. See the
[dated owner decision and baseline sequence](agent-access-delivery-plan.md#baseline-repair-and-every-pre-existing-issue)
for orchestration while #247 stays open/high priority.
Accepted risk is not a raw-clean scan; all current CI, npm audit and coverage
requirements still apply. The integrated #246 candidate needs fresh validation;
policy delivery did not ship token/API/CLI/MCP features.

The [delivery contract and release gates](agent-access-delivery-plan.md) are
approved requirements, **not tests implemented or passed by this documentation**.
Keep existing per-path floors and backend integration All files lines >=90%;
new authentication/authorization/scope/validation code requires 100% unit coverage
across metrics. Other new agent packages target >=90% lines/statements/functions
and >=80% branches; wire each workspace into existing CI/security gates.

The eleven original backlog issues and #270 are delivered on master `c4233a5d`
(master CI `43986788679`, eleven jobs). Future token/auth verification must include
`npm run test:coverage -w backend` with fake test-only environment values (no DB
or services), not only passing unit tests; preserve the existing configured targets.

Owning stories add expiry/cap/reset/revoke and role/scope/owner/note matrices,
cookie/PAT/CSRF isolation, atomic audit/overlap/idempotency, complete queries,
412 stale/428 missing preconditions versus 409 business conflicts, secret-safe
adapter process tests, clean packed installs and actual OpenCode V2/Claude
Code/VS Code Copilot approve/reject evidence. Preserve #235–#237 browser note
regressions. Manual permission checks supplement automation; plausible chat output
or tool annotations are not consent evidence. #269 owns dated staging go/no-go;
production rollout/mutations still require explicit maintainer approval.
