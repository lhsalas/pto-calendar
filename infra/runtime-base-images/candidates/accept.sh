#!/usr/bin/env bash
# Use the same offline consumer on a native runner and after artifact download.
set -euo pipefail
engine=$1 folder=$2 arch=$3 revision=$4 digest=$5
case "$engine" in docker|podman) ;; *) exit 2 ;; esac
src=$(cd "$(dirname "$0")" && pwd)
python3 -I -B "$src/handoff.py" check "$folder" "$arch" "$revision" "$digest"
for kind in caddy node; do
  id=$(jq -er --arg kind "$kind" '.images[$kind].config' "$folder/verification.json")
  if "$engine" image inspect "${id#sha256:}" >/dev/null 2>&1; then
    echo "Cannot prove a clean reload of $kind while its config is present" >&2
    exit 1
  fi
  "$engine" load --input "$folder/$kind.tar" >/dev/null
  actual=$("$engine" image inspect "${id#sha256:}" --format '{{.Id}} {{.Os}}/{{.Architecture}}')
  [[ sha256:${actual#sha256:} == "$id linux/$arch" ]]
  echo "Clean reload verified for $kind linux/$arch"
done
