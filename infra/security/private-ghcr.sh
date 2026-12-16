#!/usr/bin/env bash
# Read the controller's job token on stdin. Never forward it to anonymous probes.
set +x
set -euo pipefail
umask 077
[[ $# == 2 && ( $1 == publish || $1 == scan ) ]] || exit 2
[[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_EVENT_NAME:-} == workflow_dispatch &&
   ${GITHUB_REPOSITORY:-} == lhsalas/pto-calendar-images &&
   ${GITHUB_REPOSITORY_ID:-} == 1498766540 && ${GITHUB_REF:-} == refs/heads/master ]] || exit 2
case $2 in
  caddy) package_id=18028925 ;;
  node) package_id=18029179 ;;
  *) exit 2 ;;
esac
name=pto-calendar-private-$2
unset token
IFS= read -r token
[[ $token =~ ^[a-zA-Z0-9_]+$ ]]
api() {
  printf 'Authorization: Bearer %s\n' "$token" |
    curl -q -fsS --max-time 30 -H @- -H 'Accept: application/vnd.github+json' \
      -H 'X-GitHub-Api-Version: 2026-03-10' "https://api.github.com/$1"
}

# IDs survive renames, names survive delete/recreate. Require both on every read.
api "repos/$GITHUB_REPOSITORY" | jq -es '
  length == 1 and (.[0] | .id == 1498766540 and .private == true and
    .full_name == "lhsalas/pto-calendar-images")' >/dev/null
link=$(api "users/lhsalas/packages/container/$name" |
  jq -ers --arg name "$name" --argjson id "$package_id" '
    select(length == 1) | .[0] |
    select(.id == $id and .name == $name and .package_type == "container" and
      .owner.login == "lhsalas" and .owner.id == 26900968 and .visibility == "private") |
    if (has("repository") | not) then "omitted"
    elif (.repository.id == 1498766540 and .repository.private == true and
          .repository.full_name == "lhsalas/pto-calendar-images") then "linked"
    else error("conflicting package source") end')
unset token

# A read only needs the exact private package. Writing also needs a verified
# link. An absent field (never null or conflicting) requires a fresh, explicit
# settings review by the owner for this dispatch, in addition to write approval.
if [[ $link == omitted && $1 == publish ]]; then
  if [[ ${GITHUB_ACTOR_ID:-} != 26900968 || ${GITHUB_ACTOR:-} != lhsalas ||
        ${GITHUB_TRIGGERING_ACTOR:-} != lhsalas || ${GITHUB_RUN_ATTEMPT:-} != 1 ||
        ${PUBLISH:-} != true || ! ${APPROVED_SHA:-} =~ ^[0-9a-f]{40}$ ]] ||
     ! jq -es --arg rev "$APPROVED_SHA" '
       length == 1 and (.[0] | .sender.id == 26900968 and (.inputs.publish == "true" or .inputs.publish == true) and
         .inputs.reviewed_links_sha == $rev)' "${GITHUB_EVENT_PATH:?}" >/dev/null; then
    echo "missing repository for $name and no matching owner review" >&2
    exit 1
  fi
  echo "Using the owner's explicit package settings review for $name." >&2
fi

work=$(mktemp -d "${RUNNER_TEMP:?}/challenge.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
status=$(curl -q -sS --max-time 30 --output "$work/reply" --write-out '%{http_code}' \
  "https://ghcr.io/token?service=ghcr.io&scope=repository:lhsalas/$name:pull")
case $status in
  401) code=UNAUTHORIZED ;;
  403) code=DENIED ;;
  *) exit 1 ;;
esac
jq -es --arg code "$code" 'length == 1 and (.[0] | .token == null and .access_token == null and
  (.errors | type == "array" and length == 1 and .[0].code == $code))' "$work/reply" >/dev/null
