# PTO Calendar runtime base images (OpenSSL remediation)

The app's Node 26 stages use the Docker Official Alpine index and run
`install-node-alpine-fixes.sh` during the application build. The standalone
Node recipe below records the earlier published Node 24 base.

Build/test source for native-architecture Nginx and Node.js runtime base
images patched for `CVE-2026-124709`. This directory deliberately performs
**no publishing, registry login/push, deployment, compose/policy edit, scanner
threshold change, or workflow edit**. The CI publisher owns upload and must
keep deployment **OFF**.

| Image                       | Immutable base                                                                                    | Patched packages                     |
| --------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `pto-nginx-verified:<arch>` | `nginx:1.30-alpine-slim@sha256:e9eaa7298465eab06d618c51556fdcf3fb5061f9ff40bd28ee898fbd7ee7f900`  | `libcrypto3` / `libssl3` `3.5.10-r0` |
| `pto-node-verified:<arch>`  | `node:24.23.0-alpine3.24@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c` | `libcrypto3` / `libssl3` `3.5.10-r0` |

Both bases are the immutable Docker Official multi-arch indexes observed on
2026-12-01 and both select the native Alpine `3.24.4` child. The official
Nginx image still ships `libcrypto3`/`libssl3 3.5.9-r1` and the official Node
image still ships `3.5.9-r0`; the Alpine 3.23 Node image lacks the finding in
the feed but still ships `3.5.9-r0`, which is not evidence of a fix. Alpine
3.24 publishes the signed `3.5.10-r0` pair for both architectures, so each
derivative upgrades only that pair from the base's already configured signed
Alpine repository. No package, repository, key, URL, or toolchain is added or
replaced. Everything else in each image is unchanged upstream content.

