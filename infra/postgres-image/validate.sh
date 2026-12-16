#!/usr/bin/env bash
# Build, verify, archive and raw-scan the PostgreSQL 16 remediation image.
#
# Usage:
#   TRIVY_BIN=/absolute/path/to/trivy \
#   ./validate.sh amd64 /absolute/fresh/output-dir
#
# TRIVY_SHA256 is optional; if supplied it must equal the built-in verified
# hash for the native platform.
#
# This script is BUILD/TEST ONLY. It never logs in, tags, pushes, deploys or
# changes compose/policy/scanner settings. The CI publisher owns upload and
# deployment (deployment must remain OFF).
set -Eeuo pipefail

readonly BASE_INDEX_SHA="f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d"
readonly BASE_REF="docker.io/library/postgres:16-alpine@sha256:${BASE_INDEX_SHA}"
readonly ALPINE_VERSION="3.24.4"
readonly POSTGRES_VERSION="16.16"
readonly LIBXML2_VERSION="2.13.9-r5"
readonly KRB5_VERSION="1.22.4-r0"
readonly LIBSXLT_VERSION="1.1.43-r4"
readonly OPENSSL_VERSION="3.5.10-r0"
readonly GOSU_VERSION="1.20"
readonly GOSU_COMMIT="29b939aa5bd4dc588af765b8248f6e39150d2565"
readonly GO_VERSION="go1.26.12"
readonly TRIVY_VERSION="0.76.2"
readonly X86_64_TRIVY_SHA="6a972c69606c7b3ea4c6bdcc6fc9332ea9ad38381624310c1e85cc77345909f3"
readonly ARM64_TRIVY_SHA="7844c3851b28470b6d7f0975fa0b3262c5b2272c9a54a91f522801bb8926f51f"

readonly X86_64_APK_SHA="b7d56295eab909875e724992b53ccc242fa792b40d682f303595f958a97b0224"
readonly ARM64_APK_SHA="1b955e97abfb07f24a1d6d4b7699be8f4f55fc180fd1f8191408335c36bf603c"
readonly X86_64_PAYLOAD_SHA="935bad9ffae678864f5d562b02a5b89f9b5b33c6a63d80cb5f33dbfc5fe2fe33"
readonly ARM64_PAYLOAD_SHA="21a80d1b288cd022d2fea099d2cf7360a2b0b28427c75d2d6630e9b645bd06c6"
readonly X86_64_LIBCRYPTO3_APK_SHA="4d83ddbbfb98473a7a203abcef0388a1ded210d9e08d9605cc3efb1f5904c817"
readonly X86_64_LIBSSL3_APK_SHA="f854b75592662f5cf4057386deda2af70b88cf24c688ab516c45bb08039534a4"
readonly ARM64_LIBCRYPTO3_APK_SHA="98038bb712e8e3e9c89e892760c509c4ae2f48a8052d5a5d10973b69c0379ee2"
readonly ARM64_LIBSSL3_APK_SHA="48f49e5943321632c10d331fe6b27e4e5340df1573f5ee3a42fbe37b63311dc4"

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly SCRIPT_DIR
DOCKERFILE="${SCRIPT_DIR}/Dockerfile"
readonly DOCKERFILE

usage() {
  printf 'Usage: TRIVY_BIN=<path> [TRIVY_SHA256=<optional>] %s <amd64|arm64> <fresh-output-dir>\n' "$0" >&2
  exit 2
}

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

normalize_arch() {
  case "$1" in
    x86_64|amd64) printf '%s\n' amd64 ;;
    aarch64|arm64) printf '%s\n' arm64 ;;
    *) return 1 ;;
  esac
}

trim() {
  printf '%s' "$1" | tr -d '\r\n'
}

normalize_id() {
  case "$1" in
    sha256:*) printf '%s\n' "$1" ;;
    *) printf 'sha256:%s\n' "$1" ;;
  esac
}

[ "$#" -eq 2 ] || usage
PLATFORM="$1"
OUT_ARG="$2"

case "$PLATFORM" in
  amd64) TRIVY_EXPECTED_SHA="$X86_64_TRIVY_SHA" ;;
  arm64) TRIVY_EXPECTED_SHA="$ARM64_TRIVY_SHA" ;;
  *) fail "platform must be exactly amd64 or arm64 (got: $PLATFORM)" ;;
esac

[[ "$OUT_ARG" = /* && "$OUT_ARG" != "/" ]] || fail "output dir must be an absolute, non-root path"
OUT="${OUT_ARG%/}"
[[ ! -L "$OUT" ]] || fail "output dir must not be a symlink"

for tool in docker sha256sum jq tar mktemp stat find grep awk sed head id readlink tr seq sleep wc; do
  command -v "$tool" >/dev/null 2>&1 || fail "required tool not found: $tool"
done

[ -n "${TRIVY_BIN:-}" ] || fail "TRIVY_BIN is required"
if [ -n "${TRIVY_SHA256:-}" ] && [ "$TRIVY_SHA256" != "$TRIVY_EXPECTED_SHA" ]; then
  fail "TRIVY_SHA256 does not match the verified Trivy $TRIVY_VERSION binary for $PLATFORM"
fi
TRIVY_SHA256="$TRIVY_EXPECTED_SHA"

if [[ "$TRIVY_BIN" != */* ]]; then
  TRIVY_BIN="$(command -v "$TRIVY_BIN" || true)"
fi
[ -n "$TRIVY_BIN" ] && [ -x "$TRIVY_BIN" ] || fail "TRIVY_BIN is not executable"
TRIVY_BIN="$(readlink -f -- "$TRIVY_BIN")"

