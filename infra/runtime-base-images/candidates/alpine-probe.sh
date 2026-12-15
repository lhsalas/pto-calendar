#!/bin/sh
set -eu
# Run as the builder without installing the rebuilt packages over the operating system.
out=$HOME/probe
mkdir "$out"
apk --no-network extract --no-chown --destination "$out" "$1"/busybox-[0-9]*.apk \
  "$1"/libcrypto3-*.apk "$1"/libssl3-*.apk "$1"/openssl-[0-9]*.apk
cd "$out"
bin/busybox --list-full > applets
cmp applets "/proof/node-$2.applets"
cmp applets "/proof/caddy-$2.applets"
echo "Matched $(wc -l < applets) BusyBox applet paths"
export LD_LIBRARY_PATH="$out/usr/lib"
tls=$out/usr/bin/openssl
ldd "$tls" > linked
for lib in libcrypto.so.3 libssl.so.3; do
  grep -qF "$lib => $LD_LIBRARY_PATH/$lib " linked
done
"$tls" version
"$tls" req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -noenc -days 1 \
  -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout key -out cert
timeout 20 "$tls" s_server -accept 127.0.0.1:18443 -cert cert -key key -tls1_3 -www -naccept 1 > server.log &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
attempt=0
until grep -q '^ACCEPT' server.log; do
  kill -0 "$pid"
  attempt=$((attempt + 1))
  test "$attempt" -lt 100
  sleep 0.1
done
printf 'GET / HTTP/1.0\r\n\r\n' | timeout 10 "$tls" s_client -quiet -tls1_3 \
  -connect 127.0.0.1:18443 -servername localhost -verify_hostname localhost \
  -verify_return_error -CAfile cert > response
wait "$pid"
trap - EXIT
grep -q '^HTTP/1.0 200' response
echo 'Verified TLS 1.3 over loopback with rebuilt OpenSSL'
