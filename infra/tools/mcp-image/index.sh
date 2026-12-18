#!/usr/bin/env bash
# Assemble both tested Docker archives without executing them or logging into GHCR.
set -euo pipefail
version=$(jq -er .version mcp/package.json)
revision=$(git rev-parse HEAD)
list="localhost/mcp-verified:$version"
out="$RUNNER_TEMP/mcp-index"
podman manifest create "$list"
for arch in amd64 arm64; do
  dir="$RUNNER_TEMP/mcp-archives/mcp-$arch"
  (cd "$dir" && sha256sum --check --strict SHA256SUMS)
  podman load --input "$dir/image.tar"
  podman manifest add "$list" "containers-storage:localhost/pto-calendar-mcp:$version-$arch"
done

podman manifest push --all --format oci --digestfile "$RUNNER_TEMP/digest" "$list" "oci:$out:tested"
skopeo inspect --raw "oci:$out:tested" > "$RUNNER_TEMP/index.json"
digest=$(cat "$RUNNER_TEMP/digest")
test "sha256:$(sha256sum "$RUNNER_TEMP/index.json" | cut -d' ' -f1)" = "$digest"
jq -e '[.manifests[].platform | .os + "/" + .architecture] | sort == ["linux/amd64", "linux/arm64"]' \
  "$RUNNER_TEMP/index.json"

# Docker to OCI conversion may change compression and config serialization.
# Check the uncompressed layers and launch settings against the tested image.
for arch in amd64 arm64; do
  config="$RUNNER_TEMP/mcp-archives/mcp-$arch/verified.json"
  skopeo --override-arch "$arch" inspect --config "oci:$out:tested" |
    jq -e --slurpfile source "$config" --arg arch "$arch" --arg revision "$revision" --arg version "$version" '
      .os == "linux" and .architecture == $arch and
      .rootfs.diff_ids == $source[0].RootFS.Layers and
      .config.User == "node" and .config.Entrypoint == ["node", "/app/pto-mcp.mjs"] and
      .config.Env == $source[0].Config.Env and
      .config.Labels["org.opencontainers.image.version"] == $version and
      .config.Labels["org.opencontainers.image.revision"] == $revision'
done
echo "digest=$digest" >> "$GITHUB_OUTPUT"
