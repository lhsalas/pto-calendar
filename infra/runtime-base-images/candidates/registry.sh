#!/usr/bin/env bash
# Manual master workflow only. The prepare phase has no registry credentials.
set -euo pipefail
umask 077
src=$(cd "$(dirname "$0")" && pwd)
token=${GHCR_TOKEN:-}
unset GHCR_TOKEN
bash "$src/private-controller.sh"
state="${RUNNER_TEMP:?}/checked-candidates"
case "${1:-}" in
  prepare) [[ -z $token ]]; mkdir "$state" ;;
  push) [[ -n $token ]] ;;
  *) exit 2 ;;
esac
# Bind the working receipts to this attempt's original artifact names even
# when the second step starts with an already populated Docker daemon.
for arch in amd64 arm64; do
  prefix="$RUNNER_TEMP/candidates/verified-$GITHUB_RUN_ATTEMPT-$arch-"
  dirs=("$prefix"*)
  [[ ${#dirs[@]} == 1 && -d ${dirs[0]} && ! -L ${dirs[0]} ]]
  digest=${dirs[0]#"$prefix"}
  [[ $digest =~ ^[0-9a-f]{64}$ ]]
  if [[ $1 == prepare ]]; then
    bash "$src/accept.sh" docker "${dirs[0]}" "$arch" "$APPROVED_SHA" "$digest"
    cp "${dirs[0]}/verification.json" "$state/$arch.json"
  fi
  actual=$(sha256sum < "$state/$arch.json")
  [[ ${actual%% *} == "$digest" ]]
done
if [[ $1 == prepare ]]; then exit 0; fi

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
      tags[$kind]="$base_tag-${APPROVED_SHA:0:12}-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
    else
      [[ $first == "$base" ]]
    fi
    id=$(jq -er --arg kind "$kind" --arg rev "$APPROVED_SHA" --arg run "$GITHUB_RUN_ID" \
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
# A missing or inaccessible package is never evidence of privacy. Require
# both reserved names to be linked to this exact private controller, then
# independently check the anonymous GHCR pull challenge without credentials.
private_package() {
  local name="pto-calendar-private-$1" status code
  printf 'Authorization: Bearer %s\n' "$token" |
    curl -q -fsS --max-time 30 -H @- -H 'Accept: application/vnd.github+json' \
      -H 'X-GitHub-Api-Version: 2026-03-10' "https://api.github.com/users/lhsalas/packages/container/$name" |
    jq -es --arg name "$name" --arg repo "$GITHUB_REPOSITORY" --arg id "$GITHUB_REPOSITORY_ID" '
      length == 1 and (.[0] |
        .name == $name and .owner.login == "lhsalas" and .package_type == "container" and
        .visibility == "private" and
        (if .repository == null then error("missing repository for " + $name) else
          .repository.private == true and .repository.full_name == $repo and
          (.repository.id | tostring) == $id end))' >/dev/null
  status=$(curl -q -sS --max-time 30 --output "$DOCKER_CONFIG/challenge" --write-out '%{http_code}' \
    "https://ghcr.io/token?service=ghcr.io&scope=repository:lhsalas/$name:pull")
  # GHCR challenges an anonymous reader of a private package with 401.
  # A 403 can also mean a missing name. Always require the metadata above.
  case "$status" in
    401) code=UNAUTHORIZED ;;
    403) code=DENIED ;;
    *) return 1 ;;
  esac
  jq -es --arg code "$code" 'length == 1 and (.[0] | .token == null and .access_token == null and
    (.errors | type == "array" and length == 1 and .[0].code == $code))' \
    "$DOCKER_CONFIG/challenge" >/dev/null
}

for kind in caddy node; do private_package "$kind"; done
printf '%s\n' "$token" | docker login ghcr.io --username "${GITHUB_ACTOR:?}" --password-stdin

digest_of() {
  local result
  result=$(docker buildx imagetools inspect "$1" |
    sed -nE 's/^Digest:[[:space:]]+(sha256:[0-9a-f]{64})$/\1/p')
  [[ $result =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
  echo "$result"
}

for kind in caddy node; do
  image="ghcr.io/lhsalas/pto-calendar-private-$kind"
  tag=${tags[$kind]}
  declare -A children=()
  for arch in amd64 arm64; do
    id=${ids[$kind,$arch]}
    docker tag "$id" "$image:$tag-$arch"
    private_package "$kind"
    docker push "$image:$tag-$arch"
    child=$(digest_of "$image:$tag-$arch")
    docker buildx imagetools inspect --raw "$image@$child" |
      jq -e --arg id "$id" '.schemaVersion == 2 and .config.digest == $id and
        (.layers | type == "array" and length > 0)' >/dev/null
    children[$arch]=$child
  done
  [[ ${children[amd64]} != "${children[arm64]}" ]]
  private_package "$kind"
  docker buildx imagetools create --tag "$image:$tag" \
    "$image@${children[amd64]}" "$image@${children[arm64]}"
  index=$(digest_of "$image:$tag")
  docker buildx imagetools inspect --raw "$image@$index" |
    jq -e --arg amd "${children[amd64]}" --arg arm "${children[arm64]}" '
      .schemaVersion == 2 and (.manifests | type == "array" and length == 2) and
      any(.manifests[]; .digest == $amd and .platform.os == "linux" and .platform.architecture == "amd64") and
      any(.manifests[]; .digest == $arm and .platform.os == "linux" and .platform.architecture == "arm64")' >/dev/null
  private_package "$kind"
  printf 'Verified %s:%s@%s\nAMD64 %s\nARM64 %s\n' "$image" "$tag" "$index" \
    "${children[amd64]}" "${children[arm64]}" >> "$DOCKER_CONFIG/summary"
done
unset token
cat "$DOCKER_CONFIG/summary" >> "$GITHUB_STEP_SUMMARY"
