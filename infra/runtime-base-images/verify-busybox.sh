#!/usr/bin/env bash
# Busybox-family remediation proof for the pinned PTO Calendar runtime base
# images (Nginx and PostgreSQL). VERIFY ONLY.
#
# Usage:
#   TRIVY_BIN=/absolute/path/to/trivy UMOCI_BIN=/absolute/path/to/verified/umoci \
#   CONTAINER_ENGINE=docker \
#     bash infra/runtime-base-images/verify-busybox.sh <nginx|postgres> <amd64|arm64>
#
# CONTAINER_ENGINE may be docker (default) or podman (rootless local runs).
# GITHUB_STEP_SUMMARY, when set, receives the sanitized summary only.
#
# This script never logs in, never pushes, never tags for a registry, never
# uploads an image, archive or report, never changes a production pin, compose
# file, scanner setting or CI control, and never touches a production or
# development database. It builds one disposable candidate FROM the immutable
# digest-pinned child of the fixed BusyBox r31 predecessor index, and installs
# the signature- and SHA-256-verified Alpine v3.24 busybox family (busybox,
# busybox-binsh, ssl_client) from 1.37.0-r31 to the native pin offline from those
# exact APK bytes. PostgreSQL also gets signed krb5-libs and a gosu rebuild.
# The proof checks runtime behaviour, scans the exact tested archive
# with a checksum-verified Trivy, additionally reconstructs the merged
# candidate filesystem offline from those same archive bytes with the
# checksum-pinned official Umoci unpacker and scans it for secrets, verifies
# that every owned resource was disposed and prints one sanitized summary. A
# passing run is evidence for one native architecture on one runner; it is not
# release or production proof.
set -Eeuo pipefail
umask 077

# --- Immutable, previously verified public identity ------------------------
# SOURCE index digests are the fixed BusyBox r31 predecessor this proof derives
# from; child and config digests are the exact native manifests/configs observed
# for those indexes. They never change: the derivation stays pinned to
# these immutable inputs independently of the active production pins.
#
# ACTIVE index digests are the approved BusyBox r32 production pins adopted by
# #348. The proof validates that production is pinned to exactly these digests
# and rejects any other reference.
readonly NGINX_REPO="ghcr.io/lhsalas/pto-calendar-nginx"
readonly NGINX_INDEX_SHA="2300d16888a2f04c3d19a0223583b730a87c28415b4c425c2a4727fc2140a978"
readonly NGINX_ACTIVE_INDEX_SHA="bb6309edf2577bc8a843303040cbf2a64823d0c5b4b93a7a33d9955f0620194a"
readonly NGINX_AMD64_CHILD_SHA="fdb754216fd53f45163e444de400785fa4b179fcabf8a03e4c76b44e14da514c"
readonly NGINX_AMD64_CONFIG_SHA="e6f97c3f94b7fcb73499258143a59c13078737d472205a0a61c36ec62a0dbd13"
readonly NGINX_ARM64_CHILD_SHA="de5001d6196e0be17811fb5c1be5b38dba001c98ca75f53440528285831903e1"
readonly NGINX_ARM64_CONFIG_SHA="2ff353682c991a5c8f1f1ea215020482e4d1996d08bacb9571b060d664d150fb"

readonly POSTGRES_REPO="ghcr.io/lhsalas/pto-calendar-postgres"
readonly POSTGRES_INDEX_SHA="eb71c07c7f8f05ac077223698034a84d26e9b0f3c245fcba858ccf50604fdcba"
readonly POSTGRES_ACTIVE_INDEX_SHA="6aac3deefc6c267e76f1cc99f0d47920d205cd3b014974d5ebdcdc8e0485b051"
readonly POSTGRES_AMD64_CHILD_SHA="fd493d6fa136ca80e1fe09ff111d0547cf4f21091e8362b8787a3c97bd156c93"
readonly POSTGRES_AMD64_CONFIG_SHA="0523ecff81e5c88e238e8928f19b673057f5a12829cd00316dd09cb11f523016"
readonly POSTGRES_ARM64_CHILD_SHA="2d57308a57c2a2ae743021d16b0ff51842f90d74c61de8e7854a93ad9034c9a7"
readonly POSTGRES_ARM64_CONFIG_SHA="2479a619dbb674cd62314773b969f77a01884ac4acd5f8877bacd956deda3d84"

readonly ALPINE_VERSION="3.24.4"
readonly NGINX_VERSION="1.30.8"
readonly POSTGRES_VERSION="16.16"
# Approved gosu build and notice instructions, shared with the upstream path.
readonly GOSU_RECIPE_SHA="1cae43ffe25ca37397444b3ed4bfd84e4c85b9a74ff1a72f917289c6f239f709"
readonly KRB5_FROM="1.22.3-r0"
readonly KRB5_TO="1.22.4-r0"
readonly GOSU_COMMIT="29b939aa5bd4dc588af765b8248f6e39150d2565"
readonly BUSYBOX_FROM="1.37.0-r31"

readonly TRIVY_VERSION="0.76.2"
readonly AMD64_TRIVY_SHA="6a972c69606c7b3ea4c6bdcc6fc9332ea9ad38381624310c1e85cc77345909f3"
readonly ARM64_TRIVY_SHA="7844c3851b28470b6d7f0975fa0b3262c5b2272c9a54a91f522801bb8926f51f"

# Official Open Containers Umoci rootless unpacker, used only to merge the
# already hashed archive layers. It is not a container runtime and the merged
# bundle is never executed.
readonly UMOCI_VERSION="0.6.0"
readonly AMD64_UMOCI_SHA="b51c267ec394499e42c6fde47f240b7b7dba57ea49df0b5acd304378b82a3b71"
readonly ARM64_UMOCI_SHA="5cfd17f2e7a4bcf9ed67ea1b955ca893d200349b9ce6a3d3707dba415f458a1f"

# Signed Alpine v3.24 APK payloads for the exact busybox-family patch release.
readonly AMD64_BUSYBOX_APK_SHA="2e1cdc1b658f482e97ce8d58edea938e3673f6a2bea9055d12db7166948181ef"
readonly AMD64_BUSYBOX_BINSH_APK_SHA="75f91880569d1342c8a88fb053892e9b549eca0343dd87b9f121a40e7d8c0a88"
readonly AMD64_SSL_CLIENT_APK_SHA="c597b511431c129f2e3b942560e345da52a7bfcb800dd89082b6a9b75224e66e"
readonly ARM64_BUSYBOX_APK_SHA="eaeb4010d202044699cf0d58dcf4359bc05091d30cc32f1697daa984a7ec1d00"
readonly ARM64_BUSYBOX_BINSH_APK_SHA="532756e34e7416f67a49a95823a37930657edb122b59c43f4c30488558ad52c5"
readonly ARM64_SSL_CLIENT_APK_SHA="35ae2327d35ec12592ee3e46718dbcb42cac665ec16a1b0b430c331cd4628a97"

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly SCRIPT_DIR
REPO_ROOT="$(CDPATH= cd -- "${SCRIPT_DIR}/../.." && pwd)"
readonly REPO_ROOT
readonly COMPOSE_FILE="${REPO_ROOT}/docker-compose.prod.yml"
readonly FRONTEND_DOCKERFILE="${REPO_ROOT}/frontend/Dockerfile"
readonly NGINX_CONF="${REPO_ROOT}/frontend/nginx.conf"
readonly PRODUCTION_IMAGES="${REPO_ROOT}/infra/security/production-images.mjs"

usage() {
  printf 'Usage: TRIVY_BIN=/absolute/path/to/trivy UMOCI_BIN=/absolute/path/to/umoci [CONTAINER_ENGINE=docker|podman] %s <nginx|postgres> <amd64|arm64>\n' "$0" >&2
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
IMAGE_NAME="$1"
PLATFORM="$2"

case "$IMAGE_NAME" in
  nginx|postgres) ;;
  *) fail "image must be exactly nginx or postgres (got: $IMAGE_NAME)" ;;
esac
case "$PLATFORM" in
  amd64|arm64) ;;
  *) fail "platform must be exactly amd64 or arm64 (got: $PLATFORM)" ;;
esac

case "$IMAGE_NAME" in
  nginx)
    BASE_REPO="$NGINX_REPO"
    BASE_INDEX_SHA="$NGINX_INDEX_SHA"
    ACTIVE_INDEX_SHA="$NGINX_ACTIVE_INDEX_SHA"
    RUNTIME_VERSION="$NGINX_VERSION"
    PIN_SOURCE="$FRONTEND_DOCKERFILE"
    PIN_KEYWORD="FROM"
    ;;
  postgres)
    BASE_REPO="$POSTGRES_REPO"
    BASE_INDEX_SHA="$POSTGRES_INDEX_SHA"
    ACTIVE_INDEX_SHA="$POSTGRES_ACTIVE_INDEX_SHA"
    RUNTIME_VERSION="$POSTGRES_VERSION"
    PIN_SOURCE="$COMPOSE_FILE"
    PIN_KEYWORD="image:"
    ;;
esac

case "$PLATFORM" in
  amd64)
    case "$IMAGE_NAME" in
      nginx)
        BASE_CHILD_SHA="$NGINX_AMD64_CHILD_SHA"
        BASE_CONFIG_SHA="$NGINX_AMD64_CONFIG_SHA"
        ;;
      postgres)
        BASE_CHILD_SHA="$POSTGRES_AMD64_CHILD_SHA"
        BASE_CONFIG_SHA="$POSTGRES_AMD64_CONFIG_SHA"
        ;;
    esac
    TRIVY_EXPECTED_SHA="$AMD64_TRIVY_SHA"
    UMOCI_EXPECTED_SHA="$AMD64_UMOCI_SHA"
    readonly BUSYBOX_TO="1.37.0-r34"
    BUSYBOX_APK_SHA="$AMD64_BUSYBOX_APK_SHA"
    BUSYBOX_BINSH_APK_SHA="$AMD64_BUSYBOX_BINSH_APK_SHA"
    SSL_CLIENT_APK_SHA="$AMD64_SSL_CLIENT_APK_SHA"
    KRB5_PAYLOAD_SHA="92a291ad6f775e4418e2b06c9c61e04be37289757e2aa46b1906c97cc8e8f485"
    ;;
  arm64)
    case "$IMAGE_NAME" in
      nginx)
        BASE_CHILD_SHA="$NGINX_ARM64_CHILD_SHA"
        BASE_CONFIG_SHA="$NGINX_ARM64_CONFIG_SHA"
        ;;
      postgres)
        BASE_CHILD_SHA="$POSTGRES_ARM64_CHILD_SHA"
        BASE_CONFIG_SHA="$POSTGRES_ARM64_CONFIG_SHA"
        ;;
    esac
    TRIVY_EXPECTED_SHA="$ARM64_TRIVY_SHA"
    UMOCI_EXPECTED_SHA="$ARM64_UMOCI_SHA"
    # ARM64 is a rehearsal only until its signed r34 APKs can be pinned.
    readonly BUSYBOX_TO="1.37.0-r32"
    BUSYBOX_APK_SHA="$ARM64_BUSYBOX_APK_SHA"
    BUSYBOX_BINSH_APK_SHA="$ARM64_BUSYBOX_BINSH_APK_SHA"
    SSL_CLIENT_APK_SHA="$ARM64_SSL_CLIENT_APK_SHA"
    KRB5_PAYLOAD_SHA="80c985e3917a233e649fb135a615f55377bb7d739d76f07177e847ed1df031da"
    ;;
esac

BASE_CHILD_REF="${BASE_REPO}@sha256:${BASE_CHILD_SHA}"
BASE_INDEX_REF="${BASE_REPO}@sha256:${BASE_INDEX_SHA}"

# --- Read-only repository anchors -------------------------------------------
# The candidate is derived from the immutable BusyBox r31 predecessor child
# above. Production must be pinned to the approved BusyBox r32 successor index
# for the same repository; any other reference is rejected. The anchors are
# read, never written.
for anchor in "$COMPOSE_FILE" "$FRONTEND_DOCKERFILE" "$NGINX_CONF" "$PRODUCTION_IMAGES"; do
  [ -f "$anchor" ] || fail "missing read-only anchor: ${anchor#"$REPO_ROOT"/}"
done

PIN_PATTERN="^[[:space:]]*${PIN_KEYWORD}[[:space:]]+${BASE_REPO}:[A-Za-z0-9][A-Za-z0-9._-]*@sha256:${ACTIVE_INDEX_SHA}([[:space:]]+AS[[:space:]]+[A-Za-z0-9._-]+)?[[:space:]]*$"
[ "$(grep -cE "$PIN_PATTERN" "$PIN_SOURCE")" -eq 1 ] \
  || fail "pinned production reference for ${IMAGE_NAME} is not the approved active index digest in ${PIN_SOURCE#"$REPO_ROOT"/}"
PIN_LINE="$(grep -E "$PIN_PATTERN" "$PIN_SOURCE" | head -1)"
PINNED_REF="$(printf '%s\n' "$PIN_LINE" \
  | sed -E -e 's/^[[:space:]]*(FROM|image:)[[:space:]]+//' \
          -e 's/[[:space:]]+AS[[:space:]]+[^[:space:]]+[[:space:]]*$//' \
          -e 's/[[:space:]]+$//')"
case "$PINNED_REF" in
  "${BASE_REPO}":*@sha256:"${ACTIVE_INDEX_SHA}") ;;
  *) fail "pinned production reference is not ${BASE_REPO} pinned to the approved active index digest" ;;
esac
grep -Fq "'docker-compose.prod.yml'" "$PRODUCTION_IMAGES" \
  || fail "production image anchor no longer reads docker-compose.prod.yml"
grep -Fq "'frontend/Dockerfile'" "$PRODUCTION_IMAGES" \
  || fail "production image anchor no longer reads frontend/Dockerfile"
grep -Fq 'must be explicitly digest-pinned' "$PRODUCTION_IMAGES" \
  || fail "production image anchor no longer requires digest pinning"

