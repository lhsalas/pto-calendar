# PTO Calendar PostgreSQL 16 remediation image

Build/test source for a native-architecture PostgreSQL 16 Alpine image. This
directory deliberately performs **no publishing, registry login/push,
deployment, compose/policy edit, scanner-threshold change, or workflow edit**.
The CI publisher owns upload and must keep deployment **OFF**.

The image is built from the exact Docker Official multi-arch index:

```
postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d
```

It upgrades the signed Alpine `libxml2 2.13.9-r5`, `krb5-libs 1.22.4-r0` and
`libcrypto3`/`libssl3 3.5.10-r0` packages. It rebuilds
upstream `gosu 1.20` from commit
`29b939aa5bd4dc588af765b8248f6e39150d2565` with signed Alpine
`go 1.26.12-r0`. It preserves the base entrypoint, PostgreSQL user/group,
`PGDATA`, directory permissions, and `su-exec -> gosu` behavior.

For [#392](https://github.com/lhsalas/pto-calendar/issues/392), use the
[BusyBox proof](../runtime-base-images/README.md#busybox-candidate-proof-verification-only)
for the release candidate. It reuses this Dockerfile's reviewed gosu build
and Kerberos instructions on the immutable project predecessor and verifies
the signed BusyBox update in the same build. The publisher requires r34 on
both platforms. The ARM64 r32 rehearsal cannot qualify. This directory's standalone upstream build does
not include that update. It remains subject to the full scan and cannot
serve as an intermediate release. A Dockerfile change requires reviewing
the extracted instructions and updating `GOSU_RECIPE_SHA` in the proof.

## Interface

```sh
TRIVY_BIN=/absolute/path/to/trivy \
./validate.sh <amd64|arm64> /absolute/fresh/output-dir
```

`TRIVY_SHA256` is optional; if supplied it must match the built-in verified
hash. The script always checks `TRIVY_BIN` against the embedded verified
hash for the native platform:

- amd64: `6a972c69606c7b3ea4c6bdcc6fc9332ea9ad38381624310c1e85cc77345909f3`
- arm64: `7844c3851b28470b6d7f0975fa0b3262c5b2272c9a54a91f522801bb8926f51f`

Requirements:

- Native Linux Docker Engine on the requested architecture. `uname -m` and
  the Docker server architecture must both normalize to `amd64` or `arm64`;
  no QEMU/emulation fallback is accepted.
- Docker must be able to pull/build (public network for the pinned base,
  signed Alpine packages, and the exact gosu source revision).
- `docker`, `jq`, `sha256sum`, `tar`, and standard Linux shell tools.
- Trivy exactly `0.76.2`, passed as `TRIVY_BIN`; its binary SHA-256 is checked
  against the embedded native-platform hash. The script does not download or
  choose the scanner.
- The output directory must be absolute, fresh/empty, not a symlink, and owned
  by the invoking user.

The Docker build context is intentionally **empty**: `validate.sh` creates an
empty runner-temp directory and gives Docker that directory as context. The
Dockerfile has no `COPY` from the context, repo, database, `.env`, credentials,
or other local files. It copies only from its private builder stage. Verify
that property with:

```sh
grep -E '^[[:space:]]*(COPY|ADD)[[:space:]]' infra/postgres-image/Dockerfile
```

Every `COPY` must show `--from=gosu-builder`; `validate.sh` rejects anything
else.

## Outputs

On success the fresh output directory contains exactly:

- `image.tar` — Docker archive of local tag `pto-postgres-verified:<arch>`
- `SHA256SUMS` — `sha256sum image.tar` line (verify with `sha256sum -c`)
- `verification.json` — sanitized public build metadata and counts only

The publisher downloads only those three files. Raw Trivy reports, scan logs,
runtime logs, synthetic SQL/dump and database contents remain in a
runner-local `mktemp` directory (mode 0700), never in the output directory and
never uploaded. The script prints no secret fields, secret values, environment
dumps, credentials, raw finding details, or runtime log contents.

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
    "reference": "docker.io/library/postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d",
    "imageID": "sha256:<selected native child config ID>"
  },
  "image": {
    "tag": "pto-postgres-verified:amd64",
    "configID": "sha256:<built image config ID>",
    "archive": "image.tar",
    "archiveSha256": "<64-hex>"
  },
  "versions": {
    "alpine": "3.24.4",
    "postgres": "16.16",
    "libxml2": "2.13.9-r5",
    "openssl": "3.5.10-r0",
    "krb5Libs": "1.22.4-r0",
    "libxslt": "1.1.43-r4",
    "gosu": "1.20",
    "go": "go1.26.12"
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
    "severityCounts": {
      "UNKNOWN": 1
    },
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

The real object may include whichever severity keys Trivy reports (including
zero-count keys only if present); `severityCounts` is a normal JSON object.
Architecture-specific values are `arm64`/`linux/arm64` and
`pto-postgres-verified:arm64` when run natively on ARM64.

## What validation proves

The script fails closed unless all of the following pass:

- Docker server and host are the same native architecture; the requested
  platform is exactly `amd64` or `arm64`.
- The base index digest is exact, its pulled child is the native architecture,
  and the expected base versions are Alpine `3.24.4`, PostgreSQL `16.16`,
  `libxml2 2.13.9-r2`, `libcrypto3`/`libssl3 3.5.9-r0`, `krb5-libs 1.22.3-r0`, `libxslt 1.1.43-r4`, and gosu
  `1.20` built with Go `1.24.6`.
- The Dockerfile contains two exact pinned `FROM` lines, exact libxml2,
  libcrypto3/libssl3, Kerberos and Go pins, the exact gosu commit, `apk verify`, no
  `--allow-untrusted`, no `ADD`, and no context `COPY`.
- The built image is native architecture and carries the expected base,
  libxml2, OpenSSL, gosu, Go and
  `org.opencontainers.image.source=https://github.com/lhsalas/pto-calendar`.
- The final image has Alpine/PostgreSQL versions, exactly 45 packages,
  `libxml2 2.13.9-r5` and `libcrypto3`/`libssl3 3.5.10-r0` (old versions
  absent), `krb5-libs 1.22.4-r0`, unchanged libxslt, and an `/etc/apk/world`
  identical to the base (targeted upgrades do not add world pins).
- The gosu binary reports `1.20 (go1.26.12 on linux/<arch>; gc)`. Its full Go
  build metadata file contains Go 1.26.12, `vcs.revision=29b939...`,
  `vcs.modified=false`, the pinned module versions, and `CGO_ENABLED=0`.
- The signed libxml2, libcrypto3, libssl3 and krb5-libs provenance APKs pass
  `apk verify` offline, match the architecture-specific APK SHA-256 values,
  and the installed libxml2 and libkrb5 libraries match their payload hashes.
  The builder extracts NOTICE and the GSSAPI license from the checksum-pinned
  [MIT source archive](https://web.mit.edu/kerberos/krb5-1.22/) used by the
  [Alpine recipe](https://github.com/alpinelinux/aports/blob/7b9e5436b766118ff171909b4f3be78d4feb58ab/main/krb5/APKBUILD).
  The runtime checks both files under `/usr/share/licenses/pto-postgres`.
- The gosu Apache-2.0 license, Go Authors BSD text/patent grant from the signed
  Alpine toolchain, and the two statically linked module licenses are present
  and readable. No Go toolchain/source, `/src`, `/go`, or `.git` directory is in
  the final image.
- Entrypoint files are executable; `postgres` uid/gid 70 and directory
  ownership/modes are unchanged; `su-exec` is a symlink to gosu; gosu and
  su-exec drop to uid 70/65534 as expected.
- A real no-network, Unix-socket-only, tmpfs PostgreSQL container starts;
  PID 1 runs as uid 70; synthetic XML `xmlparse`/`xpath` pass; a synthetic
  three-row fixture is dumped with `pg_dump -Fc`, restored with `pg_restore`
  into a new database, and the restored rows match exactly.
- `image.tar` is the exact built image, its archive config is native
  `linux/<arch>`, and the scan is run against that exact archive.
- Trivy 0.76.2 runs under `env -i` with only `PATH`, private `HOME`/`TMPDIR`/
  `XDG_CACHE_HOME`, `LANG=C`, `LC_ALL=C` and `TZ=UTC`; no inherited
  `TRIVY_*` suppression/VEX/proxy/CA/config, no arbitrary credentials, empty
  working directory and absolute input/output/cache paths. It uses
  `vuln,secret`, `--image-config-scanners secret`, all severities,
  `--list-all-pkgs`, no ignore file, no ignore-unfixed and empty secret config.
  Any fixable HIGH/CRITICAL **or any secret finding at any severity** fails,
  including image-config/history secrets. Invalid/missing DB metadata, missing
  image config, malformed Results/arrays/severity/minimum vulnerability fields,
  malformed secret records (nonempty RuleID required), raw
  `ExperimentalModifiedFindings`, missing OS/gosu targets, wrong image ID,
  wrong package inventory, or scan errors fail.
- Output contains exactly `image.tar`, `SHA256SUMS`, `verification.json`; the
  image tag is local and is removed on exit. Nothing is pushed.

## Supply-chain rationale

- **Base**: immutable Docker Official multi-arch index; the native Docker
  engine selects its own child. No architecture-specific child substitution,
  tag fallback, or emulation.
- Alpine upgrades cover `libxml2`, `libcrypto3`, `libssl3` and `krb5-libs`
  through the base's signed Alpine v3.24 repositories; no `--allow-untrusted`,
  no extra repository, no arbitrary `apk upgrade`. The exact packages are
  downloaded into the image's provenance directory and verified with
  `apk verify`; the installed libxml2 payload is compared with its signed APK,
  and the exact libcrypto3/libssl3 versions are checked in the package DB and
  raw inventory.
- **gosu**: built from the upstream source at tag/commit
  `1.20`/`29b939aa5bd4dc588af765b8248f6e39150d2565`; the build asserts the
  commit and exact tag. The upstream release asset and its signature are
  documented as identity evidence only; the image uses the source build, not
  the release binary. VCS/build metadata is retained in
  `/usr/share/postgres-image/gosu-buildinfo.txt`. No `.git` is copied.
- **Go**: signed Alpine v3.24 community `go=1.26.12-r0`; builder-only. Modules
  are checked with `go mod download`/`go mod verify`; the binary retains full
  module/build metadata.
- **Licenses**: `gosu` is **Apache-2.0**, not MIT. Its LICENSE and `main.go`
  both identify Apache-2.0, so do not mislabel it. The image also carries
  `gosu`'s statically linked module licenses (`moby/sys/user` Apache-2.0,
  `golang.org/x/sys` BSD-3-Clause + patent grant) and the Go Authors
  BSD-3-Clause text/patent grant extracted from the signed Alpine Go package
  (Alpine's package carries the Go Authors license under its vendored source
  tree rather than a top-level `LICENSE`).
- **No secrets/local inputs**: empty build context; no repo, DB, `.env`, or
  credentials are copied or referenced. Public upstream URLs, signed packages,
  public licenses, and the built binary are the only inputs.

Exact signed Alpine v3.24 OpenSSL and Kerberos APK SHA-256 values
(verified in both official architecture indexes and with `apk verify`):

| APK                        | amd64                                                              | arm64                                                              |
| -------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `libcrypto3-3.5.10-r0.apk` | `4d83ddbbfb98473a7a203abcef0388a1ded210d9e08d9605cc3efb1f5904c817` | `98038bb712e8e3e9c89e892760c509c4ae2f48a8052d5a5d10973b69c0379ee2` |
| `libssl3-3.5.10-r0.apk`    | `f854b75592662f5cf4057386deda2af70b88cf24c688ab516c45bb08039534a4` | `48f49e5943321632c10d331fe6b27e4e5340df1573f5ee3a42fbe37b63311dc4` |
| `krb5-libs-1.22.4-r0.apk`  | `c5a1ead1ac402f4afe3974f4d10c2de3d29bd48c04bfb62501202c88dccc1b37` | `7f2a9e3f392569faa3c74fe97d4349cc69052e1036c4a0b39d528431e027425d` |

## Fresh-advisory fail-safe

The scan is not a replay of an old cache: `validate.sh` uses a fresh temp cache
and updates advisory data. It fails closed on any fixable HIGH/CRITICAL, any
secret finding at any severity, missing DB metadata, malformed scan arrays or
severities, or inventory/identity mismatch. The verifier was tightened after a
fresh database found `CVE-2026-124709` (HIGH) in the base
`libcrypto3`/`libssl3 3.5.9-r0`; this candidate now pins the signed
`3.5.10-r0` pair. If fresh data later finds another base or upstream blocker,
validation fails and emits no artifacts. Do not waive, ignore, or downgrade the
check.

## Publication boundary

`validate.sh` never runs `docker login`, `docker push`, registry tagging, or a
deploy command. It creates only the local tag `pto-postgres-verified:<arch>`,
removes it on exit, and leaves the archive in the caller's fresh output
directory. The publisher is responsible for uploading exactly `image.tar`,
`SHA256SUMS` and `verification.json` to the approved registry; deployment must
remain OFF.

## Independent rerun

On a native runner:

```sh
cd <repo>
TRIVY_BIN=/path/to/trivy \
./infra/postgres-image/validate.sh amd64 /absolute/fresh/output-amd64
```

and, only on native ARM64:

```sh
TRIVY_BIN=/path/to/arm64/trivy \
./infra/postgres-image/validate.sh arm64 /absolute/fresh/output-arm64
```

Do not run `arm64` under QEMU and do not relabel amd64 results as arm64. The
script fails if the host or Docker server is not the requested native
architecture. Raw evidence remains in a runner-local directory for failure
diagnosis and is not part of the publication set.

## Maintenance and blockers

The exact image must be rebuilt/reviewed when gosu, Go, Alpine/libxml2/OpenSSL, or the
base official image changes. A new digest needs its own policy review and full
CI/app/backup gates; do not transfer old risk acceptances. If the signed
repository no longer resolves `libxml2=2.13.9-r5`, the exact assertion fails
closed. If the gosu tag/commit mismatch, Go license path is missing, or Trivy
finds any secret at any severity or a fixable HIGH/CRITICAL, validation fails
without producing publication artifacts.
