#!/usr/bin/env bash
# Native dry run only. Build the separately reviewed PostgreSQL candidate,
# check the exported archive and run the stack with this exact config ID.
set -euo pipefail
umask 077
source_dir=$1 arch=$2 prefix=$3 work=$4
[[ $arch == amd64 || $arch == arm64 ]]
[[ $(git -C "$source_dir" rev-parse HEAD) == 37b387f4f2d728e4f54502b92907c3adfbea2b1d ]]
[[ -z $(git -C "$source_dir" status --porcelain --untracked-files=all) ]]
export TRIVY_BIN="$work/trivy" UMOCI_BIN="$work/umoci" PTO_BUSYBOX_EXPORT_DIR="$work/verified-postgres"
CONTAINER_ENGINE=docker bash "$source_dir/infra/runtime-base-images/verify-busybox.sh" postgres "$arch"
cd "$PTO_BUSYBOX_EXPORT_DIR"
sha=$(sha256sum image.tar)
[[ $(cat SHA256SUMS) == "$sha" ]]
config=$(jq -er --arg arch "$arch" --arg hash "${sha%% *}" '
  select(.status == "passed" and .nativeArchitecture.verified == true and
    .nativeArchitecture.arch == $arch and .nativeArchitecture.platform == ("linux/" + $arch) and
    .image.tag == ("pto-postgres-verified:" + $arch) and .image.archive == "image.tar" and
    .image.archiveSha256 == $hash and .source.kind == "busybox-r32" and
    .versions.postgres == "16.16" and .versions.busybox == "1.37.0-r32" and
    .versions.gosu == "1.20" and .versions.go == "go1.26.12" and
    .scan.tool == "trivy" and .scan.version == "0.76.2" and .scan.allSeverities == true and
    .scan.ignoreFile == false and .scan.ignoreUnfixed == false and
    .scan.blockingFixableHighCritical == 0 and .scan.secretFindings == 0 and
    .scan.mergedFilesystemSecretFindings == 0 and .scan.imageConfigSecrets == true)
    | .image.configID' verification.json)
[[ $config =~ ^sha256:[a-f0-9]{64}$ ]]
docker load --input image.tar >/dev/null
actual=$(docker image inspect "pto-postgres-verified:$arch" --format '{{.Id}} {{.Os}}/{{.Architecture}}')
[[ $actual == "$config linux/$arch" ]]
docker tag "$config" "$prefix:postgres"
docker image rm "pto-postgres-verified:$arch" >/dev/null
echo "Rehearsal database verified with gosu 1.20 and Go 1.26.12 on linux/$arch"
