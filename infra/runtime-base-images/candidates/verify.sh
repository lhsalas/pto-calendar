#!/usr/bin/env bash
# Native verification. Only an explicitly approved manual run can retain archives.
set -euo pipefail
umask 077
src=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$src/../../.." && pwd)
revision=$(git -C "$repo" rev-parse HEAD)
[[ $# -le 2 ]] || exit 2
if [[ ${GITHUB_REPOSITORY:-} == lhsalas/pto-calendar-images ]]; then
  [[ $revision == "${SOURCE_SHA:?}" ]] || exit 2
else
  [[ $revision == "${GITHUB_SHA:-$revision}" ]] || exit 2
fi
case "${2:---dry-run}" in
  --dry-run) stage=false ;;
  --stage)
    bash "$src/private-controller.sh"
    stage=true ;;
  *) exit 2 ;;
esac
python3 -I -B "$src/alpine_sources.py" check-staging
engine=${CONTAINER_ENGINE:-docker}
case "$engine" in docker|podman) ;; *) exit 2 ;; esac
arch=${1:?expected amd64 or arm64}
case "$(uname -sm)/$arch" in
  "Linux x86_64/amd64")
    node_hash=f65068d4ab9c8de801398691a5cf51122096627a7228327fd2733b6904a8e349
    rust_release=2025-11-10/rustc-1.91.1-x86_64-unknown-linux-gnu
    rust_hash=4b4c596fc5268435c310a79c2e231a5a3567572c930ac0740ef9e147e83baf4e
    go_hash=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91
    trivy_arch=64bit
    trivy_hash=bc0fc726e017b8927a62b2d3531d7a84ee01769daf5c99ed866dced54089fdbf
    umoci_hash=b51c267ec394499e42c6fde47f240b7b7dba57ea49df0b5acd304378b82a3b71 ;;
  "Linux aarch64/arm64")
    node_hash=e8852004b67582d30c3c167c833b5ea9d95fb6cb7cf049255744c02c80f37158
    rust_release=2026-06-30/rustc-1.96.1-aarch64-unknown-linux-gnu
    rust_hash=4bc079af433c730af16aa90c96777985b86d40c4670670380160bd61626a577f
    go_hash=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb
    trivy_arch=ARM64
    trivy_hash=ab9d51f86e6a5fb936f605faff6b593ac51bc378fff4d3e8b9d58358b9c367c3
    umoci_hash=5cfd17f2e7a4bcf9ed67ea1b955ca893d200349b9ce6a3d3707dba415f458a1f ;;
  *) echo 'Native Linux host required' >&2; exit 2 ;;
esac
if [[ "$engine" == podman ]]; then
  [[ $(podman version --format '{{.Server.OsArch}}') == "linux/$arch" ]]
else
  [[ $(docker version --format '{{.Server.Os}}/{{.Server.Arch}}') == "linux/$arch" ]]
fi
unset DOCKER_DEFAULT_PLATFORM
# The smoke context comes from Git. Do not silently test stale local sources.
if ! git -C "$repo" diff --quiet HEAD -- package.json package-lock.json .dockerignore backend frontend \
  docker-compose.prod.yml Caddyfile infra/runtime-base-images/candidates \
  infra/runtime-base-images/install-node-alpine-fixes.sh infra/security; then
  echo 'Commit tracked app, configuration and verification changes before verifying HEAD' >&2
  exit 1
fi
work=$(mktemp -d)
cd "$work"
prefix=localhost/pto-proof-$(basename "$work" | tr '[:upper:]' '[:lower:]')
remove_images() {
  local tag
  for tag in adopted-frontend adopted-backend adopted-builder postgres tools runtime-backend frontend backend builder runtime node caddy; do
    "$engine" image rm "$prefix:$tag" >/dev/null 2>&1 || true
  done
}
cleanup() {
  remove_images
  chmod -R u+w "$work/gopath" 2>/dev/null || true
  rm -rf -- "$work"
}
trap cleanup EXIT

