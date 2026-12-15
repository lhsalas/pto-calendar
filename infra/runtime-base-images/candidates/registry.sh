#!/usr/bin/env bash
# Manual master workflow only. The prepare phase has no registry credentials.
set -euo pipefail
umask 077
src=$(cd "$(dirname "$0")" && pwd)
[[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_REPOSITORY:-} == lhsalas/pto-calendar &&
   ${GITHUB_REF:-} == refs/heads/master &&
   ${GITHUB_EVENT_NAME:-} == workflow_dispatch && ${PUBLISH:-} == true &&
   ${GITHUB_SHA:-} =~ ^[0-9a-f]{40}$ && ${APPROVED_SHA:-} == "$GITHUB_SHA" &&
   ${GITHUB_RUN_ID:-} =~ ^[1-9][0-9]*$ && ${GITHUB_RUN_ATTEMPT:-} =~ ^[1-9][0-9]*$ ]] || exit 2

state="${RUNNER_TEMP:?}/checked-candidates"
if [[ ${1:-} == prepare ]]; then
  mkdir "$state"
  # run-attempt in the artifact name prevents mixing archives on a partial rerun.
  for arch in amd64 arm64; do
    prefix="$RUNNER_TEMP/candidates/verified-$GITHUB_RUN_ATTEMPT-$arch-"
    dirs=("$prefix"*)
    [[ ${#dirs[@]} == 1 && -d ${dirs[0]} ]]
    digest=${dirs[0]#"$prefix"}
    [[ $digest =~ ^[0-9a-f]{64}$ ]]
    bash "$src/accept.sh" docker "${dirs[0]}" "$arch" "$GITHUB_SHA" "$digest"
    cp "${dirs[0]}/verification.json" "$state/$arch.json"
  done
  exit 0
fi
[[ ${1:-} == push ]] || exit 2
token=${GHCR_TOKEN:?}
unset GHCR_TOKEN

# Only tag by the verified config IDs, never by mutable archive tags.
declare -A ids tags
for kind in caddy node; do
  for arch in amd64 arm64; do
    # The Node version comes from the binary donor. Check its clean base too.
    # Use the actual base tag and reject mixed indexes across architectures.
    base=$(jq -er --arg kind "$kind" '.images[$kind].base' "$state/$arch.json")
    [[ $base =~ ^docker\.io/library/$kind:([0-9]+\.[0-9]+\.[0-9]+-alpine([0-9]+\.[0-9]+)?)@sha256:[a-f0-9]{64}$ ]]
    base_tag=${BASH_REMATCH[1]}
    if [[ $kind == node ]]; then
      root=$(jq -er '.images.node.runtimeBase' "$state/$arch.json")
      [[ "FROM $root" == "$(sed -n 1p "$src/runtime.Dockerfile")" ]]
      base_tag="$base_tag-runtime"
    fi
    if [[ $arch == amd64 ]]; then
      first=$base
      tags[$kind]="$base_tag-${GITHUB_SHA:0:12}-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
    else
      [[ $first == "$base" ]]
    fi
    id=$(jq -er --arg kind "$kind" --arg rev "$GITHUB_SHA" --arg run "$GITHUB_RUN_ID" \
      --arg attempt "$GITHUB_RUN_ATTEMPT" --arg platform "linux/$arch" '
      select(.revision == $rev and .run == $run and .attempt == $attempt and .platform == $platform)
      | .images[$kind].config' "$state/$arch.json")
    [[ $id =~ ^sha256:[0-9a-f]{64}$ ]]
    [[ $(docker image inspect "$id" --format '{{.Id}} {{.Os}}/{{.Architecture}}') == "$id linux/$arch" ]]
    ids[$kind,$arch]=$id
  done
done

export DOCKER_CONFIG
DOCKER_CONFIG=$(mktemp -d "$RUNNER_TEMP/ghcr.XXXXXXXX")
trap 'rm -rf -- "$DOCKER_CONFIG"' EXIT
printf '%s\n' "$token" | docker login ghcr.io --username "${GITHUB_ACTOR:?}" --password-stdin
unset token

digest_of() {
  local result
  result=$(docker buildx imagetools inspect "$1" |
    sed -nE 's/^Digest:[[:space:]]+(sha256:[0-9a-f]{64})$/\1/p')
  [[ $result =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
  echo "$result"
}

for kind in caddy node; do
  image="ghcr.io/lhsalas/pto-calendar-$kind"
  tag=${tags[$kind]}
  declare -A children=()
  for arch in amd64 arm64; do
    id=${ids[$kind,$arch]}
    docker tag "$id" "$image:$tag-$arch"
    docker push "$image:$tag-$arch"
    child=$(digest_of "$image:$tag-$arch")
    docker buildx imagetools inspect --raw "$image@$child" |
      jq -e --arg id "$id" '.schemaVersion == 2 and .config.digest == $id and
        (.layers | type == "array" and length > 0)' >/dev/null
    children[$arch]=$child
  done
  [[ ${children[amd64]} != "${children[arm64]}" ]]
  docker buildx imagetools create --tag "$image:$tag" \
    "$image@${children[amd64]}" "$image@${children[arm64]}"
  index=$(digest_of "$image:$tag")
  docker buildx imagetools inspect --raw "$image@$index" |
    jq -e --arg amd "${children[amd64]}" --arg arm "${children[arm64]}" '
      .schemaVersion == 2 and (.manifests | type == "array" and length == 2) and
      any(.manifests[]; .digest == $amd and .platform.os == "linux" and .platform.architecture == "amd64") and
      any(.manifests[]; .digest == $arm and .platform.os == "linux" and .platform.architecture == "arm64")' >/dev/null
  printf 'Verified %s:%s@%s\nAMD64 %s\nARM64 %s\n' "$image" "$tag" "$index" \
    "${children[amd64]}" "${children[arm64]}" >> "$GITHUB_STEP_SUMMARY"
done