The APK upgrade patches only the OS `libcrypto3`/`libssl3` packages to
`3.5.10-r0`. Node's official musl build statically links its own OpenSSL
`3.5.9`; this change does not patch that bundle, and neither OpenSSL backport
is present in the official v24.23.0 source. The native Node runtime check
requires the pinned official binary to report both Node QUIC feature flags as
disabled.
[#329](https://github.com/lhsalas/pto-calendar/issues/329) tracks the bundled
library separately; do not treat the OS package scan as evidence that Node's
bundle is patched.

## Interface

```sh
TRIVY_BIN=/absolute/path/to/trivy \
./validate.sh <nginx|node> <amd64|arm64> /absolute/fresh/output-dir
```

`TRIVY_SHA256` is optional; if supplied it must match the built-in verified
hash. The script always checks `TRIVY_BIN` against the embedded verified hash
for the native platform:

- amd64: `6a972c69606c7b3ea4c6bdcc6fc9332ea9ad38381624310c1e85cc77345909f3`
- arm64: `7844c3851b28470b6d7f0975fa0b3262c5b2272c9a54a91f522801bb8926f51f`

Requirements:

- Native Linux Docker Engine on the requested architecture. `uname -m` and
  the Docker server architecture must both normalize to `amd64` or `arm64`;
  no QEMU/emulation fallback is accepted.
- `docker`, `jq`, `sha256sum`, `tar`, `diff`, and standard Linux shell tools.
- Trivy exactly `0.76.2`, passed as `TRIVY_BIN`; the script does not download
  or choose the scanner.
- Network access for the pinned public base and the signed Alpine packages.
- The output directory must be absolute, fresh/empty, not a symlink, and owned
  by the invoking user.

The Docker build context is intentionally **empty**: `validate.sh` creates an
empty runner-temp directory and gives Docker that directory as context. Neither
Dockerfile has a `COPY` or `ADD` instruction at all, so no repository checkout,
test fixture, `.env`, credential, or scanner output can enter the image. Every
build runs with `--pull=false` after the exact digest has been pulled and
checked.

## Outputs

On success the fresh output directory contains exactly:

- `image.tar` — Docker archive of local tag `pto-<image>-verified:<arch>`
- `SHA256SUMS` — `sha256sum image.tar` line (verify with `sha256sum -c`)
- `verification.json` — sanitized public build metadata and counts only

The publisher downloads only those three files. Raw Trivy reports, scan logs,
filled Trivy DB, runtime logs, synthetic probe output, and any secret match
values remain in a runner-local `mktemp` directory (mode 0700), never in the
output directory and never uploaded. The script prints no secret fields, match
text, environment dumps, credentials, raw finding details, or log contents.

### `verification.json` format

The exact success shape is:

```json
{
  "status": "passed",
  "nativeArchitecture": {
    "verified": true,
    "arch": "amd64",
    "platform": "linux/amd64"
  },
  "base": {
    "reference": "docker.io/library/nginx:1.30-alpine-slim@sha256:e9eaa7298465eab06d618c51556fdcf3fb5061f9ff40bd28ee898fbd7ee7f900",
    "imageID": "sha256:<selected native child config ID>"
  },
  "image": {
    "tag": "pto-nginx-verified:amd64",
    "configID": "sha256:<built image config ID>",
    "archive": "image.tar",
    "archiveSha256": "<64-hex>"
  },
  "versions": {
    "alpine": "3.24.4",
    "nginx": "1.30.8",
    "openssl": "3.5.10-r0"
  },
  "scan": {
    "tool": "trivy",
    "version": "0.76.2",
    "binarySha256": "<64-hex>",
    "databaseUpdatedAt": "<Trivy DB timestamp>",
    "rawEvidenceRetainedInRunnerTemp": true,
    "ignoreFile": false,
    "ignoreUnfixed": false,
    "allSeverities": true,
    "scanners": ["vuln", "secret"],
    "imageConfigSecrets": true,
    "severityCounts": {},
    "blockingFixableHighCritical": 0,
    "secretFindings": 0,
    "highCriticalSecrets": 0
  },
  "policy": {
    "status": "passed",
    "fixedHighCriticalBlocking": false,
    "secretFindingsBlockingAtAnySeverity": true
  }
}
```

For the Node image, `versions` is
`{"alpine":"3.24.4","node":"24.23.0","openssl":"3.5.10-r0"}`, the tag is
`pto-node-verified:<arch>`, and the base reference is the pinned Node index.
Architecture-specific values are `arm64`/`linux/arm64` when run natively on
ARM64.

## What validation proves

The script fails closed unless all of the following pass:

- Docker server and host are the same native architecture; the requested
  platform is exactly `amd64` or `arm64`.
- The Dockerfile contains exactly one `FROM` line with the exact pinned base
  digest, only `FROM`/`LABEL`/`RUN` instructions, no `COPY`/`ADD`, the exact
  paired OpenSSL pins, `apk verify`, no `--allow-untrusted`, no extra
  `--repository`/`-X`, and no URL/git/curl/wget/npm download.
- The pulled base is the native child of the exact index, and its full sorted
  package inventory matches the recorded 21-package Nginx or 19-package Node
  baseline for Alpine `3.24.4`.
- The base still ships the expected pre-patch OpenSSL pair (`3.5.9-r1` for
  Nginx, `3.5.9-r0` for Node) and passes its own entrypoint/runtime smoke.
- The built image is native architecture, has a different config ID from the
  base, and its `/etc/apk/world` is byte-identical to the base.
- The installed inventory is exactly the base inventory with **only** the
  `libcrypto3` and `libssl3` lines replaced by `3.5.10-r0` (21/19 packages, the
  old versions absent).
- Image runtime config is unchanged from the base: entrypoint, command, env,
  user, working directory, exposed ports, volumes, stop signal/timeout and
  healthcheck are compared field by field and the known baseline values are
  asserted explicitly.
- Labels are exactly the base labels plus the documented public OCI base,
  source, title, description, and OpenSSL labels; the base name and digest are
  exact.
- The signed `libcrypto3`/`libssl3` provenance APKs pass `apk verify` offline,
  match the architecture-specific APK SHA-256 values, and the installed
  `/usr/lib/libcrypto.so.3` and `/usr/lib/libssl.so.3` match the payload hashes
  extracted from those APKs.
- Nginx: `nginx -v` is `1.30.8`, the `http_ssl`/`http_v2` modules are compiled
  in, `nginx -t` passes, entrypoint scripts and the default site are present.
- Node: `node -v` through the image's native `docker-entrypoint.sh` is
  `v24.23.0`, `npm --version` is `11.21.3`, and `ldd /sbin/apk` resolves both
  patched libraries.
- Nginx runtime: a real `--network none` container serves its default page on
  loopback, PID 1 is the Nginx master, and that process maps
  `/usr/lib/libssl.so.3` and `/usr/lib/libcrypto.so.3`.
- Node runtime: a real `--network none` container runs hash/HMAC, AES-256-GCM,
  RSA/EC/Ed25519 sign-verify, scrypt, timing-safe compare, TLS context, and
  cipher-list checks; it requires `process.config.variables.node_use_quic` and
  `process.features.quic` to be `false` on the pinned official binary, and
  reports the pinned Node and bundled OpenSSL versions.
- No `/src`, `/app`, `/workspace`, `/usr/src/app`, `/.env`, or `.git` exists in
  either image.
- `image.tar` is the exact built image: its config file name is the built config
  ID, its config is native `linux/<arch>`, the base digest label survived, and
  neither its config nor history references a local build path.
- Trivy `0.76.2` runs from the empty scratch directory under `env -i` with only
  a known `PATH`, a private empty `HOME` and `TMPDIR`, an absolute fresh cache,
  and the absolute binary. Inherited ignore-policy, status, VEX, config, proxy,
  and scanner environment cannot alter the scan. It scans the exact archive
  with `--scanners vuln,secret` **and** `--image-config-scanners secret`, all
  severities, `--list-all-pkgs`, `--ignore-unfixed=false`, empty
  `--ignorefile`/`--secret-config`/`--ignore-policy`, empty `--ignore-status`,
  empty `--vex`, and fresh DB metadata.
- The raw report is structurally complete: valid schema/artifact type, matching
  image ID, native architecture, Alpine `3.24.4`, no result errors, no
  `ExperimentalModifiedFindings` anywhere (even empty), exactly one Alpine OS
  result, the expected package count, the `3.5.10-r0` inventory in both the
  installed and raw views, and every finding has a non-empty
  `VulnerabilityID`/`PkgName`/`InstalledVersion` and a known severity;
  `FixedVersion` is a string when present (absent or empty is legal and
  non-blocking), except that a `fixed` status requires a non-empty
  `FixedVersion`. Every secret object has a non-empty `RuleID` and a known
  severity. Malformed arrays, unknown severities, result errors, suppression
  structures, or an inconsistent `fixed` status fail closed.
- Every `Results[].Secrets` entry from filesystem and image-config secret
  scanning is counted. Any fixable HIGH/CRITICAL vulnerability **or any secret
  finding at any severity** fails the run and emits no archive. Malformed
  reports, scan errors, missing DB metadata, and inventory/identity mismatches
  also fail.
- The output directory contains exactly the three artifacts; the local image
  tag is removed on exit. Nothing is pushed.

## Supply-chain rationale

- **Base**: immutable Docker Official multi-arch index; the native Docker
  engine selects its own child. No architecture-specific child substitution,
  tag fallback, or emulation.
- **OpenSSL**: only `libcrypto3` and `libssl3` are upgraded to `3.5.10-r0`
  through the base's signed Alpine v3.24 main repository. No
  `--allow-untrusted`, no extra repository, no arbitrary `apk upgrade`. The
  exact packages are retained in the image's provenance directory and verified
  with `apk verify`; installed payloads are compared with their signed APKs,
  and the exact versions are checked in the package DB and raw inventory.
- **Public-only content**: both images contain only the official public base
  plus signed public Alpine packages. No application source, checkout, test
  fixture, database, `.env`, credential, or scanner artifact is copied in.
- **No secrets/local inputs**: empty build context; no context `COPY`/`ADD`;
  scan run under a scrubbed environment from an empty working directory.

## Fresh-advisory fail-safe

The scan is not a replay of an old cache: `validate.sh` uses a fresh private
cache and updates advisory data. It fails closed on any fixable
HIGH/CRITICAL, any secret finding at any severity (including image-config
secrets), malformed findings, `ExperimentalModifiedFindings` at any level (even
empty), a `fixed` status without a fixed version, missing DB metadata, or
inventory/identity mismatch. The verifier was tightened after a fresh database
found `CVE-2026-124709` (HIGH) in the base `libcrypto3`/`libssl3` packages;
these candidates pin the signed `3.5.10-r0` pair. If fresh data later finds
another blocker, validation fails and emits no artifacts. Do not waive, ignore,
or downgrade the check.

## Publication boundary

`validate.sh` never runs `docker login`, `docker push`, registry tagging, or a
deploy command. It creates only the local tag `pto-<image>-verified:<arch>`,
removes it on exit, and leaves the archive in the caller's fresh output
directory. The publisher is responsible for uploading exactly `image.tar`,
`SHA256SUMS` and `verification.json` to the approved registry; deployment must
remain OFF.

## Independent rerun

On a native runner:

```sh
cd <repo>
TRIVY_BIN=/path/to/trivy \
./infra/runtime-base-images/validate.sh nginx amd64 /absolute/fresh/output-nginx-amd64
TRIVY_BIN=/path/to/trivy \
./infra/runtime-base-images/validate.sh node amd64 /absolute/fresh/output-node-amd64
```

and, only on native ARM64:

```sh
TRIVY_BIN=/path/to/arm64/trivy \
./infra/runtime-base-images/validate.sh nginx arm64 /absolute/fresh/output-nginx-arm64
TRIVY_BIN=/path/to/arm64/trivy \
./infra/runtime-base-images/validate.sh node arm64 /absolute/fresh/output-node-arm64
```

Do not run `arm64` under QEMU and do not relabel amd64 results as arm64. The
script fails if the host or Docker server is not the requested native
architecture. Raw evidence remains in a runner-local directory for failure
diagnosis and is not part of the publication set.

## Limitations

- The local verification in this change ran the AMD64 path only on a native
  AMD64 host through an isolated Podman Docker-CLI shim. The ARM64 path must be
  run on a native ARM64 runner; no ARM64 result is claimed here.
- The Nginx runtime test exercises the default plain-HTTP loopback site and
  `nginx -t`; it asserts the TLS module is compiled in and the patched
  libraries are mapped, but it does not perform a TLS handshake (the slim image
  has no `openssl` CLI and no certificate fixture is added).
- Node's official musl build statically links its own OpenSSL (`3.5.9`). This
  change patches only the OS `libcrypto3`/`libssl3` packages to `3.5.10-r0`; it
  does not modify that bundled library, and neither OpenSSL backport is present
  in the official v24.23.0 source.
  [#329](https://github.com/lhsalas/pto-calendar/issues/329) tracks the bundled
  library separately. The patched system pair is proven by the signed-APK
  payload hashes, `apk` linkage, and package inventory rather than by Node's
  bundled library.
- This change does not modify compose files, workflows, the security scan
  policy, GHCR publication, or deployment; those remain owned by the
  integrator.

## BusyBox candidate proof (verification only)

[#339](https://github.com/lhsalas/pto-calendar/issues/339) adds a separate
pull-request proof for Nginx and PostgreSQL candidates. Each is checked on
native AMD64 (`ubuntu-24.04`) and native ARM64 (`ubuntu-24.04-arm`) with Docker.
Only sanitized proof summaries are emitted; no raw reports or images are
uploaded. This proof does not change image pins, authorize production use or
publication, or close [#247](https://github.com/lhsalas/pto-calendar/issues/247).

The candidate is always derived from the immutable child of the fixed BusyBox
r31 predecessor index, so the derivation inputs never move. Production
is validated separately: the pinned production reference must be the approved
BusyBox r32 successor index adopted by
[#348](https://github.com/lhsalas/pto-calendar/issues/348), and any other
reference is rejected.

[The PostgreSQL proof](verify-busybox.sh) also rebuilds gosu 1.20 with the
signed Alpine Go 1.26.12-r0 package. It upgrades krb5-libs from 1.22.3-r0 to
1.22.4-r0 with a signature and SHA-256 check before offline installation.
The library and two MIT Kerberos notice files are checked again in the merged
archive. The pinned predecessor embeds Go 1.26.11.
The builder uses the same child digest and the checksum-locked
[upstream recipe](../postgres-image/Dockerfile). It verifies the revision,
modules and all six inherited notice files before copying just the binary and
build metadata into the runtime. The Go version label and image description
change. The other inherited labels and runtime settings must match. Verify
the compiler in the running binary, build metadata, Trivy inventory and both
native handoff receipts. Old receipts fail before registry login.

Use `kind=postgres` and `source=busybox-pinned` for a future approved dry run.
The proof and publisher require Alpine BusyBox 1.37.0-r34 on AMD64 and
1.37.0-r32 on ARM64 for both PostgreSQL and Nginx. Each platform has its own
signed, checksum-pinned `busybox`, `busybox-binsh` and `ssl_client` APKs.
Missing packages stop verification. PostgreSQL cannot publish via
`source=upstream`, including through `kind=all`.

ARM64 r32 lacks the [Alpine fixes](https://github.com/alpinelinux/aports/blob/6422f83c4def36e87e1f3dab6033284a72f85dae/main/busybox/APKBUILD)
for CVE-2026-38754 in ash and CVE-2026-38753 in awk. Keep both visible to
Trivy. When Alpine v3.24 ships a newer ARM64 build, verify the signatures,
review all three hashes and update the receipt checks and source inventory
together. Repeat both native proofs. The scan thresholds stay unchanged.
The candidate keeps the predecessors' layers, including the old gosu bytes
under the replacement. The raw and merged filesystem checks cover the active
runtime. No release, pin update or deployment follows from passing this proof.

The supplemental filesystem scan uses Umoci to merge layers from the verified
image archive, so container initialization cannot replace inherited files.
The proof checks that `/etc/hosts` and `/etc/hostname` match their archived
bytes without logging their contents. The scan covers regular-file bytes in
the merged filesystem, not files deleted in historical layers. Runtime smoke
tests still start containers separately. Each job first runs daemon-free
regression fixtures for the archive merge and scan input. Neither the fixtures
nor the candidate checks constitute release proof.

For a local rerun, use a non-root user on native Linux AMD64 with Podman,
the Node version in `.nvmrc`, `jq`, Python 3.11+ (standard library only),
standard Linux tools, and network access to the public base images, signed
Alpine packages, and fresh Trivy advisory data. Verify the official Trivy
0.76.2 release archive against the AMD64 SHA-256 in the proof workflow before
extracting its binary.
Download `umoci.linux.amd64` from the
[official Umoci v0.6.0 release](https://github.com/opencontainers/umoci/releases/tag/v0.6.0).
In the download directory, check the pinned SHA-256 before making it
executable:

```sh
printf '%s  %s\n' b51c267ec394499e42c6fde47f240b7b7dba57ea49df0b5acd304378b82a3b71 umoci.linux.amd64 |
  sha256sum --check --strict && chmod 700 umoci.linux.amd64
```

From the repository root, using the absolute paths to the verified binaries:

```sh
export UMOCI_BIN=/absolute/path/to/verified/umoci.linux.amd64
python3 infra/runtime-base-images/test_archive_scan_rootfs.py
TRIVY_BIN=/absolute/path/to/verified/trivy CONTAINER_ENGINE=podman \
  bash infra/runtime-base-images/verify-busybox.sh nginx amd64
TRIVY_BIN=/absolute/path/to/verified/trivy CONTAINER_ENGINE=podman \
  bash infra/runtime-base-images/verify-busybox.sh postgres amd64
```

Local AMD64 results do not substitute for either native ARM64 job.

## BusyBox publisher hand-off (opt-in)

[#346](https://github.com/lhsalas/pto-calendar/issues/346) lets the verified
BusyBox candidate reach the controlled publisher without changing the
verification-only pull-request proof. The hand-off is **off by default**: with
`PTO_BUSYBOX_EXPORT_DIR` unset, `verify-busybox.sh` behaves exactly as before
and disposes the tested archive with its scratch directory.

### Destination contract

`PTO_BUSYBOX_EXPORT_DIR` names a path that **must not exist yet**. The contract
is validated before any tool, engine or scanner precondition and before any
cleanup trap is installed, so a rejected destination is never touched by this
invocation at all.

- The path must be absolute, canonical, and free of `.`, `..` and empty (`//`)
  components.
- Its parent must already exist, must be canonical (`readlink -f` resolves to
  itself, so no ancestor is a symlink), and must be owned by the invoking user.
- The parent must be outside the repository working tree, and neither the
  destination nor its parent may be inside the disposable scratch directory.
- The destination must not exist in any form — not a directory, not a file, not
  a symlink, not a broken symlink.

A destination that already exists is always **rejected** and is never created,
modified, overwritten, descended into or cleaned. That keeps a previously
committed hand-off, a hand-off produced concurrently by another invocation, and
any unrelated user data intact. #346 does not require accepting an existing
empty directory: production and CI both pass a fresh path.

When the contract is satisfied the script writes the exact native-tested archive
in the publisher's existing artifact contract:

- `image.tar` — the tested candidate, saved from the publisher reference
  `pto-<kind>-verified:<arch>`
- `SHA256SUMS` — `sha256sum image.tar`, in the directory itself
- `verification.json` — the publisher's contract plus a `source` block

The public base-image workflow accepts publication only on the first attempt
of a manual dispatch by the repository owner on `master`. Verification archives
include the attempt number, family and architecture in their names. Download
requires a matching artifact digest. A rerun can repeat checks. After a failed
attempt, use a fresh dispatch for any separately approved publication.

### One archive, scanned and published

There is exactly **one** `save`. When a hand-off is requested the tested
candidate is tagged with the publisher's own reference _before_ that single
save, so the bytes consumed by the Trivy archive scan, the merged-filesystem
reconstruction and the merged-filesystem secret scan are byte-for-byte the bytes
that are later published. No second archive is produced.

The archive must still carry exactly the publisher repository tag. Docker writes
the unqualified reference and the publisher loads it with Docker, so the
unqualified tag is required under `docker`; a rootless Podman engine's own
`localhost/` normalisation is accepted for Podman only. After the owned candidate
and publisher tags have been disposed, the staged archive is loaded into the
engine and resolved under the publisher's unqualified reference, proving it is
self-contained, and the loaded image is removed again.

### Nothing partial is ever exposed, and the commit is atomic

The scanned archive is copied into a **private** staging directory created with
`mktemp -d` inside the destination's parent, so it is guaranteed to be a
directory this invocation created and the commit is a same-filesystem rename.
Every publisher contract check — including the mirrored publisher `jq` gate —
runs against the staged files, and the destination is still absent throughout.

**Commit point.** After every check has passed and the owned containers, owned
images and scratch evidence have been disposed and verified absent, the whole
staging directory is published with a single no-clobber directory rename
(`mv --no-clobber -T`). The complete set therefore appears atomically; an
incomplete set is never visible at the destination.

A skipped no-clobber move must never masquerade as success, so the commit is
verified afterwards: the staging directory must be gone, the destination must be
a directory rather than a symlink, and it must be the same device/inode as the
staged directory. If the destination appeared first — for example because a
concurrent invocation committed — this invocation fails and **modifies
nothing**.

**Failure trap ownership.** The trap removes only a staging directory this
invocation created with `mktemp`. It never deletes, overwrites or descends
through the destination: a committed set stays intact, and a rejected or
concurrently produced destination is left exactly as it was found.

`verification.json` records `scan.rawEvidenceRetainedInRunnerTemp: false`,
because the raw Trivy reports are deleted with the scratch directory and their
absence is verified before the summary is printed.

The hand-off still never logs in, never pushes, never tags for a registry and
never changes a production pin. `production-base-images.yml` keeps its
master-only, `workflow_dispatch`-only and `inputs.publish` guards, and its
`verification.json` gate is unchanged.

### Selecting one family

`production-base-images.yml` accepts two new dispatch inputs:

- `kind` — `all` (default, previous behaviour), `postgres`, `nginx` or `node`
- `source` — `upstream` (default, `validate.sh`) or `busybox-pinned`
  (`verify-busybox.sh` with the hand-off enabled)

`busybox-pinned` supports `nginx` and `postgres` only; requesting `node` with it
fails the plan job. This lets the Nginx and PostgreSQL families be verified and
handed off while the Node candidate remains blocked in
[#247](https://github.com/lhsalas/pto-calendar/issues/247).

Local hand-off rerun, using the same verified binaries as above:

```sh
TRIVY_BIN=/absolute/path/to/verified/trivy \
UMOCI_BIN=/absolute/path/to/verified/umoci.linux.amd64 \
CONTAINER_ENGINE=podman \
PTO_BUSYBOX_EXPORT_DIR=/absolute/path/to/fresh/absent/dir \
  bash infra/runtime-base-images/verify-busybox.sh nginx amd64
```

The destination must not exist; the run creates it at the commit point. It must
contain exactly `image.tar`, `SHA256SUMS` and `verification.json` afterwards. A
local AMD64 hand-off does not substitute for either native ARM64 job.
