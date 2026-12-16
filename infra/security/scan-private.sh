#!/usr/bin/env bash
# Called only after independent validation of the requesting app run.
set +x
set -euo pipefail
umask 077
unset token
token=${GHCR_TOKEN:?}
unset GHCR_TOKEN DOCKER_CONFIG
[[ $token =~ ^[A-Za-z0-9_]+$ && ${GITHUB_ACTOR_ID:-} == 26900968 && ${GITHUB_RUN_ATTEMPT:-} == 1 ]]
src=$(cd "$(dirname "$0")" && pwd)
for kind in caddy node; do
  printf '%s\n' "$token" | bash "$src/private-ghcr.sh" scan "$kind"
done

auth=$(mktemp -d "${RUNNER_TEMP:?}/private-auth.XXXXXXXX")
trap 'rm -rf -- "$auth"' EXIT
trap 'exit 1' HUP INT TERM PIPE
printf '%s\n' '{"auths":{"ghcr.io":{}}}' > "$auth/config.json"
printf '%s\n' "$token" | DOCKER_CONFIG="$auth" docker login ghcr.io --username lhsalas --password-stdin
unset token
IMAGE_SCAN_OUTPUT="$RUNNER_TEMP/private-reports" PRIVATE_DOCKER_CONFIG="$auth" \
  node "$src/scan-production-images.mjs"