TRIVY_ACTUAL_SHA="$(sha256sum -- "$TRIVY_BIN" | awk '{print $1}')"
[ "$TRIVY_ACTUAL_SHA" = "$TRIVY_SHA256" ] || fail "TRIVY_BIN checksum mismatch"
TRIVY_ACTUAL_VERSION="$("$TRIVY_BIN" --version | awk '/^Version:/ {print $2; exit}')"
[ "$TRIVY_ACTUAL_VERSION" = "$TRIVY_VERSION" ] || fail "Trivy version must be $TRIVY_VERSION (got: ${TRIVY_ACTUAL_VERSION:-unknown})"

DOCKER_HOST_ARCH="$(docker version --format '{{.Server.Arch}}' 2>/dev/null || true)"
DOCKER_HOST_ARCH="$(normalize_arch "$(trim "$DOCKER_HOST_ARCH")" || true)"
[ -n "$DOCKER_HOST_ARCH" ] || fail "unable to determine Docker server architecture"
[ "$DOCKER_HOST_ARCH" = "$PLATFORM" ] || fail "Docker server architecture is ${DOCKER_HOST_ARCH}, not native ${PLATFORM}"
[ "$(docker info --format '{{.OSType}}')" = "linux" ] || fail "Docker server must be Linux"
[ "$(uname -s)" = "Linux" ] || fail "validate.sh requires Linux"
HOST_ARCH="$(normalize_arch "$(uname -m)" || true)"
[ "$HOST_ARCH" = "$PLATFORM" ] || fail "host architecture is ${HOST_ARCH:-unknown}, not native ${PLATFORM}"

if [ -e "$OUT" ]; then
  [ -d "$OUT" ] || fail "output path exists but is not a directory"
  [ -z "$(find "$OUT" -mindepth 1 -maxdepth 1 -print -quit)" ] || fail "output directory must be fresh/empty"
else
  mkdir -m 0755 -- "$OUT"
fi
[ "$(stat -c '%u' "$OUT")" = "$(id -u)" ] || fail "output directory must be owned by the invoking user"

umask 022
SCAN_ROOT="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
SCAN_DIR="$(mktemp -d "${SCAN_ROOT%/}/pto-postgres-scan.XXXXXX")"
chmod 0700 "$SCAN_DIR"
SCAN_RAW="${SCAN_DIR}/trivy-raw.json"
SCAN_LOG="${SCAN_DIR}/trivy-scan.log"
ARCHIVE="${SCAN_DIR}/image.tar"
BUILD_CONTEXT="${SCAN_DIR}/empty-build-context"
mkdir -m 0700 "$BUILD_CONTEXT"
[ -z "$(find "$BUILD_CONTEXT" -mindepth 1 -print -quit)" ] || fail "build context must be empty"
report_jq() { jq "$@" 2>>"${SCAN_DIR}/jq.err"; }
IMAGE_TAG="pto-postgres-verified:${PLATFORM}"
CONTAINER=""
IMAGE_OWNED=0

cleanup() {
  local rc=$?
  if [ -n "${CONTAINER:-}" ]; then
    docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  fi
  if [ "${IMAGE_OWNED:-0}" -eq 1 ]; then
    docker image rm -f "$IMAGE_TAG" >/dev/null 2>&1 || true
  fi
  if [ "$rc" -ne 0 ] && [ -n "${OUT:-}" ]; then
    rm -f -- "$OUT/image.tar" "$OUT/SHA256SUMS" "$OUT/verification.json" 2>/dev/null || true
  fi
  exit "$rc"
}
trap cleanup EXIT

case "$PLATFORM" in
  amd64)
    LIBXML2_APK_SHA="$X86_64_APK_SHA"
    LIBXML2_PAYLOAD_SHA="$X86_64_PAYLOAD_SHA"
    LIBCRYPTO3_APK_SHA="$X86_64_LIBCRYPTO3_APK_SHA"
    LIBSSL3_APK_SHA="$X86_64_LIBSSL3_APK_SHA"
    KRB5_APK_SHA="c5a1ead1ac402f4afe3974f4d10c2de3d29bd48c04bfb62501202c88dccc1b37"
    KRB5_PAYLOAD_SHA="92a291ad6f775e4418e2b06c9c61e04be37289757e2aa46b1906c97cc8e8f485"
    ;;
  arm64)
    LIBXML2_APK_SHA="$ARM64_APK_SHA"
    LIBXML2_PAYLOAD_SHA="$ARM64_PAYLOAD_SHA"
    LIBCRYPTO3_APK_SHA="$ARM64_LIBCRYPTO3_APK_SHA"
    LIBSSL3_APK_SHA="$ARM64_LIBSSL3_APK_SHA"
    KRB5_APK_SHA="7f2a9e3f392569faa3c74fe97d4349cc69052e1036c4a0b39d528431e027425d"
    KRB5_PAYLOAD_SHA="80c985e3917a233e649fb135a615f55377bb7d739d76f07177e847ed1df031da"
    ;;
esac

[ -f "$DOCKERFILE" ] || fail "missing Dockerfile: $DOCKERFILE"
[ "$(grep -Fc "FROM docker.io/library/postgres:16-alpine@sha256:${BASE_INDEX_SHA}" "$DOCKERFILE")" -eq 2 ] \
  || fail "Dockerfile must contain exactly two FROM lines pinned to the base index"
