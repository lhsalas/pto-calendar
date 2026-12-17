#!/usr/bin/env bash
# Source-only rehearsal. No artifacts leave this native runner.
set -euo pipefail
umask 077
src=$(cd "$(dirname "$0")" && pwd)
arch=${1:?expected amd64 or arm64}
group=${2:?expected updates, both, gcc or repro}
engine=${CONTAINER_ENGINE:-docker}
case "$(uname -sm)/$arch" in
  "Linux x86_64/amd64"|"Linux aarch64/arm64") ;;
  *) exit 2 ;;
esac
case "$engine" in
  docker) [[ $(docker version --format '{{.Server.Os}}/{{.Server.Arch}}') == "linux/$arch" ]] ;;
  podman) [[ $(podman info --format '{{.Host.OS}}/{{.Host.Arch}}') == "linux/$arch" ]] ;;
  *) exit 2 ;;
esac
[[ $# == 2 || $# == 3 ]] || exit 2
case "$group" in
  updates)
    stages=(base update)
    # Rehearse the reviewed fixes in a third, disposable offline builder.
    if [[ $arch == arm64 ]]; then stages+=(busybox-fixes); fi ;;
  both|gcc|repro) stages=("$group") ;;
  *) exit 2 ;;
esac
unset DOCKER_DEFAULT_PLATFORM
work=$(mktemp -d)
builder=localhost/pto-alpine-$(basename "$work" | tr '[:upper:]' '[:lower:]')
server=
cleanup() {
  if [[ -n $server ]]; then "$engine" rm -f "$server" >/dev/null || true; fi
  "$engine" image rm "$builder" >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT

# Build with an empty context. Source materials never enter a build layer.
mkdir "$work/tool"
cp "$src/alpine-builder.Dockerfile" "$work/tool/Dockerfile"
"$engine" build -t "$builder" "$work/tool"
if [[ $# == 3 ]]; then
  cp -R -- "$3" "$work/alpine"
else
  python3 -I -B "$src/alpine_sources.py" collect-git "$work/alpine"
fi
cd "$work"
python3 -I -B "$src/alpine_sources.py" verify alpine
mkdir -m755 offer proof
tar --format=gnu --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \
  --mode='u+rwX,go+rX' -cf offer/alpine.tar alpine
sha=$(cat "$src/alpine.tar.sha256")
[[ $sha =~ ^[0-9a-f]{64}$ ]]
printf '%s  alpine.tar\n' "$sha" > offer/SHA256SUMS
(cd offer && sha256sum --strict -c SHA256SUMS)
chmod 644 offer/*

# Share only a network namespace with the reader. No host ports, source mount
# on the reader, credentials or connection to a registry.
isolated=(--read-only --cap-drop=ALL --security-opt no-new-privileges)
server=$("$engine" run -d "${isolated[@]}" --network none --user 65534:65534 \
  -v "$work/offer:/www:ro,Z" "$builder" httpd -f -p 127.0.0.1:8188 -h /www)
"$engine" run --rm -i "${isolated[@]}" --network "container:$server" --user 10002:10002 \
  "$builder" env -i PATH=/bin:/usr/bin sh -se -- "$sha" <<'READER' > proof/sources.tar
base=http://127.0.0.1:8188
attempt=0
until sums=$(wget -T 2 -qO- "$base/SHA256SUMS" 2>/dev/null); do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 50 ]; then echo 'Reader could not reach source server' >&2; exit 1; fi
  sleep 0.1
done
test "$sums" = "$1  alpine.tar"
if wget -qO /dev/null "$base/nonexistent.tar" 2>/dev/null; then exit 1; fi
wget -qO- "$base/alpine.tar"
READER
"$engine" kill "$server" >/dev/null
"$engine" rm "$server" >/dev/null
server=
printf '%s  proof/sources.tar\n' "$sha" | sha256sum --strict -c -
cmp offer/alpine.tar proof/sources.tar
echo "Verified isolated anonymous download $sha"

for kind in node caddy; do
  read -r _ base < "$src/$kind.Dockerfile"
  ref=${base%%:*}@${base#*@}
  "$engine" pull "$ref"
  for stage in base update; do
    input=/dev/null
    network=(--network none)
    if [[ $stage == update ]]; then
      input="$src/../install-node-alpine-fixes.sh"
      network=()
    fi
    "$engine" run --rm -i "${network[@]}" --entrypoint /bin/sh "$ref" -ec \
      'sh -se >&2; cd /; busybox --list-full > tmp/applets
       tar cf - etc bin sbin lib usr/bin usr/sbin usr/lib usr/share var tmp/applets' \
      < "$input" > "proof/$kind-$stage.tar"
    tar -xOf "proof/$kind-$stage.tar" tmp/applets > "proof/$kind-$stage.applets"
    tar -xOf "proof/$kind-$stage.tar" lib/apk/db/installed > "$kind-$stage.db"
  done
  python3 -I -B "$src/alpine_sources.py" image "$kind" "$arch" "$kind-base.db" "$kind-update.db"
done

cp "$src/abuild.sh" "$src/alpine_packages.py" "$src/alpine-probe.sh" "$src/alpine_zstd.py" proof/
chmod 644 proof/*
for stage in "${stages[@]}"; do
  "$engine" run --rm --network none --security-opt no-new-privileges \
    -e JOBS="$(nproc | awk '{print $1 < 6 ? $1 : 6}')" \
    -v "$work/proof:/proof:ro,Z" "$builder" sh /proof/abuild.sh "$stage"
done
