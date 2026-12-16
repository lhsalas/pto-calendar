# Production image review and retired exceptions (#273)

**Zero exceptions.** The temporary approval expired on 2026-12-15 at 00:00 UTC.
The four legacy Caddy CVEs and five temporary matches have been removed.
[Candidate verification](../infra/runtime-base-images/candidates/README.md)
runs separately from the production scan. Permanent remediation [#247](https://github.com/lhsalas/pto-calendar/issues/247)
stays **OPEN**, labelled **priority:high**. Passing the image scan alone is not
proof that a component is clean, patched, or runtime-validated.

## Boundary and recorded evidence

[`image-risk-acceptances.json`](../infra/security/image-risk-acceptances.json)
is the reviewed inventory. In strict mode the exact targets and package
tuples still require matching coverage. Every advisory list must be empty.
The original dates describe the retired policy. An older policy document
continues to fail at its original expiry. Replacements must have their own exact inventory entry,
even when they receive no exceptions.

The #326/#328 replacements use digest-pinned upstream bases and signed Alpine
patches. The publication workflow verifies native AMD64 and ARM64 execution,
zero blocking findings, and zero secrets in the archive and image config.
Adoption of those public packages requires anonymous access by immutable
digest and the ARM64 CI scan. The proposed temporary private packages have
a separate verification path below. Production pins remain unchanged.

| Production reference (full digest in the inventory) | Temporary matches | Legacy matches |
| -------------------------------------------------- | ----------------: | -------------: |
| Caddy `2-alpine`, `eb4d35b7452d…`                   |                 0 |              0 |
| `ghcr.io/lhsalas/pto-calendar-nginx`                 |                 0 |              0 |
| Docker Official `node:26.15.0-alpine3.24`           |                 0 |              0 |
| `ghcr.io/lhsalas/pto-calendar-postgres`              |                 0 |              0 |

The Node scan evaluates the
Docker Official base. The app build applies signed OpenSSL and BusyBox fixes
to Alpine. Node's bundled OpenSSL and npm dependencies have separate upstream
upgrades. [Bundled OpenSSL issue](https://github.com/lhsalas/pto-calendar/issues/329)

The historical November 15 review used the vulnerability DB updated
`2026-11-15T18:56:37.733847835Z`; its `trivy.db` SHA-256 was
`e22c0a587282c1e3f3cd7f8aaded14f60d3c8bbd22ee9edb17538560a11cfc88`.
Subsequent scheduled scans use current advisory data and can find new blockers.

Caddy is the public TLS
endpoint. The x/net HTML advisory concerns HTML-parser complexity, not
HTTP/2. Package presence or lack of a direct import does not establish
whether an advisory is reachable.

## Private controller scan

**On hold.** Public pins still use the direct scan below. The
[private workflow](../.github/workflows/private-image-scan.yml) has no
application package grant, deployment credential or cross-repository write
token. It can run only in `lhsalas/pto-calendar-images`. Using this path
requires a separate decision on temporary image adoption and #247.

Restrict controller access to the owner. Before changing the workflow,
verify read-only default job permissions, disabled fork workflows, no
workflow sharing and a 30-day limit on new logs and artifacts. Require
full commit SHAs and allow only the reviewed checkout, setup-node,
upload-artifact and download-artifact revisions. The scanner downloads
the Trivy archive for its AMD64 runner and checks the SHA-256 used by
the native image proof before extracting it. It scans ARM64 images.

Before activation, review controller access and branch protections. Install
the identical workflow from reviewed application `master` and compare both
copies again. The controller has no signing secret. Branch protection may
be unavailable on a personal private repository. The owner independently
checks the exact workflow used in each run during local signing. This
does not prevent changes to the controller itself or authorize publication.
Keep the existing publisher disabled until separately approved.

Use the same `lhsalas` account for GitHub CLI on the trusted Linux workstation.
Its Secret Service login keyring holds the dedicated Ed25519 private key
under `application=pto-calendar-private-scan` and `account=lhsalas`. Only the
[public SPKI PEM](../infra/security/private-scan.pub) belongs in Git.
Keep untrusted code away from the unlocked login session. Review key changes
like changes to the release gate. The initial inventory must contain exactly
the two reserved private runtime families and public Nginx and PostgreSQL.
Review any additional builder inputs separately before adoption.

To check a signing key on a trusted machine without generating a scan result,
run `node infra/security/private-scan.mjs check-key` from the reviewed
checkout with the PKCS#8 PEM on standard input. Feed it directly from the
key store. Keep shell tracing off and never put the key in a command argument
or a repository file. The command compares the derived public key to the
canonical Ed25519 SPKI PEM and prints only its SHA-256 fingerprint over DER.
It does not fetch a run, evaluate an image, write a receipt or post a status.
This pairing check alone cannot qualify a release.

For each future master push, release tag or scheduled scan with private pins,
the owner must coordinate a fresh scan during the application's roughly
20-minute wait. There is no automatic transfer between repositories.

1. Verify the application run ID, attempt, event, ref and full SHA. Require
   that SHA to be the reviewed current application `master`. Dispatch
   **Verify private production images** on private `master` with `app_run_id`,
   `app_attempt` and `app_sha`. Use a new dispatch for every retry.
2. The controller checks the public [run attempt](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run-attempt)
   before collecting evidence and again before verification. It checks both package
   identities, visibility and anonymous denial, then uses `packages: read`
   for the private pulls. Only the private repository retains the full reports
   (30 days). A separate runner verifies the retained artifact by ID, repeats
   the strict policy checks and rejects any secret, even at low severity.
   It emits a small, unarchived verification file for one day. Its digest
   binds the request, controller revision and run, report ID, report digest
   and finding count.
3. After both jobs succeed, use a clean, trusted checkout of the reviewed
   application commit. Check the full SHA and the two run IDs yourself.
   Set `APP_SHA`, `APP_RUN_ID`, `APP_ATTEMPT` and `CONTROLLER_RUN_ID` from
   that review. Use a fresh private output directory outside the checkout.

   ```sh
   out=$(mktemp -d)
   node infra/security/sign-private-scan.mjs "$APP_SHA" "$APP_RUN_ID" \
     "$APP_ATTEMPT" "$CONTROLLER_RUN_ID" "$out/status.json"
   ```

   The [local signer](../infra/security/sign-private-scan.mjs) uses GitHub
   metadata to verify both master tips, owner access, exact workflow bytes,
   a fresh first-attempt dispatch, both artifacts and the current application
   attempt. It reconstructs the expected file digest without downloading
   either artifact. Only then does it request the local key. It never posts
   a status. Review `$out/status.json` before relaying it. Expect exactly
   `state` (success), `context` (`pto-private-arm64/<run>/<attempt>`),
   `target_url` (the private report artifact), and `description` (version,
   timestamp, finding count and signature). These four fields become public.
   Never attach reports or logs. From an authorized operator account, submit
   that file as a [commit status](https://docs.github.com/en/rest/commits/statuses#create-a-commit-status)
   for the exact application SHA. For example, after separate approval,
   run `gh api --method POST "repos/lhsalas/pto-calendar/statuses/$APP_SHA" --input "$out/status.json"`.
4. Check the **Security scan** job on that same attempt. CI verifies the
   signature over the run, attempt, event, ref, workflow, SHA, inventory,
   policy, Linux ARM64 platform, report URL, count and time. A missing or
   invalid result fails the job. An older success cannot rescue a conflicting
   latest status. Receipts expire after 30 minutes. A failed or missed scan
   needs a new application attempt and a new controller dispatch. For example,
   if Friday's weekly scan times out, rerun the full weekly workflow and request
   a scan for attempt 2 of the same run ID. Attempt 1 evidence cannot be reused.

Weekly reports verify their own receipt and show aggregate image counts only.
Review individual findings privately. If the controller or key is compromised,
stop accepting results, disable the workflow and replace the pinned key under
review. On return to compliant official images, remove private pins and the
key together, verify the direct scan and retire the local key and workflow.
Keep the separate deployment credential through the last private rollback window.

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
  The policy binds the SHA-256 of the empty legacy file. Suppression fails the scan.
- The evaluator reconciles raw and converted findings and checks platform,
  image identity and package/target coverage. It applies the existing
  HIGH/CRITICAL-with-a-fix threshold with zero exceptions. HIGH/CRITICAL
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
  tracked in #247. The step
  summary renders a bounded number of rows and per-field values, reports any
  overflow count explicitly, and points to `summary.json` and the unfiltered
  `production-image-security` artifact for full details. CI always attempts to
  upload that artifact, including failed-run evidence, for 30 days under
  existing read permissions. All current CI jobs, npm audits and coverage gates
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

- Global: `mode` (strict), `approvedOn`, `expiresOn`, `owner`, `issue`, `remediationIssue`,
  `legacyIgnoreSha256`, `images`.
- Each image: `image` (full tagged digest), `targets` (exact report targets that
  must have package coverage), `packages` (required inventory tuples).
- Each package group: `name`, `target`, `path`, `installedVersion`, `severity`,
  `advisories` (empty in strict mode). `path` is `PkgPath` if present, otherwise the
  exact result `Target`; it is never a glob. Package coverage must also match.

A reviewed clean replacement still needs an image/target entry, but can use
`packages: []`; it gets no vulnerability acceptance. Remove obsolete image
entries when replacing pins. Do not automatically copy old exceptions or
regenerate this manifest from whatever a scanner happens to find. Re-run the
daemon-free regressions and full gates in that PR; preserve the existing
approval/expiry rather than silently restarting the clock.
