#!/usr/bin/env bash
# Build, verify, archive and raw-scan a PTO Calendar native runtime base image
# (Nginx or Node.js) patched for CVE-2026-124709.
#
# Usage:
#   TRIVY_BIN=/absolute/path/to/trivy \
#   ./validate.sh <nginx|node> <amd64|arm64> /absolute/fresh/output-dir
#
# TRIVY_SHA256 is optional; if supplied it must equal the built-in verified
# hash for the native platform.
#
# This script is BUILD/TEST ONLY. It never logs in, tags for a registry, pushes,
# deploys, or changes compose/policy/scanner settings. The CI publisher owns
# upload; deployment must remain OFF.
set -Eeuo pipefail

# --- Pinned upstream identity (observed 2026-12-01) -------------------------
readonly NGINX_BASE_INDEX_SHA="e9eaa7298465eab06d618c51556fdcf3fb5061f9ff40bd28ee898fbd7ee7f900"
readonly NGINX_BASE_REF="docker.io/library/nginx:1.30-alpine-slim@sha256:${NGINX_BASE_INDEX_SHA}"
readonly NODE_BASE_INDEX_SHA="da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c"
readonly NODE_BASE_REF="docker.io/library/node:24.23.0-alpine3.24@sha256:${NODE_BASE_INDEX_SHA}"

readonly ALPINE_VERSION="3.24.4"
readonly OPENSSL_VERSION="3.5.10-r0"
readonly NGINX_VERSION="1.30.8"
readonly NGINX_PACKAGE_VERSION="1.30.8-r1"
readonly NGINX_BASE_OPENSSL_VERSION="3.5.9-r1"
readonly NODE_VERSION="24.23.0"
readonly NODE_BUNDLED_OPENSSL_VERSION="3.5.9"
readonly NPM_VERSION="11.21.3"
readonly NODE_BASE_OPENSSL_VERSION="3.5.9-r0"
readonly NGINX_PACKAGE_COUNT=21
readonly NODE_PACKAGE_COUNT=19

readonly TRIVY_VERSION="0.76.2"
readonly X86_64_TRIVY_SHA="6a972c69606c7b3ea4c6bdcc6fc9332ea9ad38381624310c1e85cc77345909f3"
readonly ARM64_TRIVY_SHA="7844c3851b28470b6d7f0975fa0b3262c5b2272c9a54a91f522801bb8926f51f"

# Signed Alpine v3.24 main APK files for the exact patch release.
readonly X86_64_LIBCRYPTO3_APK_SHA="4d83ddbbfb98473a7a203abcef0388a1ded210d9e08d9605cc3efb1f5904c817"
readonly X86_64_LIBSSL3_APK_SHA="f854b75592662f5cf4057386deda2af70b88cf24c688ab516c45bb08039534a4"
readonly ARM64_LIBCRYPTO3_APK_SHA="98038bb712e8e3e9c89e892760c509c4ae2f48a8052d5a5d10973b69c0379ee2"
readonly ARM64_LIBSSL3_APK_SHA="48f49e5943321632c10d331fe6b27e4e5340df1573f5ee3a42fbe37b63311dc4"

# Installed shared-object payloads from those APKs.
readonly X86_64_LIBCRYPTO3_PAYLOAD_SHA="aafc347fdec4462d6162b962b30d82f07f84ecd1e771bac783be8d89a940b11d"
readonly X86_64_LIBSSL3_PAYLOAD_SHA="8209a47c8a56c45ff5499e34b4e4a583520eb920ed3da76650bd3185ffe1b31c"
readonly ARM64_LIBCRYPTO3_PAYLOAD_SHA="73665c2991da3d1c731e3b3d90416d469deb7366d1e52ab8af350f498721bd8b"
readonly ARM64_LIBSSL3_PAYLOAD_SHA="57dd4c130e3b490ecb8c282beda1e45acc1ad07e7fa831a0823dc7a4f2b546a6"

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly SCRIPT_DIR

usage() {
  printf 'Usage: TRIVY_BIN=<path> [TRIVY_SHA256=<optional>] %s <nginx|node> <amd64|arm64> <fresh-output-dir>\n' "$0" >&2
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

[ "$#" -eq 3 ] || usage
IMAGE_NAME="$1"
PLATFORM="$2"
OUT_ARG="$3"

case "$IMAGE_NAME" in
  nginx|node) ;;
  *) fail "image must be exactly nginx or node (got: $IMAGE_NAME)" ;;
esac
case "$PLATFORM" in
  amd64|arm64) ;;
  *) fail "platform must be exactly amd64 or arm64 (got: $PLATFORM)" ;;
esac

case "$IMAGE_NAME" in
  nginx)
    BASE_REF="$NGINX_BASE_REF"
    BASE_INDEX_SHA="$NGINX_BASE_INDEX_SHA"
    DOCKERFILE="${SCRIPT_DIR}/nginx.Dockerfile"
    IMAGE_TAG="pto-nginx-verified:${PLATFORM}"
    RUNTIME_VERSION="$NGINX_VERSION"
    RUNTIME_PACKAGE_VERSION="$NGINX_PACKAGE_VERSION"
    BASE_OPENSSL_VERSION="$NGINX_BASE_OPENSSL_VERSION"
    PACKAGE_COUNT="$NGINX_PACKAGE_COUNT"
    EXPECTED_BASE_NAME="docker.io/library/nginx:1.30-alpine-slim"
    EXPECTED_TITLE="PTO Calendar Nginx runtime base"
    EXPECTED_DESCRIPTION="Nginx 1.30.8 on Alpine 3.24.4 with the signed upstream libcrypto3/libssl3 3.5.10-r0 pair"
    EXPECTED_LABEL_KEYS="io.pto.nginx-image.openssl,maintainer,org.opencontainers.image.base.digest,org.opencontainers.image.base.name,org.opencontainers.image.description,org.opencontainers.image.source,org.opencontainers.image.title"
    EXPECTED_BASE_ENTRYPOINT='["/docker-entrypoint.sh"]'
    EXPECTED_BASE_CMD='["nginx","-g","daemon off;"]'
    EXPECTED_BASE_ENV='["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin","NGINX_VERSION=1.30.8","PKG_RELEASE=1","DYNPKG_RELEASE=1"]'
    EXPECTED_BASE_EXPOSED_PORTS='{"80/tcp":{}}'
    EXPECTED_BASE_INVENTORY="$(cat <<'NGINX_BASE_PACKAGES'
