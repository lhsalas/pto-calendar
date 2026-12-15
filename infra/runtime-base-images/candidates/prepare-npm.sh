#!/usr/bin/env bash
# Assemble the disposable Node candidate without running downloaded package code.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
mkdir "$1"
cd "$1"
cli=37ea4301ec684c531363f013af1e1ecb686361c9
pacote=d3400e682d50bfb5c8a73f6a30e06ab8d1b84d5e
while read -r hash file; do
  case "$file" in
    *.tgz)
      package=${file%-*}
      url="https://registry.npmjs.org/$package/-/$file" ;;
    cli/*) url="https://raw.githubusercontent.com/fabenejr/cli/$cli/${file#cli/}" ;;
    pacote/*) url="https://raw.githubusercontent.com/fabenejr/pacote/$pacote/${file#pacote/}" ;;
    *) exit 1 ;;
  esac
  mkdir -p "$(dirname "$file")"
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 --max-time 90 "$url" -o "$file"
done < "$src/npm.sha256"
sha256sum --strict -c "$src/npm.sha256"

unpack() {
  mkdir -p "$2"
  tar -xzf "$1" --no-same-owner --strip-components=1 -C "$2"
}
unpack npm-12.2.3.tgz npm
modules=npm/node_modules
rm -r "$modules"/{node-gyp,tar}
unpack tar-8.1.8.tgz "$modules/tar"
unpack node-gyp-13.2.0.tgz "$modules/node-gyp"
# Only node-gyp requires undici 8. Leave npm's own undici 6 intact.
unpack undici-8.14.1.tgz "$modules/node-gyp/node_modules/undici"
cp -R cli/lib/. npm/lib/
cp -R cli/workspaces/libnpmdiff/lib/. "$modules/libnpmdiff/lib/"
cp -R pacote/lib/. "$modules/pacote/lib/"
for pkg in npm "$modules/libnpmdiff" "$modules/pacote"; do
  jq '.dependencies.tar = "8.1.8"' "$pkg/package.json" > manifest
  mv manifest "$pkg/package.json"
done
jq '.dependencies.minizlib = "3.1.0"' "$modules/pacote/package.json" > manifest
mv manifest "$modules/pacote/package.json"
# Only the tree copied into the image needs to be readable by other users.
# Preserve executable bits on scripts even when the runner uses umask 077.
chmod -R u=rwX,go=rX npm
