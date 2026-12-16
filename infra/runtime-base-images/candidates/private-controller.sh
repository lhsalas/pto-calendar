#!/usr/bin/env bash
# The controller commit and the approved application commit are independent.
set -euo pipefail
controller=lhsalas/pto-calendar-images
[[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_REPOSITORY:-} == "$controller" &&
   ${GITHUB_REPOSITORY_ID:-} =~ ^[1-9][0-9]*$ && ${GITHUB_REF:-} == refs/heads/master &&
   ${GITHUB_EVENT_NAME:-} == workflow_dispatch && ${PUBLISH:-} == true &&
   ${GITHUB_RUN_ID:-} =~ ^[1-9][0-9]*$ && ${GITHUB_RUN_ATTEMPT:-} =~ ^[1-9][0-9]*$ &&
   ${APPROVED_SHA:-} =~ ^[0-9a-f]{40}$ ]] || exit 2
[[ $(git -C "$(dirname "$0")" rev-parse HEAD) == "$APPROVED_SHA" ]] || exit 2
private_repo() {
  jq -es --arg repo "$controller" --arg id "$GITHUB_REPOSITORY_ID" '
    length == 1 and (.[0] | .private == true and .full_name == $repo and (.id | tostring) == $id)
  ' >/dev/null
}
jq -c .repository < "${GITHUB_EVENT_PATH:?}" | private_repo

# The dispatch event can be older than the native builds. Recheck live
# visibility immediately before a runner transfers its archives.
if [[ ${1:-} == --transfer ]]; then
  printf 'Authorization: Bearer %s\n' "${CONTROLLER_TOKEN:?}" |
    curl -q -fsS --max-time 30 -H @- -H 'Accept: application/vnd.github+json' \
      -H 'X-GitHub-Api-Version: 2026-03-10' "https://api.github.com/repos/$controller" |
    private_repo
else
  [[ $# == 0 ]]
fi
