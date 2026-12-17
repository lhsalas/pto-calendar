#!/usr/bin/env bash
# Manual master workflow only. The prepare phase has no registry credentials.
set +x
set -euo pipefail
umask 077
src=$(cd "$(dirname "$0")" && pwd)
unset token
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
  python3 -I -B "$src/handoff.py" check-receipt "$state/$arch.json" "$arch" "$APPROVED_SHA" "$digest"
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
trap 'exit 1' HUP INT TERM PIPE
printf '%s\n' '{"auths":{"ghcr.io":{}}}' > "$DOCKER_CONFIG/config.json"
private_package() {
  printf '%s\n' "$token" | bash "$src/../../security/private-ghcr.sh" publish "$1"
}

for kind in caddy node; do private_package "$kind"; done
printf '%s\n' "$token" | docker login ghcr.io --username "${GITHUB_ACTOR:?}" --password-stdin

digest_of() {
  local result
  result=$(docker buildx imagetools inspect "$1" |
    sed -nE 's/^Digest:[[:space:]]+(sha256:[0-9a-f]{64})$/\1/p') || return 1
  [[ $result =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
  echo "$result"
}

# Prove continuity with both original private reservations before the first
# write. These immutable markers prove access, never the current reader list.
marker=$(digest_of ghcr.io/lhsalas/pto-calendar-private-caddy:bootstrap-access-49730135652)
[[ $marker == sha256:bc44a969d60e5ed9a6d4403ac6598ff70ba890038ca3eb0fe7193625f009682c ]]
marker=$(digest_of ghcr.io/lhsalas/pto-calendar-private-node:bootstrap-access-49731984603)
[[ $marker == sha256:dc0199a9a96e7b8324856bee4f2bac54fed4529b0af0c3741305c16882d66c97 ]]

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
