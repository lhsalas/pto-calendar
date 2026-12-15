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
packages=$HOME/packages/main/$(apk --print-arch)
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
  both|gcc) ;;
  *) exit 2 ;;
esac
while read -r origin version commit hash stage node caddy; do
  if [ "$origin" = gcc ]; then stage=gcc; fi
  if [ "$stage" = "$1" ]; then rebuild "$origin" "$version" </dev/null; fi
done < alpine/alpine-sources.tsv
run python3 -I -B /proof/alpine_packages.py "$1" "$packages" "$(apk --print-arch)"
case "$1" in
  base|update) run sh /proof/alpine-probe.sh "$packages" "$1" ;;
esac