grep -Fq "libxml2=2.13.9-r5" "$DOCKERFILE" || fail "Dockerfile must assert libxml2=2.13.9-r5"
grep -Fq "libcrypto3=3.5.10-r0" "$DOCKERFILE" || fail "Dockerfile must assert libcrypto3=3.5.10-r0"
grep -Fq "libssl3=3.5.10-r0" "$DOCKERFILE" || fail "Dockerfile must assert libssl3=3.5.10-r0"
grep -Fq "krb5-libs=$KRB5_VERSION" "$DOCKERFILE" || fail "Dockerfile must assert krb5-libs=$KRB5_VERSION"
grep -Fq "apk verify krb5-libs-$KRB5_VERSION.apk" "$DOCKERFILE" || fail "Dockerfile must verify the signed Kerberos APK"
grep -Fq "go=1.26.12-r0" "$DOCKERFILE" || fail "Dockerfile must pin go=1.26.12-r0"
grep -Fq "$GOSU_COMMIT" "$DOCKERFILE" || fail "Dockerfile must pin gosu commit $GOSU_COMMIT"
grep -Fq "apk verify" "$DOCKERFILE" || fail "Dockerfile must verify the signed libxml2 APK"
if grep -Fq -- "--allow-untrusted" "$DOCKERFILE"; then
  fail "Dockerfile must not use --allow-untrusted"
fi
if grep -E '^[[:space:]]*COPY[[:space:]]' "$DOCKERFILE" | grep -Fvq -- '--from=gosu-builder'; then
  fail "Dockerfile may only COPY from the private builder stage, never from the build context"
fi
if grep -Eq '^[[:space:]]*ADD[[:space:]]' "$DOCKERFILE"; then
  fail "Dockerfile must not use ADD"
fi

printf 'Pulling exact base %s for native linux/%s...\n' "$BASE_REF" "$PLATFORM"
docker pull --platform "linux/$PLATFORM" "$BASE_REF" >/dev/null
[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$BASE_REF")" = "linux/$PLATFORM" ] \
  || fail "pulled base is not linux/$PLATFORM"
docker image inspect --format '{{json .RepoDigests}}' "$BASE_REF" | grep -Fq "$BASE_INDEX_SHA" \
  || fail "base RepoDigests does not contain the exact pinned index"
BASE_IMAGE_ID="$(normalize_id "$(docker image inspect --format '{{.Id}}' "$BASE_REF")")"
BASE_WORLD="$(docker run --rm --network none --platform "linux/$PLATFORM" --entrypoint cat "$BASE_REF" /etc/apk/world)"

docker run --rm -i --network none --platform "linux/$PLATFORM" --entrypoint sh "$BASE_REF" -eu <<'BASE_CHECK' || fail "unexpected base image versions"
test "$(cat /etc/alpine-release)" = "3.24.4"
postgres --version | grep -Fq 'PostgreSQL) 16.16'
apk --no-network info -e 'libxml2=2.13.9-r2' >/dev/null 2>&1
apk --no-network info -e 'libcrypto3=3.5.9-r0' >/dev/null 2>&1
apk --no-network info -e 'libssl3=3.5.9-r0' >/dev/null 2>&1
apk --no-network info -e 'krb5-libs=1.22.3-r0' >/dev/null 2>&1
apk --no-network info -e 'libxslt=1.1.43-r4' >/dev/null 2>&1
gosu --version | grep -Fq '1.20 (go1.24.6'
BASE_CHECK

printf 'Building %s (native linux/%s)...\n' "$IMAGE_TAG" "$PLATFORM"
if docker image inspect "$IMAGE_TAG" >/dev/null 2>&1; then
  fail "local image tag already exists; use a fresh runner or remove it explicitly: $IMAGE_TAG"
fi
IMAGE_OWNED=1
docker build --pull=false --platform "linux/$PLATFORM" \
  --file "$DOCKERFILE" --tag "$IMAGE_TAG" "$BUILD_CONTEXT"

IMAGE_CONFIG_ID="$(normalize_id "$(docker image inspect --format '{{.Id}}' "$IMAGE_TAG")")"
IMAGE_OS_ARCH="$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$IMAGE_TAG")"
[ "$IMAGE_OS_ARCH" = "linux/$PLATFORM" ] || fail "built image is $IMAGE_OS_ARCH, not linux/$PLATFORM"
IMAGE_WORLD="$(docker run --rm --network none --platform "linux/$PLATFORM" --entrypoint cat "$IMAGE_TAG" /etc/apk/world)"
[ "$IMAGE_WORLD" = "$BASE_WORLD" ] || fail "candidate /etc/apk/world changed from the base image"

label_value() {
  docker image inspect --format '{{json .Config.Labels}}' "$IMAGE_TAG" \
    | jq -r --arg key "$1" '.[$key] // ""'
}
[ "$(label_value org.opencontainers.image.base.digest)" = "sha256:$BASE_INDEX_SHA" ] \
  || fail "base digest label mismatch"
[ "$(label_value org.opencontainers.image.source)" = "https://github.com/lhsalas/pto-calendar" ] \
  || fail "source label mismatch"
[ "$(label_value io.pto.postgres-image.libxml2)" = "$LIBXML2_VERSION" ] \
  || fail "libxml2 label mismatch"
[ "$(label_value io.pto.postgres-image.openssl)" = "$OPENSSL_VERSION" ] \
  || fail "OpenSSL label mismatch"
[ "$(label_value io.pto.postgres-image.gosu.version)" = "$GOSU_VERSION" ] \
  || fail "gosu version label mismatch"
[ "$(label_value io.pto.postgres-image.gosu.commit)" = "$GOSU_COMMIT" ] \
  || fail "gosu commit label mismatch"
[ "$(label_value io.pto.postgres-image.go.version)" = "$GO_VERSION" ] \
  || fail "Go version label mismatch"

