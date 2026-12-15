# Native Caddy and Node verification and publication controls

[#362](https://github.com/lhsalas/pto-calendar/issues/362) tests project-maintained candidates for [#247](https://github.com/lhsalas/pto-calendar/issues/247). The pull request workflow has read-only access. It has no registry credentials, publisher hand-off, upload, production secrets or deployment step. The existing production inventory and the release hold remain in effect.

## Reproduce

Use native Linux AMD64 or ARM64, a local matching Docker daemon or rootless Podman, the repository Node version, Bash, curl, Git, jq, OpenSSL, bzip2, GNU tar/coreutils and Python 3.11+. Allow several GB of scratch space. Run from the checkout with a clean application tree. The script reads the tracked app sources and Dockerfiles from HEAD and rejects uncommitted changes to these files. It uses the current proxy configuration.

```sh
node --test infra/tests/candidate-images.test.mjs
python3 -I -B infra/tests/test_candidate_notices.py
python3 -I -B infra/tests/test_candidate_publisher.py
bash infra/runtime-base-images/candidates/verify.sh amd64 --dry-run
# On a native ARM64 Podman host
CONTAINER_ENGINE=podman bash infra/runtime-base-images/candidates/verify.sh arm64
```

The runner verifies downloads of Go 1.27.5, Trivy 0.76.2 and Umoci 0.6.0. It uses the candidate scripts and Caddyfile from the checkout. Source collection requires Git and GNU gzip. The isolated Git fetch needs direct HTTPS access to GitHub and does not inherit proxy variables or the caller's Git configuration. Docker uses pinned index references. Podman uses the same digests without their tags. All three builds share the signed OpenSSL and BusyBox updates.

## Node runtime and private builder

- [The private builder](node.Dockerfile) starts with the official Node index. Its original npm tree survives in a lower layer even after replacement. Keep this image, the npm backport and all npm-based application stages private. The dry run scans the builder, then deletes its archive. It never gets a handoff receipt.
- [The runtime](runtime.Dockerfile) starts with a clean Alpine 3.24.4 index. Its isolated context contains only the signed update script, the Node executable copied from the original pinned image, its license and the runtime notice. Verify the initial 16 Alpine packages, the final 19 packages, the binary and the three GCC library payloads. Require UID 1000 and no npm, npx, Corepack or Yarn commands. The upstream Node license includes references to tools omitted from this filesystem.
- Inspect each saved runtime layer, including hidden files, whiteouts and link targets. Require the reviewed Alpine first layer and exactly one regular copy of each expected payload. Reject unexpected files under `/usr/local`, package manifests, npm trees and build tools. Both Trivy inventories must contain only Alpine packages. Reject the private image label even with otherwise valid checksums.
- [The isolated application fixture](runtime-backend.Dockerfile) copies only `/app` from the prepared backend onto the runtime and checks for the three unresolved packages. The application needs its own installed dependencies. The base contains none of that tree. Run Prisma directly with Node on this path. The optional bootstrap uses tsx from the private build stage. Keep the existing npm-based stack test as a control.

Production still installs dependencies in the backend runtime stage and invokes `npx` for migrations. Adoption requires a private install stage, a reviewed application-only copy, an updated migration command and corresponding changes to the production checks. Review bootstrap separately. The existing Node 24 publisher and previous tags are outside this proof.

## Inputs to review

- **Caddy.** The standard entry point is copied from [Caddy 2.11.9](https://github.com/caddyserver/caddy/blob/v2.11.9/cmd/caddy/main.go). The build uses klauspost/compress 1.20.2 and x/net 0.64.0. The latter fixes [hostname conversion](https://pkg.go.dev/vuln/GO-2026-7051) and [proxy trailer processing](https://pkg.go.dev/vuln/GO-2026-7052) and requires x/crypto 0.60.0. Check module sums and compare the complete module list against the official binary. Keep tracking the unfixed go-jose/v3 warning, CVE-2026-116587, through Smallstep PKI. The proxy configuration has no explicit untrusted JWK input. The warning concerns denial of service when parsing untrusted RSA keys.
- **Node.** Keep the official 26.15.0 binary. npm 11.21.3 and 12.2.3 both bundle tar 7.5.22. A direct substitution of tar 8 broke clean installs and packing locally. The candidate is an **experimental downstream npm build**. It starts with npm 12.2.3 and replaces only the ten JavaScript files named in `npm.sha256` from the [CLI and libnpmdiff migration](https://github.com/fabenejr/cli/commit/37ea4301ec684c531363f013af1e1ecb686361c9) and [pacote pull request](https://github.com/npm/pacote/pull/549) at `d3400e682d50bfb5c8a73f6a30e06ab8d1b84d5e`. It also installs tar 8.1.8, node-gyp 13.2.0 and a private undici 8.14.1 for node-gyp. The npm version string identifies the starting release. The image label and checksum manifest identify the backport. Registry tarballs were checked against the registry integrity values when the SHA-256 pins were selected.
- The npm and pacote changes are third-party code used in private builds. Track the [CLI discussion](https://github.com/npm/cli/issues/10404) and check released archives for a supported replacement. Re-test npm pack, cold-cache ci, npx, corrupted archive rejection, app builds and Prisma. Do not extend this solution to host npm or update the application lockfile for a bundled dependency.

### npm backport review

| Component              | Change and verification                                                                                                                                                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm CLI and libnpmdiff | Adapt archive listing, staged manifest reading, package creation and entry reads to tar 8. Compare an installed package with a changed directory. Require byte-identical staged downloads and rejection of a missing manifest.                                 |
| pacote                 | Adapt packing, streaming, decompression, retry integrity, cancellation and bin modes. Check that local patch metadata is stripped only from the packed copy. Install from a cold cache, run the binary, then reject an archive that differs from the lockfile. |
| node-gyp               | Exercise the bundled download client and tar extraction with synthetic headers. Check the installed contents and require rejection and cleanup on a wrong SHA-256 checksum. This test does not compile a native addon.                                         |

The download tests serve fixtures on loopback inside a container with external networking disabled. They need no registry account. The pacote patch was authored against 22.0.2. Its released JavaScript matches 22.0.1, which is bundled here. This backport retains the bundled dependency ranges except for tar and minizlib. The 22.0.2 manifest raises five other minimums. Reassess those dependency trees when refreshing the patch.

## License files and remaining review

All three images carry `/usr/share/doc/pto-calendar/NOTICE.txt`. Each runner checks that UID 1000 can read the expected bytes and compares the saved image's merged files against the originals. The same checks cover the [Node.js license](https://github.com/nodejs/node/blob/v26.15.0/LICENSE) at `/usr/local/LICENSE`. The download follows `.nvmrc` and must match the original license wherever present. Only the pinned ARM64 Node base lacks that file.

- **Caddy.** The builder checks the entry point against upstream and sets `nobadger,nomysql,nopgx`. Both Go binaries must report the expected settings and the same 147 dependency names. This excludes 13 extra linked modules, including the Go MySQL driver. The 136 Caddy modules alone cannot detect that difference. The notice identifies both versions of each dependency, including the seven updated modules. It collects the Go and module license files, credits, patents, nested notices and time zone provenance. Go's bundled x/sys contributes two additional files on AMD64.
- **npm.** Preserve the original layer's 144-package inventory and the replacement's 149-package inventory. The notice groups identical texts under all their source paths. It includes the upstream npm terms, nested licenses, additional SPDX, Sigstore, llhttp and QRCode credits, input checksums and a description of downstream changes. Keep the installed licenses in the npm tree. The set of package versions missing top-level terms must exactly match the reviewed list for each layer.
- **Embedded resources.** Hash the module, relative path and bytes of all 358 files reported by Go. They include Chroma lexers and styles, the Caddy browser template, CEL and Protobuf data, Smallstep AWS certificates and the Go fallback root bundle. Regenerate the fallback certificates and trust constraints with the pinned Go generator and the archived Mozilla data. Require both outputs to match exactly. Include supplementary [Tabler Icons](https://github.com/tabler/tabler-icons/blob/v3.34.1/LICENSE) and [Pygments](https://github.com/pygments/pygments/blob/2.19.2/LICENSE) credits. The reference releases supply attribution texts. They do not establish each asset's original revision.
- **Alpine.** All notices include BusyBox, the matching OpenSSL terms from both releases and the [source index](alpine-sources.tsv). The native verifier compares package names, versions, architectures, origins and recipe commits in the original and updated APK databases. Only the `busybox-binsh` symlink package may also report `noarch`. Caddy and the npm-free runtime also carry the applicable selected Alpine license files and credits from the verified source collection. Check the [MPL 2.0](https://www.mozilla.org/en-US/MPL/2.0/) headers for `ca-certificates-20261020/certdata.txt` and, in Caddy, `libpsl-0.21.5/list/public_suffix_list.dat`. Preserve their full sources. Review the [GCC runtime exception](https://www.gnu.org/licenses/gcc-exception-3.1.html) against each library. The runtime notice includes the license files and representative headers.

The [notice ranges](notice-ranges.tsv) identify complete license comments by archive, member and inclusive line numbers. Caddy includes 161 selections and the runtime shares 71. Examples include libfetch, the NetBSD-derived getconf and getent utilities in Alpine's musl recipe, iconv, and bundled math and compression code. Identical comments can share a representative source path. The files also include the nested bzip2 license, the Chromium terms for libpsl in Caddy, and the additional HP and SGI credits in the runtime's libstdc++ header. These selections cover source trees and can include alternatives that are absent from a particular binary. Review them again whenever an input changes.

[Prepare a private Alpine source collection](ALPINE.md) to check the recipe archives, patches and upstream sources offline. It includes both BusyBox and OpenSSL revisions, the original package recipes, and the additional utmps and skalibs inputs from the BusyBox build logs. The image proof checks the databases against the index. A [separate rehearsal](#rebuild-alpine-packages) collects the public inputs on each runner and never uploads the collection.

The registry signatures and provenance were verified separately for [@npmcli/agent 4.0.2](https://github.com/npm/agent/issues/178), [@npmcli/agent 5.0.2](https://github.com/npm/agent/issues/123) and [proxy-agent-negotiate 1.1.0](https://github.com/TooTallNate/proxy-agents/issues/479). The files present in the respective npm trees matched the registry tarballs. The agent repository's socks fixture and the neighboring proxy packages have their own licenses. Their credits cannot establish the missing notices. Keep the source revisions and unresolved status in `node-changes.txt` until there is authoritative evidence.

The SHA-256 values in `notices.py` cover the complete generated files. When refreshing inputs, inspect the generated text locally, compare the linked versions and notices with the pinned bases, check embedded resources and reconcile all changes before updating any hash. Recheck the licenses for both versions of each updated Go module. The current texts match. Run both native proofs after every refresh.

**Redistribution remains on hold.** The three unconfirmed npm notices, third-party changes and [Artistic License 2.0 section 4](https://opensource.org/license/Artistic-2.0) review remain open for the private builder. Excluding those packages from the runtime avoids carrying that tree forward. Verify the final application separately, including its installed dependencies, generated code and assets.

For Caddy and the runtime, review the embedded data and icon provenance, upstream credits, Alpine recipe-only packages and the license choices for libidn2, libunistring, libcap and zstd. Check library replacement and relinking requirements. The proposed release layout pairs both native images with a matching `alpine.tar` and checksum alongside the release, plus the exact project build instructions and sources for any additional covered components. Include recipient instructions in the release and replace the internal verification wording before authorizing a release. The current [archive digest](alpine.tar.sha256) binds the Alpine inputs to the dry-run receipts. The archive excludes the Node binary, Go sources and application. No public source location has been established.

## Rebuild Alpine packages

Run the [read-only PR workflow](../../../.github/workflows/alpine-rebuild.yml) locally on each native Linux architecture with Python 3.11+, GNU tar, curl and Docker. Use `CONTAINER_ENGINE=podman` for rootless Podman. Allow several GiB of scratch space and set `arch=arm64` on ARM64.

```sh
cd infra/runtime-base-images/candidates
arch=amd64
dir=$(mktemp -d)
python3 -I -B alpine_sources.py collect "$dir/alpine"
for group in updates both gcc repro; do
  bash rebuild-alpine.sh "$arch" "$group" "$dir/alpine" || exit 1
done
```

Omit the last argument to collect fresh inputs for a single run. Hosted runners use `python3 -I -B alpine_sources.py collect-git DIR` because the GitLab archive endpoint returned HTTP 418. This path requires Git and GNU gzip. It recreates the recipe archives from pinned commits in [Alpine's aports mirror](https://github.com/alpinelinux/aports) without checking out the tree. Both collection methods require exactly the same recipe, input and final archive hashes.

The script checks the collection and the deterministic tar digest before serving it on isolated loopback. A second container without a source mount retrieves the checksums and tar anonymously. The downloaded bytes must match the independent digest and the original archive. Only the downloaded copy is used for compilation. The builder tools and pinned reference images require network access during preparation. Package builds run offline as an unprivileged user, with disposable signing keys. Only the matching build dependencies are installed locally for BusyBox.

- `updates` rebuilds both BusyBox and OpenSSL revisions. Each BusyBox build first rebuilds its own skalibs and utmps, then runs the recipe's check phase with internet tests disabled. This step also relinks BusyBox. Compare all applet paths and exercise a verified loopback TLS 1.3 connection with each pair of rebuilt OpenSSL libraries.
- `both` covers the other packages common to the original and updated inventories, excluding GCC. It also repeats the zstd training run and checks the resulting libraries as described below.
- `gcc` rebuilds the Node runtime libraries libatomic, libgcc and libstdc++. A disposable recipe copy limits GCC to C and C++, disables bootstrap and sanitizer builds, and uses unoptimized host tools. It keeps the target optimization flags. The archived recipe remains unchanged.
- `repro` runs a second comparison for five binaries with alternate build inputs. It requires exact package payload matches in every relevant snapshot.

The first three groups compare 40 distinct installed APK revisions against the pinned bases and their signed updates. Check names, versions, origins, licenses, architectures, dependencies, payload paths, modes, symlinks and data. Review reported ELF hash differences and the five account or host configuration paths that may be changed during image setup. Current Alpine 3.24 tools include abuild 3.17.0-r0 even for older packages. This exercise does not reproduce every historical toolchain or run every upstream test suite.

The base layers and APKs use `../proc/mounts` for `/etc/mtab`. [Docker's initialization layer](https://github.com/moby/moby/blob/master/daemon/initlayer/setup_unix.go) creates the absolute link `/proc/mounts` before the snapshot runs. The comparison requires the original APK checksum record and relative link in the rebuilt package. Only the running snapshot may use the absolute spelling. Every other symlink must match exactly.

### Investigate binary differences

The `repro` group uses a disposable offline builder and the same source tar. It keeps the r31 BusyBox recipe and utmps 0.1.3.2 and changes its static skalibs input to 2.15.0.0. It installs locally rebuilt OpenSSL 3.5.9, zlib 1.3.2 and zstd 1.5.7 before building apk and libapk.

For curl and libcurl it also installs the rebuilt nghttp2 tool, library and headers, selects BusyBox awk and removes libcap-dev and BusyBox extras. Alpine's curl 8.23.0-r0 configure step found `linux/tcp.h` on [ARM64](https://build.alpinelinux.org/buildlogs/build-3-24-aarch64/main/curl/curl-8.23.0-r0.log) and reported it absent on [AMD64](https://build.alpinelinux.org/buildlogs/build-3-24-x86_64/main/curl/curl-8.23.0-r0.log). Keep linux-headers only on ARM64 for this step and verify the configure result on both platforms.

The exact check covers both base images and their updated snapshots wherever those packages occur. Updated BusyBox r32 is checked separately in `updates`. These combinations test whether the archived sources can reproduce the installed files. They cannot establish which tools Alpine originally used.

The zstd 1.5.7 recipe uses [profile-guided optimization](https://mesonbuild.com/howtox.html#use-profile-guided-optimization). Its tests include timed runs. The `both` job trains twice in separate source trees at the same build path, then replaces the second set of GCC profiles with the first set and forces recompilation. The replay must reproduce the complete stripped library from the first APK byte for byte. Compare the logged SHA-256 values for the profiles, complete libraries and executable sections. Fresh profiles may differ, and the original builder's profile is unavailable.

The verifier compares the installed Caddy library with both freshly built APK payloads. It checks the library version, SONAME, required libraries and dynamic symbol names, types, binding, visibility and direction. It exercises each encoder against both other decoders at four compression levels, checks the decoded bytes and rejects truncated frames. These checks cannot establish complete behavioral equivalence or identity with the original binary.

**Keep distribution on hold.** Isolated retrieval exercises the transfer process only. Before release, review differences and notices, bind the final immutable image digests to their exact source digest, and test the advertised access instructions from a clean, unauthenticated client at the actual release location. Verify both architectures, older layers and retention for each distributed version.

## What a passing proof means

The job hashes each Docker archive, checks its config identity, architecture, Alpine and language inventories, and refuses fixable HIGH or CRITICAL findings, suppressed results or secrets. It compares the archived Caddy binary and the SHA-256 hashes of every regular file in the archived npm tree against the build inputs. It also verifies the locations and versions of the patched packages and both copies of undici. Trivy scans both the archive with image config and the regular files of its merged filesystem for secrets. The latter uses the existing Umoci reconstruction helper. Logs include the archive and config hashes, advisory DB timestamp and unfixed warning IDs. No raw report or candidate image leaves the runner.

Both Trivy reports and the reconstruction metadata must validate. The verifier checks the layer count, hash verification, inherited files, nonempty scan tree, target and package inventories. The helper copies regular files without executable permissions. Trivy identifies Caddy's Go modules in the archive, and the verifier checks that the extracted binary is identical. A separate non-root HTTP probe requires privileged port 80 with [Caddy's permitted-only bind capability](https://github.com/caddyserver/caddy/pull/8102).

The isolated smoke stack uses the pinned Nginx and PostgreSQL inputs. It substitutes the private Node builder in the three npm stages and omits the redundant signed update step. It tests both backend images with separate empty databases, no host ports, a synthetic bootstrap identity, a local CA and the unchanged proxy configs. It checks a restored lead, proxied `/health`, a successful Prisma database query through `/ready`, HTTP redirect, HTTPS with HTTP/2 and headers. It does not exercise public ACME, external Redis, live data or OCI backup storage.

A separate review is required for publishing the exact tested artifacts, verifying anonymously readable multi-architecture indexes, updating production pins and inventory together, and running full release CI. Keep the prior application SHA and image digests together for rollback, preserve the database and Caddy volumes, and follow [the recovery procedure](../../../docs/deploy.md#6-disaster-recovery-and-rollback).

## Publisher dry run and release hold

[#364](https://github.com/lhsalas/pto-calendar/issues/364) adds a [separate manual workflow](../../../.github/workflows/candidate-publisher.yml). Publication, production adoption and deployment are on hold. Pull requests only run the read-only workflow. Its dry run and the manual default both keep the archives on each native runner and delete them after verification. The registry tests substitute a local program for Docker, with no registry access or real credentials.

The verifier builds with a restrictive umask, sets Caddy's mode before its bind capability and makes the npm tree readable without making data files executable. Both npm probes run as UID 1000. The smoke test compares a public asset served over HTTPS with its source. Each runner then removes the build images and records the commit, run, attempt, architecture, base references, Trivy database timestamps, original archive hashes and config IDs. The offline consumer checks the exact three-file bundle, image family labels, configuration bytes and platform. Each config must be absent before loading its archive and present afterwards. A bundle checksum identifies this test only.

The manual path is restricted to this repository's master branch. A write requires both the explicit boolean input and a matching full commit in the repository variable `CANDIDATE_PUBLICATION_SHA`. Keep that variable unset during the hold. Approve distribution separately after the review above. An approved run rebuilds and tests both architectures. Only Caddy and the npm-free runtime can enter the bundle. The latter uses the `node.tar` slot, a `node-runtime` family label, the binary donor and Alpine references in its receipt, and a `-runtime` tag component. The artifact name carries the record digest. Rerun the full workflow after a failure because evidence from different attempts cannot be combined.

The registry job checks both pairs before login and tags images by verified config ID. It requires matching base references across architectures and derives the tag from each verified base tag, source commit, run and attempt. It verifies each remote child config and both platform entries of each index. A failed run can leave partial registry tags. Never adopt these directly. After any authorized publication, confirm anonymous access by digest for both platforms, scan the actual registry inputs and update the production pins, inventory and baseline checks in a separate review. This workflow never changes production.
