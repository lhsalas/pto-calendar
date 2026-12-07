# Production image review and temporary risk acceptance (#273)

**Caddy accepted risk, NOT remediated.** Repository maintainers own this
decision, authorized on **2026-11-15**, expiring **2026-12-15 at 00:00 UTC**.
Permanent remediation [#247](https://github.com/lhsalas/pto-calendar/issues/247)
stays **OPEN**, labelled **priority:high**. Passing the image scan alone is not
proof that a component is clean, patched, or runtime-validated.

## Boundary and recorded evidence

[`image-risk-acceptances.json`](../infra/security/image-risk-acceptances.json)
is the reviewed inventory. It accepts only the listed image reference
including its SHA-256 digest, advisory, package, installed version, severity,
target and literal path. No wildcard, tag-only, future-digest or future-CVE
acceptance is implied. Replacements must have their own exact inventory entry,
even when they receive no exceptions.

The #326/#328 replacements use digest-pinned upstream bases and signed Alpine
patches. The publication workflow verifies native AMD64 and ARM64 execution,
zero blocking findings, and zero secrets in the archive and image config.
Only the three approved packages are published; adoption also requires
anonymous access by immutable digest and the unchanged ARM64 CI scan.

| Production reference (full digest in the inventory) | Temporary matches | Legacy matches |
| -------------------------------------------------- | ----------------: | -------------: |
| Caddy `2-alpine`, `eb4d35b7452d…`                   |                 5 |              5 |
| `ghcr.io/lhsalas/pto-calendar-nginx`                 |                 0 |              0 |
| Docker Official `node:26.14.0-alpine3.24`           |                 0 |              0 |
| `ghcr.io/lhsalas/pto-calendar-postgres`              |                 0 |              0 |

These are package/advisory matches, not unique advisory counts. Caddy's exact
temporary and legacy scopes and expiry are unchanged. The PostgreSQL, Nginx,
and Node entries have empty acceptance lists. The Node scan evaluates the
Docker Official base. The app build applies signed OpenSSL and BusyBox fixes
to Alpine. Node's bundled OpenSSL and npm dependencies have separate upstream
upgrades. [Bundled OpenSSL issue](https://github.com/lhsalas/pto-calendar/issues/329)

The historical November 15 review used the vulnerability DB updated
`2026-11-15T18:56:37.733847835Z`; its `trivy.db` SHA-256 was
`e22c0a587282c1e3f3cd7f8aaded14f60d3c8bbd22ee9edb17538560a11cfc88`.
Subsequent scheduled scans use current advisory data and can find new blockers.

The remaining Caddy acceptance is an owner decision pending compatible
upstream fixes, **not a finding of unreachability**. Caddy is the public TLS
endpoint. Its accepted x/net advisory concerns HTML-parser complexity, not
HTTP/2. Package presence or lack of a direct import does not establish
whether an advisory is reachable.

## Scan and review

```sh
node infra/security/production-images.mjs
node infra/security/scan-production-images.mjs
npm run deploy:scripts:check
```

The runner requires Trivy 0.76.2 (pinned in CI); `TRIVY_BIN` can name a local
binary. `IMAGE_SCAN_OUTPUT` can select a **fresh empty** evidence directory;
the default is ignored `security-reports/`. A nonempty directory is rejected,
not cleared or reused.

- Each enumerated image is scanned remotely on `linux/arm64`, including all
  severities, unfixed findings and secrets, with no ignore file.
- Compose enumeration accepts this repository's plain-key block mappings and
  scalar lists. Flow/JSON mappings, quoted/explicit keys, anchors/aliases, tags,
  block scalars and imported service definitions are explicitly rejected,
  never silently omitted. Convert unsupported declarations to block form or
  review parser support before using them.
- Raw `*-raw.json` and scan logs are preserved. A separate `trivy convert`
  applies `.trivyignore.yaml`, retaining suppressed rows in `*-legacy.json`.
  The legacy file is SHA-256-bound in the policy; the retained Caddy entries
  have no changes to scope or expiry.
- The evaluator reconciles raw and converted findings and checks platform,
  image identity and package/target coverage. It applies the existing
  HIGH/CRITICAL-with-a-fix threshold, then exact temporary matching. HIGH/CRITICAL
  secrets remain blocking. Lower/unfixed findings remain visible, not newly
  accepted.
- `Metadata.RepoDigests` and `Reference` must identify the exact requested pin.
  The four reviewed remote reports retain that index digest; `ImageID` is the
  separate selected ARM64 configuration digest and must agree between raw and
  converted reports. It is not a second authorized image pin. Missing, malformed,
  unrelated or inconsistent digest metadata blocks.
- Supported result schemas are `os-pkgs/alpine`, `lang-pkgs/gobinary`,
  `lang-pkgs/node-pkg`, and Trivy's `secret` result with omitted `Type`.
  Unknown fields/class/type combinations and malformed array/value types block
  rather than becoming a clean result. Genuine empty findings arrays may be
  omitted (`omitempty`); unexpected/renamed findings fields may not.
  The pinned `Report` envelope is also checked for known fields and value types
  in both raw and converted reports, before omitted findings can mean clean.
- Unknown images/digests (even clean ones), unexpected findings at the blocking
  threshold, expired policy, missing/malformed reports and scanner/conversion
  failures fail the job. Individual scan failures do not stop later images.
  Enumeration errors fail rather than becoming an empty successful scan.
- `summary.json` records all temporary/legacy accepted and rejected tuples, a
  per-image `warningOnly` list when raw observation succeeded, and a top-level
  `warningEvidence` block for every enumerated image (`status`, `images`,
  `warnings`, `rendered`, `omitted`). Positive warning observations are collected from each
  strict-validated, unsuppressed raw report before conversion and policy and
  remain visible even if expected inventory, conversion or policy fails. An
  image's coverage is marked `verified` only after a valid, matching policy
  entry passes the unchanged full `validateReport` target and
  package/version/path inventory check; missing/malformed/expired policy,
  unknown digests, missing targets, missing/empty `Packages` or missing
  expected tuples leave coverage **incomplete**, with observations retained and
  no unqualified "none" result. These findings do not block because the scanner
  reports no fix; `accepted-risk.md`, CI logs and the job summary list their
  image, target, package, installed version and advisory as **not remediated**,
  tracked in #247, and still say **accepted risk, NOT remediated**. The step
  summary renders a bounded number of rows and per-field values, reports any
  overflow count explicitly, and points to `summary.json` and the unfiltered
  `production-image-security` artifact for full details. CI always attempts to
  upload that artifact, including failed-run evidence, for 30 days under
  existing read permissions. All eleven CI jobs, npm audits and coverage gates
  remain required.

For an offline repeat of already reviewed local evidence, share one existing
Trivy cache using `TRIVY_CACHE_DIR`; use `TRIVY_SKIP_DB_UPDATE=true` and
`TRIVY_SKIP_JAVA_DB_UPDATE=true` to prevent duplicate DB downloads. Record its
DB identity; do not confuse this repeat with a fresh-advisory check. Do not
disable updates in scheduled CI.

## Weekly upstream review and removal

Repository maintainers must review official maintained Caddy, nginx, Node and
PostgreSQL candidates **at least weekly**, alongside Monday's scheduled scan.
Record candidate digest, platform, raw findings and the review outcome in #247.
Do not rely on mutable tags, merely updated package versions, or an accepted
scan as proof of remediation.

As soon as a compatible fixed image is available, review the immutable pin,
scan all production images, run application/static/container/backup gates and
remove the obsolete temporary entries in the same PR. Do not extend legacy
exceptions. Keep #247 open/high until its permanent-remediation criteria pass.

There is **no silent renewal**: both the manifest and evaluator enforce the
first expiry. A later owner decision requires an explicit separately reviewed
policy change with rationale and a bounded deadline, never an automated refresh.

## Explicit new-digest review (#248 and later PRs)

Changing a pin deliberately blocks this policy until that PR reviews the new
digest. Historical #273 did **not** pre-authorize Node 24.22.3. On 2026-11-15,
after #273 merged, the coordinator explicitly authorized #248's independently
reviewed replacement entry, SHA-256
`1588794398fe9fe68ecf76e90d91d9a973c56a146094303f528f057f9dc8bdf8`.
All six exact tuples were reviewed: three unchanged legacy suppressions
(brace-expansion CVE-2026-102276/CVE-2026-102278, undici CVE-2026-19534) and
three temporary undici matches (CVE-2026-109383/CVE-2026-109869/CVE-2026-87018).
The obsolete Node entry is replaced, never retained as a future-wide allowance.

The [#248 review](node-security-review-2026-11-15.md) records the exact digest
chain and full raw/converted packet under
`/tmp/opencode/pto-issue-248-node-baseline-20261115/policy-review/`.
This was a controlled repeat with the DB identity above, **not a fresh-advisory
check**: all 19 OS/146 Node packages, 20 vulnerabilities (1 LOW/13 MEDIUM/6 HIGH)
and zero detected secrets remain visible, including three legacy-suppressed
rows in conversion. Global approval/expiry/legacy hash and all other image
entries are unchanged; the deadline remains 2026-12-15 at 00:00 UTC.
Node internal undici 7.30.2 and the independent 24.22.3 HTTP/2/TLS fixes do not
remediate npm's bundled undici 6.28.0 findings. Fresh CI still updates its DB.

Future replacement digests remain unauthorized until their own explicit review.
Retain complete raw/legacy scans and obtain review of every additional accepted
tuple before editing the manifest; no tag, target or prior acceptance transfers
automatically.

The JSON schema is:

- Global: `approvedOn`, `expiresOn`, `owner`, `issue`, `remediationIssue`,
  `legacyIgnoreSha256`, `images`.
- Each image: `image` (full tagged digest), `targets` (exact report targets that
  must have package coverage), `packages` (reviewed new acceptances).
- Each package group: `name`, `target`, `path`, `installedVersion`, `severity`,
  `advisories` (explicit CVE IDs). `path` is `PkgPath` if present, otherwise the
  exact result `Target`; it is never a glob. Package coverage must also match.

A reviewed clean replacement still needs an image/target entry, but can use
`packages: []`; it gets no vulnerability acceptance. Remove obsolete image
entries when replacing pins. Do not automatically copy old exceptions or
regenerate this manifest from whatever a scanner happens to find. Re-run the
daemon-free regressions and full gates in that PR; preserve the existing
approval/expiry rather than silently restarting the clock.