printf 'Verifying installed packages, provenance, licenses and privilege drop...\n'
docker run --rm -i --network none --platform "linux/$PLATFORM" \
  --entrypoint sh \
  -e ARCH="$PLATFORM" \
  -e EXPECTED_ALPINE="$ALPINE_VERSION" \
  -e EXPECTED_POSTGRES="$POSTGRES_VERSION" \
  -e EXPECTED_OPENSSL="$OPENSSL_VERSION" \
  -e EXPECTED_GO="$GO_VERSION" \
  -e EXPECTED_GOSU="$GOSU_VERSION" \
  -e EXPECTED_GOSU_COMMIT="$GOSU_COMMIT" \
  -e EXPECTED_APK_SHA="$LIBXML2_APK_SHA" \
  -e EXPECTED_PAYLOAD_SHA="$LIBXML2_PAYLOAD_SHA" \
  -e EXPECTED_LIBCRYPTO3_APK_SHA="$LIBCRYPTO3_APK_SHA" \
  -e EXPECTED_LIBSSL3_APK_SHA="$LIBSSL3_APK_SHA" \
  -e EXPECTED_KRB5="$KRB5_VERSION" \
  -e EXPECTED_KRB5_APK_SHA="$KRB5_APK_SHA" \
  -e EXPECTED_KRB5_PAYLOAD_SHA="$KRB5_PAYLOAD_SHA" \
  "$IMAGE_TAG" -eu <<'STATIC_CHECK'
test "$(cat /etc/alpine-release)" = "$EXPECTED_ALPINE"
postgres --version | grep -Fq "PostgreSQL) $EXPECTED_POSTGRES"
apk --no-network info -e "libxml2=2.13.9-r5" >/dev/null 2>&1
if apk --no-network info -e "libxml2=2.13.9-r2" >/dev/null 2>&1; then
  echo "old libxml2 still installed" >&2
  exit 1
fi
apk --no-network info -e "libcrypto3=$EXPECTED_OPENSSL" >/dev/null 2>&1
apk --no-network info -e "libssl3=$EXPECTED_OPENSSL" >/dev/null 2>&1
if apk --no-network info -e "libcrypto3=3.5.9-r0" >/dev/null 2>&1; then
  echo "old libcrypto3 still installed" >&2
  exit 1
fi
if apk --no-network info -e "libssl3=3.5.9-r0" >/dev/null 2>&1; then
  echo "old libssl3 still installed" >&2
  exit 1
fi
apk --no-network info -e "krb5-libs=$EXPECTED_KRB5" >/dev/null 2>&1
apk --no-network info -e "libxslt=1.1.43-r4" >/dev/null 2>&1
test "$(apk --no-network info 2>/dev/null | wc -l)" -eq 45
apk --no-network info -v 2>/dev/null | grep -Fqx 'libxml2-2.13.9-r5'
apk --no-network info -v 2>/dev/null | grep -Fqx "libcrypto3-$EXPECTED_OPENSSL"
apk --no-network info -v 2>/dev/null | grep -Fqx "libssl3-$EXPECTED_OPENSSL"

test "$(gosu --version | awk '{print $1}')" = "$EXPECTED_GOSU"
gosu --version | grep -Fq "$EXPECTED_GO"
test "$(gosu postgres id -u)" = "70"
test "$(gosu postgres id -g)" = "70"
test "$(gosu nobody id -u)" = "65534"
test "$(su-exec nobody id -u)" = "65534"
test -L /usr/local/bin/su-exec
test -x /usr/local/bin/docker-entrypoint.sh
test -x /usr/local/bin/docker-ensure-initdb.sh
test "$(stat -c '%u:%g' /var/lib/postgresql/data)" = "70:70"
test "$(stat -c '%a' /var/lib/postgresql/data)" = "1777"
test "$(stat -c '%u:%g' /var/run/postgresql)" = "70:70"
test "$(stat -c '%a' /var/run/postgresql)" = "3777"
grep -Fqx 'postgres:x:70:70::/var/lib/postgresql:/bin/sh' /etc/passwd
grep -Fqx 'postgres:x:70:postgres' /etc/group

test -s /usr/share/licenses/pto-postgres/gosu-Apache-2.0.txt
grep -Fq 'Apache License' /usr/share/licenses/pto-postgres/gosu-Apache-2.0.txt
test -s /usr/share/licenses/pto-postgres/go-stdlib-BSD-3-Clause.txt
grep -Fq 'Copyright 2009 The Go Authors' /usr/share/licenses/pto-postgres/go-stdlib-BSD-3-Clause.txt
test -s /usr/share/licenses/pto-postgres/go-stdlib-PATENTS.txt
grep -Fq 'Additional IP Rights Grant' /usr/share/licenses/pto-postgres/go-stdlib-PATENTS.txt
test -s /usr/share/licenses/pto-postgres/moby-sys-user-Apache-2.0.txt
grep -Fq 'Apache License' /usr/share/licenses/pto-postgres/moby-sys-user-Apache-2.0.txt
test -s /usr/share/licenses/pto-postgres/golang-x-sys-BSD-3-Clause.txt
grep -Fq 'The Go Authors' /usr/share/licenses/pto-postgres/golang-x-sys-BSD-3-Clause.txt
test -s /usr/share/licenses/pto-postgres/golang-x-sys-PATENTS.txt

test -s /usr/share/postgres-image/gosu-buildinfo.txt
grep -Fq 'go1.26.12' /usr/share/postgres-image/gosu-buildinfo.txt
grep -Fq "vcs.revision=$EXPECTED_GOSU_COMMIT" /usr/share/postgres-image/gosu-buildinfo.txt
grep -Fq 'vcs.modified=false' /usr/share/postgres-image/gosu-buildinfo.txt
grep -Eq 'dep[[:space:]]+github.com/moby/sys/user[[:space:]]+v0\.4\.1' /usr/share/postgres-image/gosu-buildinfo.txt
grep -Eq 'dep[[:space:]]+golang.org/x/sys[[:space:]]+v0\.1\.0' /usr/share/postgres-image/gosu-buildinfo.txt
grep -Fq 'CGO_ENABLED=0' /usr/share/postgres-image/gosu-buildinfo.txt