download() {
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 --max-time 180 "$1" -o "$2"
  printf '%s  %s\n' "$3" "$2" | sha256sum --strict -c -
}
hash_files() (
  cd "$1"
  find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum
)
download "https://dl.google.com/go/go1.27.5.linux-$arch.tar.gz" go.tgz "$go_hash"
download "https://github.com/aquasecurity/trivy/releases/download/v0.76.2/trivy_0.76.2_Linux-$trivy_arch.tar.gz" trivy.tgz "$trivy_hash"
download "https://github.com/opencontainers/umoci/releases/download/v0.6.0/umoci.linux.$arch" umoci "$umoci_hash"
tar -xzf go.tgz
tar -xzf trivy.tgz trivy
chmod 700 umoci
mkdir node runtime caddy home cache
node_version=$(cat "$repo/.nvmrc")
[[ $node_version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
download "https://raw.githubusercontent.com/nodejs/node/v$node_version/LICENSE" node/LICENSE \
  8e603aa87c70d36e497004f0dec63111511cb61b7d65ace12e10ea791599286c
# Pin the commit for the upstream release/v9.3.1 tag. The slash in the tag
# makes the raw file URL ambiguous.
download https://raw.githubusercontent.com/nodejs/llhttp/4fce8cac9433aa4728428bb3b26880d32ad05c88/LICENSE-MIT llhttp.LICENSE \
  ebca854e0134cd256d673627c20499f42577eb74bacf08b9f25b626a73c91277
download https://raw.githubusercontent.com/tabler/tabler-icons/v3.34.1/LICENSE tabler.LICENSE \
  d5a3f948ae5cb95bfc4d2f767ef2bf6a778815b0ddb2d1c48037744cf636518e
download https://raw.githubusercontent.com/pygments/pygments/2.19.2/LICENSE pygments.LICENSE \
  a9d66f1d526df02e29dce73436d34e56e8632f46c275bbdffc70569e882f9f17
download https://raw.githubusercontent.com/pygments/pygments/2.19.2/AUTHORS pygments.AUTHORS \
  0660e318a6f215802adc8731ab85d0c65ff27cfcca3f5d28597f306476195bd9
download https://www.mozilla.org/media/MPL/2.0/index.815ca599c9df.txt MPL-2.0.txt \
  fab3dd6bdab226f1c08630b1dd917e11fcb4ec5e1e020e2c16f83a0a13863e85
# Read credits only. Keep all source and compiler archives outside build contexts.
download "https://nodejs.org/dist/v$node_version/node-v$node_version.tar.xz" node-source.tar.xz \
  b41e7fba2d7ecb25d3a6155bb6a4308023ac1df783e05ae078d3e24340235f4b
download "https://static.rust-lang.org/dist/$rust_release.tar.xz" rustc.tar.xz "$rust_hash"
download https://deb.debian.org/debian/pool/main/n/netbase/netbase_6.4.tar.xz netbase.tar.xz \
  fa6621826ff1150e581bd90bc3c8a4ecafe5df90404f207db6dcdf2c75f26ad7
download https://raw.githubusercontent.com/spdx/license-list-data/v3.28.0/text/MIT.txt MIT.txt \
  b05785f9f18e6716bab63424b11454513b9943a222595b70411009202fc592b5
download https://raw.githubusercontent.com/caddyserver/dist/33ae08ff08d168572df2956ed14fbc4949880d94/LICENSE dist.LICENSE \
  cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30
download https://raw.githubusercontent.com/google/cpu_features/936b9ab5515dead115606559502e3864958f7f6e/LICENSE cpu_features.LICENSE \
  af272c1b4dd08dd61d43e001d3134119d03ca7a2b057a64f7355fdf27fbea3dd
download https://raw.githubusercontent.com/fastfloat/fast_float/cb1d42aaa1e14b09e1452cfdef373d051b8c02a4/LICENSE-MIT fast_float.LICENSE-MIT \
  e562f3f974ced7e69dd1db77b820b36bcf8f30377f1aa105723fba449c53c4e6
dragonbox=https://raw.githubusercontent.com/jk-jeon/dragonbox/beeeef91cf6fef89a4d4ba5e95d47ca64ccb3a44
download "$dragonbox/LICENSE-Boost" dragonbox.LICENSE-Boost \
  c9bff75738922193e67fa726fa225535870d2aa1059f91452c411736284ad566
download "$dragonbox/LICENSE-Apache2-LLVM" dragonbox.LICENSE-Apache2-LLVM \
  9e45e856bedccee9f67254082ca11851d954de2fed7448c4bed19ad9aab99a91
chmod 0644 node/LICENSE
cp -p node/LICENSE runtime/LICENSE
python3 -I -B "$src/alpine_sources.py" collect-git alpine
source_sha=$(cat "$src/alpine.tar.sha256")
[[ $source_sha =~ ^[0-9a-f]{64}$ ]]
tar --format=gnu --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \
  --mode='u+rwX,go+rX' -cf - alpine | sha256sum | grep -Fx "$source_sha  -"
echo "Alpine source archive verified $source_sha"
(
  mkdir source
  cp "$src"/caddy/{go.mod,go.sum,main.go} source/
  cd source
  export GOENV=off GOWORK=off GOTOOLCHAIN=local GOPATH="$work/gopath" GOCACHE="$work/gocache"
  export GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org CGO_ENABLED=0
  tags=nobadger,nomysql,nopgx
  "$work/go/bin/go" build -mod=readonly -tags="$tags" -trimpath -ldflags="-s -w" -o ../caddy/caddy .
  "$work/go/bin/go" version -m -json ../caddy/caddy > ../rebuilt.json
  "$work/go/bin/go" list -mod=readonly -tags="$tags" -deps \
    -f '{{if .Goroot}}stdlib{{"\t"}}{{context.GOROOT}}{{else}}{{.Module.Path}}{{"\t"}}{{.Module.Dir}}{{end}}{{"\t"}}{{.Dir}}{{range .EmbedFiles}}{{"\t"}}{{.}}{{end}}' \
    . > ../packages.tsv
  "$work/go/bin/go" list -mod=readonly -tags="$tags" -deps \
    -f '{{range .GoFiles}}{{$.Dir}}/{{.}}{{"\n"}}{{end}}{{range .SFiles}}{{$.Dir}}/{{.}}{{"\n"}}{{end}}' \
    . > ../compiled.txt
  "$work/go/bin/go" mod verify
  # Check both the DER bytes and generated trust constraints against the
  # exact Mozilla data in the independently reviewed Alpine sources.
  tar -xOf "$work/alpine/ca-certificates-20261020.tar.bz2" \
    ca-certificates-20261020/certdata.txt > ../certdata.txt
  fallback="$GOPATH/pkg/mod/golang.org/x/crypto/x509roots/fallback@v0.0.0-20261030153154-30a33513ff6d/bundle"
  "$work/go/bin/go" run -mod=readonly "$GOPATH/pkg/mod/golang.org/x/crypto@v0.60.0/x509roots/gen_fallback_bundle.go" \
    -certdata-path ../certdata.txt -output ../bundle.go -deroutput ../bundle.der
  cmp ../bundle.der "$fallback/bundle.der"
  cmp ../bundle.go "$fallback/bundle.go"
  echo 'Caddy fallback certificates and constraints reproduced from Alpine sources'
  cmp main.go "$work/gopath/pkg/mod/github.com/caddyserver/caddy/v2@v2.11.9/cmd/caddy/main.go"
  cmp go.sum "$src/caddy/go.sum"
)
bash "$src/prepare-npm.sh" "$work/input"
mv input/npm node/
receipts=()
for kind in caddy node runtime; do
  recipe="$src/$kind.Dockerfile"
  cp "$src/../install-node-alpine-fixes.sh" "$kind/"
  base=$(awk '/^FROM / {print $2}' "$recipe")
  family=$kind
  if [[ $kind == runtime ]]; then family=alpine; fi
  [[ $base =~ ^docker\.io/library/$family:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$ ]]
  # Podman accepts a digest or a tag, but not both in an explicit pull.
  ref="${base%%:*}@${base#*@}"
  "$engine" pull "$ref" >/dev/null
  "$engine" run --rm --network none --entrypoint /bin/cat "$ref" /lib/apk/db/installed > "$kind-base.db"
  # The underlying layers still contain the original executable or npm tree.
  if [[ $kind == caddy ]]; then
    "$engine" run --rm --network none --entrypoint /bin/cat "$ref" /usr/bin/caddy > base-caddy
    "$work/go/bin/go" version -m -json base-caddy > base-caddy.json
  elif [[ $kind == node ]]; then
    # Export just the executable from the immutable original. No npm layer
    # or npm-modified build stage enters the runtime context.
    "$engine" run --rm --network none --entrypoint /bin/cat "$ref" /usr/local/bin/node > runtime/node
    # The toolchain reference and bundled credits were reviewed for these exact executables.
    printf '%s  runtime/node\n' "$node_hash" | sha256sum --strict -c -
    chmod 0755 runtime/node
    # The pinned ARM64 base omits this file. If it exists, require a match
    # before replacing it, including on future base refreshes.
    "$engine" run --rm --network none --entrypoint /bin/sh "$ref" -ec '
      file=/usr/local/LICENSE
      if [ "$1" = arm64 ] && [ ! -e "$file" ] && [ ! -L "$file" ]; then exit 0; fi
      test -s "$file"
      cat "$file"
    ' sh "$arch" > base-node.LICENSE
    if [[ $arch != arm64 || -s base-node.LICENSE ]]; then
      cmp node/LICENSE base-node.LICENSE
    fi
    "$engine" run --rm --network none --entrypoint /bin/tar "$ref" \
      -C /usr/local/lib/node_modules/npm -cf - . > base-npm.tar
  fi
  python3 -I -B "$src/notices.py" "$kind" "$arch"
  image="$prefix:$kind"
  if [[ "$engine" == podman ]]; then
    sed "1cFROM $ref" "$recipe" > "$kind.Dockerfile"
    recipe="$kind.Dockerfile"
  fi
  "$engine" build --pull=false --no-cache --file "$recipe" --tag "$image" \
    --label "org.opencontainers.image.revision=$revision" \
    --label "org.opencontainers.image.documentation=https://github.com/lhsalas/pto-calendar/blob/$revision/infra/runtime-base-images/candidates/README.md" \
    --label "io.pto-calendar.alpine-source-sha256=$source_sha" "$kind"
  [[ $("$engine" image inspect "$image" --format '{{.Os}}/{{.Architecture}}') == "linux/$arch" ]]
  # Bind every inherited layer, including superseded binaries, to the pinned donor.
  original=$("$engine" image inspect "$ref" --format '{{json .RootFS.Layers}}')
  "$engine" image inspect "$image" --format '{{json .RootFS.Layers}}' |
    jq -er --argjson base "$original" '
      select(($base | type) == "array" and ($base | length) > 0
        and all($base[]; test("^sha256:[a-f0-9]{64}$"))
        and length > ($base | length) and .[:($base | length)] == $base)
      | .[]' > "$kind-layers"
  echo "$kind verified $(printf '%s' "$original" | jq length) inherited layers"
  sed "s/^/$kind layer /" "$kind-layers"
  read_as_user=("$engine" run --rm --network none --user 1000:1000 --entrypoint /bin/cat "$image")
  "${read_as_user[@]}" /usr/share/doc/pto-calendar/NOTICE.txt | cmp "$kind/NOTICE.txt" -
  if [[ "$kind" == caddy ]]; then
    "$engine" run --rm --network none "$ref" caddy list-modules > original
    "$engine" run --rm --network none "$image" caddy list-modules > rebuilt
    diff -u original rebuilt
    # Caddy raises its permitted capability only for binding a privileged port.
    # Override Docker's low-port default so an ineffective capability fails here.
    "$engine" run --rm --network none --user 1000:1000 \
      --sysctl net.ipv4.ip_unprivileged_port_start=1024 \
      -e XDG_CONFIG_HOME=/tmp/config -e XDG_DATA_HOME=/tmp/data "$image" sh -ec '
        test "$(cat /proc/sys/net/ipv4/ip_unprivileged_port_start)" = 1024
        test "$(getcap /usr/bin/caddy)" = "/usr/bin/caddy cap_net_bind_service=p"
        caddy respond --listen :80 bound >/tmp/respond.log 2>&1 &
        curl -fs --retry-connrefused --retry 4 --max-time 3 http://127.0.0.1:80/ | grep -qx bound
      '
    echo 'Caddy bound privileged port 80 as a non-root user'
    bash "$src/test-library-replacement.sh" "$engine" "$prefix"
  else
    "${read_as_user[@]}" /usr/local/LICENSE | cmp node/LICENSE -
    actual=$("$engine" run --rm --network none "$image" node -p process.version)
    node "$repo/infra/tests/node-runtime-check.mjs" --actual "$actual"
    if [[ $kind == node ]]; then
      "$engine" run --rm -i --network none --user 1000:1000 -e HOME=/tmp "$image" sh -es < "$src/test-npm.sh"
      "$engine" run --rm -i --network none --user 1000:1000 -e HOME=/tmp "$image" node --input-type=module < "$src/test-npm-downloads.mjs"
    else
      "$engine" run --rm --network none "$image" sh -ec '
        test "$(id -u)" = 1000
        for cmd in npm npx corepack yarn; do if command -v "$cmd"; then exit 1; fi; done
      '
    fi
  fi
  config=$("$engine" image inspect "$image" --format '{{.Id}}')
  config=sha256:${config#sha256:}
  "$engine" save -o "$kind.tar" "$image"
  archive_sha=$(sha256sum "$kind.tar" | cut -d' ' -f1)
  printf 'Base %s\nArchive SHA-256 %s\n' "$base" "$archive_sha"
  # Trivy can skip inherited layers when looking for secrets. Also inspect
  # every regular file of the archived merged filesystem, without running it.
  mkdir "$kind-root" "$kind-work"
  python3 -I "$src/../archive_scan_rootfs.py" --archive "$work/$kind.tar" \
    --archive-sha256 "$archive_sha" --config-sha256 "${config#sha256:}" \
    --platform "linux/$arch" --umoci "$work/umoci" --umoci-sha256 "$umoci_hash" \
    --workdir "$work/$kind-work" --scan-root "$work/$kind-root" \
    --metadata "$work/$kind-meta.json" --log "$work/$kind-merge.log"
  # Trivy names a rootfs after its inherited /etc/hostname. Both verified
  # Alpine bases contain localhost. The inventories distinguish the images.
  [[ $(cat "$kind-root/etc/hostname") == localhost ]]
  # Require the clean runtime to reach the same exact 19-package inventory
  # as the patched Node image, including all three GCC runtime libraries.
  python3 -I -B "$src/alpine_sources.py" image "$kind" "$arch" \
    "$kind-base.db" "$kind-root/lib/apk/db/installed"
  # Match actual payload bytes as well as versions. The reconstruction
  # helper deliberately omits links, so compare the regular files only.
  cmp "$kind/NOTICE.txt" "$kind-root/usr/share/doc/pto-calendar/NOTICE.txt"
  cmp alpine/protocols-6.4 "$kind-root/etc/protocols"
  cmp alpine/services-6.4 "$kind-root/etc/services"
  if [[ $kind == caddy ]]; then
    cmp caddy/caddy caddy-root/usr/bin/caddy
    # The stock distribution assets covered by dist.LICENSE survive the rebuild.
    printf '%s  %s\n' \
      66177d46fa761acb07208065db9b0274cb1b12c02ac43b9bfc9857b698b1ccfe caddy-root/etc/caddy/Caddyfile \
      70a45d667679109cd6b25502554597f21536ee995ada0549251167bd171533b9 caddy-root/usr/share/caddy/index.html \
      | sha256sum --strict -c -
  elif [[ $kind == node ]]; then
    cmp node/LICENSE node-root/usr/local/LICENSE
    cmp runtime/node node-root/usr/local/bin/node
    hash_files node/npm > expected.sha256
    hash_files node-root/usr/local/lib/node_modules/npm > archived.sha256
    cmp expected.sha256 archived.sha256
  else
    cmp node/LICENSE runtime-root/usr/local/LICENSE
    cmp runtime/node runtime-root/usr/local/bin/node
    for lib in node-root/usr/lib/lib{atomic,gcc_s,stdc++}.so.*; do
      cmp "$lib" "runtime-root/usr/lib/${lib##*/}"
    done
    sha256sum runtime/node
    echo 'Runtime matches official Node.js binary and private build libraries'
  fi
  echo "$kind archive payload verified"
  trivy=(env -i PATH=/usr/bin:/bin HOME="$work/home" TRIVY_CACHE_DIR="$work/cache" "$work/trivy")
  options=(--config '' --ignorefile '' --ignore-policy '' --secret-config '' --no-progress --format json
    --severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL --ignore-status '' --vex '' --skip-vex-repo-update)
  "${trivy[@]}" image "${options[@]}" --scanners vuln,secret --image-config-scanners secret \
    --ignore-unfixed=false --list-all-pkgs --output "$kind.json" --input "$kind.tar"
  "${trivy[@]}" rootfs "${options[@]}" --scanners secret --exit-code 1 \
    --output "$kind-secrets.json" "$kind-root"
  db=$(jq -er '.UpdatedAt | select(type=="string" and length>0)' cache/db/metadata.json)
  echo "$db"
  node "$src/check.mjs" "$kind.json" "$kind-secrets.json" "$kind-meta.json" "$kind" "$arch" "$config"
  if [[ $kind == node ]]; then
    rm node.tar
  else
    # Bind each scanned archive's observed version to its native receipt.
    busybox=$(jq -er '.Results[] | select(.Type == "alpine") | .Packages[] | select(.Name == "busybox") | .Version' "$kind.json")
    receipts+=("$archive_sha" "$config" "$db" "$busybox")
  fi
done
if [[ -n ${ADOPTION_DATABASE_SOURCE:-} ]]; then
  [[ $stage == false && $engine == docker ]]
  bash "$src/adoption-db.sh" "$ADOPTION_DATABASE_SOURCE" "$arch" "$prefix" "$work"
fi
bash "$src/smoke.sh" "$engine" "$prefix" "$repo" "$work"
remove_images

# Recheck the pre-scan hashes after both images have passed the complete stack.
mkdir bundle
mv caddy.tar bundle/
mv runtime.tar bundle/node.tar
digest=$(python3 -I -B "$src/handoff.py" seal bundle "$arch" "$revision" "${receipts[@]}")
bash "$src/accept.sh" "$engine" "$work/bundle" "$arch" "$revision" "$digest"
if "$stage"; then
  output=$(mktemp -d "${RUNNER_TEMP:?}/candidates.XXXXXXXX")
  mv bundle "$output/"
  printf 'path=%s/bundle\ndigest=%s\n' "$output" "$digest" >> "${GITHUB_OUTPUT:?}"
else
  echo "Dry run passed for linux/$arch, verified bundle SHA-256 $digest"
fi