alpine-baselayout-3.7.2-r1
alpine-baselayout-data-3.7.2-r1
alpine-keys-2.6-r0
alpine-release-3.24.4-r0
apk-tools-3.0.9-r0
busybox-1.37.0-r31
busybox-binsh-1.37.0-r31
ca-certificates-bundle-20261020-r0
gettext-envsubst-1.0-r0
libapk-3.0.9-r0
libcrypto3-3.5.9-r1
libintl-1.0-r0
libssl3-3.5.9-r1
musl-1.2.6-r3
musl-utils-1.2.6-r3
nginx-1.30.8-r1
pcre2-10.49-r0
scanelf-1.3.9-r1
ssl_client-1.37.0-r31
tzdata-2026f-r0
zlib-1.3.2-r1
NGINX_BASE_PACKAGES
)"
    ;;
  node)
    BASE_REF="$NODE_BASE_REF"
    BASE_INDEX_SHA="$NODE_BASE_INDEX_SHA"
    DOCKERFILE="${SCRIPT_DIR}/node.Dockerfile"
    IMAGE_TAG="pto-node-verified:${PLATFORM}"
    RUNTIME_VERSION="$NODE_VERSION"
    RUNTIME_PACKAGE_VERSION="$NODE_VERSION"
    BASE_OPENSSL_VERSION="$NODE_BASE_OPENSSL_VERSION"
    PACKAGE_COUNT="$NODE_PACKAGE_COUNT"
    EXPECTED_BASE_NAME="docker.io/library/node:24.23.0-alpine3.24"
    EXPECTED_TITLE="PTO Calendar Node.js runtime base"
    EXPECTED_DESCRIPTION="Node.js 24.23.0 on Alpine 3.24.4 with the signed upstream libcrypto3/libssl3 3.5.10-r0 pair"
    EXPECTED_LABEL_KEYS="io.pto.node-image.openssl,org.opencontainers.image.base.digest,org.opencontainers.image.base.name,org.opencontainers.image.description,org.opencontainers.image.source,org.opencontainers.image.title"
    EXPECTED_BASE_ENTRYPOINT='["docker-entrypoint.sh"]'
    EXPECTED_BASE_CMD='["node"]'
    EXPECTED_BASE_ENV='["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin","NODE_VERSION=24.23.0","YARN_VERSION=1.22.22"]'
    EXPECTED_BASE_EXPOSED_PORTS='null'
    EXPECTED_BASE_INVENTORY="$(cat <<'NODE_BASE_PACKAGES'
alpine-baselayout-3.7.2-r1
alpine-baselayout-data-3.7.2-r1
alpine-keys-2.6-r0
alpine-release-3.24.4-r0
apk-tools-3.0.9-r0
busybox-1.37.0-r31
busybox-binsh-1.37.0-r31
ca-certificates-bundle-20261020-r0
libapk-3.0.9-r0
libatomic-15.2.0-r5
libcrypto3-3.5.9-r0
libgcc-15.2.0-r5
libssl3-3.5.9-r0
libstdc++-15.2.0-r5
musl-1.2.6-r3
musl-utils-1.2.6-r3
scanelf-1.3.9-r1
ssl_client-1.37.0-r31
zlib-1.3.2-r1
NODE_BASE_PACKAGES
)"
    ;;
esac

# The only permitted inventory delta is the paired OpenSSL upgrade.
EXPECTED_IMAGE_INVENTORY="$(printf '%s\n' "$EXPECTED_BASE_INVENTORY" \
  | sed -e "s/^libcrypto3-.*/libcrypto3-${OPENSSL_VERSION}/" \
        -e "s/^libssl3-.*/libssl3-${OPENSSL_VERSION}/")"
[ "$(diff <(printf '%s\n' "$EXPECTED_BASE_INVENTORY") <(printf '%s\n' "$EXPECTED_IMAGE_INVENTORY") \
  | grep -cE '^[<>]' || true)" -eq 4 ] || fail "internal: expected exactly the paired OpenSSL inventory delta"

NODE_CRYPTO_SMOKE="$(cat <<'NODE_SMOKE'
'use strict';
const assert = require('node:assert');
const crypto = require('node:crypto');
const tls = require('node:tls');
assert.strictEqual(process.versions.node, '24.23.0');
assert.strictEqual(process.versions.openssl, '3.5.9');
// The APK update covers the system libraries, not Node's static OpenSSL.
// Verify this exact runtime does not enable the Node QUIC feature.
assert.strictEqual(process.config.variables.node_use_quic, false);
assert.strictEqual(process.features.quic, false);
assert.match(crypto.createHash('sha256').update('pto-runtime').digest('hex'), /^[0-9a-f]{64}$/);
assert.strictEqual(crypto.createHmac('sha256', Buffer.from('pto-key')).update('pto-runtime').digest().length, 32);
const key = Buffer.alloc(32, 0x2a);
const iv = Buffer.alloc(12, 0x11);
const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
const ciphertext = Buffer.concat([cipher.update('pto-runtime', 'utf8'), cipher.final()]);
const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
decipher.setAuthTag(cipher.getAuthTag());
assert.strictEqual(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8'), 'pto-runtime');
for (const [type, options, algorithm] of [
  ['rsa', { modulusLength: 2048 }, 'sha256'],
  ['ec', { namedCurve: 'prime256v1' }, 'sha256'],
  ['ed25519', {}, null],
]) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync(type, options);
  const signature = crypto.sign(algorithm, Buffer.from('pto-runtime'), privateKey);
  assert.ok(crypto.verify(algorithm, Buffer.from('pto-runtime'), publicKey, signature));
}
assert.strictEqual(crypto.scryptSync('pto-passphrase', 'pto-salt', 16).length, 16);
assert.ok(crypto.timingSafeEqual(Buffer.alloc(16, 1), Buffer.alloc(16, 1)));
assert.ok(crypto.getCiphers().includes('aes-256-gcm'));
assert.ok(tls.createSecureContext());
console.log('node-crypto-ok 24.23.0 3.5.9');
NODE_SMOKE
)"

case "$PLATFORM" in
  amd64)
    TRIVY_EXPECTED_SHA="$X86_64_TRIVY_SHA"
    LIBCRYPTO3_APK_SHA="$X86_64_LIBCRYPTO3_APK_SHA"
    LIBSSL3_APK_SHA="$X86_64_LIBSSL3_APK_SHA"
    LIBCRYPTO3_PAYLOAD_SHA="$X86_64_LIBCRYPTO3_PAYLOAD_SHA"
    LIBSSL3_PAYLOAD_SHA="$X86_64_LIBSSL3_PAYLOAD_SHA"
    ;;
  arm64)
    TRIVY_EXPECTED_SHA="$ARM64_TRIVY_SHA"
    LIBCRYPTO3_APK_SHA="$ARM64_LIBCRYPTO3_APK_SHA"
    LIBSSL3_APK_SHA="$ARM64_LIBSSL3_APK_SHA"
    LIBCRYPTO3_PAYLOAD_SHA="$ARM64_LIBCRYPTO3_PAYLOAD_SHA"
    LIBSSL3_PAYLOAD_SHA="$ARM64_LIBSSL3_PAYLOAD_SHA"
    ;;
