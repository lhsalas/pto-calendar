#!/usr/bin/env bash
# Exercise compatible replacements in a disposable instance of the final Caddy image.
set -euo pipefail
engine=$1
prefix=$2
src=$(cd "$(dirname "$0")" && pwd)
mkdir tools
cp "$src/alpine-builder.Dockerfile" tools/Dockerfile
"$engine" build -t "$prefix:tools" tools

# Only the two authenticated distfiles go in. The marked libraries go through
# stdin to the test container and never enter a build context or saved layer.
tar -C alpine -cf - libunistring-1.4.2.tar.xz libidn2-2.3.8.tar.gz |
  "$engine" run --rm -i --network none --user 1000:1000 --entrypoint /bin/sh "$prefix:tools" -ec '
    cd "$(mktemp -d)"
    tar -xf -
    export HOME="$PWD" CFLAGS="-O2 -g0"
    for pkg in libunistring-1.4.2 libidn2-2.3.8; do
      busybox tar -xf "$pkg".tar.*
      (
        cd "$pkg"
        test -s lib/version.c
        printf "%s\n" "" "#include <stdio.h>" \
          "__attribute__((constructor)) static void mark(void) { fputs(\"loaded $pkg\\n\", stderr); }" >> lib/version.c
        if test "$pkg" = libidn2-2.3.8; then
          test -s "$HOME/local/lib/libunistring.so"
          export CPPFLAGS="-I$HOME/local/include" LDFLAGS="-L$HOME/local/lib"
        fi
        ./configure --prefix="$HOME/local" --disable-static --disable-doc \
          --disable-nls --disable-rpath
        if test "$pkg" = libidn2-2.3.8; then
          make -C gl -j4
          make -C unistring -j4
        fi
        make -C lib -j4
        make -C lib install
      ) >&2
    done
    tar -C local/lib -chf - libidn2.so.0 libunistring.so.5
  ' > libraries.tar 2> build-libraries.log || { tail -40 build-libraries.log >&2; exit 1; }

"$engine" run --rm -i --network none --user 1000:1000 --entrypoint /bin/sh "$prefix:caddy" -ec '
  cd "$(mktemp -d)"
  export XDG_CONFIG_HOME="$PWD/config" XDG_DATA_HOME="$PWD/data"
  tar -xf -
  for lib in libidn2.so.0 libunistring.so.5; do
    test -s "$lib"
    test -s "/usr/lib/$lib"
    sha256sum "$lib" "/usr/lib/$lib"
    if cmp -s "$lib" "/usr/lib/$lib"; then exit 1; fi
  done
  caddy respond --listen 127.0.0.1:18080 verified >server.log 2>&1 &
  server=$!
  trap "kill $server 2>/dev/null || true" EXIT
  for path in /usr/lib "$PWD"; do
    export LD_LIBRARY_PATH="$path"
    ldd /usr/bin/curl >linked
    for lib in libidn2.so.0 libunistring.so.5; do
      grep -F "$lib => $path/$lib " linked
    done
    curl -V >version
    grep -E "^curl 8\.23\.0 .*OpenSSL/3\.5\.10 .*libidn2/2\.3\.8( |$)" version
    curl --retry 4 --retry-connrefused --max-time 4 -fsSv \
      --resolve xn--bcher-kva.test:18080:127.0.0.1 http://bücher.test:18080/ >body 2>request
    grep -qx verified body
    grep -F "> Host: xn--bcher-kva.test:18080" request
    if test "$path" = "$PWD"; then
      grep -Fx "loaded libidn2-2.3.8" request
      grep -Fx "loaded libunistring-1.4.2" request
    elif grep -F "loaded lib" request; then
      echo "Unexpected replacement in control request" >&2
      exit 1
    fi
  done
' < libraries.tar
echo "Verified Caddy curl with original and modified libidn2 and libunistring"
