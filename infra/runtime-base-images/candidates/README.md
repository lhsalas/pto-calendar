# Native Caddy and Node verification and publication controls

[#362](https://github.com/lhsalas/pto-calendar/issues/362) tests project-maintained candidates for [#247](https://github.com/lhsalas/pto-calendar/issues/247). The pull request workflow has read-only access. It has no registry credentials, publisher hand-off, upload, production secrets or deployment step. The existing production inventory and the release hold remain in effect.

## Reproduce

Use native Linux AMD64 or ARM64, a local matching Docker daemon or rootless Podman, the repository Node version, Bash, curl, Git, jq, OpenSSL, GNU tar/coreutils and Python 3.11+. Allow several GB of scratch space. Run from the checkout with a clean application tree. The script reads the tracked app sources and Dockerfiles from HEAD and rejects uncommitted changes to these files. It uses the current proxy configuration.

```sh
node --test infra/tests/candidate-images.test.mjs
python3 -I -B infra/tests/test_candidate_publisher.py
bash infra/runtime-base-images/candidates/verify.sh amd64 --dry-run
# On a native ARM64 Podman host
CONTAINER_ENGINE=podman bash infra/runtime-base-images/candidates/verify.sh arm64
```

The runner verifies downloads of Go 1.27.5, Trivy 0.76.2 and Umoci 0.6.0. Separate build contexts contain only the signed Alpine update script and the replacement binary or npm tree. Both Dockerfiles derive from immutable official Alpine 3.24 indexes. The signed OpenSSL and BusyBox updates are shared with the application builds.

## Inputs to review

- **Caddy.** The standard entry point is copied from [Caddy 2.11.9](https://github.com/caddyserver/caddy/blob/v2.11.9/cmd/caddy/main.go). The build uses klauspost/compress 1.20.2 and x/net 0.64.0. The latter fixes [hostname conversion](https://pkg.go.dev/vuln/GO-2026-7051) and [proxy trailer processing](https://pkg.go.dev/vuln/GO-2026-7052) and requires x/crypto 0.60.0. Check module sums and compare the complete module list against the official binary. Keep tracking the unfixed go-jose/v3 warning, CVE-2026-116587, through Smallstep PKI. The proxy configuration has no explicit untrusted JWK input. The warning concerns denial of service when parsing untrusted RSA keys.
- **Node.** Keep the official 26.15.0 binary. npm 11.21.3 and 12.2.3 both bundle tar 7.5.22. A direct substitution of tar 8 broke clean installs and packing locally. The candidate is an **experimental downstream npm build**. It starts with npm 12.2.3 and replaces only the ten JavaScript files named in `npm.sha256` from the [CLI and libnpmdiff migration](https://github.com/fabenejr/cli/commit/37ea4301ec684c531363f013af1e1ecb686361c9) and [pacote pull request](https://github.com/npm/pacote/pull/549) at `d3400e682d50bfb5c8a73f6a30e06ab8d1b84d5e`. It also installs tar 8.1.8, node-gyp 13.2.0 and a private undici 8.14.1 for node-gyp. The npm version string identifies the starting release. The image label and checksum manifest identify the backport. Registry tarballs were checked against the registry integrity values when the SHA-256 pins were selected.
- The draft changes to npm and pacote are third-party code pending upstream review. Review each selected file, licensing and upgrade delta before any publication decision. Prefer a supported npm release as soon as [npm/cli#10404](https://github.com/npm/cli/issues/10404) is resolved. Re-test npm pack, cold-cache ci, npx, corrupted archive rejection, app builds and Prisma. Do not extend this solution to host npm or update the application lockfile for a bundled dependency.

### npm backport review

| Component              | Change and verification                                                                                                                                                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm CLI and libnpmdiff | Adapt archive listing, staged manifest reading, package creation and entry reads to tar 8. Compare an installed package with a changed directory. Require byte-identical staged downloads and rejection of a missing manifest.                                 |
| pacote                 | Adapt packing, streaming, decompression, retry integrity, cancellation and bin modes. Check that local patch metadata is stripped only from the packed copy. Install from a cold cache, run the binary, then reject an archive that differs from the lockfile. |
| node-gyp               | Exercise the bundled download client and tar extraction with synthetic headers. Check the installed contents and require rejection and cleanup on a wrong SHA-256 checksum. This test does not compile a native addon.                                         |

The download tests serve fixtures on loopback inside a container with external networking disabled. They need no registry account. The pacote patch was authored against 22.0.2. Its released JavaScript matches 22.0.1, which is bundled here. This backport retains the bundled dependency ranges except for tar and minizlib. The 22.0.2 manifest raises five other minimums. Reassess those dependency trees when refreshing the patch.

The tests require the npm, libnpmdiff, pacote, minizlib, tar, node-gyp and private undici license notices to remain in the image. Before any distribution, document the exact downstream changes, confirm the applicable path under [section 4 of npm's Artistic License 2.0](https://opensource.org/license/Artistic-2.0), and check the separate licenses of the dependencies. Test success alone does not approve redistribution.

## What a passing proof means

The job hashes each Docker archive, checks its config identity, architecture, Alpine and language inventories, and refuses fixable HIGH or CRITICAL findings, suppressed results or secrets. It compares the archived Caddy binary and the SHA-256 hashes of every regular file in the archived npm tree against the build inputs. It also verifies the locations and versions of the patched packages and both copies of undici. Trivy scans both the archive with image config and the regular files of its merged filesystem for secrets. The latter uses the existing Umoci reconstruction helper. Logs include the archive and config hashes, advisory DB timestamp and unfixed warning IDs. No raw report or candidate image leaves the runner.

Both Trivy reports and the reconstruction metadata must validate. The verifier checks the layer count, hash verification, inherited files, nonempty scan tree, target and package inventories. The helper copies regular files without executable permissions. Trivy identifies Caddy's Go modules in the archive, and the verifier checks that the extracted binary is identical. A separate non-root HTTP probe requires privileged port 80 with [Caddy's permitted-only bind capability](https://github.com/caddyserver/caddy/pull/8102).

The isolated smoke stack uses the pinned Nginx and PostgreSQL inputs. It substitutes the Node candidate in all three stages and omits the redundant signed update step. It uses a disposable PostgreSQL database, no host ports, a synthetic bootstrap identity, a local CA and the unchanged proxy configs. It checks a restored lead, proxied `/health`, a successful Prisma database query through `/ready`, HTTP redirect, HTTPS with HTTP/2 and headers. It does not exercise public ACME, external Redis, live data or OCI backup storage.

A separate review is required for publishing the exact tested artifacts, verifying anonymously readable multi-architecture indexes, updating production pins and inventory together, and running full release CI. Keep the prior application SHA and image digests together for rollback, preserve the database and Caddy volumes, and follow [the recovery procedure](../../../docs/deploy.md#6-disaster-recovery-and-rollback).

## Publisher dry run and release hold

[#364](https://github.com/lhsalas/pto-calendar/issues/364) adds a [separate manual workflow](../../../.github/workflows/candidate-publisher.yml). Publication, production adoption and deployment are on hold. Pull requests only run the read-only workflow. Its dry run and the manual default both keep the archives on each native runner and delete them after verification. The registry tests substitute a local program for Docker, with no registry access or real credentials.

The verifier builds with a restrictive umask, sets Caddy's mode before its bind capability and makes the npm tree readable without making data files executable. Both npm probes run as UID 1000. The smoke test compares a public asset served over HTTPS with its source. Each runner then removes the build images and records the commit, run, attempt, architecture, base references, Trivy database timestamps, original archive hashes and config IDs. The offline consumer checks the exact three-file bundle, image family labels, configuration bytes and platform. Each config must be absent before loading its archive and present afterwards. A bundle checksum identifies this test only.

The manual path is restricted to this repository's master branch. A write requires both the explicit boolean input and a matching full commit in the repository variable `CANDIDATE_PUBLICATION_SHA`. Keep that variable unset during the hold. Approve distribution separately, including the npm licensing review above, before authorizing either image. An approved run rebuilds and tests both architectures. Only then can each verified pair and its record transfer within that run. The artifact name carries the record digest. Rerun the full workflow after a failure because evidence from different attempts cannot be combined.

The registry job checks both pairs before login and tags images by verified config ID. It requires matching base references across architectures and derives the tag from each verified base tag, source commit, run and attempt. It verifies each remote child config and both platform entries of each index. A failed run can leave partial registry tags. Never adopt these directly. After any authorized publication, confirm anonymous access by digest for both platforms, scan the actual registry inputs and update the production pins, inventory and baseline checks in a separate review. This workflow never changes production.