esac

[[ "$OUT_ARG" = /* && "$OUT_ARG" != "/" ]] || fail "output dir must be an absolute, non-root path"
OUT="${OUT_ARG%/}"
[[ ! -L "$OUT" ]] || fail "output dir must not be a symlink"

for tool in docker sha256sum jq tar mktemp stat find grep awk sed head id readlink tr seq sleep wc diff sort; do
  command -v "$tool" >/dev/null 2>&1 || fail "required tool not found: $tool"
done

DOCKER_HOST_ARCH="$(docker version --format '{{.Server.Arch}}' 2>/dev/null || true)"
DOCKER_HOST_ARCH="$(normalize_arch "$(trim "$DOCKER_HOST_ARCH")" || true)"
[ -n "$DOCKER_HOST_ARCH" ] || fail "unable to determine Docker server architecture"
[ "$DOCKER_HOST_ARCH" = "$PLATFORM" ] || fail "Docker server architecture is ${DOCKER_HOST_ARCH}, not native ${PLATFORM}"
[ "$(docker info --format '{{.OSType}}')" = "linux" ] || fail "Docker server must be Linux"
[ "$(uname -s)" = "Linux" ] || fail "validate.sh requires Linux"
HOST_ARCH="$(normalize_arch "$(uname -m)" || true)"
[ "$HOST_ARCH" = "$PLATFORM" ] || fail "host architecture is ${HOST_ARCH:-unknown}, not native ${PLATFORM}"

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

assert_dockerfile() {
  local dockerfile="$1" base_ref="$2" base_sha="$3" runtime_label="$4"
  [ -f "$dockerfile" ] || fail "missing Dockerfile: $dockerfile"
  [ "$(grep -cE '^[[:space:]]*FROM[[:space:]]' "$dockerfile")" -eq 1 ] \
    || fail "Dockerfile must contain exactly one FROM line"
  [ "$(grep -Fxc "FROM ${base_ref}" "$dockerfile")" -eq 1 ] \
    || fail "Dockerfile FROM must be the exact pinned base digest"
  local body instructions run_lines
  body="$(grep -Ev '^[[:space:]]*#' "$dockerfile")"
  if printf '%s\n' "$body" | grep -Eq '^[[:space:]]*(COPY|ADD)[[:space:]]'; then
    fail "Dockerfile must not COPY or ADD from a build context"
  fi
  instructions="$(printf '%s\n' "$body" | awk '
    /^[[:space:]]*$/ { next }
    {
      if (!continuation) {
        line = $0
        sub(/^[[:space:]]+/, "", line)
        split(line, words, /[[:space:]]+/)
        print toupper(words[1])
      }
      continuation = ($0 ~ /\\[[:space:]]*$/)
    }' | sort -u)"
  [ "$instructions" = "$(printf 'FROM\nLABEL\nRUN')" ] \
    || fail "Dockerfile may only use FROM, LABEL and RUN"
  run_lines="$(awk '/^[A-Za-z]+[ \t]/ { running = ($1 == "RUN") } running { print }' "$dockerfile")"
  printf '%s\n' "$run_lines" | grep -Fq 'apk upgrade --no-cache libcrypto3 libssl3' \
    || fail "Dockerfile must upgrade exactly the paired OpenSSL packages"
  printf '%s\n' "$run_lines" | grep -Fq 'apk fetch' || fail "Dockerfile must retain the signed APK provenance"
  printf '%s\n' "$run_lines" | grep -Fq 'apk verify' || fail "Dockerfile must verify the signed APKs"
  printf '%s\n' "$run_lines" | grep -Fq "alpine-release)\" = \"${ALPINE_VERSION}\"" \
    || fail "Dockerfile must assert Alpine ${ALPINE_VERSION}"
  if printf '%s\n' "$run_lines" | grep -Fq -- '--allow-untrusted'; then
    fail "Dockerfile must not use --allow-untrusted"
  fi
  if printf '%s\n' "$run_lines" | grep -Eq -- '--repository|(^|[[:space:]])-X([[:space:]]|$)'; then
    fail "Dockerfile must not add repositories"
  fi
  if printf '%s\n' "$run_lines" | grep -Eqi -- 'https?://|git (clone|fetch)|curl|wget|npm (install|ci)'; then
    fail "Dockerfile must not fetch from new sources"
  fi
  grep -Fq "org.opencontainers.image.base.digest=\"sha256:${base_sha}\"" "$dockerfile" \
    || fail "Dockerfile must label the exact base digest"
  grep -Fq 'org.opencontainers.image.source="https://github.com/lhsalas/pto-calendar"' "$dockerfile" \
    || fail "Dockerfile must label the public source repository"
  grep -Fq "io.pto.${runtime_label}-image.openssl=\"${OPENSSL_VERSION}\"" "$dockerfile" \
    || fail "Dockerfile must label the OpenSSL version"
}

assert_dockerfile "$DOCKERFILE" "$BASE_REF" "$BASE_INDEX_SHA" "$IMAGE_NAME"

if [ -e "$OUT" ]; then
  [ -d "$OUT" ] || fail "output path exists but is not a directory"
  [ -z "$(find "$OUT" -mindepth 1 -maxdepth 1 -print -quit)" ] || fail "output directory must be fresh/empty"
else
  mkdir -m 0755 -- "$OUT"
fi
[ "$(stat -c '%u' "$OUT")" = "$(id -u)" ] || fail "output directory must be owned by the invoking user"

umask 022
SCAN_ROOT="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
[ -d "$SCAN_ROOT" ] || fail "runner temp root does not exist: $SCAN_ROOT"
SCAN_DIR="$(mktemp -d "${SCAN_ROOT%/}/pto-runtime-image-scan.XXXXXX")"
chmod 0700 "$SCAN_DIR"
SCAN_RAW="${SCAN_DIR}/trivy-raw.json"
SCAN_LOG="${SCAN_DIR}/trivy-scan.log"
ARCHIVE="${SCAN_DIR}/image.tar"
BUILD_CONTEXT="${SCAN_DIR}/empty-build-context"
SCAN_HOME="${SCAN_DIR}/scanner-home"
SCAN_TMP="${SCAN_DIR}/scanner-tmp"
mkdir -m 0700 "$BUILD_CONTEXT" "$SCAN_HOME" "$SCAN_TMP"
[ -z "$(find "$BUILD_CONTEXT" -mindepth 1 -print -quit)" ] || fail "build context must be empty"
[ -z "$(find "$SCAN_HOME" -mindepth 1 -print -quit)" ] || fail "scanner HOME must be empty"
[ -z "$(find "$SCAN_TMP" -mindepth 1 -print -quit)" ] || fail "scanner TMPDIR must be empty"
report_jq() { jq "$@" 2>>"${SCAN_DIR}/jq.err"; }
CONTAINER=""
IMAGE_OWNED=0

cleanup() {
  local rc=$?
  trap - EXIT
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

printf 'Pulling exact base %s for native linux/%s...\n' "$BASE_REF" "$PLATFORM"
docker pull --platform "linux/$PLATFORM" "$BASE_REF" >/dev/null
[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$BASE_REF")" = "linux/$PLATFORM" ] \
  || fail "pulled base is not linux/$PLATFORM"
docker image inspect --format '{{json .RepoDigests}}' "$BASE_REF" | grep -Fq "$BASE_INDEX_SHA" \
  || fail "base RepoDigests does not contain the exact pinned index"
BASE_IMAGE_ID="$(normalize_id "$(docker image inspect --format '{{.Id}}' "$BASE_REF")")"
BASE_CONFIG="$(docker image inspect --format '{{json .Config}}' "$BASE_REF")"
printf '%s' "$BASE_CONFIG" | jq -e . >/dev/null 2>&1 || fail "base image config is not valid JSON"
BASE_WORLD="$(docker run --rm --network none --platform "linux/$PLATFORM" --entrypoint cat "$BASE_REF" /etc/apk/world)"
BASE_INVENTORY="$(docker run --rm --network none --platform "linux/$PLATFORM" --entrypoint sh "$BASE_REF" \
  -c 'apk --no-network info -v 2>/dev/null' | LC_ALL=C sort)"
[ "$BASE_INVENTORY" = "$EXPECTED_BASE_INVENTORY" ] \
  || fail "base package inventory differs from the pinned expectation"

printf 'Verifying the base image baseline...\n'
docker run --rm -i --network none --platform "linux/$PLATFORM" \
  --entrypoint sh \
  -e EXPECTED_ALPINE="$ALPINE_VERSION" \
  -e BASE_OPENSSL="$BASE_OPENSSL_VERSION" \
  -e EXPECTED_COUNT="$PACKAGE_COUNT" \
  "$BASE_REF" -eu <<'BASE_CHECK'
test "$(cat /etc/alpine-release)" = "$EXPECTED_ALPINE"
apk --no-network info -e "libcrypto3=$BASE_OPENSSL" >/dev/null 2>&1
apk --no-network info -e "libssl3=$BASE_OPENSSL" >/dev/null 2>&1
test "$(apk --no-network info 2>/dev/null | wc -l)" -eq "$EXPECTED_COUNT"
BASE_CHECK

if [ "$IMAGE_NAME" = "nginx" ]; then
  docker run --rm -i --network none --platform "linux/$PLATFORM" \
    --entrypoint sh -e EXPECTED_NGINX="$NGINX_VERSION" -e EXPECTED_NGINX_PACKAGE="$NGINX_PACKAGE_VERSION" \
    "$BASE_REF" -eu <<'BASE_NGINX_CHECK'
nginx -v 2>&1 | grep -Fq "nginx/$EXPECTED_NGINX"
apk --no-network info -e "nginx=$EXPECTED_NGINX_PACKAGE" >/dev/null 2>&1
nginx -t >/dev/null 2>&1
BASE_NGINX_CHECK
else
  docker run --rm -i --network none --platform "linux/$PLATFORM" \
    --entrypoint sh -e EXPECTED_NODE="$NODE_VERSION" -e EXPECTED_NPM="$NPM_VERSION" \
    "$BASE_REF" -eu <<'BASE_NODE_CHECK'
test "$(node -v)" = "v$EXPECTED_NODE"
test "$(npm --version)" = "$EXPECTED_NPM"
node -e 'require("node:crypto").createHash("sha256").update("pto").digest("hex")' >/dev/null
BASE_NODE_CHECK
fi

printf 'Building %s (native linux/%s)...\n' "$IMAGE_TAG" "$PLATFORM"
if docker image inspect "$IMAGE_TAG" >/dev/null 2>&1; then
  fail "local image tag already exists; use a fresh runner or remove it explicitly: $IMAGE_TAG"
fi
IMAGE_OWNED=1
docker build --pull=false --platform "linux/$PLATFORM" \
  --file "$DOCKERFILE" --tag "$IMAGE_TAG" "$BUILD_CONTEXT"

IMAGE_CONFIG_ID="$(normalize_id "$(docker image inspect --format '{{.Id}}' "$IMAGE_TAG")")"
[ "$IMAGE_CONFIG_ID" != "$BASE_IMAGE_ID" ] || fail "built image config ID is identical to the base"
IMAGE_OS_ARCH="$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$IMAGE_TAG")"
[ "$IMAGE_OS_ARCH" = "linux/$PLATFORM" ] || fail "built image is $IMAGE_OS_ARCH, not linux/$PLATFORM"
IMAGE_CONFIG="$(docker image inspect --format '{{json .Config}}' "$IMAGE_TAG")"
printf '%s' "$IMAGE_CONFIG" | jq -e . >/dev/null 2>&1 || fail "image config is not valid JSON"
IMAGE_WORLD="$(docker run --rm --network none --platform "linux/$PLATFORM" --entrypoint cat "$IMAGE_TAG" /etc/apk/world)"
[ "$IMAGE_WORLD" = "$BASE_WORLD" ] || fail "candidate /etc/apk/world changed from the base image"
IMAGE_INVENTORY="$(docker run --rm --network none --platform "linux/$PLATFORM" --entrypoint sh "$IMAGE_TAG" \
  -c 'apk --no-network info -v 2>/dev/null' | LC_ALL=C sort)"
[ "$IMAGE_INVENTORY" = "$EXPECTED_IMAGE_INVENTORY" ] \
  || fail "installed package inventory is not the base inventory plus only the paired OpenSSL upgrade"

cfg() { printf '%s' "$1" | jq -cS "$2"; }
[ "$(cfg "$BASE_CONFIG" '.Entrypoint')" = "$EXPECTED_BASE_ENTRYPOINT" ] || fail "unexpected base entrypoint"
[ "$(cfg "$BASE_CONFIG" '.Cmd')" = "$EXPECTED_BASE_CMD" ] || fail "unexpected base command"
[ "$(cfg "$BASE_CONFIG" '.Env')" = "$EXPECTED_BASE_ENV" ] || fail "unexpected base environment"
# Docker can serialize an unset string as an empty string; Podman may omit it.
# Both mean the pinned image's default user. Do not accept an explicit override.
[ "$(cfg "$BASE_CONFIG" '.User // ""')" = '""' ] || fail "unexpected base user"
[ "$(cfg "$BASE_CONFIG" '.WorkingDir')" = '"/"' ] || fail "unexpected base working directory"
[ "$(cfg "$BASE_CONFIG" '.ExposedPorts')" = "$EXPECTED_BASE_EXPOSED_PORTS" ] || fail "unexpected base exposed ports"

for field in Entrypoint Cmd Env User WorkingDir ExposedPorts Volumes StopSignal StopTimeout Healthcheck; do
  [ "$(cfg "$BASE_CONFIG" ".${field}")" = "$(cfg "$IMAGE_CONFIG" ".${field}")" ] \
    || fail "image runtime config field ${field} changed from the base"
done

label_value() { printf '%s' "$IMAGE_CONFIG" | jq -r --arg key "$1" '.Labels[$key] // ""'; }
[ "$(printf '%s' "$IMAGE_CONFIG" | jq -r '.Labels | keys | join(",")')" = "$EXPECTED_LABEL_KEYS" ] \
  || fail "image labels must be exactly the base labels plus the documented build labels"
[ "$(label_value org.opencontainers.image.base.name)" = "$EXPECTED_BASE_NAME" ] || fail "base name label mismatch"
[ "$(label_value org.opencontainers.image.base.digest)" = "sha256:$BASE_INDEX_SHA" ] || fail "base digest label mismatch"
[ "$(label_value org.opencontainers.image.source)" = "https://github.com/lhsalas/pto-calendar" ] || fail "source label mismatch"
[ "$(label_value org.opencontainers.image.title)" = "$EXPECTED_TITLE" ] || fail "title label mismatch"
[ "$(label_value org.opencontainers.image.description)" = "$EXPECTED_DESCRIPTION" ] || fail "description label mismatch"
[ "$(label_value "io.pto.${IMAGE_NAME}-image.openssl")" = "$OPENSSL_VERSION" ] || fail "OpenSSL label mismatch"

printf 'Verifying installed packages, provenance and payloads...\n'
if [ "$IMAGE_NAME" = "nginx" ]; then
  docker run --rm -i --network none --platform "linux/$PLATFORM" \
    --entrypoint sh \
    -e EXPECTED_ALPINE="$ALPINE_VERSION" \
    -e EXPECTED_NGINX="$NGINX_VERSION" \
    -e EXPECTED_NGINX_PACKAGE="$NGINX_PACKAGE_VERSION" \
    -e EXPECTED_OPENSSL="$OPENSSL_VERSION" \
    -e BASE_OPENSSL="$BASE_OPENSSL_VERSION" \
    -e EXPECTED_COUNT="$PACKAGE_COUNT" \
    -e EXPECTED_LIBCRYPTO3_PAYLOAD_SHA="$LIBCRYPTO3_PAYLOAD_SHA" \
    -e EXPECTED_LIBSSL3_PAYLOAD_SHA="$LIBSSL3_PAYLOAD_SHA" \
    -e EXPECTED_LIBCRYPTO3_APK_SHA="$LIBCRYPTO3_APK_SHA" \
    -e EXPECTED_LIBSSL3_APK_SHA="$LIBSSL3_APK_SHA" \
    "$IMAGE_TAG" -eu <<'NGINX_CHECK'
test "$(cat /etc/alpine-release)" = "$EXPECTED_ALPINE"
nginx -v 2>&1 | grep -Fq "nginx/$EXPECTED_NGINX"
nginx -V 2>&1 | grep -Fq -- '--with-http_ssl_module'
nginx -V 2>&1 | grep -Fq -- '--with-http_v2_module'
nginx -t >/dev/null 2>&1
apk --no-network info -e "nginx=$EXPECTED_NGINX_PACKAGE" >/dev/null 2>&1
apk --no-network info -e "libcrypto3=$EXPECTED_OPENSSL" >/dev/null 2>&1
apk --no-network info -e "libssl3=$EXPECTED_OPENSSL" >/dev/null 2>&1
if apk --no-network info -e "libcrypto3=$BASE_OPENSSL" >/dev/null 2>&1; then
  echo "old libcrypto3 still installed" >&2
  exit 1
fi
if apk --no-network info -e "libssl3=$BASE_OPENSSL" >/dev/null 2>&1; then
  echo "old libssl3 still installed" >&2
  exit 1
fi
test "$(apk --no-network info 2>/dev/null | wc -l)" -eq "$EXPECTED_COUNT"
apk --no-network info -v 2>/dev/null | grep -Fqx "libcrypto3-$EXPECTED_OPENSSL"
apk --no-network info -v 2>/dev/null | grep -Fqx "libssl3-$EXPECTED_OPENSSL"
test "$(sha256sum /usr/lib/libcrypto.so.3 | awk '{print $1}')" = "$EXPECTED_LIBCRYPTO3_PAYLOAD_SHA"
test "$(sha256sum /usr/lib/libssl.so.3 | awk '{print $1}')" = "$EXPECTED_LIBSSL3_PAYLOAD_SHA"
test -f "/usr/share/nginx-image/provenance/libcrypto3-$EXPECTED_OPENSSL.apk"
test -f "/usr/share/nginx-image/provenance/libssl3-$EXPECTED_OPENSSL.apk"
apk verify "/usr/share/nginx-image/provenance/libcrypto3-$EXPECTED_OPENSSL.apk" >/dev/null
apk verify "/usr/share/nginx-image/provenance/libssl3-$EXPECTED_OPENSSL.apk" >/dev/null
(
  cd /usr/share/nginx-image/provenance
  sha256sum -c packages.sha256 >/dev/null
  test "$(sha256sum "libcrypto3-$EXPECTED_OPENSSL.apk" | awk '{print $1}')" = "$EXPECTED_LIBCRYPTO3_APK_SHA"
  test "$(sha256sum "libssl3-$EXPECTED_OPENSSL.apk" | awk '{print $1}')" = "$EXPECTED_LIBSSL3_APK_SHA"
)
test -x /docker-entrypoint.sh
test -x /docker-entrypoint.d/10-listen-on-ipv6-by-default.sh
test -x /docker-entrypoint.d/15-local-resolvers.envsh
test -x /docker-entrypoint.d/20-envsubst-on-templates.sh
test -x /docker-entrypoint.d/30-tune-worker-processes.sh
test -s /etc/nginx/nginx.conf
test -s /etc/nginx/conf.d/default.conf
test -s /usr/share/nginx/html/index.html
test ! -e /src
test ! -e /app
test ! -e /workspace
test ! -e /usr/src/app
test ! -e /.env
test -z "$(find / -xdev -name .git -print -quit 2>/dev/null)"
NGINX_CHECK
else
  docker run --rm -i --network none --platform "linux/$PLATFORM" \
    --entrypoint sh \
    -e EXPECTED_ALPINE="$ALPINE_VERSION" \
    -e EXPECTED_NODE="$NODE_VERSION" \
    -e EXPECTED_NPM="$NPM_VERSION" \
    -e EXPECTED_OPENSSL="$OPENSSL_VERSION" \
    -e BASE_OPENSSL="$BASE_OPENSSL_VERSION" \
    -e EXPECTED_COUNT="$PACKAGE_COUNT" \
    -e EXPECTED_LIBCRYPTO3_PAYLOAD_SHA="$LIBCRYPTO3_PAYLOAD_SHA" \
    -e EXPECTED_LIBSSL3_PAYLOAD_SHA="$LIBSSL3_PAYLOAD_SHA" \
    -e EXPECTED_LIBCRYPTO3_APK_SHA="$LIBCRYPTO3_APK_SHA" \
    -e EXPECTED_LIBSSL3_APK_SHA="$LIBSSL3_APK_SHA" \
    "$IMAGE_TAG" -eu <<'NODE_CHECK'
test "$(cat /etc/alpine-release)" = "$EXPECTED_ALPINE"
test "$(node -v)" = "v$EXPECTED_NODE"
test "$(npm --version)" = "$EXPECTED_NPM"
apk --no-network info -e "libcrypto3=$EXPECTED_OPENSSL" >/dev/null 2>&1
apk --no-network info -e "libssl3=$EXPECTED_OPENSSL" >/dev/null 2>&1
if apk --no-network info -e "libcrypto3=$BASE_OPENSSL" >/dev/null 2>&1; then
  echo "old libcrypto3 still installed" >&2
  exit 1
fi
if apk --no-network info -e "libssl3=$BASE_OPENSSL" >/dev/null 2>&1; then
  echo "old libssl3 still installed" >&2
  exit 1
fi
test "$(apk --no-network info 2>/dev/null | wc -l)" -eq "$EXPECTED_COUNT"
apk --no-network info -v 2>/dev/null | grep -Fqx "libcrypto3-$EXPECTED_OPENSSL"
apk --no-network info -v 2>/dev/null | grep -Fqx "libssl3-$EXPECTED_OPENSSL"
test "$(sha256sum /usr/lib/libcrypto.so.3 | awk '{print $1}')" = "$EXPECTED_LIBCRYPTO3_PAYLOAD_SHA"
test "$(sha256sum /usr/lib/libssl.so.3 | awk '{print $1}')" = "$EXPECTED_LIBSSL3_PAYLOAD_SHA"
ldd /sbin/apk 2>/dev/null | grep -Fq 'libcrypto.so.3'
ldd /sbin/apk 2>/dev/null | grep -Fq 'libssl.so.3'
test -f "/usr/share/node-image/provenance/libcrypto3-$EXPECTED_OPENSSL.apk"
test -f "/usr/share/node-image/provenance/libssl3-$EXPECTED_OPENSSL.apk"
apk verify "/usr/share/node-image/provenance/libcrypto3-$EXPECTED_OPENSSL.apk" >/dev/null
apk verify "/usr/share/node-image/provenance/libssl3-$EXPECTED_OPENSSL.apk" >/dev/null
(
  cd /usr/share/node-image/provenance
  sha256sum -c packages.sha256 >/dev/null
  test "$(sha256sum "libcrypto3-$EXPECTED_OPENSSL.apk" | awk '{print $1}')" = "$EXPECTED_LIBCRYPTO3_APK_SHA"
  test "$(sha256sum "libssl3-$EXPECTED_OPENSSL.apk" | awk '{print $1}')" = "$EXPECTED_LIBSSL3_APK_SHA"
)
test -x /usr/local/bin/docker-entrypoint.sh
test ! -e /src
test ! -e /app
test ! -e /workspace
test ! -e /usr/src/app
test ! -e /.env
test -z "$(find / -xdev -name .git -print -quit 2>/dev/null)"
NODE_CHECK
fi

if [ "$IMAGE_NAME" = "nginx" ]; then
  printf 'Running Nginx no-network endpoint test...\n'
  CONTAINER="pto-nginx-verify-${PLATFORM}-$$-${RANDOM}"
  docker run -d --name "$CONTAINER" --network none --platform "linux/$PLATFORM" "$IMAGE_TAG" >/dev/null
  READY=0
  for _ in $(seq 1 30); do
    if docker exec "$CONTAINER" wget -qO- http://127.0.0.1/ \
        >"${SCAN_DIR}/nginx-response.html" 2>/dev/null; then
      READY=1
      break
    fi
    sleep 1
  done
  if [ "$READY" -ne 1 ]; then
    docker logs "$CONTAINER" > "${SCAN_DIR}/runtime.log" 2>&1 || true
    chmod 0600 "${SCAN_DIR}/runtime.log" 2>/dev/null || true
    fail "Nginx did not answer on loopback (runtime log retained in runner-local scratch)"
  fi
  grep -Fq '<title>Welcome to nginx!</title>' "${SCAN_DIR}/nginx-response.html" \
    || fail "Nginx loopback response was not the expected default page"
  [ "$(docker exec "$CONTAINER" cat /proc/1/comm)" = "nginx" ] || fail "PID 1 is not the Nginx master process"
  docker exec "$CONTAINER" sh -c "grep -Fq /usr/lib/libssl.so.3 /proc/1/maps" \
    || fail "running Nginx master does not map the patched libssl3"
  docker exec "$CONTAINER" sh -c "grep -Fq /usr/lib/libcrypto.so.3 /proc/1/maps" \
    || fail "running Nginx master does not map the patched libcrypto3"
  docker exec "$CONTAINER" nginx -t >/dev/null 2>&1 || fail "nginx -t failed in the running container"
  docker logs "$CONTAINER" > "${SCAN_DIR}/runtime.log" 2>&1 || true
  chmod 0600 "${SCAN_DIR}/runtime.log" 2>/dev/null || true
  docker rm -f "$CONTAINER" >/dev/null
  CONTAINER=""
else
  printf 'Running Node.js no-network crypto and runtime checks...\n'
  docker run --rm -i --network none --platform "linux/$PLATFORM" \
    --entrypoint node "$IMAGE_TAG" -e "$NODE_CRYPTO_SMOKE" \
    >"${SCAN_DIR}/node-crypto.log" 2>&1 || fail "Node.js crypto smoke test failed"
  [ "$(cat "${SCAN_DIR}/node-crypto.log")" = "node-crypto-ok ${NODE_VERSION} ${NODE_BUNDLED_OPENSSL_VERSION}" ] \
    || fail "Node.js crypto smoke did not report the pinned runtime and bundled OpenSSL versions"
  [ "$(docker run --rm --network none --platform "linux/$PLATFORM" "$IMAGE_TAG" node -v)" = "v${NODE_VERSION}" ] \
    || fail "node -v did not report the pinned Node.js version through the native entrypoint"
  [ "$(docker run --rm --network none --platform "linux/$PLATFORM" --entrypoint npm "$IMAGE_TAG" --version)" = "$NPM_VERSION" ] \
    || fail "npm --version did not report the pinned npm version"
  chmod 0600 "${SCAN_DIR}/node-crypto.log" 2>/dev/null || true
fi

printf 'Saving exact image archive and running fresh raw Trivy scan...\n'
docker save --output "$ARCHIVE" "$IMAGE_TAG"
ARCHIVE_SHA="$(sha256sum "$ARCHIVE" | awk '{print $1}')"
CONFIG_FILE="$(tar -xOf "$ARCHIVE" manifest.json | jq -r '.[0].Config')"
[ -n "$CONFIG_FILE" ] && [ "$CONFIG_FILE" != "null" ] || fail "image archive has no config entry"
ARCHIVE_CONFIG="$(tar -xOf "$ARCHIVE" "$CONFIG_FILE")"
[ "$(printf '%s' "$ARCHIVE_CONFIG" | jq -r '.architecture')" = "$PLATFORM" ] \
  || fail "archive config architecture is not $PLATFORM"
[ "$(printf '%s' "$ARCHIVE_CONFIG" | jq -r '.os')" = "linux" ] \
  || fail "archive config OS is not linux"
[ "$(normalize_id "$(basename "$CONFIG_FILE" .json)")" = "$IMAGE_CONFIG_ID" ] \
  || fail "archive config file name does not match the built image config ID"
[ "$(printf '%s' "$ARCHIVE_CONFIG" | jq -r '.config.Labels["org.opencontainers.image.base.digest"]')" \
  = "sha256:$BASE_INDEX_SHA" ] || fail "archive config lost the base digest label"
[ "$(tar -xOf "$ARCHIVE" manifest.json | jq -r '.[0].RepoTags[0] // ""' | grep -Fc "pto-${IMAGE_NAME}-verified:${PLATFORM}" || true)" -eq 1 ] \
  || fail "archive manifest is not tagged as pto-${IMAGE_NAME}-verified:${PLATFORM}"
for needle in "$SCRIPT_DIR" "$SCAN_DIR" "$BUILD_CONTEXT" "${HOME:-}"; do
  [ -n "$needle" ] || continue
  printf '%s' "$ARCHIVE_CONFIG" | grep -Fq "$needle" \
    && fail "image metadata references a local build path"
done

mkdir -p "${SCAN_DIR}/trivy-cache"
# Run the scanner under a scrubbed environment (env -i) with only a known PATH,
# a private empty HOME/TMPDIR, an absolute fresh cache, an absolute binary, and
# the empty scratch directory as the working directory. This prevents inherited
# ignore policy, status filters, VEX sources, config files, proxies, or scanner
# environment variables from altering the result. Filesystem secret scanning
# (--scanners secret) and image-config secret scanning
# (--image-config-scanners secret) are both enabled; the sanitized report counts
# every Results[].Secrets entry from both.
(
  cd "$SCAN_DIR"
  env -i \
    PATH="/usr/local/bin:/usr/bin:/bin" \
    HOME="$SCAN_HOME" \
    TMPDIR="$SCAN_TMP" \
    LANG=C \
    LC_ALL=C \
    TZ=UTC \
    TRIVY_CACHE_DIR="$SCAN_DIR/trivy-cache" \
    "$TRIVY_BIN" image --config '' --input "$ARCHIVE" --platform "linux/$PLATFORM" \
      --cache-dir "$SCAN_DIR/trivy-cache" \
      --scanners vuln,secret --image-config-scanners secret --secret-config '' \
      --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL \
      --list-all-pkgs --ignore-unfixed=false --ignorefile '' --ignore-policy '' \
      --ignore-status '' --vex '' --skip-vex-repo-update \
      --exit-code 0 --no-progress \
      --format json --output "$SCAN_RAW" >"$SCAN_LOG" 2>&1
)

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
  def known_severity: ["UNKNOWN","LOW","MEDIUM","HIGH","CRITICAL"];
  def suppression_keys: ["Suppressed","Suppressions","Suppression","Ignored","Ignore","IgnoredVulnerabilities","Exceptions","Exception","Excluded","Skipped"];
  def has_suppression: . as $object | any(suppression_keys[] as $key | $object | has($key));
  def bad_vulnerability:
    (type != "object") or
    ((.VulnerabilityID | type) != "string") or ((.VulnerabilityID | length) == 0) or
    ((.PkgName | type) != "string") or ((.PkgName | length) == 0) or
    ((.InstalledVersion | type) != "string") or ((.InstalledVersion | length) == 0) or
    ((.Severity | type) != "string") or
    (.Severity as $severity | (known_severity | index($severity)) == null) or
    (has("FixedVersion") and ((.FixedVersion | type) != "string")) or
    (has("Status") and (.Status != null) and ((.Status | type) != "string")) or
    ((.Status? // "") as $status | ($status == "not_affected" or $status == "under_investigation")) or
    ((.Status? == "fixed") and ((.FixedVersion // "") | length == 0)) or
    has_suppression;
  def bad_secret:
    (type != "object") or
    ((.RuleID | type) != "string") or ((.RuleID | length) == 0) or
    ((.Severity | type) != "string") or
    (.Severity as $severity | (known_severity | index($severity)) == null) or
    has_suppression;
  (.Results | type == "array") and
  (if has("ExperimentalModifiedFindings") then false else true end) and
  ([.Results[]? | select((.Error? // "") != "")] | length == 0) and
  ([.Results[]? | select(has_suppression)] | length == 0) and
  ([.Results[]? | select(has("ExperimentalModifiedFindings"))] | length == 0) and
  ([.Metadata | select(has_suppression)] | length == 0) and
  ([.Results[]? | select(has("Vulnerabilities") and ((.Vulnerabilities | type) != "array"))] | length == 0) and
  ([.Results[]? | select(has("Secrets") and ((.Secrets | type) != "array"))] | length == 0) and
  ([.Results[]? | (.Vulnerabilities // [])[] | select(bad_vulnerability)] | length == 0) and
  ([.Results[]? | (.Secrets // [])[] | select(bad_secret)] | length == 0)
' "$SCAN_RAW" >/dev/null || fail "malformed vulnerability/secret entries, suppression or modified-findings structure, or scan errors"

OS_RESULTS="$(report_jq '[.Results[]? | select(.Class == "os-pkgs" and .Type == "alpine")] | length' "$SCAN_RAW")"
PKG_COUNT="$(report_jq '[.Results[]? | select(.Class == "os-pkgs") | .Packages[]?] | length' "$SCAN_RAW")"
[ "$OS_RESULTS" -eq 1 ] || fail "expected exactly one Alpine OS result"
[ "$PKG_COUNT" -eq "$PACKAGE_COUNT" ] || fail "unexpected package inventory count: $PKG_COUNT"

pkg_version() {
  report_jq -r --arg name "$1" \
    '[.Results[]? | select(.Class == "os-pkgs") | .Packages[]? | select(.Name == $name) | .Version] | unique | join(",")' \
    "$SCAN_RAW"
}
[ "$(pkg_version libcrypto3)" = "$OPENSSL_VERSION" ] || fail "raw inventory libcrypto3 version mismatch"
[ "$(pkg_version libssl3)" = "$OPENSSL_VERSION" ] || fail "raw inventory libssl3 version mismatch"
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
DB_META="${SCAN_DIR}/trivy-cache/db/metadata.json"
[ -s "$DB_META" ] || fail "Trivy vulnerability DB metadata is missing"
jq -e '.Version == 2 and (.UpdatedAt | type == "string" and length > 0)' "$DB_META" >/dev/null 2>&1 \
  || fail "Trivy vulnerability DB metadata is missing or malformed"
DB_UPDATED="$(jq -r '.UpdatedAt' "$DB_META" 2>/dev/null)"
chmod 0600 "$SCAN_RAW" "$SCAN_LOG" 2>/dev/null || true
chmod 0600 "${SCAN_DIR}/jq.err" 2>/dev/null || true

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
VERSION_META="$(docker run --rm -i --network none --platform "linux/$PLATFORM" \
  --entrypoint sh "$IMAGE_TAG" -eu <<'VERSION_CHECK'
if command -v nginx >/dev/null 2>&1; then
  runtime="$(nginx -v 2>&1 | sed -n 's|.*nginx/||p')"
else
  runtime="$(node -v | sed 's/^v//')"
fi
printf '%s %s %s\n' \
  "$(cat /etc/alpine-release)" \
  "$runtime" \
  "$(apk --no-network info -v 2>/dev/null | sed -n 's/^libcrypto3-//p' | head -1)"
VERSION_CHECK
)" || fail "failed to read version metadata from the image"
read -r ALPINE_ACTUAL RUNTIME_ACTUAL OPENSSL_ACTUAL <<<"$VERSION_META"
[ "$ALPINE_ACTUAL" = "$ALPINE_VERSION" ] || fail "image Alpine version mismatch"
[ "$RUNTIME_ACTUAL" = "$RUNTIME_VERSION" ] || fail "image runtime version mismatch"
[ "$OPENSSL_ACTUAL" = "$OPENSSL_VERSION" ] || fail "image OpenSSL version mismatch"
VERSIONS_JSON="$(jq -n --arg alpine "$ALPINE_ACTUAL" --arg name "$IMAGE_NAME" \
  --arg runtime "$RUNTIME_ACTUAL" --arg openssl "$OPENSSL_ACTUAL" \
  '{alpine: $alpine} + {($name): $runtime} + {openssl: $openssl}')"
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

jq -e --arg arch "$PLATFORM" --arg platform "linux/$PLATFORM" \
  --arg tag "$IMAGE_TAG" --arg configID "$IMAGE_CONFIG_ID" --arg sha "$ARCHIVE_SHA" \
  --argjson versions "$VERSIONS_JSON" '
  .status == "passed" and
  .nativeArchitecture == {verified: true, arch: $arch, platform: $platform} and
  .image.tag == $tag and
  .image.configID == $configID and
  .image.archive == "image.tar" and
  .image.archiveSha256 == $sha and
  .versions == $versions and
  .versions.openssl == "3.5.10-r0" and
  .scan.tool == "trivy" and
  .scan.ignoreFile == false and
  .scan.ignoreUnfixed == false and
  .scan.allSeverities == true and
  .scan.scanners == ["vuln", "secret"] and
  .scan.imageConfigSecrets == true and
  .scan.blockingFixableHighCritical == 0 and
  .scan.secretFindings == 0 and
  .policy.secretFindingsBlockingAtAnySeverity == true
' "$OUT/verification.json" >/dev/null || fail "verification.json does not match the required contract"

[ "$(find "$OUT" -mindepth 1 -maxdepth 1 | wc -l)" -eq 3 ] \
  || fail "output directory must contain exactly image.tar, SHA256SUMS and verification.json"
[ -f "$OUT/image.tar" ] && [ -f "$OUT/SHA256SUMS" ] && [ -f "$OUT/verification.json" ] \
  || fail "output directory is missing a required artifact"

printf '\nPASS: %s\n' "$IMAGE_TAG"
printf '  base: %s (image ID %s)\n' "$BASE_REF" "$BASE_IMAGE_ID"
printf '  image config: %s\n' "$IMAGE_CONFIG_ID"
printf '  versions: %s\n' "$VERSIONS_JSON"
printf '  vulnerability counts by severity: %s\n' "$SEVERITY_JSON"
printf '  blocking fixable HIGH/CRITICAL: %s; secret findings (any severity): %s\n' \
  "$BLOCKING_FIXABLE" "$TOTAL_SECRETS"
printf '  output: %s/{image.tar,SHA256SUMS,verification.json}\n' "$OUT"
printf '  raw scan evidence: retained only in runner-local scratch (no paths or contents published)\n'
