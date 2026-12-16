#!/usr/bin/env bash
# Native dry run only. Build the separately reviewed PostgreSQL candidate,
# check the exported archive and run the stack with this exact config ID.
set -euo pipefail
umask 077
source_dir=$1 arch=$2 prefix=$3 work=$4
[[ $arch == amd64 || $arch == arm64 ]]
[[ $(git -C "$source_dir" rev-parse HEAD) == 81a8c19944b52a5e9dc545fcab43864321458b99 ]]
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
    .image.archiveSha256 == $hash and
    .source.kind == (if $arch == "amd64" then "busybox-r34" else "busybox-r32" end) and
    .versions.busybox == (if $arch == "amd64" then "1.37.0-r34" else "1.37.0-r32" end) and
    .source.busyboxTo == .versions.busybox and
    .versions.postgres == "16.16" and .versions.krb5Libs == "1.22.4-r0" and
    .versions.libxml2 == "2.13.9-r5" and .versions.openssl == "3.5.10-r0" and
    .versions.gosu == "1.20" and .versions.go == "go1.26.12" and
    .scan.tool == "trivy" and .scan.version == "0.76.2" and .scan.allSeverities == true and
    .scan.ignoreFile == false and .scan.ignoreUnfixed == false and
    .scan.blockingFixableHighCritical == 0 and .scan.secretFindings == 0 and
    .scan.mergedFilesystemSecretFindings == 0 and .scan.mergedFilesystemSecretScan.archiveDerived == true and
    .scan.imageConfigSecrets == true and .policy.secretFindingsBlockingAtAnySeverity == true)
    | .image.configID' verification.json)
[[ $config =~ ^sha256:[a-f0-9]{64}$ ]]
docker load --input image.tar >/dev/null
actual=$(docker image inspect "pto-postgres-verified:$arch" --format '{{.Id}} {{.Os}}/{{.Architecture}}')
[[ $actual == "$config linux/$arch" ]]
docker tag "$config" "$prefix:postgres"
docker image rm "pto-postgres-verified:$arch" >/dev/null
echo "Rehearsal database verified with krb5-libs 1.22.4-r0, gosu 1.20 and Go 1.26.12 on linux/$arch"
