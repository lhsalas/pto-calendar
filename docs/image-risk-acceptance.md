# Independent production image review

On 2026-12-16 the owner closed [#247](https://github.com/lhsalas/pto-calendar/issues/247)
and retired the image scan prerequisite for #269 and #386. Use the latest
available Docker Official Images on the supported release lines and pin
each reviewed digest. Outstanding findings still need independent review.

The temporary #273 acceptance expired on 2026-12-15. Its dates and the
original issue ID remain in the inventory for historical reference. The current
[`strict` inventory](../infra/security/image-risk-acceptances.json) and
[ignore file](../.trivyignore.yaml) allow zero exceptions.

## What CI checks

CI and the weekly security report audit both npm dependency graphs. Pull
requests and release tags run the same audit. CI still checks immutable image
pins and exercises the application on native ARM64. Neither CI nor the OCI
release verifier requests an image vulnerability report or reads the state
of #247. A green run says nothing about outstanding image vulnerabilities.

The independent reviewer should compare two inventories whenever a release
or the available fixes change.

1. From a clean checkout of the current `master` revision, record the SHA
   and run `node infra/security/production-images.mjs`. It reads both production
   Dockerfiles and `docker-compose.prod.yml`. Match the ARM64 child of each
   index to the target platform.
2. Separately identify the release and actual images running on the OCI VM
   using authorized read-only evidence. Include the built backend and frontend,
   distinguish build stages from runtime layers, and record gaps if deployed
   evidence is unavailable. A checkout alone cannot establish what is running.
3. Review each finding against the installed version, applicable vendor
   advisory, enabled features and inputs reachable from the network, application
   or operator. File a GitHub issue for an exploitable path with the affected
   release and digest, impact, evidence, fix and retest plan. Keep raw reports,
   credentials and any secret matches private. Record uncertain cases in the
   private review notes and reassess them when new evidence or fixes arrive.

## Current Docker Official Images

| Component | Reviewed version | Location |
| --- | --- | --- |
| Caddy | 2.11.9 Alpine | `docker-compose.prod.yml` |
| nginx | 1.30.9 Alpine slim | `frontend/Dockerfile` |
| Node.js | 26.15.0 Alpine 3.24 | Backend, frontend builder and MCP Dockerfiles |
| PostgreSQL | 16.16 Alpine 3.24 | `docker-compose.prod.yml` |

The ARM64 base-image review found high-severity advisories in all four
indexes. Recheck Alpine packages and bundled dependencies when fixes ship.
App and MCP builds inherit OpenSSL and BusyBox packages from the pinned Node
image. Review the packages for each target architecture when updating the digest.
Assess proxy exposure and database client tools as well as server features.

Prefer a maintained official replacement. A custom or private recipe remains
a fallback for an applicable issue without a compatible official fix. Its
manual verification and publication safeguards remain separate. Switching
to a private image would require a reviewed pull path and explicit approval.
Never publish or deploy from the review process.

## Optional local scan

From the repository root with Trivy 0.76.2 available, use an empty private
directory outside the checkout.

```bash
export IMAGE_SCAN_OUTPUT="$(mktemp -d)"
node infra/security/scan-production-images.mjs
```

`TRIVY_BIN` can specify the executable. Review `summary.json`, the raw JSON
reports and scan logs in that directory. The scanner evaluates Linux ARM64
base images, preserves findings across severities and checks the inventory
against the committed digests and targets. Missing or malformed reports,
unexpected targets and fixable high or critical findings can produce a
nonzero exit. Investigate scanner failures separately from findings. The
standalone result has no effect on release eligibility.

Update the inventory and review any changed package assertions when changing
a digest. Run the standalone regressions with
`node --test infra/tests/image-risk.test.mjs`. The manual BusyBox proof also
runs these offline fixtures. See the
[deployment runbook](deploy.md) for backup, rollback and approval procedures.