test -f /usr/share/postgres-image/provenance/libxml2-2.13.9-r5.apk
test -f /usr/share/postgres-image/provenance/libcrypto3-3.5.10-r0.apk
test -f /usr/share/postgres-image/provenance/libssl3-3.5.10-r0.apk
apk verify /usr/share/postgres-image/provenance/libxml2-2.13.9-r5.apk >/dev/null
apk verify /usr/share/postgres-image/provenance/libcrypto3-3.5.10-r0.apk >/dev/null
apk verify /usr/share/postgres-image/provenance/libssl3-3.5.10-r0.apk >/dev/null
(
  cd /usr/share/postgres-image/provenance
  sha256sum -c packages.sha256 >/dev/null
  test "$(sha256sum libxml2-2.13.9-r5.apk | awk '{print $1}')" = "$EXPECTED_APK_SHA"
  test "$(sha256sum libcrypto3-3.5.10-r0.apk | awk '{print $1}')" = "$EXPECTED_LIBCRYPTO3_APK_SHA"
  test "$(sha256sum libssl3-3.5.10-r0.apk | awk '{print $1}')" = "$EXPECTED_LIBSSL3_APK_SHA"
  apk verify "krb5-libs-$EXPECTED_KRB5.apk" >/dev/null
  test "$(sha256sum "krb5-libs-$EXPECTED_KRB5.apk" | awk '{print $1}')" = "$EXPECTED_KRB5_APK_SHA"
)
test "$(sha256sum /usr/lib/libkrb5.so.3.3 | awk '{print $1}')" = "$EXPECTED_KRB5_PAYLOAD_SHA"
test -s /usr/share/licenses/pto-postgres/krb5-NOTICE.txt
test -s /usr/share/licenses/pto-postgres/krb5-GSSAPI-LICENSE.txt
test "$(sha256sum /usr/lib/libxml2.so.2.13.9 | awk '{print $1}')" = "$EXPECTED_PAYLOAD_SHA"

test ! -e /src
test ! -e /go
test ! -e /usr/lib/go
test ! -e /usr/bin/go
test -z "$(find / -xdev -name .git -print -quit 2>/dev/null)"
STATIC_CHECK

printf 'Running PostgreSQL 16 runtime, privilege, XML and dump/restore checks...\n'
CONTAINER="pto-postgres-verify-${PLATFORM}-$$-${RANDOM}"
docker run -d --name "$CONTAINER" --network none --platform "linux/$PLATFORM" \
  --tmpfs /var/lib/postgresql/data:rw,mode=1777 \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  -e PGDATA=/var/lib/postgresql/data \
  "$IMAGE_TAG" postgres -c listen_addresses='' >/dev/null

pid1_uid() {
  docker exec "$CONTAINER" awk '/^Uid:/ {print $2; exit}' /proc/1/status 2>/dev/null || true
}
pid1_comm() {
  docker exec "$CONTAINER" cat /proc/1/comm 2>/dev/null || true
}

READY=0
for _ in $(seq 1 90); do
  # The official entrypoint may briefly serve from a temporary initdb server.
  # Require the final postmaster to be PID 1 (postgres, uid 70), then recheck
  # after a delay before running any fixture queries.
  if [ "$(pid1_uid)" = "70" ] && [ "$(pid1_comm)" = "postgres" ] \
     && docker exec "$CONTAINER" pg_isready -h /var/run/postgresql -U postgres >/dev/null 2>&1; then
    sleep 1
    if [ "$(pid1_uid)" = "70" ] && [ "$(pid1_comm)" = "postgres" ] \
       && docker exec "$CONTAINER" pg_isready -h /var/run/postgresql -U postgres >/dev/null 2>&1; then
      READY=1
      break
    fi
  fi
  sleep 1
done
if [ "$READY" -ne 1 ]; then
  docker logs "$CONTAINER" > "$SCAN_DIR/runtime.log" 2>&1 || true
  chmod 0600 "$SCAN_DIR/runtime.log" 2>/dev/null || true
  fail "PostgreSQL did not become ready (runtime log retained in runner-local scratch)"
fi

docker exec -i "$CONTAINER" psql -h /var/run/postgresql -U postgres -d postgres -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
CREATE TABLE pto_image_probe (id integer PRIMARY KEY, label text NOT NULL, day date NOT NULL);
INSERT INTO pto_image_probe VALUES
  (1, 'alpha', DATE '2026-12-01'),
  (2, 'beta', DATE '2026-12-02'),
  (3, 'gamma', DATE '2026-12-03');
SELECT xmlparse(document '<root><item>ok</item></root>');
SELECT xpath('/root/item/text()', '<root><item>ok</item></root>');
SQL

EXPECTED_ROWS="$(printf '1\talpha\t2026-12-01\n2\tbeta\t2026-12-02\n3\tgamma\t2026-12-03')"
ACTUAL_ROWS="$(docker exec "$CONTAINER" psql -h /var/run/postgresql -U postgres -d postgres -Atc \
  "COPY (SELECT id, label, day FROM pto_image_probe ORDER BY id) TO STDOUT")"
[ "$ACTUAL_ROWS" = "$EXPECTED_ROWS" ] || fail "synthetic fixture rows do not match"

[ "$(docker exec "$CONTAINER" psql -h /var/run/postgresql -U postgres -d postgres -Atc \
  "SELECT xmlparse(document '<root><item>ok</item></root>')")" = "<root><item>ok</item></root>" ] \
  || fail "xmlparse check failed"
