#!/usr/bin/env bash
# Compare installed Alpine packages against the official Node image on this architecture.
set -euo pipefail
engine=${CONTAINER_ENGINE:-docker}
base=$(awk '$1 == "FROM" { print $2; exit }' backend/Dockerfile)
platform=$("$engine" image inspect "$1" --format '{{.Os}}/{{.Architecture}}')
packages() {
  "$engine" run --rm --platform "$platform" --network none --entrypoint apk "$1" \
    --no-network info -v | LC_ALL=C sort
}
expected=$(packages "$base")
actual=$(packages "$1")
test -n "$expected"
diff -u --label "$base" --label "$1" <(echo "$expected") <(echo "$actual")
