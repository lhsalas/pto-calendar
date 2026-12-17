#!/bin/sh
set -eu

openssl_version=3.5.10-r0

# These are the signed Alpine v3.24 main packages for each native image.
case "$(apk --print-arch)" in
  x86_64)
    busybox_version=1.37.0-r34
    libcrypto_sha=4d83ddbbfb98473a7a203abcef0388a1ded210d9e08d9605cc3efb1f5904c817
    libssl_sha=f854b75592662f5cf4057386deda2af70b88cf24c688ab516c45bb08039534a4
    busybox_sha=2e1cdc1b658f482e97ce8d58edea938e3673f6a2bea9055d12db7166948181ef
    busybox_binsh_sha=75f91880569d1342c8a88fb053892e9b549eca0343dd87b9f121a40e7d8c0a88
    ssl_client_sha=c597b511431c129f2e3b942560e345da52a7bfcb800dd89082b6a9b75224e66e
    ;;
  aarch64)
    busybox_version=1.37.0-r32
    libcrypto_sha=98038bb712e8e3e9c89e892760c509c4ae2f48a8052d5a5d10973b69c0379ee2
    libssl_sha=48f49e5943321632c10d331fe6b27e4e5340df1573f5ee3a42fbe37b63311dc4
    busybox_sha=eaeb4010d202044699cf0d58dcf4359bc05091d30cc32f1697daa984a7ec1d00
    busybox_binsh_sha=532756e34e7416f67a49a95823a37930657edb122b59c43f4c30488558ad52c5
    ssl_client_sha=35ae2327d35ec12592ee3e46718dbcb42cac665ec16a1b0b430c331cd4628a97
    ;;
  *)
    printf 'Unsupported Node.js Alpine package architecture\n' >&2
    exit 1
    ;;
esac

patch_dir=$(mktemp -d)
trap 'rm -r -- "$patch_dir"' EXIT
cd "$patch_dir"

apk fetch --no-cache --output . libcrypto3 libssl3 busybox busybox-binsh ssl_client

set -- "./libcrypto3-$openssl_version.apk" "./libssl3-$openssl_version.apk" \
  "./busybox-$busybox_version.apk" "./busybox-binsh-$busybox_version.apk" \
  "./ssl_client-$busybox_version.apk"
sha256sum -c <<EOF
$libcrypto_sha  $1
$libssl_sha  $2
$busybox_sha  $3
$busybox_binsh_sha  $4
$ssl_client_sha  $5
EOF
apk verify "$@"

# Keep the base image's top-level APK constraints after the offline upgrade.
cp /etc/apk/world world.original
apk --no-network add --upgrade "$@"
cat world.original > /etc/apk/world
apk --no-network add --simulate
apk --no-network info -e \
  "libcrypto3=$openssl_version" "libssl3=$openssl_version" \
  "busybox=$busybox_version" "busybox-binsh=$busybox_version" "ssl_client=$busybox_version"