ANCHOR_MODE="source-grep"
if command -v node >/dev/null 2>&1; then
  # Read-only cross-check against the canonical production image list.
  PINNED_IMAGES="$(node "$PRODUCTION_IMAGES" 2>/dev/null)" \
    || fail "unable to read the pinned production image list"
  printf '%s\n' "$PINNED_IMAGES" | grep -Fqx "$PINNED_REF" \
    || fail "pinned production image list does not contain the anchored reference"
  ANCHOR_MODE="production-images.mjs"
fi

# --- Optional publisher hand-off: destination contract -------------------
# Validated before any tool, engine or scanner precondition and before any
# cleanup trap exists, so a rejected destination can never be touched by this
# invocation. The contract is deliberately strict:
#
#   * the path must be absolute, canonical and free of ., .. and empty (//)
#     components;
#   * its parent must already exist, must be canonical (readlink -f resolves to
#     itself, so no ancestor is a symlink) and must be owned by the invoking
#     user;
#   * the parent must not be inside the repository working tree;
#   * the destination must NOT exist in any form.
#
# A destination that already exists is always rejected and is never created,
# modified, overwritten, descended into or cleaned by this invocation. That
# keeps a previously committed hand-off, a hand-off produced concurrently by
# another invocation, and any unrelated user data intact. #346 does not require
# accepting an existing empty directory: production and CI both pass a fresh
# path.
EXPORT_DIR=""
EXPORT_IMAGE_TAG=""
EXPORT_STAGE_DIR=""
EXPORT_STAGE_CREATED=0
EXPORT_READY=0
EXPORT_EXPOSED=0
EXPORT_ARCHIVE_SHA=""
if [ -n "${PTO_BUSYBOX_EXPORT_DIR:-}" ]; then
  case "$PTO_BUSYBOX_EXPORT_DIR" in
    /*) ;;
    *) fail "PTO_BUSYBOX_EXPORT_DIR must be an absolute path" ;;
  esac
  EXPORT_DIR="${PTO_BUSYBOX_EXPORT_DIR%/}"
  [ -n "$EXPORT_DIR" ] || fail "PTO_BUSYBOX_EXPORT_DIR must not be the filesystem root"
  case "$EXPORT_DIR" in
    *//*) fail "PTO_BUSYBOX_EXPORT_DIR must not contain empty path components" ;;
  esac
  case "/${EXPORT_DIR}/" in
    *"/../"*|*"/./"*) fail "PTO_BUSYBOX_EXPORT_DIR must not contain . or .. components" ;;
  esac
  EXPORT_PARENT="$(dirname -- "$EXPORT_DIR")"
  [ -d "$EXPORT_PARENT" ] || fail "PTO_BUSYBOX_EXPORT_DIR parent directory does not exist"
  [ ! -L "$EXPORT_PARENT" ] || fail "PTO_BUSYBOX_EXPORT_DIR parent directory must not be a symlink"
  EXPORT_PARENT_REAL="$(readlink -f -- "$EXPORT_PARENT")"
  [ "$EXPORT_PARENT_REAL" = "$EXPORT_PARENT" ] \
    || fail "PTO_BUSYBOX_EXPORT_DIR parent directory must be canonical (no symlinked ancestor)"
  [ "$(stat -c '%u' -- "$EXPORT_PARENT")" = "$(id -u)" ] \
    || fail "PTO_BUSYBOX_EXPORT_DIR parent directory must be owned by the invoking user"
  case "$EXPORT_PARENT" in
    "$REPO_ROOT"|"$REPO_ROOT"/*) fail "PTO_BUSYBOX_EXPORT_DIR must not be inside the repository working tree" ;;
  esac
  # The destination must not exist at all. This single rule is what makes the
  # commit a no-clobber directory rename and removes every need to clean
  # anything in the destination.
  [ ! -e "$EXPORT_DIR" ] || fail "PTO_BUSYBOX_EXPORT_DIR must not already exist; pass a fresh path"
  [ ! -L "$EXPORT_DIR" ] || fail "PTO_BUSYBOX_EXPORT_DIR must not already exist; pass a fresh path"
  EXPORT_BASENAME="$(basename -- "$EXPORT_DIR")"
  [ -n "$EXPORT_BASENAME" ] || fail "PTO_BUSYBOX_EXPORT_DIR must name a directory"
  EXPORT_IMAGE_TAG="pto-${IMAGE_NAME}-verified:${PLATFORM}"
fi

# --- Host, engine and scanner preconditions --------------------------------
for tool in sha256sum jq tar python3 mktemp stat find grep awk sed head id readlink tr seq sleep wc diff sort uname cut cp; do
  command -v "$tool" >/dev/null 2>&1 || fail "required tool not found: $tool"
done
[ -f "${SCRIPT_DIR}/archive_scan_rootfs.py" ] \
  || fail "missing helper: archive_scan_rootfs.py"

[ "$(uname -s)" = "Linux" ] || fail "verify-busybox.sh requires a Linux host"
[ "$(id -u)" -ne 0 ] || fail "run verification as an unprivileged user"
HOST_ARCH="$(normalize_arch "$(uname -m)" || true)"
[ "$HOST_ARCH" = "$PLATFORM" ] \
  || fail "host architecture is ${HOST_ARCH:-unknown}, not native ${PLATFORM}; no emulation is used"

ENGINE="${CONTAINER_ENGINE:-docker}"
case "$ENGINE" in
  docker|podman) ;;
  *) fail "CONTAINER_ENGINE must be docker or podman (got: $ENGINE)" ;;
esac
command -v "$ENGINE" >/dev/null 2>&1 || fail "container engine not found: $ENGINE"

# A local native engine only: no remote daemon, no emulation.
for endpoint_var in DOCKER_HOST CONTAINER_HOST; do
  endpoint="${!endpoint_var:-}"
  [ -n "$endpoint" ] || continue
  case "$endpoint" in
    unix://*|unix:*|fd://*) ;;
    *) fail "${endpoint_var} points at a non-local endpoint; a local native engine is required" ;;
  esac
done
[ -z "${DOCKER_CONTEXT:-}" ] || [ "${DOCKER_CONTEXT}" = "default" ] \
  || fail "DOCKER_CONTEXT selects a non-default context; a local native engine is required"

case "$ENGINE" in
  docker)
    BUILD_PULL_FLAG="--pull=false"
    ENGINE_ARCH="$(trim "$("$ENGINE" version --format '{{.Server.Arch}}' 2>/dev/null || true)")"
    ENGINE_OS="$(trim "$("$ENGINE" info --format '{{.OSType}}' 2>/dev/null || true)")"
    ;;
  podman)
    BUILD_PULL_FLAG="--pull=never"
    ENGINE_ARCH="$(trim "$("$ENGINE" info --format '{{.Host.Arch}}' 2>/dev/null || true)")"
    ENGINE_OS="$(trim "$("$ENGINE" info --format '{{.Host.OS}}' 2>/dev/null || true)")"
    ;;
esac
"$ENGINE" info >/dev/null 2>&1 || fail "local ${ENGINE} engine is not reachable"
ENGINE_ARCH="$(normalize_arch "$ENGINE_ARCH" || true)"
[ -n "$ENGINE_ARCH" ] || fail "unable to determine ${ENGINE} architecture"
[ "$ENGINE_ARCH" = "$PLATFORM" ] \
  || fail "${ENGINE} architecture is ${ENGINE_ARCH}, not native ${PLATFORM}; no emulation is used"
[ "$ENGINE_OS" = "linux" ] || fail "${ENGINE} must be a Linux engine"

[ -n "${TRIVY_BIN:-}" ] || fail "TRIVY_BIN is required (absolute path to a verified Trivy ${TRIVY_VERSION} binary)"
[[ "$TRIVY_BIN" = /* ]] || fail "TRIVY_BIN must be an absolute path"
[ -x "$TRIVY_BIN" ] || fail "TRIVY_BIN is not executable"
TRIVY_BIN="$(readlink -f -- "$TRIVY_BIN")"
[ "$(sha256sum -- "$TRIVY_BIN" | awk '{print $1}')" = "$TRIVY_EXPECTED_SHA" ] \
  || fail "TRIVY_BIN checksum does not match the verified Trivy ${TRIVY_VERSION} binary for ${PLATFORM}"
[ "$("$TRIVY_BIN" --version | awk '/^Version:/ {print $2; exit}')" = "$TRIVY_VERSION" ] \
  || fail "TRIVY_BIN is not Trivy ${TRIVY_VERSION}"

[ -n "${UMOCI_BIN:-}" ] || fail "UMOCI_BIN is required (absolute path to a verified Umoci ${UMOCI_VERSION} binary)"
[[ "$UMOCI_BIN" = /* ]] || fail "UMOCI_BIN must be an absolute path"
[ -x "$UMOCI_BIN" ] || fail "UMOCI_BIN is not executable"
UMOCI_BIN="$(readlink -f -- "$UMOCI_BIN")"
[ "$(sha256sum -- "$UMOCI_BIN" | awk '{print $1}')" = "$UMOCI_EXPECTED_SHA" ] \
  || fail "UMOCI_BIN checksum does not match the verified Umoci ${UMOCI_VERSION} binary for ${PLATFORM}"
[ "$("$UMOCI_BIN" --version | awk '/^umoci version/ {print $3; exit}')" = "$UMOCI_VERSION" ] \
  || fail "UMOCI_BIN is not Umoci ${UMOCI_VERSION}"

# --- Disposable runner scratch ---------------------------------------------
SCRATCH_ROOT="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
[ -d "$SCRATCH_ROOT" ] || fail "scratch root does not exist: ${SCRATCH_ROOT}"
SCRATCH="$(mktemp -d "${SCRATCH_ROOT%/}/pto-busybox-verify.XXXXXX")"
chmod 0700 "$SCRATCH"
RUN_ID="${SCRATCH##*.}"
LOGS="${SCRATCH}/logs"
BUILD_CONTEXT="${SCRATCH}/build-context"
REGISTRY_AUTH_DIR="${SCRATCH}/registry-auth"
TRIVY_CACHE="${SCRATCH}/trivy-cache"
TRIVY_HOME="${SCRATCH}/trivy-home"
TRIVY_TMP="${SCRATCH}/trivy-tmp"
TRIVY_WORK="${SCRATCH}/trivy-work"
IMAGE_TAG="pto-busybox-verify-${IMAGE_NAME}-${PLATFORM}:${RUN_ID}"
OWNED_CONTAINER_NAMES=()
OWNED_CONTAINER_IDS=()
OWNED_IMAGE_TAGS=()
OWNED_IMAGE_IDS=()

claim_container_name() {
  OWNED_CONTAINER_NAMES+=("$1")
}

capture_container_id() {
  local id
  id="$("$ENGINE" container inspect --format '{{.Id}}' "$1" 2>/dev/null || true)"
  [ -n "$id" ] && OWNED_CONTAINER_IDS+=("$id")
  return 0
}

claim_image_tag() {
  OWNED_IMAGE_TAGS+=("$1")
}

capture_image_id() {
  local id
  id="$("$ENGINE" image inspect --format '{{.Id}}' "$1" 2>/dev/null || true)"
  [ -n "$id" ] && OWNED_IMAGE_IDS+=("$id")
  return 0
}

# Only owned resources are removed, and only by name or tag: no prune, no
# removal of the pinned base caches, no shared-storage maintenance.
dispose_owned() {
  local name tag
  for name in "${OWNED_CONTAINER_NAMES[@]:-}"; do
    [ -n "$name" ] || continue
    # No containers in this proof attach shared volumes. -v removes any
    # anonymous volume the base image declares in the Docker engine.
    "$ENGINE" rm -f -v "$name" >/dev/null 2>&1 || true
  done
  for tag in "${OWNED_IMAGE_TAGS[@]:-}"; do
    [ -n "$tag" ] || continue
    "$ENGINE" image rm -f "$tag" >/dev/null 2>&1 || true
  done
}

# Absence is success; anything still resolvable is a disposal failure.
verify_disposal() {
  local name id tag containers images
  containers="$("$ENGINE" container ls -a --no-trunc --format '{{.ID}} {{.Names}}' 2>/dev/null)" \
    || fail "unable to verify disposal of owned containers"
  images="$("$ENGINE" image ls -a --no-trunc --format '{{.ID}} {{.Repository}}:{{.Tag}}' 2>/dev/null)" \
    || fail "unable to verify disposal of the owned test image"
  for name in "${OWNED_CONTAINER_NAMES[@]:-}"; do
    [ -n "$name" ] || continue
    if printf '%s\n' "$containers" | awk -v name="$name" '$2 == name { found=1 } END { exit !found }'; then
      fail "an owned test container was not disposed"
    fi
  done
  for id in "${OWNED_CONTAINER_IDS[@]:-}"; do
    [ -n "$id" ] || continue
    if printf '%s\n' "$containers" | awk -v id="${id#sha256:}" '
      { sub(/^sha256:/, "", $1) } $1 == id { found=1 } END { exit !found }'; then
      fail "an owned test container was not disposed"
    fi
  done
  for tag in "${OWNED_IMAGE_TAGS[@]:-}"; do
    [ -n "$tag" ] || continue
    if printf '%s\n' "$images" | awk -v tag="$tag" '
      $2 == tag || $2 == ("localhost/" tag) { found=1 } END { exit !found }'; then
      fail "the owned test image was not disposed"
    fi
  done
  for id in "${OWNED_IMAGE_IDS[@]:-}"; do
    [ -n "$id" ] || continue
    if printf '%s\n' "$images" | awk -v id="${id#sha256:}" '
      { sub(/^sha256:/, "", $1) } $1 == id { found=1 } END { exit !found }'; then
      fail "the owned test image was not disposed"
    fi
  done
  [ ! -e "$SCRATCH" ] || fail "owned scratch data was not disposed"
}

cleanup() {
  local rc=$?
  trap - EXIT
  dispose_owned
  if [ -n "${SCRATCH:-}" ]; then
    rm -rf -- "$SCRATCH" >/dev/null 2>&1 || true
  fi
  # Only a staging directory this invocation created with mktemp is removed.
  # The destination is never created, written, descended into or cleaned here:
  # a committed set stays intact, and a rejected or concurrently produced
  # destination is left exactly as it was found.
  if [ "${EXPORT_STAGE_CREATED:-0}" -eq 1 ] && [ -n "${EXPORT_STAGE_DIR:-}" ]; then
    rm -rf -- "$EXPORT_STAGE_DIR" >/dev/null 2>&1 || true
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -m 0700 "$LOGS" "$BUILD_CONTEXT" "$REGISTRY_AUTH_DIR" \
  "$TRIVY_CACHE" "$TRIVY_HOME" "$TRIVY_TMP" "$TRIVY_WORK"

# The optional job summary destination must live outside the disposable scratch.
JOB_SUMMARY=""
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  case "$GITHUB_STEP_SUMMARY" in
    /*) JOB_SUMMARY="$(readlink -m -- "$GITHUB_STEP_SUMMARY")" ;;
    *) fail "GITHUB_STEP_SUMMARY must be an absolute path" ;;
  esac
  case "$JOB_SUMMARY" in
    "$SCRATCH"|"$SCRATCH"/*) fail "GITHUB_STEP_SUMMARY must not be inside the disposable scratch directory" ;;
  esac
fi

# --- Optional publisher hand-off: scratch containment ---------------------
# The destination contract is validated earlier, before any precondition. Only
# the disposable scratch relationship remains to be checked here.
if [ -n "$EXPORT_DIR" ]; then
  case "$EXPORT_DIR" in
    "$SCRATCH"|"$SCRATCH"/*) fail "PTO_BUSYBOX_EXPORT_DIR must not be inside the disposable scratch directory" ;;
  esac
  case "$EXPORT_PARENT" in
    "$SCRATCH"|"$SCRATCH"/*) fail "PTO_BUSYBOX_EXPORT_DIR parent must not be inside the disposable scratch directory" ;;
  esac
fi


# Explicit empty registry auth: no user, CI or runner credential can be used.
printf '%s\n' '{"auths":{}}' > "${REGISTRY_AUTH_DIR}/config.json"
chmod 0600 "${REGISTRY_AUTH_DIR}/config.json"
export REGISTRY_AUTH_FILE="${REGISTRY_AUTH_DIR}/config.json"
export DOCKER_CONFIG="$REGISTRY_AUTH_DIR"

run_sh() {
  local ref="$1" script="$2"
  "$ENGINE" run --rm --network none --platform "linux/$PLATFORM" \
    --entrypoint sh "$ref" -eu -c "$script" 2>>"${LOGS}/engine.log"
}

# Resolve the single config blob referenced by a save archive manifest and hash
# its actual bytes. A local engine may report a manifest or index digest as
# .Id in some containerd-backed stores, so the config digest is proven from the
# archive bytes instead of from the engine's identity field. The referenced path
# must be a plain relative path inside the archive.
read_archive_config() {
  local archive="$1"
  ARCHIVE_CONFIG_FILE="$(tar -xOf "$archive" manifest.json 2>>"${LOGS}/tar.log" \
    | jq -er 'select(type == "array" and length == 1) | .[0].Config | strings | select(length > 0)' \
      2>>"${LOGS}/jq.log")" || return 1
  case "$ARCHIVE_CONFIG_FILE" in
    ''|null) return 1 ;;
  esac
  if ! printf '%s' "$ARCHIVE_CONFIG_FILE" | grep -Eq '^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$'; then
    return 1
  fi
  case "/${ARCHIVE_CONFIG_FILE}/" in
    *"/../"*|*"/./"*) return 1 ;;
  esac
  ARCHIVE_CONFIG_SHA="$(tar -xOf "$archive" "$ARCHIVE_CONFIG_FILE" 2>>"${LOGS}/tar.log" \
    | sha256sum | awk '{print $1}')" || return 1
  ARCHIVE_CONFIG_JSON="$(tar -xOf "$archive" "$ARCHIVE_CONFIG_FILE" 2>>"${LOGS}/tar.log")" || return 1
  printf '%s' "$ARCHIVE_CONFIG_JSON" | jq -e . >/dev/null 2>&1 || return 1
  return 0
}

printf 'verify-busybox: %s on native linux/%s (engine: %s)\n' "$IMAGE_NAME" "$PLATFORM" "$ENGINE"

# --- Immutable base child ---------------------------------------------------
printf 'verify-busybox: pulling immutable child digest and checking identity\n'
"$ENGINE" pull --platform "linux/$PLATFORM" "$BASE_CHILD_REF" >"${LOGS}/pull.log" 2>&1 \
  || fail "unable to pull the pinned immutable child image"

BASE_OS_ARCH="$("$ENGINE" image inspect --format '{{.Os}}/{{.Architecture}}' "$BASE_CHILD_REF" 2>/dev/null || true)"
[ "$BASE_OS_ARCH" = "linux/$PLATFORM" ] || fail "pulled child image is not linux/${PLATFORM}"
BASE_ENGINE_IMAGE_ID="$(normalize_id "$("$ENGINE" image inspect --format '{{.Id}}' "$BASE_CHILD_REF")")"
[ -n "${BASE_ENGINE_IMAGE_ID#sha256:}" ] || fail "unable to read the immutable child local engine image id"
"$ENGINE" image inspect --format '{{json .RepoDigests}}' "$BASE_CHILD_REF" 2>/dev/null \
  | grep -Fq "$BASE_CHILD_SHA" || fail "pulled child RepoDigests does not contain the pinned child digest"
BASE_CONFIG_JSON="$("$ENGINE" image inspect --format '{{json .Config}}' "$BASE_CHILD_REF")"
printf '%s' "$BASE_CONFIG_JSON" | jq -e . >/dev/null 2>&1 || fail "base image config is not valid JSON"

# Prove the pinned config digest from the actual config bytes of the save
# archive rather than from the engine's identity field.
BASE_ARCHIVE="${SCRATCH}/base-child.tar"
"$ENGINE" save --output "$BASE_ARCHIVE" "$BASE_CHILD_REF" >"${LOGS}/base-save.log" 2>&1 \
  || fail "unable to save the immutable child image for config verification"
read_archive_config "$BASE_ARCHIVE" \
  || fail "unable to read the immutable child archive config"
BASE_CONFIG_SHA_ACTUAL="$ARCHIVE_CONFIG_SHA"
[ "$BASE_CONFIG_SHA_ACTUAL" = "$BASE_CONFIG_SHA" ] \
  || fail "immutable child config bytes do not match the verified pinned config digest"
[ "$(printf '%s' "$ARCHIVE_CONFIG_JSON" | jq -r '.architecture // ""')" = "$PLATFORM" ] \
  || fail "immutable child archive config architecture is not ${PLATFORM}"
[ "$(printf '%s' "$ARCHIVE_CONFIG_JSON" | jq -r '.os // ""')" = "linux" ] \
  || fail "immutable child archive config OS is not linux"
rm -f -- "$BASE_ARCHIVE"

BASE_ALPINE="$(run_sh "$BASE_CHILD_REF" 'cat /etc/alpine-release')" \
  || fail "unable to read /etc/alpine-release from the immutable child"
BASE_WORLD="$(run_sh "$BASE_CHILD_REF" 'cat /etc/apk/world')" \
  || fail "unable to read /etc/apk/world from the immutable child"
BASE_INVENTORY="$(run_sh "$BASE_CHILD_REF" 'apk --no-network info -v 2>/dev/null' | LC_ALL=C sort)" \
  || fail "unable to read the package inventory of the immutable child"
BASE_REPOSITORIES="$(run_sh "$BASE_CHILD_REF" 'cat /etc/apk/repositories')" \
  || fail "unable to read the apk repositories of the immutable child"
BASE_KEYS="$(run_sh "$BASE_CHILD_REF" 'ls -1 /etc/apk/keys' | LC_ALL=C sort)" \
  || fail "unable to read the apk key set of the immutable child"
BASE_PACKAGE_COUNT="$(trim "$(run_sh "$BASE_CHILD_REF" 'apk --no-network info 2>/dev/null | wc -l')")" \
  || fail "unable to count the installed packages of the immutable child"

[ "$BASE_ALPINE" = "$ALPINE_VERSION" ] || fail "immutable child is not Alpine ${ALPINE_VERSION}"
[ -n "$BASE_INVENTORY" ] || fail "immutable child package inventory is empty"
[ -n "$BASE_REPOSITORIES" ] || fail "immutable child has no configured apk repository"
[ -n "$BASE_KEYS" ] || fail "immutable child has no apk trust root"
case "$BASE_PACKAGE_COUNT" in
  ''|*[!0-9]*) fail "immutable child package count is not numeric" ;;
esac
[ "$BASE_PACKAGE_COUNT" -gt 0 ] || fail "immutable child package count is zero"
for entry in "busybox-${BUSYBOX_FROM}" "busybox-binsh-${BUSYBOX_FROM}" "ssl_client-${BUSYBOX_FROM}"; do
  [ "$(printf '%s\n' "$BASE_INVENTORY" | grep -Fxc "$entry")" -eq 1 ] \
    || fail "immutable child inventory does not contain exactly one ${entry}"
done

# --- Candidate build: immutable child plus the signed busybox family --------
DOCKERFILE="${BUILD_CONTEXT}/Dockerfile"
cat > "$DOCKERFILE" <<'CANDIDATE_TEMPLATE'
# VERIFY-ONLY candidate. Generated by verify-busybox.sh; never published.
#
# The base is the immutable, digest-pinned child of the fixed BusyBox r31
# predecessor index. This block changes only the busybox family (busybox, busybox-binsh,
# ssl_client) from the signed Alpine v3.24 repositories already configured in
# the base. The APKs are checksum-pinned and signature-verified with the base's
# default keys BEFORE anything is installed, and the install itself is offline
# from those exact verified files: no repository, key, URL, --repository,
# --keys-dir or --allow-untrusted option is added and no package is re-resolved.
# apk fetch does not accept a version constraint, so the exact file names and
# SHA-256 digests below are what pin the release: a repository that stops
# resolving it fails the build closed.
#
# apk add rewrites the temporary /etc/apk/world constraints, so the original
# file is saved and restored byte-for-byte to preserve the image's top-level
# package intent; the restored world is re-checked with a simulated add.
FROM @BASE_CHILD_REF@

RUN set -eux; \
    install -d -m 0755 /tmp/pto-busybox-verify; \
    apk fetch --no-cache -o /tmp/pto-busybox-verify busybox busybox-binsh ssl_client; \
    cd /tmp/pto-busybox-verify; \
    test -f busybox-@BUSYBOX_TO@.apk; \
    test -f busybox-binsh-@BUSYBOX_TO@.apk; \
    test -f ssl_client-@BUSYBOX_TO@.apk; \
    test "$(ls -1 | wc -l)" -eq 3; \
    test "$(sha256sum busybox-@BUSYBOX_TO@.apk | awk '{print $1}')" = "@BUSYBOX_APK_SHA@"; \
    test "$(sha256sum busybox-binsh-@BUSYBOX_TO@.apk | awk '{print $1}')" = "@BUSYBOX_BINSH_APK_SHA@"; \
    test "$(sha256sum ssl_client-@BUSYBOX_TO@.apk | awk '{print $1}')" = "@SSL_CLIENT_APK_SHA@"; \
    apk verify busybox-@BUSYBOX_TO@.apk; \
    apk verify busybox-binsh-@BUSYBOX_TO@.apk; \
    apk verify ssl_client-@BUSYBOX_TO@.apk; \
    payload_sha="$(tar -xzOf busybox-@BUSYBOX_TO@.apk bin/busybox | sha256sum | awk '{print $1}')"; \
    world_sha="$(sha256sum /etc/apk/world | awk '{print $1}')"; \
    cp /etc/apk/world /tmp/pto-busybox-verify/world.orig; \
    apk --no-network add --upgrade /tmp/pto-busybox-verify/busybox-@BUSYBOX_TO@.apk /tmp/pto-busybox-verify/busybox-binsh-@BUSYBOX_TO@.apk /tmp/pto-busybox-verify/ssl_client-@BUSYBOX_TO@.apk; \
    cat /tmp/pto-busybox-verify/world.orig > /etc/apk/world; \
    test "$(sha256sum /etc/apk/world | awk '{print $1}')" = "$world_sha"; \
    apk --no-network add --simulate; \
    apk --no-network info -e 'busybox=@BUSYBOX_TO@' >/dev/null; \
    apk --no-network info -e 'busybox-binsh=@BUSYBOX_TO@' >/dev/null; \
    apk --no-network info -e 'ssl_client=@BUSYBOX_TO@' >/dev/null; \
    ! apk --no-network info -e 'busybox=@BUSYBOX_FROM@' >/dev/null 2>&1; \
    ! apk --no-network info -e 'busybox-binsh=@BUSYBOX_FROM@' >/dev/null 2>&1; \
    ! apk --no-network info -e 'ssl_client=@BUSYBOX_FROM@' >/dev/null 2>&1; \
    test "$(sha256sum /bin/busybox | awk '{print $1}')" = "$payload_sha"; \
    rm -rf /tmp/pto-busybox-verify
CANDIDATE_TEMPLATE
sed -i \
  -e "s|@BASE_CHILD_REF@|${BASE_CHILD_REF}|g" \
  -e "s|@BUSYBOX_FROM@|${BUSYBOX_FROM}|g" \
  -e "s|@BUSYBOX_TO@|${BUSYBOX_TO}|g" \
  -e "s|@BUSYBOX_APK_SHA@|${BUSYBOX_APK_SHA}|g" \
  -e "s|@BUSYBOX_BINSH_APK_SHA@|${BUSYBOX_BINSH_APK_SHA}|g" \
  -e "s|@SSL_CLIENT_APK_SHA@|${SSL_CLIENT_APK_SHA}|g" \
  "$DOCKERFILE"
if grep -Eq '@[A-Z_]+@' "$DOCKERFILE"; then
  fail "generated candidate Dockerfile still contains an unresolved placeholder"
fi

assert_candidate_dockerfile() {
  local body instructions run_body verify_line install_line world_save_line world_restore_line
  [ "$(find "$BUILD_CONTEXT" -mindepth 1 -maxdepth 1 | wc -l)" -eq 1 ] \
    || fail "build context must contain only the generated Dockerfile"
  [ "$(grep -cE '^[[:space:]]*FROM[[:space:]]' "$DOCKERFILE")" -eq 1 ] \
    || fail "candidate Dockerfile must contain exactly one FROM line"
  [ "$(grep -Fxc "FROM ${BASE_CHILD_REF}" "$DOCKERFILE")" -eq 1 ] \
    || fail "candidate Dockerfile FROM must be the exact immutable child digest"
  body="$(grep -Ev '^[[:space:]]*#' "$DOCKERFILE")"
  if printf '%s\n' "$body" | grep -Eq '^[[:space:]]*(COPY|ADD)[[:space:]]'; then
    fail "candidate Dockerfile must not COPY or ADD from a build context"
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
    }' | LC_ALL=C sort -u)"
  [ "$instructions" = "$(printf 'FROM\nRUN')" ] \
    || fail "candidate Dockerfile may only use FROM and RUN"
  for forbidden in '--allow-untrusted' '--keys-dir' '--repository' '--repositories-file'; do
    if printf '%s\n' "$body" | grep -Fq -- "$forbidden"; then
      fail "candidate Dockerfile must not use ${forbidden}"
    fi
  done
  if printf '%s\n' "$body" | grep -Eq -- '(^|[[:space:]])-X([[:space:]]|$)'; then
    fail "candidate Dockerfile must not add repositories"
  fi
  if printf '%s\n' "$body" | grep -Eqi -- 'https?://|git (clone|fetch)|curl|wget|npm (install|ci)'; then
    fail "candidate Dockerfile must not fetch from new sources"
  fi
  run_body="$(awk '/^RUN/ { running = 1 } running { print }' "$DOCKERFILE")"
  printf '%s\n' "$run_body" | grep -Fq 'apk fetch' \
    || fail "candidate Dockerfile must fetch the signed APKs"
  printf '%s\n' "$run_body" | grep -Fq 'sha256sum' \
    || fail "candidate Dockerfile must checksum the fetched APKs"
  for package in busybox busybox-binsh ssl_client; do
    printf '%s\n' "$run_body" | grep -Fq "apk verify ${package}-${BUSYBOX_TO}.apk" \
      || fail "candidate Dockerfile must verify the ${package} APK signature"
  done
  if printf '%s\n' "$run_body" | grep -Fq 'apk upgrade'; then
    fail "candidate Dockerfile must not re-resolve packages with apk upgrade"
  fi
  [ "$(printf '%s\n' "$run_body" | grep -c 'apk --no-network add --upgrade' || true)" -eq 1 ] \
    || fail "candidate Dockerfile must contain exactly one offline install of the verified APKs"
  printf '%s\n' "$run_body" | grep -Fq \
    "apk --no-network add --upgrade /tmp/pto-busybox-verify/busybox-${BUSYBOX_TO}.apk /tmp/pto-busybox-verify/busybox-binsh-${BUSYBOX_TO}.apk /tmp/pto-busybox-verify/ssl_client-${BUSYBOX_TO}.apk" \
    || fail "candidate Dockerfile must install exactly the three verified APK paths"
  install_line="$(printf '%s\n' "$run_body" | grep -n 'apk --no-network add --upgrade' | head -1 | cut -d: -f1 || true)"
  verify_line="$(printf '%s\n' "$run_body" | grep -n 'apk verify' | tail -1 | cut -d: -f1 || true)"
  world_save_line="$(printf '%s\n' "$run_body" | grep -n 'cp /etc/apk/world' | head -1 | cut -d: -f1 || true)"
  world_restore_line="$(printf '%s\n' "$run_body" | grep -n 'world.orig > /etc/apk/world' | head -1 | cut -d: -f1 || true)"
  case "${verify_line}:${install_line}:${world_save_line}:${world_restore_line}" in
    *[!0-9:]*|:*|*:|::*|*::*) fail "candidate Dockerfile offline install, verification or world restore step is missing" ;;
  esac
  [ "$verify_line" -lt "$install_line" ] \
    || fail "candidate Dockerfile must verify all signatures before installing"
  [ "$world_save_line" -lt "$install_line" ] \
    || fail "candidate Dockerfile must save /etc/apk/world before installing"
  [ "$world_restore_line" -gt "$install_line" ] \
    || fail "candidate Dockerfile must restore /etc/apk/world after installing"
  printf '%s\n' "$run_body" | grep -Fq 'apk --no-network add --simulate;' \
    || fail "candidate Dockerfile must re-check the restored world with a simulated add"
}

assert_candidate_dockerfile

# Retain the verified BusyBox block, including the exact child FROM, unchanged.
# Reuse the reviewed upstream builder and verify the inherited notices. The
# repository is never part of the build context. No intermediate push is needed.
if [ "$IMAGE_NAME" = postgres ]; then
  recipe="$REPO_ROOT/infra/postgres-image/Dockerfile"
  [ "$(sha256sum < "$recipe" | awk '{print $1}')" = "$GOSU_RECIPE_SHA" ] \
    || fail "unreviewed PostgreSQL gosu recipe"
  grep -Fqx "krb5-libs-$KRB5_FROM" <<<"$BASE_INVENTORY" || fail "unexpected predecessor krb5-libs"
  {
    printf 'FROM %s AS gosu-builder\n' "$BASE_CHILD_REF"
    sed -n '/^ENV GOSU_VERSION=/,/^ && \/out\/gosu --version$/p' "$recipe"
    cat <<'GOSU_PAYLOAD'
RUN set -eu; \
    notices=/usr/share/licenses/pto-postgres; \
    cmp /src/gosu/LICENSE "$notices/gosu-Apache-2.0.txt"; \
    cmp /go/pkg/mod/github.com/moby/sys/user@v0.4.1/LICENSE "$notices/moby-sys-user-Apache-2.0.txt"; \
    cmp /go/pkg/mod/golang.org/x/sys@v0.1.0/LICENSE "$notices/golang-x-sys-BSD-3-Clause.txt"; \
    cmp /go/pkg/mod/golang.org/x/sys@v0.1.0/PATENTS "$notices/golang-x-sys-PATENTS.txt"; \
    cmp /usr/lib/go/src/vendor/golang.org/x/sys/LICENSE "$notices/go-stdlib-BSD-3-Clause.txt"; \
    cmp /usr/lib/go/src/vendor/golang.org/x/sys/PATENTS "$notices/go-stdlib-PATENTS.txt"; \
    mkdir /payload; \
    install -D -m 0755 /out/gosu /payload/usr/local/bin/gosu; \
    install -D -m 0644 /out/gosu-buildinfo.txt /payload/usr/share/postgres-image/gosu-buildinfo.txt
GOSU_PAYLOAD
    cat "$DOCKERFILE"
    sed -n '/^# BEGIN verified Kerberos update$/,/^# END verified Kerberos update$/p' "$recipe"
    printf 'LABEL io.pto.postgres-image.go.version="go1.26.12"\n'
    printf 'LABEL org.opencontainers.image.description="PostgreSQL 16.16 Alpine 3.24.4 with signed upstream libxml2 2.13.9-r5, OpenSSL 3.5.10-r0 and gosu 1.20 rebuilt from exact source with Go 1.26.12"\n'
    printf 'COPY --from=gosu-builder /payload/ /\n'
  } > "$SCRATCH/postgres.Dockerfile"
  mv "$SCRATCH/postgres.Dockerfile" "$DOCKERFILE"
fi

printf 'verify-busybox: building disposable candidate from the immutable child\n'
if "$ENGINE" image inspect "$IMAGE_TAG" >/dev/null 2>&1; then
  fail "candidate image tag already exists on this runner: ${IMAGE_TAG}"
fi
claim_image_tag "$IMAGE_TAG"
"$ENGINE" build --no-cache "$BUILD_PULL_FLAG" --platform "linux/$PLATFORM" \
  --file "$DOCKERFILE" --tag "$IMAGE_TAG" "$BUILD_CONTEXT" >"${LOGS}/build.log" 2>&1 \
  || fail "candidate image build failed"
capture_image_id "$IMAGE_TAG"

# --- Candidate identity, runtime config and inventory ----------------------
CAND_OS_ARCH="$("$ENGINE" image inspect --format '{{.Os}}/{{.Architecture}}' "$IMAGE_TAG" 2>/dev/null || true)"
[ "$CAND_OS_ARCH" = "linux/$PLATFORM" ] || fail "candidate image is not linux/${PLATFORM}"
CAND_ENGINE_IMAGE_ID="$(normalize_id "$("$ENGINE" image inspect --format '{{.Id}}' "$IMAGE_TAG")")"
[ -n "${CAND_ENGINE_IMAGE_ID#sha256:}" ] || fail "unable to read the candidate local engine image id"
[ "$CAND_ENGINE_IMAGE_ID" != "$BASE_ENGINE_IMAGE_ID" ] \
  || fail "candidate local engine image id is identical to the immutable child"
CAND_CONFIG_JSON="$("$ENGINE" image inspect --format '{{json .Config}}' "$IMAGE_TAG")"
printf '%s' "$CAND_CONFIG_JSON" | jq -e . >/dev/null 2>&1 || fail "candidate image config is not valid JSON"

cfg() { printf '%s' "$1" | jq -cS "$2"; }
for field in Entrypoint Cmd Env ExposedPorts Healthcheck User WorkingDir Volumes StopSignal StopTimeout; do
  [ "$(cfg "$BASE_CONFIG_JSON" ".${field}")" = "$(cfg "$CAND_CONFIG_JSON" ".${field}")" ] \
    || fail "candidate runtime image configuration field ${field} changed from the immutable child"
done

# Only the PostgreSQL compiler and its description change. The engine may
# add its own build stamp (buildah records io.buildah.version).
BASE_LABELS="$(cfg "$BASE_CONFIG_JSON" '.Labels // {}')"
CAND_LABELS="$(cfg "$CAND_CONFIG_JSON" '.Labels // {}')"
if [ "$IMAGE_NAME" = postgres ]; then
  BASE_LABELS="$(jq -ce --arg revision "$GOSU_COMMIT" '
    select(."io.pto.postgres-image.gosu.commit" == $revision and
      ."io.pto.postgres-image.gosu.version" == "1.20" and
      ."io.pto.postgres-image.go.version" == "go1.26.11" and
      (."org.opencontainers.image.description" | endswith("Go 1.26.11"))) |
    ."io.pto.postgres-image.go.version" = "go1.26.12" |
    ."org.opencontainers.image.description" |= (rtrimstr("Go 1.26.11") + "Go 1.26.12")
  ' <<<"$BASE_LABELS")" || fail "unexpected predecessor gosu labels"
  [ "$(run_sh "$IMAGE_TAG" 'gosu --version')" = "1.20 (go1.26.12 on linux/$PLATFORM; gc)" ] \
    || fail "unexpected gosu binary or compiler"
  [ "$(run_sh "$IMAGE_TAG" 'gosu postgres id -u')" = 70 ] || fail "gosu postgres UID mismatch"
  [ "$(run_sh "$IMAGE_TAG" 'su-exec nobody id -u')" = 65534 ] || fail "su-exec nobody UID mismatch"
  info=$(run_sh "$IMAGE_TAG" 'cat /usr/share/postgres-image/gosu-buildinfo.txt')
  grep -Fq "vcs.revision=$GOSU_COMMIT" <<<"$info" && grep -Fq 'vcs.modified=false' <<<"$info" &&
    grep -Fq 'CGO_ENABLED=0' <<<"$info" && [ "$(awk 'NR == 1 {print $2}' <<<"$info")" = go1.26.12 ] \
    || fail "gosu build provenance mismatch"
fi
if ! printf '%s' "$CAND_LABELS" | jq -e --argjson base "$BASE_LABELS" '
    . as $candidate
    | [$base | to_entries[] | select(($candidate[.key] // null) != .value)] | length == 0
  ' >/dev/null 2>>"${LOGS}/jq.log"; then
  fail "candidate dropped or changed a label of the immutable child"
fi
EXTRA_LABELS="$(printf '%s' "$CAND_LABELS" | jq -r --argjson base "$BASE_LABELS" '
    [keys[] as $key | select(($base | has($key)) | not) | $key] | join(",")
  ' 2>>"${LOGS}/jq.log")"
case "$EXTRA_LABELS" in
  ''|io.buildah.version) ;;
  *) fail "candidate added unexpected image labels" ;;
esac

CAND_ALPINE="$(run_sh "$IMAGE_TAG" 'cat /etc/alpine-release')" \
  || fail "unable to read /etc/alpine-release from the candidate"
CAND_WORLD="$(run_sh "$IMAGE_TAG" 'cat /etc/apk/world')" \
  || fail "unable to read /etc/apk/world from the candidate"
CAND_INVENTORY="$(run_sh "$IMAGE_TAG" 'apk --no-network info -v 2>/dev/null' | LC_ALL=C sort)" \
  || fail "unable to read the candidate package inventory"
CAND_REPOSITORIES="$(run_sh "$IMAGE_TAG" 'cat /etc/apk/repositories')" \
  || fail "unable to read the candidate apk repositories"
CAND_KEYS="$(run_sh "$IMAGE_TAG" 'ls -1 /etc/apk/keys' | LC_ALL=C sort)" \
  || fail "unable to read the candidate apk key set"
CAND_PACKAGE_COUNT="$(trim "$(run_sh "$IMAGE_TAG" 'apk --no-network info 2>/dev/null | wc -l')")" \
  || fail "unable to count the candidate packages"

[ "$CAND_ALPINE" = "$ALPINE_VERSION" ] || fail "candidate is not Alpine ${ALPINE_VERSION}"
[ "$CAND_WORLD" = "$BASE_WORLD" ] || fail "candidate /etc/apk/world changed from the immutable child"
[ "$CAND_REPOSITORIES" = "$BASE_REPOSITORIES" ] || fail "candidate apk repositories changed from the immutable child"
[ "$CAND_KEYS" = "$BASE_KEYS" ] || fail "candidate apk key set changed from the immutable child"
[ "$CAND_PACKAGE_COUNT" = "$BASE_PACKAGE_COUNT" ] \
  || fail "candidate installed package count changed from the immutable child"

EXPECTED_CAND_INVENTORY="$(printf '%s\n' "$BASE_INVENTORY" | awk -v from="$BUSYBOX_FROM" -v to="$BUSYBOX_TO" \
  -v kind="$IMAGE_NAME" -v oldKrb="$KRB5_FROM" -v newKrb="$KRB5_TO" '
  $0 == "busybox-" from { print "busybox-" to; next }
  $0 == "busybox-binsh-" from { print "busybox-binsh-" to; next }
  $0 == "ssl_client-" from { print "ssl_client-" to; next }
  kind == "postgres" && $0 == "krb5-libs-" oldKrb { print "krb5-libs-" newKrb; next }
  { print }')"
[ "$CAND_INVENTORY" = "$EXPECTED_CAND_INVENTORY" ] \
  || fail "candidate inventory differs from the reviewed package updates"
DELTA_LINES="$(diff <(printf '%s\n' "$BASE_INVENTORY") <(printf '%s\n' "$CAND_INVENTORY") \
  | grep -cE '^[<>]' || true)"
expected_lines=6
if [ "$IMAGE_NAME" = postgres ]; then expected_lines=8; fi
[ "$DELTA_LINES" -eq "$expected_lines" ] || fail "unexpected package version delta"
for entry in "busybox-${BUSYBOX_TO}" "busybox-binsh-${BUSYBOX_TO}" "ssl_client-${BUSYBOX_TO}"; do
  [ "$(printf '%s\n' "$CAND_INVENTORY" | grep -Fxc "$entry")" -eq 1 ] \
    || fail "candidate inventory does not contain exactly one ${entry}"
done
for entry in "busybox-${BUSYBOX_FROM}" "busybox-binsh-${BUSYBOX_FROM}" "ssl_client-${BUSYBOX_FROM}"; do
  [ "$(printf '%s\n' "$CAND_INVENTORY" | grep -Fxc "$entry")" -eq 0 ] \
    || fail "candidate inventory still contains ${entry}"
done

case "$IMAGE_NAME" in
  nginx)
    CAND_RUNTIME_VERSION="$(trim "$(run_sh "$IMAGE_TAG" 'nginx -v 2>&1 | sed -n "s|.*nginx/||p"')")" \
      || fail "unable to read the candidate Nginx version"
    ;;
  postgres)
    CAND_RUNTIME_VERSION="$(trim "$(run_sh "$IMAGE_TAG" 'postgres --version | sed -n "s|.*PostgreSQL) ||p"')")" \
      || fail "unable to read the candidate PostgreSQL version"
    ;;
esac
[ "$CAND_RUNTIME_VERSION" = "$RUNTIME_VERSION" ] \
  || fail "candidate runtime version is not the pinned ${RUNTIME_VERSION}"

# --- Isolated runtime proof -------------------------------------------------
RUNTIME_CHECKS=""
if [ "$IMAGE_NAME" = "nginx" ]; then
  printf 'verify-busybox: running isolated nginx -t on the checked-in frontend/nginx.conf\n'
  NGINX_CONF_SHA="$(sha256sum -- "$NGINX_CONF" | awk '{print $1}')"
  cp -- "$NGINX_CONF" "${SCRATCH}/nginx.conf"
  chmod 0644 "${SCRATCH}/nginx.conf"
  [ "$(sha256sum -- "${SCRATCH}/nginx.conf" | awk '{print $1}')" = "$NGINX_CONF_SHA" ] \
    || fail "scratch copy of the checked-in nginx.conf changed"

  # The checked-in configuration proxies to the `backend` service name. The
  # container keeps --network none and publishes no port; the only resolution
  # available is the explicit loopback mapping below.
  nginx_conf_test() {
    local ref="$1"
    shift
    "$ENGINE" run --rm -i --network none --platform "linux/$PLATFORM" \
      "$@" \
      -e EXPECTED_CONF_SHA="$NGINX_CONF_SHA" \
      -v "${SCRATCH}/nginx.conf:/etc/nginx/conf.d/default.conf:ro,Z" \
      --entrypoint sh "$ref" -eu >"${LOGS}/nginx-test.log" 2>&1 <<'NGINX_CONFIG_TEST'
test "$(sha256sum /etc/nginx/conf.d/default.conf | awk '{print $1}')" = "$EXPECTED_CONF_SHA"
nginx -t
NGINX_CONFIG_TEST
  }

  if ! nginx_conf_test "$BASE_CHILD_REF" --add-host backend:127.0.0.1; then
    fail "nginx -t on the checked-in configuration failed in the immutable child"
  fi
  if ! nginx_conf_test "$IMAGE_TAG" --add-host backend:127.0.0.1; then
    fail "nginx -t on the checked-in configuration failed in the candidate"
  fi
  # Isolation proof: without the loopback mapping the upstream name must not
  # resolve, so a successful test would mean the container is not isolated.
  if nginx_conf_test "$IMAGE_TAG"; then
    fail "isolated nginx -t resolved the backend upstream; container isolation is not effective"
  fi
  grep -Fq 'host not found in upstream' "${LOGS}/nginx-test.log" \
    || fail "isolated nginx -t failed for an unexpected reason"
  RUNTIME_CHECKS="nginx -t on checked-in frontend/nginx.conf (sha256 ${NGINX_CONF_SHA}): pass in immutable child and candidate; isolated (--network none, no published ports, loopback backend mapping)"
else
  printf 'verify-busybox: running disposable original and rebuilt PostgreSQL containers\n'
  PG_BASE_CONTAINER="pto-busybox-verify-${IMAGE_NAME}-${PLATFORM}-${RUN_ID}-base"
  PG_CAND_CONTAINER="pto-busybox-verify-${IMAGE_NAME}-${PLATFORM}-${RUN_ID}-candidate"

  start_pg() {
    local name="$1" ref="$2"
    if "$ENGINE" container inspect "$name" >/dev/null 2>&1; then
      fail "container name already exists on this runner: ${name}"
    fi
    claim_container_name "$name"
    "$ENGINE" run -d --name "$name" --network none --platform "linux/$PLATFORM" \
      --tmpfs /var/lib/postgresql/data:rw,mode=1777 \
      -e POSTGRES_HOST_AUTH_METHOD=trust \
      -e PGDATA=/var/lib/postgresql/data \
      "$ref" postgres -c listen_addresses='' >"${LOGS}/pg-run.log" 2>&1 \
      || fail "unable to start a disposable PostgreSQL container"
    capture_container_id "$name"
  }

  pg_pid1_uid() {
    "$ENGINE" exec "$1" awk '/^Uid:/ {print $2; exit}' /proc/1/status 2>/dev/null || true
  }

  pg_pid1_comm() {
    "$ENGINE" exec "$1" cat /proc/1/comm 2>/dev/null || true
  }

  pg_ready() {
    [ "$(pg_pid1_uid "$1")" = "70" ] && [ "$(pg_pid1_comm "$1")" = "postgres" ] \
      && "$ENGINE" exec "$1" pg_isready -h /var/run/postgresql -U postgres >/dev/null 2>&1
  }

  wait_pg() {
    local name="$1" attempt
    # The official entrypoint may briefly serve from a temporary initdb
    # server; require the final postmaster and recheck before querying.
    for attempt in $(seq 1 60); do
      if pg_ready "$name"; then
        sleep 1
        if pg_ready "$name"; then
          return 0
        fi
      fi
      sleep 1
    done
    return 1
  }

  psql_at() {
    local name="$1" database="$2" query="$3"
    "$ENGINE" exec "$name" psql -h /var/run/postgresql -U postgres -d "$database" -Atc "$query" \
      2>>"${LOGS}/pg-query.log"
  }

  FIXTURE_QUERY="COPY (SELECT id, label, day, (xpath('/pto/day/text()', payload))[1]::text FROM pto_busybox_verify ORDER BY id) TO STDOUT"
  EXPECTED_ROWS="$(printf '1\talpha\t2026-12-01\t2026-12-01\n2\tbeta\t2026-12-02\t2026-12-02\n3\tgamma\t2026-12-03\t2026-12-03')"

  start_pg "$PG_BASE_CONTAINER" "$BASE_CHILD_REF"
  start_pg "$PG_CAND_CONTAINER" "$IMAGE_TAG"
  wait_pg "$PG_BASE_CONTAINER" || fail "disposable original PostgreSQL container did not become ready"
  wait_pg "$PG_CAND_CONTAINER" || fail "disposable rebuilt PostgreSQL container did not become ready"

  for name in "$PG_BASE_CONTAINER" "$PG_CAND_CONTAINER"; do
    [ "$(trim "$("$ENGINE" exec "$name" stat -f -c %T /var/lib/postgresql/data 2>/dev/null || true)")" = "tmpfs" ] \
      || fail "disposable PostgreSQL data directory is not an ephemeral tmpfs"
  done

  "$ENGINE" exec -i "$PG_BASE_CONTAINER" psql -h /var/run/postgresql -U postgres -d postgres \
    -v ON_ERROR_STOP=1 >"${LOGS}/pg-fixture.log" 2>&1 <<'FIXTURE_SQL' \
    || fail "unable to create the disposable fixture in the original image"
CREATE TABLE pto_busybox_verify (id integer PRIMARY KEY, label text NOT NULL, day date NOT NULL, payload xml NOT NULL);
INSERT INTO pto_busybox_verify VALUES
  (1, 'alpha', DATE '2026-12-01', xmlparse(document '<pto><day>2026-12-01</day></pto>')),
  (2, 'beta', DATE '2026-12-02', xmlparse(document '<pto><day>2026-12-02</day></pto>')),
  (3, 'gamma', DATE '2026-12-03', xmlparse(document '<pto><day>2026-12-03</day></pto>'));
FIXTURE_SQL

  BASE_ROWS="$(psql_at "$PG_BASE_CONTAINER" postgres "$FIXTURE_QUERY")" \
    || fail "unable to read the fixture rows from the original image"
  [ "$BASE_ROWS" = "$EXPECTED_ROWS" ] || fail "fixture rows in the original image do not match"
  [ "$(psql_at "$PG_BASE_CONTAINER" postgres "SELECT xmlparse(document '<pto><day>ok</day></pto>')")" \
    = "<pto><day>ok</day></pto>" ] || fail "xmlparse check failed in the original image"
  BASE_PG_VERSION="$(psql_at "$PG_BASE_CONTAINER" postgres 'SHOW server_version')" \
    || fail "unable to read the runtime database version from the original image"
  [ "$BASE_PG_VERSION" = "$POSTGRES_VERSION" ] \
    || fail "original image runtime database version is not ${POSTGRES_VERSION}"

  DUMP="${SCRATCH}/pto-busybox-verify.dump"
  "$ENGINE" exec "$PG_BASE_CONTAINER" pg_dump -h /var/run/postgresql -U postgres -Fc postgres \
    >"$DUMP" 2>>"${LOGS}/pg-dump.log" || fail "unable to dump the disposable fixture"
  chmod 0600 "$DUMP"
  [ -s "$DUMP" ] || fail "disposable fixture dump is empty"

  "$ENGINE" exec "$PG_CAND_CONTAINER" createdb -h /var/run/postgresql -U postgres restore_probe \
    >/dev/null 2>>"${LOGS}/pg-restore.log" || fail "unable to create the restore database in the rebuilt image"
  "$ENGINE" exec -i "$PG_CAND_CONTAINER" pg_restore -h /var/run/postgresql -U postgres -d restore_probe \
    <"$DUMP" >>"${LOGS}/pg-restore.log" 2>&1 \
    || fail "unable to restore the fixture into the rebuilt image"

  CAND_ROWS="$(psql_at "$PG_CAND_CONTAINER" restore_probe "$FIXTURE_QUERY")" \
    || fail "unable to read the restored fixture rows from the rebuilt image"
  [ "$CAND_ROWS" = "$EXPECTED_ROWS" ] || fail "restored fixture rows in the rebuilt image do not match"
  [ "$(psql_at "$PG_CAND_CONTAINER" restore_probe "SELECT xmlparse(document '<pto><day>ok</day></pto>')")" \
    = "<pto><day>ok</day></pto>" ] || fail "xmlparse check failed in the rebuilt image"
  [ "$(psql_at "$PG_CAND_CONTAINER" restore_probe "SELECT xpath('/pto/day/text()', '<pto><day>ok</day></pto>')")" \
    = "{ok}" ] || fail "xpath check failed in the rebuilt image"
  CAND_PG_VERSION="$(psql_at "$PG_CAND_CONTAINER" restore_probe 'SHOW server_version')" \
    || fail "unable to read the runtime database version from the rebuilt image"
  [ "$CAND_PG_VERSION" = "$BASE_PG_VERSION" ] \
    || fail "runtime database version differs between the original and rebuilt images"
  [ "$CAND_PG_VERSION" = "$POSTGRES_VERSION" ] \
    || fail "rebuilt image runtime database version is not ${POSTGRES_VERSION}"

  "$ENGINE" rm -f -v "$PG_BASE_CONTAINER" >/dev/null 2>&1 || fail "unable to dispose of the original database fixture"
  "$ENGINE" rm -f -v "$PG_CAND_CONTAINER" >/dev/null 2>&1 || fail "unable to dispose of the rebuilt database fixture"
  RUNTIME_CHECKS="disposable original and rebuilt PostgreSQL containers (--network none, tmpfs data, no published ports): fixture dump from original restored into the rebuilt image with exact row match; xmlparse/xpath ok; server_version ${CAND_PG_VERSION} in both"
fi

# --- Exact tested archive and unfiltered Trivy scan ------------------------
printf 'verify-busybox: saving the exact tested image and running the raw Trivy scan\n'
# When a publisher hand-off is requested the tested candidate is tagged with the
# publisher's own reference BEFORE the single save, so the archive consumed by
# the Trivy archive scan, the merged-filesystem reconstruction and the
# merged-filesystem secret scan is byte-for-byte the archive that is later
# published. No second archive is ever produced.
SAVE_REF="$IMAGE_TAG"
if [ -n "$EXPORT_DIR" ]; then
  if "$ENGINE" image inspect "$EXPORT_IMAGE_TAG" >/dev/null 2>&1; then
    fail "publisher image tag already exists on this runner: ${EXPORT_IMAGE_TAG}"
  fi
  claim_image_tag "$EXPORT_IMAGE_TAG"
  "$ENGINE" tag "$IMAGE_TAG" "$EXPORT_IMAGE_TAG" >"${LOGS}/export-tag.log" 2>&1 \
    || fail "unable to tag the tested candidate for the publisher hand-off"
  capture_image_id "$EXPORT_IMAGE_TAG"
  SAVE_REF="$EXPORT_IMAGE_TAG"
fi

ARCHIVE="${SCRATCH}/candidate.tar"
"$ENGINE" save --output "$ARCHIVE" "$SAVE_REF" >"${LOGS}/save.log" 2>&1 \
  || fail "unable to save the exact tested candidate image"
ARCHIVE_SHA="$(sha256sum -- "$ARCHIVE" | awk '{print $1}')"
read_archive_config "$ARCHIVE" || fail "unable to read the candidate archive config"
CAND_CONFIG_SHA="$ARCHIVE_CONFIG_SHA"
ARCHIVE_CONFIG="$ARCHIVE_CONFIG_JSON"
[ "$CAND_CONFIG_SHA" != "$BASE_CONFIG_SHA_ACTUAL" ] \
  || fail "candidate config bytes are identical to the immutable child"
[ "$(printf '%s' "$ARCHIVE_CONFIG" | jq -r '.architecture // ""')" = "$PLATFORM" ] \
  || fail "candidate archive config architecture is not ${PLATFORM}"
[ "$(printf '%s' "$ARCHIVE_CONFIG" | jq -r '.os // ""')" = "linux" ] \
  || fail "candidate archive config OS is not linux"
if [ -n "$EXPORT_DIR" ]; then
  # Docker writes the unqualified reference and the publisher loads it with
  # Docker, so the unqualified tag is required there. A rootless Podman engine
  # normalises a local unqualified tag with its own localhost/ prefix; that
  # normalisation is accepted for Podman only.
  ARCHIVE_REPO_TAGS="$(tar -xOf "$ARCHIVE" manifest.json | jq -r '[.[0].RepoTags[]?] | join("\n")')"
  case "$ARCHIVE_REPO_TAGS" in
    "$EXPORT_IMAGE_TAG") ;;
    "localhost/$EXPORT_IMAGE_TAG")
      [ "$ENGINE" = "podman" ] \
        || fail "Docker must write the unqualified publisher repository tag, got: ${ARCHIVE_REPO_TAGS}"
      ;;
    *) fail "tested archive must carry exactly the publisher repository tag" ;;
  esac
else
  [ "$(tar -xOf "$ARCHIVE" manifest.json | jq -r '[.[0].RepoTags[]?] | join("\n")' | grep -Fc "$IMAGE_TAG" || true)" -eq 1 ] \
    || fail "candidate archive is not tagged with the disposable candidate tag"
fi
for needle in "$SCRATCH" "$REPO_ROOT"; do
  if printf '%s' "$ARCHIVE_CONFIG" | grep -Fq "$needle"; then
    fail "candidate image metadata references a local runner path"
  fi
done
if [ -n "${HOME:-}" ] && [ "${#HOME}" -gt 1 ]; then
  if printf '%s' "$ARCHIVE_CONFIG" | grep -Fq "$HOME"; then
    fail "candidate image metadata references the runner home directory"
  fi
fi

SCAN_RAW="${SCRATCH}/trivy-raw.json"
# Scrubbed environment: no inherited ignore policy, status filter, VEX source,
# config file, proxy or scanner variable can alter the result. Filesystem and
# image-config secret scanning are both enabled and every severity is reported.
(
  cd "$TRIVY_WORK"
  env -i \
    PATH="/usr/local/bin:/usr/bin:/bin" \
    HOME="$TRIVY_HOME" \
    TMPDIR="$TRIVY_TMP" \
    LANG=C \
    LC_ALL=C \
    TZ=UTC \
    TRIVY_CACHE_DIR="$TRIVY_CACHE" \
    "$TRIVY_BIN" image --config '' --input "$ARCHIVE" --platform "linux/$PLATFORM" \
      --cache-dir "$TRIVY_CACHE" \
      --scanners vuln,secret --image-config-scanners secret --secret-config '' \
      --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL \
      --list-all-pkgs --ignore-unfixed=false --ignorefile '' --ignore-policy '' \
      --ignore-status '' --vex '' --skip-vex-repo-update \
      --exit-code 0 --no-progress \
      --format json --output "$SCAN_RAW" >"${LOGS}/trivy.log" 2>&1
) || fail "the Trivy scan did not complete"

[ -s "$SCAN_RAW" ] || fail "Trivy produced no raw report"
report_jq() { jq "$@" 2>>"${LOGS}/jq.log"; }
report_jq -e . "$SCAN_RAW" >/dev/null || fail "Trivy raw report is not valid JSON"

[ "$(report_jq -r '.SchemaVersion // ""' "$SCAN_RAW")" = "2" ] || fail "invalid Trivy schema version"
[ "$(report_jq -r '.ArtifactType // ""' "$SCAN_RAW")" = "container_image" ] \
  || fail "invalid Trivy artifact type"
[ "$(normalize_id "$(report_jq -r '.Metadata.ImageID // ""' "$SCAN_RAW")")" = "sha256:${CAND_CONFIG_SHA}" ] \
  || fail "raw scan image ID does not match the tested candidate config bytes"
[ "$(report_jq -r '.Metadata.OS.Name // ""' "$SCAN_RAW")" = "$ALPINE_VERSION" ] \
  || fail "raw scan OS inventory is not Alpine ${ALPINE_VERSION}"
report_jq -e '.Metadata.ImageConfig' "$SCAN_RAW" >/dev/null 2>&1 \
  || fail "raw scan is missing image config metadata"
[ "$(report_jq -r '.Metadata.ImageConfig.architecture // ""' "$SCAN_RAW")" = "$PLATFORM" ] \
  || fail "raw scan image architecture is not ${PLATFORM}"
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
' "$SCAN_RAW" >/dev/null \
  || fail "malformed vulnerability/secret entries, suppression or modified-findings structure, or scan errors"

[ "$(report_jq '[.Results[]? | select(.Class == "os-pkgs" and .Type == "alpine")] | length' "$SCAN_RAW")" -eq 1 ] \
  || fail "expected exactly one Alpine OS result"
SCAN_PKG_COUNT="$(report_jq '[.Results[]? | select(.Class == "os-pkgs") | .Packages[]?] | length' "$SCAN_RAW")"
[ "$SCAN_PKG_COUNT" -gt 0 ] || fail "raw scan reports no Alpine package evidence"
report_jq -r '[.Results[]? | select(.Class == "os-pkgs") | .Target] | join("\n")' "$SCAN_RAW" \
  | grep -Fq "(alpine $ALPINE_VERSION)" || fail "raw scan target does not identify Alpine ${ALPINE_VERSION}"

scan_pkg_version() {
  report_jq -r --arg name "$1" \
    '[.Results[]? | select(.Class == "os-pkgs") | .Packages[]? | select(.Name == $name) | .Version] | unique | join(",")' \
    "$SCAN_RAW"
}
for package in busybox busybox-binsh ssl_client; do
  [ "$(scan_pkg_version "$package")" = "$BUSYBOX_TO" ] \
    || fail "raw scan inventory does not report ${package} ${BUSYBOX_TO}"
done

# The whole Alpine name+version listing reported for the exact tested archive
# must equal the installed candidate inventory collected from the image.
SCAN_INVENTORY="$(report_jq -r '
  [.Results[]? | select(.Class == "os-pkgs") | .Packages[]? | "\(.Name)-\(.Version)"]
  | sort | join("\n")' "$SCAN_RAW")"
[ "$SCAN_INVENTORY" = "$CAND_INVENTORY" ] \
  || fail "raw scan package inventory does not match the installed candidate inventory"
[ "$SCAN_PKG_COUNT" -eq "$CAND_PACKAGE_COUNT" ] \
  || fail "raw scan package count does not match the installed candidate package count"
if [ "$IMAGE_NAME" = "postgres" ]; then
  [ "$(scan_pkg_version krb5-libs)" = "$KRB5_TO" ] || fail "raw krb5-libs version mismatch"
  GOSU_RESULTS="$(report_jq '[.Results[]? | select(.Target == "usr/local/bin/gosu" and .Class == "lang-pkgs" and .Type == "gobinary")] | length' "$SCAN_RAW")"
  [ "$GOSU_RESULTS" -eq 1 ] || fail "expected exactly one rebuilt gosu Go binary result"
  report_jq -e '
    [.Results[] | select(.Target == "usr/local/bin/gosu") | .Packages[] | [.Name,.Version]] | sort ==
    ([["github.com/tianon/gosu","v0.0.0-20261025094355-29b939aa5bd4"],
      ["stdlib","v1.26.12"],["github.com/moby/sys/user","v0.4.1"],["golang.org/x/sys","v0.1.0"]] | sort)
  ' "$SCAN_RAW" >/dev/null || fail "unexpected gosu archive dependency inventory"
fi

SEVERITY_JSON="$(report_jq -c '
  [.Results[]? | (.Vulnerabilities // [])[]]
  | group_by(.Severity)
  | map({key: .[0].Severity, value: length})
  | from_entries
' "$SCAN_RAW")"
printf '%s' "$SEVERITY_JSON" | jq -e . >/dev/null 2>&1 || fail "severity counts are not valid JSON"
BLOCKING_FIXABLE="$(report_jq '
  [.Results[]? | (.Vulnerabilities // [])[]
   | select((.Severity == "HIGH" or .Severity == "CRITICAL")
        and ((.FixedVersion // "") != ""))]
  | length
' "$SCAN_RAW")"
TOTAL_SECRETS="$(report_jq '[.Results[]? | (.Secrets // [])[]] | length' "$SCAN_RAW")"

DB_META="${TRIVY_CACHE}/db/metadata.json"
[ -s "$DB_META" ] || fail "Trivy vulnerability DB metadata is missing"
jq -e '.Version == 2 and (.UpdatedAt | type == "string" and length > 0)' "$DB_META" >/dev/null 2>&1 \
  || fail "Trivy vulnerability DB metadata is missing or malformed"

# --- Independent archive-derived merged-filesystem secret scan --------------
# Trivy skips filesystem secret scanning for layers it infers as an image base,
# so the merged candidate filesystem is reconstructed offline from the same
# already hashed candidate.tar bytes and scanned separately with `trivy rootfs`.
# No container is created and no engine export is used: a container runtime may
# overlay /etc/hosts and /etc/hostname before an export, which would replace
# inherited image bytes. The merge is delegated to the checksum-pinned official
# Open Containers Umoci unpacker, which applies ordered Docker/OCI whiteout and
# opaque semantics; the bundle is never executed. This covers the merged
# filesystem only; it makes no claim about files that were deleted in historical
# layers.
printf 'verify-busybox: reconstructing the merged filesystem from the tested archive and scanning it for secrets\n'
ARCHIVE_SCAN_ROOT="${SCRATCH}/archive-rootfs"
ARCHIVE_MERGE_WORK="${SCRATCH}/archive-merge"
ARCHIVE_MERGE_META="${SCRATCH}/archive-merge.json"
mkdir -m 0700 "$ARCHIVE_SCAN_ROOT" "$ARCHIVE_MERGE_WORK"
python3 -I "${SCRIPT_DIR}/archive_scan_rootfs.py" \
  --archive "$ARCHIVE" \
  --archive-sha256 "$ARCHIVE_SHA" \
  --config-sha256 "$CAND_CONFIG_SHA" \
  --platform "linux/${PLATFORM}" \
  --umoci "$UMOCI_BIN" \
  --umoci-sha256 "$UMOCI_EXPECTED_SHA" \
  --workdir "$ARCHIVE_MERGE_WORK" \
  --scan-root "$ARCHIVE_SCAN_ROOT" \
  --metadata "$ARCHIVE_MERGE_META" \
  --log "${LOGS}/archive-merge.log" \
  || fail "unable to reconstruct the merged filesystem from the tested archive"
[ -s "$ARCHIVE_MERGE_META" ] || fail "merged filesystem reconstruction produced no metadata"
MERGE_LAYERS="$(jq -er '.layers' "$ARCHIVE_MERGE_META" 2>>"${LOGS}/jq.log")" \
  || fail "merged filesystem metadata is invalid"
MERGE_REGULAR_FILES="$(jq -er '.regularFiles' "$ARCHIVE_MERGE_META" 2>>"${LOGS}/jq.log")" \
  || fail "merged filesystem metadata is invalid"
MERGE_LINKS="$(jq -er '.linksNotMaterialized' "$ARCHIVE_MERGE_META" 2>>"${LOGS}/jq.log")" \
  || fail "merged filesystem metadata is invalid"
case "${MERGE_LAYERS}:${MERGE_REGULAR_FILES}:${MERGE_LINKS}" in
  *[!0-9:]*) fail "merged filesystem metadata is not numeric" ;;
esac
[ "$MERGE_LAYERS" -ge 1 ] || fail "merged filesystem reconstruction reported no layers"
[ "$MERGE_REGULAR_FILES" -ge 1 ] || fail "merged filesystem reconstruction reported no regular files"
jq -e '.configShaVerified == true and .diffIdsVerified == true
       and .anchors.etcHosts == true and .anchors.etcHostname == true' \
  "$ARCHIVE_MERGE_META" >/dev/null 2>>"${LOGS}/jq.log" \
  || fail "archive-derived config, DiffID or inherited anchor verification did not pass"

# Inventory-aware binding: the reconstructed tree must be the tested candidate,
# with files inherited from the immutable child present as well.
for required in bin/busybox etc/alpine-release etc/apk/world etc/apk/repositories; do
  [ -f "${ARCHIVE_SCAN_ROOT}/${required}" ] \
    || fail "merged filesystem is missing an expected candidate file"
done
case "$IMAGE_NAME" in
  nginx)
    for required in usr/sbin/nginx docker-entrypoint.sh; do
      [ -f "${ARCHIVE_SCAN_ROOT}/${required}" ] \
        || fail "merged filesystem is missing an expected inherited base file"
    done
    ;;
  postgres)
    (
      cd "$ARCHIVE_SCAN_ROOT"
      printf '%s  %s\n' \
        "$KRB5_PAYLOAD_SHA" usr/lib/libkrb5.so.3.3 \
        a11085f3471c71bead67a61038d45cb60b306434ccaaaeef2f59ffb4b474077e usr/share/licenses/pto-postgres/krb5-NOTICE.txt \
        c4ab82b506f53b97e7bf7ee2b71152da792e0d5578da4089ed17b4dd8798aedf usr/share/licenses/pto-postgres/krb5-GSSAPI-LICENSE.txt | sha256sum --strict -c -
    ) || fail "merged Kerberos library or notice mismatch"
    for required in usr/local/bin/gosu usr/local/bin/postgres; do
      [ -f "${ARCHIVE_SCAN_ROOT}/${required}" ] \
        || fail "merged filesystem is missing an expected inherited base file"
    done
    ;;
esac
MERGED_ALPINE="$(tr -d '\r\n' <"${ARCHIVE_SCAN_ROOT}/etc/alpine-release")"
[ "$MERGED_ALPINE" = "$ALPINE_VERSION" ] || fail "merged filesystem is not Alpine ${ALPINE_VERSION}"
IMAGE_BUSYBOX_SHA="$(run_sh "$IMAGE_TAG" 'sha256sum /bin/busybox' | awk '{print $1}')" \
  || fail "unable to read the candidate busybox payload digest"
MERGED_BUSYBOX_SHA="$(sha256sum -- "${ARCHIVE_SCAN_ROOT}/bin/busybox" | awk '{print $1}')"
[ "$MERGED_BUSYBOX_SHA" = "$IMAGE_BUSYBOX_SHA" ] \
  || fail "merged filesystem busybox payload does not match the tested image"
BASE_WORLD_SHA="$(run_sh "$BASE_CHILD_REF" 'sha256sum /etc/apk/world' | awk '{print $1}')" \
  || fail "unable to read the immutable child apk world digest"
MERGED_WORLD_SHA="$(sha256sum -- "${ARCHIVE_SCAN_ROOT}/etc/apk/world" | awk '{print $1}')"
[ "$MERGED_WORLD_SHA" = "$BASE_WORLD_SHA" ] \
  || fail "merged filesystem apk world does not match the verified immutable child"
[ -z "$(find "$ARCHIVE_SCAN_ROOT" -type l -print -quit)" ] \
  || fail "merged filesystem scan tree contains a link"

ROOTFS_RAW="${SCRATCH}/trivy-rootfs-raw.json"
(
  cd "$TRIVY_WORK"
  env -i \
    PATH="/usr/local/bin:/usr/bin:/bin" \
    HOME="$TRIVY_HOME" \
    TMPDIR="$TRIVY_TMP" \
    LANG=C \
    LC_ALL=C \
    TZ=UTC \
    TRIVY_CACHE_DIR="$TRIVY_CACHE" \
    "$TRIVY_BIN" rootfs --config '' --cache-dir "$TRIVY_CACHE" \
      --scanners secret --secret-config '' \
      --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL \
      --ignorefile '' --ignore-policy '' --ignore-status '' --vex '' --skip-vex-repo-update \
      --exit-code 0 --no-progress \
      --format json --output "$ROOTFS_RAW" "$ARCHIVE_SCAN_ROOT" >"${LOGS}/trivy-rootfs.log" 2>&1
) || fail "the merged filesystem secret scan did not complete"

[ -s "$ROOTFS_RAW" ] || fail "Trivy produced no merged filesystem report"
report_jq -e . "$ROOTFS_RAW" >/dev/null || fail "Trivy merged filesystem report is not valid JSON"
[ "$(report_jq -r '.SchemaVersion // ""' "$ROOTFS_RAW")" = "2" ] \
  || fail "invalid merged filesystem scan schema version"
[ "$(report_jq -r '.ArtifactType // ""' "$ROOTFS_RAW")" = "filesystem" ] \
  || fail "invalid merged filesystem scan artifact type"
# An empty result set may omit Results; malformed results, suppression
# structure or scan errors are not accepted.
report_jq -e '
  def known_severity: ["UNKNOWN","LOW","MEDIUM","HIGH","CRITICAL"];
  def suppression_keys: ["Suppressed","Suppressions","Suppression","Ignored","Ignore","IgnoredVulnerabilities","Exceptions","Exception","Excluded","Skipped"];
  def has_suppression: . as $object | any(suppression_keys[] as $key | $object | has($key));
  def bad_secret:
    (type != "object") or
    ((.RuleID | type) != "string") or ((.RuleID | length) == 0) or
    ((.Severity | type) != "string") or
    (.Severity as $severity | (known_severity | index($severity)) == null) or
    has_suppression;
  (if has("Results") then (.Results | type == "array") else true end) and
  (if has("ExperimentalModifiedFindings") then false else true end) and
  ([.Results[]? | select((.Error? // "") != "")] | length == 0) and
  ([.Results[]? | select(has_suppression)] | length == 0) and
  ([.Results[]? | select(has("ExperimentalModifiedFindings"))] | length == 0) and
  ([.Metadata? // {} | select(has_suppression)] | length == 0) and
  ([.Results[]? | select(has("Secrets") and ((.Secrets | type) != "array"))] | length == 0) and
  ([.Results[]? | (.Secrets // [])[] | select(bad_secret)] | length == 0)
' "$ROOTFS_RAW" >/dev/null \
  || fail "malformed merged filesystem secret entries, suppression structure, or scan errors"
ROOTFS_SECRETS="$(report_jq '[.Results[]? | (.Secrets // [])[]] | length' "$ROOTFS_RAW")"
COMBINED_SECRETS=$((TOTAL_SECRETS + ROOTFS_SECRETS))

if [ "$BLOCKING_FIXABLE" -ne 0 ] || [ "$TOTAL_SECRETS" -ne 0 ] || [ "$ROOTFS_SECRETS" -ne 0 ]; then
  printf 'ERROR: blocking scan result: fixable HIGH/CRITICAL=%s, archive secret findings=%s, merged filesystem secret findings=%s\n' \
    "$BLOCKING_FIXABLE" "$TOTAL_SECRETS" "$ROOTFS_SECRETS" >&2
  printf 'Raw scan evidence is private to the runner and is not output or uploaded.\n' >&2
  exit 1
fi

# --- Optional publisher hand-off (staged; not yet exposed) -----------------
# Nothing is written into the destination here. The scanned archive is copied
# into a staging directory beside the destination, every publisher contract
# check runs against the staged files, and the destination is only populated
# after the owned resources have been disposed.
EXPORT_READY=0
if [ -n "$EXPORT_DIR" ]; then
  printf 'verify-busybox: staging the scanned archive for the controlled publisher\n'
  # The archive consumed by the Trivy archive scan, the merged-filesystem
  # reconstruction and the merged-filesystem secret scan must be byte-identical
  # to the archive that is handed off.
  [ "$(sha256sum -- "$ARCHIVE" | awk '{print $1}')" = "$ARCHIVE_SHA" ] \
    || fail "the scanned archive changed after scanning"
  # A private mktemp sibling inside the destination's parent: mktemp guarantees
  # this invocation created it, so the failure trap can only ever remove a
  # directory it owns. The parent is the destination's parent, so the commit
  # below is a same-filesystem rename.
  EXPORT_STAGE_DIR="$(mktemp -d "${EXPORT_PARENT}/.${EXPORT_BASENAME}.pto-export-staging.XXXXXX")" \
    || fail "unable to create a private publisher hand-off staging directory"
  EXPORT_STAGE_CREATED=1
  [ -d "$EXPORT_STAGE_DIR" ] || fail "the publisher hand-off staging path is not a directory"
  [ ! -L "$EXPORT_STAGE_DIR" ] || fail "the publisher hand-off staging path must not be a symlink"
  [ "$(stat -c '%u' -- "$EXPORT_STAGE_DIR")" = "$(id -u)" ] \
    || fail "publisher hand-off staging directory is not owned by the invoking user"
  cp -- "$ARCHIVE" "${EXPORT_STAGE_DIR}/image.tar" \
    || fail "unable to stage the scanned archive"
  [ "$(sha256sum -- "${EXPORT_STAGE_DIR}/image.tar" | awk '{print $1}')" = "$ARCHIVE_SHA" ] \
    || fail "staged archive does not match the scanned archive"
  ( cd "$EXPORT_STAGE_DIR" && sha256sum image.tar > SHA256SUMS && sha256sum -c SHA256SUMS >/dev/null ) \
    || fail "unable to write the staged SHA256SUMS"

  VERSION_SCRIPT="$(cat <<'VERSION_CHECK'
set -eu
printf 'alpine=%s\n' "$(cat /etc/alpine-release)"
printf 'openssl=%s\n' "$(apk --no-network info -v 2>/dev/null | sed -n 's/^libcrypto3-//p' | head -1)"
printf 'busybox=%s\n' "$(apk --no-network info -v 2>/dev/null | sed -n 's/^busybox-//p' | head -1)"
printf 'libxml2=%s\n' "$(apk --no-network info -v 2>/dev/null | sed -n 's/^libxml2-//p' | head -1)"
if command -v nginx >/dev/null 2>&1; then
  printf 'runtime=%s\n' "$(nginx -v 2>&1 | sed -n 's|.*nginx/||p')"
else
  printf 'runtime=%s\n' "$(postgres --version | awk '{print $3}')"
fi
if command -v gosu >/dev/null 2>&1; then
  printf 'gosu=%s\n' "$(gosu --version | awk '{print $1}')"
  printf 'go=%s\n' "$(gosu --version | sed -n 's/.*(\(go[0-9][^ ]*\) .*/\1/p')"
