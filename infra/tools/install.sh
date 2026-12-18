#!/bin/sh
# Rendered at release time. Only the verified archive runs locally.
install_pto_tools() (
  set -eu
  umask 077
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) target=linux-x64; expected=@linux-x64@ ;;
    Linux-aarch64|Linux-arm64) target=linux-arm64; expected=@linux-arm64@ ;;
    Darwin-x86_64) target=darwin-x64; expected=@darwin-x64@ ;;
    Darwin-arm64) target=darwin-arm64; expected=@darwin-arm64@ ;;
    *) echo 'Unsupported OS or architecture.' >&2; exit 1 ;;
  esac
  base=https://github.com/lhsalas/pto-calendar/releases/download/tools-v@version@
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  file="$tmp/pto.tar.gz"
  curl -q --proto '=https' -fsSL "$base/pto-@version@-$target.tar.gz" -o "$file"
  if command -v sha256sum >/dev/null 2>&1; then
    sum=$(sha256sum < "$file")
  else
    sum=$(shasum -a 256 < "$file")
  fi
  [ "${sum%% *}" = "$expected" ] || { echo 'PTO archive verification failed.' >&2; exit 1; }
  mkdir "$tmp/bundle"
  tar -xzf "$file" -C "$tmp/bundle"
  unset NODE_OPTIONS NODE_PATH
  "$tmp/bundle/node" "$tmp/bundle/app/setup.mjs" "$@"
)
install_pto_tools "$@"
