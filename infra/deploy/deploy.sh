#!/usr/bin/env bash
# Deploy an exact release ref on the OCI VM.

set +x
set -Eeuo pipefail

readonly DEFAULT_INSTALL_DIR="/opt/pto-calendar"
readonly COMPOSE_FILE="docker-compose.prod.yml"
readonly HEALTH_TIMEOUT_SECONDS=120

INSTALL_DIR="${INSTALL_DIR:-${DEFAULT_INSTALL_DIR}}"

log() { printf '[deploy] %s\n' "$*" >&2; }
fail() { printf '[deploy] ERROR: %s\n' "$*" >&2; exit "${2:-1}"; }

REF="${1:-}"
EXPECTED_SHA="${2:-}"
PRIVATE_IMAGES="${3-public}"
[[ -n "${REF}" ]] || fail "usage: $0 <release-ref> [expected-commit-sha]" 1
[[ "${REF}" =~ ^[A-Za-z0-9._/-]+$ && "${REF}" != -* && "${REF}" != *..* ]] ||
  fail "release ref contains unsafe characters" 1
if [[ -n "${EXPECTED_SHA}" && ! "${EXPECTED_SHA}" =~ ^[0-9a-f]{40}$ ]]; then
  fail "expected commit must be a 40-character SHA" 1
fi

# The workflow passes only the validated image references as arguments.
# Consume the single secret line here so git and Compose cannot inherit it.
images=()
if [[ "$PRIVATE_IMAGES" != public ]]; then
  [[ -n "$EXPECTED_SHA" && "$REF" == refs/tags/* ]] || fail "private pulls require a verified release tag and SHA"
  pin='ghcr\.io/lhsalas/pto-calendar-private-(caddy|node):[a-z0-9][a-z0-9._-]{0,127}@sha256:[0-9a-f]{64}'
  [[ "$PRIVATE_IMAGES" =~ ^$pin(\ $pin)*$ ]] || fail "invalid private image list"
  IFS=' ' read -r -a images <<< "$PRIVATE_IMAGES"
  unset pull_token
  IFS= read -r pull_token && [[ "$pull_token" =~ ^[a-zA-Z0-9_]+$ ]] || fail "missing or invalid pull token"
fi
exec </dev/null

[[ -d "${INSTALL_DIR}/.git" ]] || fail "${INSTALL_DIR} is not a git checkout; run setup.sh" 1
[[ -f "${INSTALL_DIR}/.env" ]] || fail "${INSTALL_DIR}/.env is missing; run setup.sh" 1

cd "${INSTALL_DIR}"
if ! git diff --quiet HEAD || [[ -n "$(git status --porcelain --untracked-files=all)" ]]; then
  fail "working tree has uncommitted or untracked changes" 2
fi

log "fetching tags"
git -C "${INSTALL_DIR}" fetch --all --tags --prune
if ! git -C "${INSTALL_DIR}" rev-parse --verify "${REF}^{commit}" >/dev/null; then
  fail "release ref ${REF} was not found" 2
fi
RESOLVED_SHA="$(git -C "${INSTALL_DIR}" rev-parse --verify "${REF}^{commit}")"
if [[ -n "${EXPECTED_SHA}" && "${RESOLVED_SHA}" != "${EXPECTED_SHA}" ]]; then
  fail "${REF} resolves to ${RESOLVED_SHA}, expected ${EXPECTED_SHA}" 2
fi

auth_dir=''
restore_sha=''
cleanup_preparation() {
  trap '' HUP INT TERM PIPE
  if [[ -n "$auth_dir" ]]; then rm -rf -- "$auth_dir"; fi
  if [[ -n "$restore_sha" ]]; then
    git -C "$INSTALL_DIR" checkout --quiet --detach "$restore_sha" ||
      fail "could not restore the previous checkout" 3
  fi
}
trap cleanup_preparation EXIT
trap 'exit 1' HUP INT TERM PIPE

if (( ${#images[@]} )); then
  # Use a private, memory-backed directory outside the build context. An
  # existing auths entry keeps Docker from auto-selecting a persistent helper.
  auth_dir=$(mktemp -d /dev/shm/pto-ghcr.XXXXXXXX)
  readonly auth_dir
  export DOCKER_CONFIG="$auth_dir"
  printf '%s\n' '{"auths":{"ghcr.io":{}}}' > "$auth_dir/config.json"
  printf '%s\n' "$pull_token" | docker login ghcr.io --username lhsalas --password-stdin >/dev/null 2>&1 ||
    fail "private registry login failed" 3
  unset pull_token
  for image in "${images[@]}"; do
    docker pull --platform linux/arm64 "$image" || fail "private image pull failed" 3
  done
fi
log "checking out ${REF} (${RESOLVED_SHA})"
restore_sha=$(git rev-parse --verify HEAD)
git -C "${INSTALL_DIR}" checkout --detach "${RESOLVED_SHA}"

compose=(docker compose --env-file "$INSTALL_DIR/.env" -f "$INSTALL_DIR/$COMPOSE_FILE")
log "preparing images for $COMPOSE_FILE"
"${compose[@]}" pull --ignore-buildable --policy missing || fail "compose pull failed" 3
"${compose[@]}" build || fail "compose build failed" 3
if (( ${#images[@]} )); then
  rm -rf -- "$auth_dir"
  unset DOCKER_CONFIG
fi
# From this point migrations may run. Restoring the checkout automatically
# would hide the revision responsible for a forward-only schema change.
trap - EXIT HUP INT TERM PIPE
log "starting $COMPOSE_FILE"
"${compose[@]}" up -d --no-build --pull never --remove-orphans || fail "docker compose up failed" 3

HOST="$(awk -F= '$1 == "HOST" { print substr($0, length($1) + 2); exit }' "${INSTALL_DIR}/.env")"
[[ -n "${HOST}" ]] || fail "HOST is missing from ${INSTALL_DIR}/.env" 1

log "waiting for https://${HOST}/health and /ready"
healthy=0
for _ in $(seq 1 "${HEALTH_TIMEOUT_SECONDS}"); do
  if curl -kfsS --max-time 5 --resolve "${HOST}:443:127.0.0.1" "https://${HOST}/health" >/dev/null &&
    curl -kfsS --max-time 5 --resolve "${HOST}:443:127.0.0.1" "https://${HOST}/ready" >/dev/null; then
    healthy=1
    break
  fi
  sleep 1
done
[[ "${healthy}" -eq 1 ]] || fail "OCI stack did not become healthy within ${HEALTH_TIMEOUT_SECONDS}s" 4

docker image prune -f >/dev/null 2>&1 || true
log "deploy of ${REF} (${RESOLVED_SHA}) is healthy at https://${HOST}"
