# Native Caddy and Node verification

[#362](https://github.com/lhsalas/pto-calendar/issues/362) tests project-maintained candidates for [#247](https://github.com/lhsalas/pto-calendar/issues/247). The pull request workflow has read-only access. It has no registry credentials, publisher hand-off, upload, production secrets or deployment step. The existing production inventory and the release hold remain in effect.

## Reproduce

Use native Linux AMD64 or ARM64, a local matching Docker daemon or rootless Podman, the repository Node version, Bash, curl, Git, jq, OpenSSL, GNU tar/coreutils and Python 3.11+. Allow several GB of scratch space. Run from the checkout with a clean application tree. The script reads the tracked app sources and Dockerfiles from HEAD and rejects uncommitted changes to these files. It uses the current proxy configuration.

```sh
node --test infra/tests/candidate-images.test.mjs
bash infra/runtime-base-images/candidates/verify.sh amd64
# On a native ARM64 Podman host
CONTAINER_ENGINE=podman bash infra/runtime-base-images/candidates/verify.sh arm64
```

The runner verifies downloads of Go 1.27.5, Trivy 0.76.2 and Umoci 0.6.0. Separate build contexts contain only the signed Alpine update script and the replacement binary or npm tree. Both Dockerfiles derive from immutable official Alpine 3.24 indexes. The signed OpenSSL and BusyBox updates are shared with the application builds.

## Inputs to review

- **Caddy.** The standard entry point is copied from [Caddy 2.11.9](https://github.com/caddyserver/caddy/blob/v2.11.9/cmd/caddy/main.go). The Go module pins x/net 0.62.0 and klauspost/compress 1.20.2. Check module sums and compare the complete module list against the official binary. Keep tracking the unfixed go-jose/v3 warning, CVE-2026-116587, through Smallstep PKI. The proxy configuration has no explicit untrusted JWK input. The warning concerns denial of service when parsing untrusted RSA keys.
- **Node.** Keep the official 26.15.0 binary. npm 11.21.3 and 12.2.3 both bundle tar 7.5.22. A direct substitution of tar 8 broke clean installs and packing locally. The candidate is an **experimental downstream npm build**. It starts with npm 12.2.3 and replaces only the ten JavaScript files named in `npm.sha256` from the [CLI and libnpmdiff migration](https://github.com/fabenejr/cli/commit/37ea4301ec684c531363f013af1e1ecb686361c9) and [pacote pull request](https://github.com/npm/pacote/pull/549) at `d3400e682d50bfb5c8a73f6a30e06ab8d1b84d5e`. It also installs tar 8.1.8, node-gyp 13.2.0 and a private undici 8.14.1 for node-gyp. The npm version string identifies the starting release. The image label and checksum manifest identify the backport. Registry tarballs were checked against the registry integrity values when the SHA-256 pins were selected.
- The draft changes to npm and pacote are third-party code pending upstream review. Review each selected file, licensing and upgrade delta before any publication decision. Prefer a supported npm release as soon as [npm/cli#10404](https://github.com/npm/cli/issues/10404) is resolved. Re-test npm pack, cold-cache ci, npx, corrupted archive rejection, app builds and Prisma. Do not extend this solution to host npm or update the application lockfile for a bundled dependency.

## What a passing proof means

The job hashes each Docker archive, checks its config identity, architecture, Alpine and language inventories, and refuses fixable HIGH or CRITICAL findings, suppressed results or secrets. It compares the archived Caddy binary and the SHA-256 hashes of every regular file in the archived npm tree against the build inputs. It also verifies the locations and versions of the patched packages and both copies of undici. Trivy scans both the archive with image config and the regular files of its merged filesystem for secrets. The latter uses the existing Umoci reconstruction helper. Logs include the archive and config hashes, advisory DB timestamp and unfixed warning IDs. No raw report or candidate image leaves the runner.

Both Trivy reports and the reconstruction metadata must validate. The verifier checks the layer count, hash verification, inherited files, nonempty scan tree, target and package inventories. The helper copies regular files without executable permissions. Trivy identifies Caddy's Go modules in the archive, and the verifier checks that the extracted binary is identical. A separate non-root HTTP probe requires privileged port 80 with [Caddy's permitted-only bind capability](https://github.com/caddyserver/caddy/pull/8102).

The isolated smoke stack uses the pinned Nginx and PostgreSQL inputs. It substitutes the Node candidate in all three stages and omits the redundant signed update step. It uses a disposable PostgreSQL database, no host ports, a synthetic bootstrap identity, a local CA and the unchanged proxy configs. It checks a restored lead, proxied `/health`, a successful Prisma database query through `/ready`, HTTP redirect, HTTPS with HTTP/2 and headers. It does not exercise public ACME, external Redis, live data or OCI backup storage.

A separate review is required for publishing the exact tested artifacts, verifying anonymously readable multi-architecture indexes, updating production pins and inventory together, and running full release CI. Keep the prior application SHA and image digests together for rollback, preserve the database and Caddy volumes, and follow [the recovery procedure](../../../docs/deploy.md#6-disaster-recovery-and-rollback).
