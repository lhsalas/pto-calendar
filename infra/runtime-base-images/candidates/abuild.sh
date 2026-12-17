#!/bin/sh
# Inside a disposable, offline builder. Each BusyBox revision gets a fresh APK database.
set -eu
umask 022
export HOME=/home/buildozer SKIP_INTERNET_TESTS=1
cd "$HOME"
run() { su-exec buildozer "$@"; }
run abuild-keygen -an >/dev/null 2>&1
cp .abuild/*.pub /etc/apk/keys/
run tar -xf /proof/sources.tar
run mkdir -p aports/main
platform=$(apk --print-arch)
packages=$HOME/packages/main/$platform
apk --no-network info -v 2>/dev/null | sort | grep -E '^(abuild|binutils|gcc|linux-headers|musl|openssl|zlib)-[0-9]'

rebuild() {
  name=$1
  version=$2
  dir=$HOME/aports/main/$name
  echo "Building $name $version"
  run mkdir "$dir"
  run tar -C "$dir" --strip-components=3 -xzf "alpine/aports-$name-$version.tar.gz"
  epoch=$(stat -c %Y "$dir/APKBUILD")
  set -- validate fetch verify unpack prepare build
  case "$name" in
    busybox)
      # check also relinks with the static utmps and skalibs libraries.
      set -- "$@" check ;;
    gcc)
      # Only the three target runtimes are installed in Node. Use one compiler
      # stage and avoid optimizing the host tools, keeping target flags intact.
      export LANG_GO=false LANG_D=false LANG_OBJC=false LANG_FORTRAN=false LANG_ADA=false LANG_JIT=false
      run sed -i -e 's/--enable-checking=release/--enable-checking=release --disable-bootstrap/' \
        -e 's/--enable-libsanitizer/--disable-libsanitizer/' \
        -e '/export BOOT_LDFLAGS=/a\
          export CFLAGS="-O0 -g0" CXXFLAGS="-O0 -g0"' "$dir/APKBUILD"
      grep -q -- '--enable-checking=release --disable-bootstrap' "$dir/APKBUILD"
      grep -q 'x86_64).*--disable-libsanitizer' "$dir/APKBUILD"
      grep -q 'export CFLAGS="-O0 -g0" CXXFLAGS="-O0 -g0"' "$dir/APKBUILD" ;;
  esac
  if ! run env SOURCE_DATE_EPOCH="$epoch" abuild -md -C "$dir" -s "$HOME/alpine" \
      "$@" rootpkg >build.log 2>&1; then
    grep -E '^FAIL:|error:' build.log | tail -10
    tail -20 build.log
    exit 1
  fi
  apk --no-network verify "$packages"/*.apk >/dev/null
  case "$name" in
    skalibs|utmps)
      apk --no-network --no-scripts add "$packages/$name-dev-$version.apk" \
        "$packages/$name-static-$version.apk" "$packages/$name-libs-$version.apk" ;;
  esac
}

case "$1" in
  base) rebuild skalibs 2.14.5.0-r0; rebuild utmps 0.1.3.2-r0 ;;
  update) rebuild skalibs 2.15.0.0-r0; rebuild utmps 0.1.3.3-r0 ;;
  busybox-fixes)
    # The verified source set already contains Alpine's complete r34 recipe.
    # Keep the builder key, packages and test binaries inside this container.
    test "$platform" = aarch64
    rebuild skalibs 2.15.0.0-r0
    rebuild utmps 0.1.3.3-r0
    rebuild busybox 1.37.0-r34
    run python3 -I -B /proof/alpine_packages.py busybox-fixes "$packages" "$platform"
    run mkdir fixed
    run apk --no-network extract --no-chown --destination fixed \
      "$packages/busybox-1.37.0-r34.apk" "$packages/busybox-binsh-1.37.0-r34.apk" \
      "$packages/ssl_client-1.37.0-r34.apk"
    test "$(readlink fixed/bin/sh)" = /bin/busybox
    run fixed/bin/busybox --list-full > fixed.applets
    cmp fixed.applets /proof/node-update.applets
    cmp fixed.applets /proof/caddy-update.applets
    # Use the rebuilt binary explicitly. The absolute sh link resolves on the builder.
    test "$(run fixed/bin/busybox ash -c 'printf "%s" "$1"' sh 'two words')" = 'two words'
    test "$(run fixed/bin/busybox awk 'BEGIN { print 20 + 22 }')" = 42
    echo "ARM64 BusyBox r34 source rehearsal passed with ash, awk and matching applets"
    exit 0 ;;
  repro)
    # Separate, disposable builder. Keep the original recipe and timestamp,
    # and change just the statically linked skalibs revision for BusyBox.
    rebuild skalibs 2.15.0.0-r0
    rebuild utmps 0.1.3.2-r0
    rebuild busybox 1.37.0-r31

    # Match the dependency versions used in the image. Only install locally
    # signed packages. Never install over the images under comparison.
    rebuild openssl 3.5.9-r0
    rebuild zlib 1.3.2-r1
    rebuild zstd 1.5.7-r2
    rebuild nghttp2 1.70.0-r0
    apk --no-network add --no-scripts \
      "$packages"/libcrypto3-*.apk "$packages"/libssl3-*.apk \
      "$packages"/openssl-[0-9]*.apk "$packages"/openssl-dev-*.apk "$packages"/openssl-libs-static-*.apk \
      "$packages"/zlib-[0-9]*.apk "$packages"/zlib-dev-*.apk "$packages"/zlib-static-*.apk \
      "$packages"/zstd-[0-9]*.apk "$packages"/zstd-dev-*.apk "$packages"/zstd-libs-*.apk
    rebuild apk-tools 3.0.9-r0

    # Alpine's curl 8.23.0-r0 configure logs disagree on linux/tcp.h.
    set -- libcap-dev gawk busybox-extras
    case "$(apk --print-arch)" in
      x86_64) tcp_header=no; set -- "$@" linux-headers ;;
      aarch64) tcp_header=yes ;;
      *) exit 2 ;;
    esac
    apk --no-network del --no-scripts "$@"
    ln -s /bin/busybox /usr/bin/awk
    apk --no-network add --no-scripts "$packages"/nghttp2-[0-9]*.apk \
      "$packages"/nghttp2-libs-*.apk "$packages"/nghttp2-dev-*.apk
    rebuild curl 8.23.0-r0
    grep -Fx "checking for linux/tcp.h... $tcp_header" build.log
    run python3 -I -B /proof/alpine_packages.py repro "$packages" "$(apk --print-arch)"
    exit 0 ;;
  both|gcc) ;;
  *) exit 2 ;;
esac
while read -r origin version commit hash stage node caddy; do
  if [ "$stage" = "update-$platform" ]; then stage=update; fi
  if [ "$origin" = gcc ]; then stage=gcc; fi
  if [ "$stage" = "$1" ]; then rebuild "$origin" "$version" </dev/null; fi
done < alpine/alpine-sources.tsv
run python3 -I -B /proof/alpine_packages.py "$1" "$packages" "$(apk --print-arch)"
case "$1" in
  base|update) run sh /proof/alpine-probe.sh "$packages" "$1" ;;
  both)
    # Preserve the first build and train again in a fresh tree at the same path.
    # The second run must not pick up packages or profile data from the first.
    run mkdir first second
    run mv aports/main/zstd first/
    run mv "$packages"/zstd-*.apk first/
    rebuild zstd 1.5.7-r2
    run apk --no-network extract --no-chown --destination first first/zstd-libs-*.apk
    run apk --no-network extract --no-chown --destination second "$packages"/zstd-libs-*.apk
    run python3 -I -B /proof/alpine_zstd.py ;;
esac