fi
VERSION_CHECK
)"
  VERSION_OUT="$(run_sh "$IMAGE_TAG" "$VERSION_SCRIPT")" \
    || fail "unable to read publisher version metadata from the tested candidate"
  EXPORT_ALPINE=""; EXPORT_OPENSSL=""; EXPORT_BUSYBOX=""; EXPORT_LIBXML2=""
  EXPORT_RUNTIME=""; EXPORT_GOSU=""; EXPORT_GO=""
  while IFS='=' read -r key value; do
    case "$key" in
      alpine) EXPORT_ALPINE="$value" ;;
      openssl) EXPORT_OPENSSL="$value" ;;
      busybox) EXPORT_BUSYBOX="$value" ;;
      libxml2) EXPORT_LIBXML2="$value" ;;
      runtime) EXPORT_RUNTIME="$value" ;;
      gosu) EXPORT_GOSU="$value" ;;
      go) EXPORT_GO="$value" ;;
      *) fail "unexpected publisher version metadata key: ${key}" ;;
    esac
  done <<EOF
$VERSION_OUT
EOF
  [ "$EXPORT_ALPINE" = "$ALPINE_VERSION" ] || fail "publisher hand-off Alpine version is not ${ALPINE_VERSION}"
  [ "$EXPORT_RUNTIME" = "$RUNTIME_VERSION" ] || fail "publisher hand-off runtime version is not ${RUNTIME_VERSION}"
  [ "$EXPORT_BUSYBOX" = "$BUSYBOX_TO" ] || fail "publisher hand-off busybox version is not ${BUSYBOX_TO}"
  [ -n "$EXPORT_OPENSSL" ] || fail "publisher hand-off OpenSSL version is empty"

  EXPORT_VERSIONS_JSON="$(jq -n --arg alpine "$EXPORT_ALPINE" --arg name "$IMAGE_NAME" \
    --arg krb5 "$(scan_pkg_version krb5-libs)" \
    --arg runtime "$EXPORT_RUNTIME" --arg openssl "$EXPORT_OPENSSL" \
    --arg busybox "$EXPORT_BUSYBOX" --arg libxml2 "$EXPORT_LIBXML2" \
    --arg gosu "$EXPORT_GOSU" --arg go "$EXPORT_GO" \
    '{alpine: $alpine} + {($name): $runtime} + {openssl: $openssl} + {busybox: $busybox}
     + (if $libxml2 == "" then {} else {libxml2: $libxml2} end)
     + (if $gosu == "" then {} else {gosu: $gosu, go: $go, krb5Libs: $krb5} end)')"
  printf '%s' "$EXPORT_VERSIONS_JSON" | jq -e . >/dev/null 2>&1 \
    || fail "publisher hand-off version metadata is not valid JSON"

  EXPORT_DB_UPDATED="$(jq -r '.UpdatedAt' "$DB_META" 2>>"${LOGS}/jq.log")" \
    || fail "unable to read the Trivy vulnerability database timestamp"
  EXPORT_HIGH_SECRETS="$(report_jq '
    [.Results[]? | (.Secrets // [])[] | select(.Severity == "HIGH" or .Severity == "CRITICAL")]
    | length' "$SCAN_RAW")"

  jq -n \
    --arg status "passed" \
    --arg platform "linux/$PLATFORM" \
    --arg nativeArch "$PLATFORM" \
    --arg baseRef "$BASE_INDEX_REF" \
    --arg baseImageID "$BASE_ENGINE_IMAGE_ID" \
    --arg imageTag "$EXPORT_IMAGE_TAG" \
    --arg imageConfigID "sha256:${CAND_CONFIG_SHA}" \
    --arg archive "image.tar" \
    --arg archiveSha256 "$ARCHIVE_SHA" \
    --arg trivyVersion "$TRIVY_VERSION" \
    --arg trivySha256 "$TRIVY_EXPECTED_SHA" \
    --arg dbUpdated "$EXPORT_DB_UPDATED" \
    --arg umociVersion "$UMOCI_VERSION" \
    --arg baseIndexDigest "sha256:${BASE_INDEX_SHA}" \
    --arg activeProductionRef "$PINNED_REF" \
    --arg baseChildDigest "sha256:${BASE_CHILD_SHA}" \
    --arg baseConfigDigest "sha256:${BASE_CONFIG_SHA_ACTUAL}" \
    --arg busyboxFrom "$BUSYBOX_FROM" \
    --arg busyboxTo "$BUSYBOX_TO" \
    --argjson versions "$EXPORT_VERSIONS_JSON" \
    --argjson severityCounts "$SEVERITY_JSON" \
    --argjson blockingFixable "$BLOCKING_FIXABLE" \
    --argjson highCriticalSecrets "$EXPORT_HIGH_SECRETS" \
    --argjson totalSecrets "$TOTAL_SECRETS" \
    --argjson rootfsSecrets "$ROOTFS_SECRETS" \
    '{
      status: $status,
      nativeArchitecture: {verified: true, arch: $nativeArch, platform: $platform},
      base: {reference: $baseRef, imageID: $baseImageID},
      image: {tag: $imageTag, configID: $imageConfigID, archive: $archive, archiveSha256: $archiveSha256},
      versions: $versions,
      source: {
        kind: ("busybox-" + ($busyboxTo | split("-")[1])),
        derivedFrom: "pinned production image immutable child",
        baseIndexDigest: $baseIndexDigest,
        activeProductionReference: $activeProductionRef,
        baseChildDigest: $baseChildDigest,
        baseConfigDigest: $baseConfigDigest,
        busyboxFrom: $busyboxFrom,
        busyboxTo: $busyboxTo
      },
      scan: {
        tool: "trivy",
        version: $trivyVersion,
        binarySha256: $trivySha256,
        databaseUpdatedAt: $dbUpdated,
        rawEvidenceRetainedInRunnerTemp: false,
        ignoreFile: false,
        ignoreUnfixed: false,
        allSeverities: true,
        scanners: ["vuln", "secret"],
        imageConfigSecrets: true,
        severityCounts: $severityCounts,
        blockingFixableHighCritical: $blockingFixable,
        secretFindings: $totalSecrets,
        highCriticalSecrets: $highCriticalSecrets,
        mergedFilesystemSecretFindings: $rootfsSecrets,
        mergedFilesystemSecretScan: {
          tool: "trivy rootfs --scanners secret",
          unpacker: ("umoci " + $umociVersion),
          archiveDerived: true
        }
      },
      policy: {status: "passed", fixedHighCriticalBlocking: false, secretFindingsBlockingAtAnySeverity: true}
    }' > "${EXPORT_STAGE_DIR}/verification.json"

  # Verify the exact local inputs. The publisher separately requires r34 on
  # both platforms, even when a rehearsal still uses an earlier signed pin.
  jq -e --arg arch "$PLATFORM" --arg tag "$EXPORT_IMAGE_TAG" \
    --arg busybox "$BUSYBOX_TO" --arg sha "$ARCHIVE_SHA" --arg kind "$IMAGE_NAME" --arg version "$RUNTIME_VERSION" '
    .status == "passed" and .nativeArchitecture.verified == true and
    .nativeArchitecture.arch == $arch and .nativeArchitecture.platform == ("linux/" + $arch) and
    .image.tag == $tag and .image.archive == "image.tar" and .image.archiveSha256 == $sha and
    .versions.busybox == $busybox and .source.busyboxTo == $busybox and
    .source.kind == ("busybox-" + ($busybox | split("-")[1])) and
    .scan.mergedFilesystemSecretFindings == 0 and .scan.mergedFilesystemSecretScan.archiveDerived == true and
    .versions[$kind] == $version and .versions.openssl == "3.5.10-r0" and
    ($kind != "postgres" or (.versions.libxml2 == "2.13.9-r5" and
      .versions.krb5Libs == "1.22.4-r0" and .versions.gosu == "1.20" and .versions.go == "go1.26.12")) and
    .scan.tool == "trivy" and .scan.version == "0.76.2" and
    .scan.ignoreFile == false and .scan.ignoreUnfixed == false and .scan.allSeverities == true and
    .scan.scanners == ["vuln", "secret"] and .scan.blockingFixableHighCritical == 0 and
    .scan.imageConfigSecrets == true and .scan.secretFindings == 0 and
    .policy.secretFindingsBlockingAtAnySeverity == true
  ' "${EXPORT_STAGE_DIR}/verification.json" >/dev/null 2>>"${LOGS}/jq.log" \
    || fail "staged verification.json does not match the tested candidate"

  [ "$(find "$EXPORT_STAGE_DIR" -mindepth 1 -maxdepth 1 | wc -l)" -eq 3 ] \
    || fail "staged hand-off must contain exactly image.tar, SHA256SUMS and verification.json"
  for required in image.tar SHA256SUMS verification.json; do
    [ -s "${EXPORT_STAGE_DIR}/${required}" ] || fail "staged hand-off is missing ${required}"
  done
  EXPORT_READY=1
  EXPORT_NOTE="local publisher-contract archive staged and verified (image.tar, SHA256SUMS, verification.json); no registry login, push or registry tag"
else
  EXPORT_NOTE="none (no registry login, push, registry tag, image/archive/report upload; no production or development database touched)"
fi

# --- Disposal of owned resources -------------------------------------------
# Every owned container, the disposable test image and the scratch evidence are
# removed and their absence is verified before any PASS claim is printed.
printf 'verify-busybox: disposing owned containers, test image and scratch evidence\n'
dispose_owned

# Prove the staged archive is self-contained. The owned candidate and publisher
# tags have just been disposed, so this load cannot be satisfied by layers that
# are still present from the build. This runs before the scratch directory is
# removed so the engine log destination still exists; nothing is exposed yet.
if [ "$EXPORT_READY" -eq 1 ]; then
  "$ENGINE" load --input "${EXPORT_STAGE_DIR}/image.tar" >"${LOGS}/export-load.log" 2>&1 \
    || fail "unable to load the staged publisher hand-off archive"
  LOADED_ID="$(normalize_id "$("$ENGINE" image inspect --format '{{.Id}}' "$EXPORT_IMAGE_TAG" 2>/dev/null || true)")"
  [ "$LOADED_ID" = "sha256:${CAND_CONFIG_SHA}" ] \
    || fail "loaded hand-off image id does not match the tested candidate config bytes"
  [ "$("$ENGINE" image inspect --format '{{.Os}}/{{.Architecture}}' "$EXPORT_IMAGE_TAG" 2>/dev/null || true)" \
      = "linux/$PLATFORM" ] \
    || fail "loaded hand-off image is not linux/${PLATFORM}"
  "$ENGINE" image rm -f "$EXPORT_IMAGE_TAG" >"${LOGS}/export-load-rm.log" 2>&1 || true
  if "$ENGINE" image inspect "$EXPORT_IMAGE_TAG" >/dev/null 2>&1; then
    fail "the loaded hand-off image was not disposed"
  fi
fi

rm -rf -- "$SCRATCH"
verify_disposal
OWNED_CONTAINER_COUNT="${#OWNED_CONTAINER_NAMES[@]}"
OWNED_IMAGE_COUNT="${#OWNED_IMAGE_TAGS[@]}"

# --- Expose the completed publisher hand-off ------------------------------
# Only now, after every check has passed and every owned resource and the
# scratch evidence have been disposed and verified absent, are the verified
# files moved into the destination.
if [ "$EXPORT_READY" -eq 1 ]; then
  printf 'verify-busybox: committing the verified hand-off with one no-clobber rename\n'
  # Commit point. Everything before this is staging; from here on the set is
  # complete and is never modified or removed by this invocation.
  #
  # The destination must still be absent. This script never creates, writes,
  # descends into or cleans the destination: the whole verified set appears in
  # one same-filesystem, no-clobber directory rename, so an incomplete set is
  # never visible and a destination produced by another invocation is never
  # overwritten.
  [ ! -e "$EXPORT_DIR" ] && [ ! -L "$EXPORT_DIR" ] \
    || fail "the destination appeared before the commit; nothing was modified"
  EXPORT_STAGE_ID="$(stat -c '%d:%i' -- "$EXPORT_STAGE_DIR")"
  # --no-clobber refuses to replace anything; -T prevents moving *into* an
  # existing directory.
  mv --no-clobber -T -- "$EXPORT_STAGE_DIR" "$EXPORT_DIR" \
    || fail "unable to commit the verified hand-off; nothing was modified"
  # A skipped no-clobber move must never masquerade as success: the staging
  # directory must be gone and the destination must be that same directory.
  [ ! -e "$EXPORT_STAGE_DIR" ] && [ ! -L "$EXPORT_STAGE_DIR" ] \
    || fail "the no-clobber commit did not move the staging directory; nothing was modified"
  [ -d "$EXPORT_DIR" ] && [ ! -L "$EXPORT_DIR" ] \
    || fail "the committed hand-off is not a directory"
  [ "$(stat -c '%d:%i' -- "$EXPORT_DIR")" = "$EXPORT_STAGE_ID" ] \
    || fail "the committed hand-off is not the staged directory; nothing was modified"
  EXPORT_STAGE_CREATED=0
  [ "$(find "$EXPORT_DIR" -mindepth 1 -maxdepth 1 | wc -l)" -eq 3 ] \
    || fail "committed hand-off must contain exactly image.tar, SHA256SUMS and verification.json"
  ( cd "$EXPORT_DIR" && sha256sum -c SHA256SUMS >/dev/null ) \
    || fail "committed archive does not match its SHA256SUMS"
  EXPORT_ARCHIVE_SHA="$ARCHIVE_SHA"
  EXPORT_EXPOSED=1
fi

# --- Sanitized summary ------------------------------------------------------
summary() {
  printf '=== SANITIZED VERIFICATION SUMMARY (%s) ===\n' "$SUMMARY_MODE"
  printf 'target: %s on native linux/%s (engine: %s, host arch: %s)\n' \
    "$IMAGE_NAME" "$PLATFORM" "$ENGINE" "$HOST_ARCH"
  printf 'pin anchor: %s (%s, read-only)\n' "${PIN_SOURCE#"$REPO_ROOT"/}" "$ANCHOR_MODE"
  printf 'derivation source index digest: sha256:%s\n' "$BASE_INDEX_SHA"
  printf 'active production index digest: sha256:%s\n' "$ACTIVE_INDEX_SHA"
  printf 'base child digest: sha256:%s\n' "$BASE_CHILD_SHA"
  printf 'base config digest (archive config bytes): sha256:%s\n' "$BASE_CONFIG_SHA_ACTUAL"
  printf 'candidate config digest (archive config bytes): sha256:%s\n' "$CAND_CONFIG_SHA"
  printf 'candidate archive sha256: %s\n' "$ARCHIVE_SHA"
  printf 'local engine identity (local only, not a digest proof): base %s, candidate %s\n' \
    "$BASE_ENGINE_IMAGE_ID" "$CAND_ENGINE_IMAGE_ID"
  printf 'alpine: %s\n' "$CAND_ALPINE"
  printf 'runtime: %s %s\n' "$IMAGE_NAME" "$CAND_RUNTIME_VERSION"
  printf 'installed packages: %s (unchanged from the immutable child)\n' "$CAND_PACKAGE_COUNT"
  printf 'package delta (BusyBox): busybox %s -> %s; busybox-binsh %s -> %s; ssl_client %s -> %s\n' \
    "$BUSYBOX_FROM" "$BUSYBOX_TO" "$BUSYBOX_FROM" "$BUSYBOX_TO" "$BUSYBOX_FROM" "$BUSYBOX_TO"
  printf 'apk repositories and keys: unchanged from the immutable child\n'
  printf 'runtime image configuration (entrypoint, cmd, env, exposed ports, healthcheck, user, workdir, volumes, stop settings): unchanged\n'
  if [ "$IMAGE_NAME" = postgres ]; then
    printf 'package delta (PostgreSQL): krb5-libs %s -> %s\n' "$KRB5_FROM" "$KRB5_TO"
    printf 'gosu 1.20 rebuilt from %s with Go 1.26.12. Only the compiler label and description changed.\n' "$GOSU_COMMIT"
  fi
  printf 'runtime checks: %s\n' "$RUNTIME_CHECKS"
  printf 'trivy archive scan: %s (binary sha256 %s); vulnerabilities by severity: %s; fixable HIGH/CRITICAL: %s; archive secret findings (any severity): %s; alpine packages reported: %s\n' \
    "$TRIVY_VERSION" "$TRIVY_EXPECTED_SHA" "$SEVERITY_JSON" "$BLOCKING_FIXABLE" "$TOTAL_SECRETS" "$SCAN_PKG_COUNT"
  printf 'trivy merged filesystem secret scan: trivy rootfs --scanners secret over the merged candidate filesystem reconstructed offline from the tested archive bytes with Umoci %s (layers: %s; regular files: %s; links not materialized: %s); secret findings (any severity): %s; archive derived; both inherited digest comparisons passed; merged filesystem only, no claim about files deleted in historical layers\n' \
    "$UMOCI_VERSION" "$MERGE_LAYERS" "$MERGE_REGULAR_FILES" "$MERGE_LINKS" "$ROOTFS_SECRETS"
  printf 'combined secret findings (archive scan + merged filesystem scan): %s\n' "$COMBINED_SECRETS"
  printf 'disposal: owned containers=%s, owned test images=%s, scratch evidence removed; absence verified before this summary\n' \
    "$OWNED_CONTAINER_COUNT" "$OWNED_IMAGE_COUNT"
  printf 'publication: %s\n' "$EXPORT_NOTE"
  if [ "$EXPORT_EXPOSED" -eq 1 ]; then
    printf 'hand-off archive: sha256:%s (the same bytes consumed by the archive scan, the merged-filesystem reconstruction and the merged-filesystem secret scan); staged beside the destination and moved only after disposal\n' \
      "$EXPORT_ARCHIVE_SHA"
  fi
  printf '=== END SANITIZED VERIFICATION SUMMARY ===\n'
}

if [ "$EXPORT_EXPOSED" -eq 1 ]; then
  SUMMARY_MODE="verify-only plus a staged, verified local publisher-contract hand-off; not release or production proof"
else
  SUMMARY_MODE="verify-only; not release or production proof"
fi

summary
if [ -n "$JOB_SUMMARY" ]; then
  summary >>"$JOB_SUMMARY" || fail "unable to write the sanitized summary to GITHUB_STEP_SUMMARY"
fi

printf 'verify-busybox: PASS (%s; owned resources and raw evidence disposed and verified absent)\n' "$SUMMARY_MODE"