[ "$(docker exec "$CONTAINER" psql -h /var/run/postgresql -U postgres -d postgres -Atc \
  "SELECT xpath('/root/item/text()', '<root><item>ok</item></root>')")" = "{ok}" ] \
  || fail "xpath check failed"

docker exec "$CONTAINER" pg_dump -h /var/run/postgresql -U postgres -Fc \
  -f /tmp/pto-image-probe.dump postgres
docker exec "$CONTAINER" createdb -h /var/run/postgresql -U postgres restore_probe
docker exec "$CONTAINER" pg_restore -h /var/run/postgresql -U postgres \
  -d restore_probe /tmp/pto-image-probe.dump
RESTORED_ROWS="$(docker exec "$CONTAINER" psql -h /var/run/postgresql -U postgres -d restore_probe -Atc \
  "COPY (SELECT id, label, day FROM pto_image_probe ORDER BY id) TO STDOUT")"
[ "$RESTORED_ROWS" = "$EXPECTED_ROWS" ] || fail "pg_dump/pg_restore roundtrip rows do not match"

[ "$(docker exec "$CONTAINER" awk '/^Uid:/ {print $2; exit}' /proc/1/status)" = "70" ] \
  || fail "PID 1 is not running as postgres uid 70"
[ "$(docker exec "$CONTAINER" gosu postgres id -u)" = "70" ] || fail "gosu postgres failed"
[ "$(docker exec "$CONTAINER" gosu nobody id -u)" = "65534" ] || fail "gosu nobody failed"
[ "$(docker exec "$CONTAINER" su-exec nobody id -u)" = "65534" ] || fail "su-exec failed"
docker logs "$CONTAINER" > "$SCAN_DIR/runtime.log" 2>&1 || true
chmod 0600 "$SCAN_DIR/runtime.log" 2>/dev/null || true
docker rm -f "$CONTAINER" >/dev/null
CONTAINER=""

printf 'Saving exact image archive and running fresh raw Trivy scan...\n'
docker save --output "$ARCHIVE" "$IMAGE_TAG"
ARCHIVE_SHA="$(sha256sum "$ARCHIVE" | awk '{print $1}')"
CONFIG_FILE="$(tar -xOf "$ARCHIVE" manifest.json | jq -r '.[0].Config')"
[ -n "$CONFIG_FILE" ] && [ "$CONFIG_FILE" != "null" ] || fail "image archive has no config entry"
[ "$(tar -xOf "$ARCHIVE" "$CONFIG_FILE" | jq -r '.architecture')" = "$PLATFORM" ] \
  || fail "archive config architecture is not $PLATFORM"
[ "$(tar -xOf "$ARCHIVE" "$CONFIG_FILE" | jq -r '.os')" = "linux" ] \
  || fail "archive config OS is not linux"

mkdir -m 0700 "$SCAN_DIR/trivy-cache" "$SCAN_DIR/trivy-home" "$SCAN_DIR/trivy-tmp" "$SCAN_DIR/trivy-work"
mkdir -p "$SCAN_DIR/trivy-home/.cache"
chmod 0700 "$SCAN_DIR/trivy-home" "$SCAN_DIR/trivy-tmp" "$SCAN_DIR/trivy-work" "$SCAN_DIR/trivy-home/.cache"
(
  cd "$SCAN_DIR/trivy-work"
  # Run the official Trivy binary with a minimal, known environment. No
  # inherited TRIVY_* suppression, VEX, proxy, CA, config or credential
  # variables are passed. HOME/TMPDIR/cache/work are private runner scratch.
  env -i \
    PATH=/usr/bin:/bin \
    HOME="$SCAN_DIR/trivy-home" \
    TMPDIR="$SCAN_DIR/trivy-tmp" \
    XDG_CACHE_HOME="$SCAN_DIR/trivy-home/.cache" \
    LANG=C \
    LC_ALL=C \
    TZ=UTC \
    "$TRIVY_BIN" image \
      --cache-dir "$SCAN_DIR/trivy-cache" \
      --config '' \
      --input "$ARCHIVE" \
      --platform "linux/$PLATFORM" \
      --scanners vuln,secret \
      --image-config-scanners secret \
      --secret-config '' \
      --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL \
      --list-all-pkgs \
      --ignore-unfixed=false \
      --ignorefile '' \
      --exit-code 0 \
      --no-progress \
      --format json \
      --output "$SCAN_RAW"
) >"$SCAN_LOG" 2>&1

[ -s "$SCAN_RAW" ] || fail "Trivy produced no raw report"
report_jq -e . "$SCAN_RAW" >/dev/null || fail "Trivy raw report is not valid JSON"

SCAN_SCHEMA="$(report_jq -r '.SchemaVersion // ""' "$SCAN_RAW")"
SCAN_ARTIFACT_TYPE="$(report_jq -r '.ArtifactType // ""' "$SCAN_RAW")"
SCAN_IMAGE_ID="$(normalize_id "$(report_jq -r '.Metadata.ImageID // ""' "$SCAN_RAW")")"
SCAN_OS="$(report_jq -r '.Metadata.OS.Name // ""' "$SCAN_RAW")"
[ "$SCAN_SCHEMA" = "2" ] || fail "invalid Trivy schema"
[ "$SCAN_ARTIFACT_TYPE" = "container_image" ] || fail "invalid Trivy artifact type"
[ "$SCAN_IMAGE_ID" = "$IMAGE_CONFIG_ID" ] || fail "raw scan image ID does not match built image"
[ "$SCAN_OS" = "$ALPINE_VERSION" ] || fail "raw scan OS inventory is not Alpine $ALPINE_VERSION"
report_jq -e '.Metadata.ImageConfig' "$SCAN_RAW" >/dev/null 2>&1 \
  || fail "raw scan is missing image config metadata"
