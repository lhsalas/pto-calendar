#!/usr/bin/env bash
# Reuse the exact JavaScript exercised by the native Linux release check.
set -euo pipefail
engine=${CONTAINER_ENGINE:-docker}
version=$(node -p "require('./mcp/package.json').version")
case "$(uname -sm)" in
  'Linux x86_64') arch=amd64; node_arch=x64 ;;
  'Linux aarch64') arch=arm64; node_arch=arm64 ;;
  *) echo 'Use a native Linux x64 or ARM64 builder.' >&2; exit 1 ;;
esac
dir=infra/tools/mcp-image
test "$(head -1 "$dir/Dockerfile")" = "$(head -1 backend/Dockerfile | sed 's/ AS build$/ AS runtime/')"
context=$(mktemp -d)
trap 'rm -r -- "$context"' EXIT
tar -xzf "dist/tools/pto-$version-linux-$node_arch.tar.gz" -C "$context" app/pto-mcp.mjs THIRD-PARTY.txt
cp "$dir/Dockerfile" "$context/"
image="localhost/pto-calendar-mcp:$version-$arch"
options=()
if [[ "$engine" == docker ]]; then options+=(--provenance=false); fi
"$engine" build "${options[@]}" --platform "linux/$arch" \
  --label "org.opencontainers.image.version=$version" \
  --label "org.opencontainers.image.revision=$(git rev-parse HEAD)" \
  -t "$image" "$context"
test "$("$engine" image inspect "$image" --format '{{.Os}}/{{.Architecture}}')" = "linux/$arch"
node infra/tests/node-runtime-check.mjs --actual "$("$engine" run --rm --network none --entrypoint node "$image" --version)"
CONTAINER_ENGINE="$engine" bash infra/tests/node-packages.sh "$image"
CONTAINER_ENGINE="$engine" MCP_TEST_IMAGE="$image" node --test "$dir/smoke.test.mjs"

if [[ "$engine" == docker && ${GITHUB_ACTIONS:-} == true ]]; then
  mkdir "$RUNNER_TEMP/mcp-archive"
  cd "$RUNNER_TEMP/mcp-archive"
  docker image save --platform "linux/$arch" -o image.tar "$image"
  docker image inspect "$image" | jq '.[0] | { RootFS, Config: { Env: .Config.Env } }' > verified.json
  sha256sum image.tar verified.json > SHA256SUMS
  echo "arch=$arch" >> "$GITHUB_OUTPUT"
fi
