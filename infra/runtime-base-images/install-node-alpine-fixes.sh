#!/bin/sh
set -eu

openssl_version=3.5.10-r0
busybox_version=1.37.0-r32

# These are the signed Alpine v3.24 main packages for each native image.
case "$(apk --print-arch)" in
  x86_64)
    libcrypto_sha=4d83ddbbfb98473a7a203abcef0388a1ded210d9e08d9605cc3efb1f5904c817
    libssl_sha=f854b75592662f5cf4057386deda2af70b88cf24c688ab516c45bb08039534a4
    busybox_sha=5aa726009dd00e4b0f07cc78b8ed7310c02dd628e2cc093cd8d2af577538b88b
    busybox_binsh_sha=d07c503fd58968b3246c37a03084f053e58aaa81e7317a89983e603e93c30b8b
    ssl_client_sha=4e3079af6bfb7ff406283fca446100744543defdbae4baa61b1787028e4d7739
    ;;
  aarch64)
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