[ "$(report_jq -r '.Metadata.ImageConfig.architecture // ""' "$SCAN_RAW")" = "$PLATFORM" ] \
  || fail "raw scan image architecture is not $PLATFORM"
[ "$(report_jq -r '.Metadata.ImageConfig.os // ""' "$SCAN_RAW")" = "linux" ] \
  || fail "raw scan image OS is not linux"
[ "$(report_jq '[.Results[]? | select((.Error? // "") != "")] | length' "$SCAN_RAW")" -eq 0 ] \
  || fail "Trivy report contains scan errors"
report_jq -e '
  def nonempty: (type == "string") and (length > 0);
  def valid_severity: . as $s | (["UNKNOWN","LOW","MEDIUM","HIGH","CRITICAL"] | index($s)) != null;
  (.Results | type == "array") and
  ((.Results | length) > 0) and
  (if has("ExperimentalModifiedFindings") then false else true end) and
  ([.Results[]? | select(
      (type != "object") or
      (has("Target") | not) or
      ((.Target | nonempty) | not) or
      (has("Class") and ((.Class | type) != "string")) or
      (has("Type") and ((.Type | type) != "string")) or
      (has("Vulnerabilities") and ((.Vulnerabilities | type) != "array")) or
      (has("Secrets") and ((.Secrets | type) != "array")) or
      (has("Packages") and ((.Packages | type) != "array")) or
      has("ExperimentalModifiedFindings")
    )] | length == 0) and
  ([.Results[]? | (.Vulnerabilities // [])[] | select(
      (type != "object") or
      ((.VulnerabilityID | type) != "string") or ((.VulnerabilityID | length) == 0) or
      ((.PkgName | type) != "string") or ((.PkgName | length) == 0) or
      ((.InstalledVersion | type) != "string") or ((.InstalledVersion | length) == 0) or
      ((.Severity | type) != "string") or ((.Severity | valid_severity) | not) or
       (has("FixedVersion") and ((.FixedVersion | type) != "string")) or
       ((.Status? == "fixed") and ((.FixedVersion // "") | length == 0))
    )] | length == 0) and
  ([.Results[]? | (.Secrets // [])[] | select(
      (type != "object") or
      ((.RuleID | type) != "string") or ((.RuleID | length) == 0) or
      ((.Severity | type) != "string") or ((.Severity | valid_severity) | not)
    )] | length == 0)
' "$SCAN_RAW" >/dev/null || fail "malformed results, arrays, vulnerability fields, secret records or severities"

OS_RESULTS="$(report_jq '[.Results[]? | select(.Class == "os-pkgs" and .Type == "alpine")] | length' "$SCAN_RAW")"
GOSU_RESULTS="$(report_jq '[.Results[]? | select(.Target == "usr/local/bin/gosu" and .Class == "lang-pkgs" and .Type == "gobinary")] | length' "$SCAN_RAW")"
PKG_COUNT="$(report_jq '[.Results[]? | select(.Class == "os-pkgs") | .Packages[]?] | length' "$SCAN_RAW")"
[ "$OS_RESULTS" -eq 1 ] || fail "expected exactly one Alpine OS result"
[ "$GOSU_RESULTS" -eq 1 ] || fail "expected the rebuilt gosu Go binary result"
[ "$PKG_COUNT" -eq 45 ] || fail "unexpected package inventory count: $PKG_COUNT"

pkg_version() {
  report_jq -r --arg name "$1" \
    '[.Results[]? | select(.Class == "os-pkgs") | .Packages[]? | select(.Name == $name) | .Version] | unique | join(",")' \
    "$SCAN_RAW"
}
[ "$(pkg_version libxml2)" = "$LIBXML2_VERSION" ] || fail "raw inventory libxml2 version mismatch"
[ "$(pkg_version libcrypto3)" = "$OPENSSL_VERSION" ] || fail "raw inventory libcrypto3 version mismatch"
[ "$(pkg_version libssl3)" = "$OPENSSL_VERSION" ] || fail "raw inventory libssl3 version mismatch"
[ "$(pkg_version krb5-libs)" = "$KRB5_VERSION" ] || fail "raw inventory krb5 version mismatch"
[ "$(pkg_version libxslt)" = "$LIBSXLT_VERSION" ] || fail "raw inventory libxslt version mismatch"
report_jq -r '[.Results[]? | select(.Class == "os-pkgs") | .Target] | join("\n")' "$SCAN_RAW" \
  | grep -Fq "(alpine $ALPINE_VERSION)" || fail "raw scan target does not identify Alpine $ALPINE_VERSION"

SEVERITY_JSON="$(report_jq -c '
  [.Results[]? | (.Vulnerabilities // [])[]]
  | group_by(.Severity)
  | map({key: .[0].Severity, value: length})
  | from_entries
' "$SCAN_RAW")"
BLOCKING_FIXABLE="$(report_jq '
  [.Results[]? | (.Vulnerabilities // [])[]
   | select((.Severity == "HIGH" or .Severity == "CRITICAL")
        and ((.FixedVersion // "") != ""))]
  | length
' "$SCAN_RAW")"
TOTAL_SECRETS="$(report_jq '[.Results[]? | (.Secrets // [])[]] | length' "$SCAN_RAW")"
HIGH_SECRETS="$(report_jq '
  [.Results[]? | (.Secrets // [])[]
   | select(.Severity == "HIGH" or .Severity == "CRITICAL")]
  | length
' "$SCAN_RAW")"
DB_META="$SCAN_DIR/trivy-cache/db/metadata.json"
[ -s "$DB_META" ] || fail "Trivy vulnerability DB metadata is missing"
jq -e '.Version == 2 and (.UpdatedAt | type == "string" and length > 0)' "$DB_META" >/dev/null 2>&1 \
  || fail "Trivy vulnerability DB metadata is missing or malformed"
DB_UPDATED="$(jq -r '.UpdatedAt' "$DB_META" 2>/dev/null)"
chmod 0600 "$SCAN_RAW" "$SCAN_LOG" 2>/dev/null || true
chmod 0600 "$SCAN_DIR/jq.err" 2>/dev/null || true

if [ "$BLOCKING_FIXABLE" -ne 0 ] || [ "$TOTAL_SECRETS" -ne 0 ]; then
  printf 'ERROR: blocking scan result: fixable HIGH/CRITICAL=%s, secret findings=%s (any severity)\n' \
    "$BLOCKING_FIXABLE" "$TOTAL_SECRETS" >&2
  printf 'Raw scan evidence retained only in runner-local scratch; no secret values printed.\n' >&2
  exit 1
fi

printf 'Preparing output artifacts...\n'
mv -- "$ARCHIVE" "$OUT/image.tar"
[ "$(sha256sum "$OUT/image.tar" | awk '{print $1}')" = "$ARCHIVE_SHA" ] \
  || fail "image archive changed after scan"
(
  cd "$OUT"
  sha256sum image.tar > SHA256SUMS
  sha256sum -c SHA256SUMS >/dev/null
)

# Version metadata is read back from the verified image before it is removed.
VERSIONS_JSON="$(docker run --rm -i --network none --platform "linux/$PLATFORM" \
  --entrypoint sh "$IMAGE_TAG" -eu <<'VERSION_CHECK'
printf '{"alpine":"%s","postgres":"%s","libxml2":"%s","openssl":"%s","krb5Libs":"%s","libxslt":"%s","gosu":"%s","go":"%s"}\n' \
  "$(cat /etc/alpine-release)" \
  "$(postgres --version | awk '{print $3}')" \
  "$(apk --no-network info -v 2>/dev/null | sed -n 's/^libxml2-//p' | head -1)" \
  "$(apk --no-network info -v 2>/dev/null | sed -n 's/^libcrypto3-//p' | head -1)" \
  "$(apk --no-network info -v 2>/dev/null | sed -n 's/^krb5-libs-//p' | head -1)" \
  "$(apk --no-network info -v 2>/dev/null | sed -n 's/^libxslt-//p' | head -1)" \
  "$(gosu --version | awk '{print $1}')" \
  "$(head -1 /usr/share/postgres-image/gosu-buildinfo.txt | awk '{print $2}')"
VERSION_CHECK
)"
printf '%s\n' "$VERSIONS_JSON" | jq -e . >/dev/null || fail "version metadata is invalid JSON"

jq -n \
  --arg status "passed" \
  --arg platform "linux/$PLATFORM" \
  --arg nativeArch "$PLATFORM" \
  --arg baseRef "$BASE_REF" \
  --arg baseImageID "$BASE_IMAGE_ID" \
  --arg imageTag "$IMAGE_TAG" \
  --arg imageConfigID "$IMAGE_CONFIG_ID" \
  --arg archive "image.tar" \
  --arg archiveSha256 "$ARCHIVE_SHA" \
  --arg trivyVersion "$TRIVY_VERSION" \
  --arg trivySha256 "$TRIVY_SHA256" \
  --arg dbUpdated "$DB_UPDATED" \
  --argjson versions "$VERSIONS_JSON" \
  --argjson severityCounts "$SEVERITY_JSON" \
  --argjson blockingFixable "$BLOCKING_FIXABLE" \
  --argjson highCriticalSecrets "$HIGH_SECRETS" \
  --argjson totalSecrets "$TOTAL_SECRETS" \
  '{
    status: $status,
    nativeArchitecture: {verified: true, arch: $nativeArch, platform: $platform},
    base: {reference: $baseRef, imageID: $baseImageID},
    image: {tag: $imageTag, configID: $imageConfigID, archive: $archive, archiveSha256: $archiveSha256},
    versions: $versions,
    scan: {
      tool: "trivy",
      version: $trivyVersion,
      binarySha256: $trivySha256,
      databaseUpdatedAt: $dbUpdated,
      rawEvidenceRetainedInRunnerTemp: true,
      ignoreFile: false,
      ignoreUnfixed: false,
      allSeverities: true,
      scanners: ["vuln", "secret"],
      imageConfigSecrets: true,
      severityCounts: $severityCounts,
      blockingFixableHighCritical: $blockingFixable,
      secretFindings: $totalSecrets,
      highCriticalSecrets: $highCriticalSecrets
    },
    policy: {status: "passed", fixedHighCriticalBlocking: false, secretFindingsBlockingAtAnySeverity: true}
  }' > "$OUT/verification.json"

[ "$(find "$OUT" -mindepth 1 -maxdepth 1 -type f | wc -l)" -eq 3 ] \
  || fail "output directory must contain exactly image.tar, SHA256SUMS and verification.json"

printf '\nPASS: %s\n' "$IMAGE_TAG"
printf '  base: %s (image ID %s)\n' "$BASE_REF" "$BASE_IMAGE_ID"
printf '  image config: %s\n' "$IMAGE_CONFIG_ID"
printf '  versions: %s\n' "$VERSIONS_JSON"
printf '  vulnerability counts by severity: %s\n' "$SEVERITY_JSON"
printf '  blocking fixable HIGH/CRITICAL: %s; secret findings (any severity): %s\n' \
  "$BLOCKING_FIXABLE" "$TOTAL_SECRETS"
printf '  output: %s/{image.tar,SHA256SUMS,verification.json}\n' "$OUT"
printf '  raw scan evidence: retained only in runner-local scratch (no paths or contents published)\n'
