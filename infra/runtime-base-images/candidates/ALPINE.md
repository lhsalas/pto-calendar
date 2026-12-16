# Alpine 3.24 source collection for the Caddy and Node candidates

Internal review only. Both images and their source materials remain on hold. This collection covers Alpine inputs. It excludes the application, npm, Node and the Go executable.

## Prepare and verify a private copy

From the same reviewed checkout used to build the candidates, choose a new directory outside the repository. Allow about 250 MiB. The collector uses Python 3.11+ and curl.

```sh
tool=infra/runtime-base-images/candidates/alpine_sources.py
dir="$HOME/pto-alpine-review-$(git rev-parse --short HEAD)"
python3 -I -B "$tool" collect "$dir"
python3 -I -B "$tool" verify "$dir"
(cd "$dir" && sha256sum --strict -c SHA256SUMS)
```

Both `collect` and `collect-git` download inputs into a new directory. The latter recreates the same recipe archives from Alpine's GitHub mirror using Git and gzip. Discard any incomplete download. Use `verify` from a trusted checkout to check the exact file set, pinned recipe hashes, recipe versions, local patches, external input hashes and project files offline. A checksum file alone cannot authenticate its own contents. The collector never runs APKBUILD scripts or unpacks archive paths onto the host.

For a private transfer, collect into a directory named `alpine` and run these commands from its parent. Set `tool` to the absolute path of the reviewed checker. Compare the digest with the separate pin at the exact project revision in the image labels.

```sh
python3 -I -B "$tool" verify alpine
tar --format=gnu --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \
  --mode='u+rwX,go+rX' -cf alpine.tar alpine
printf '%s  alpine.tar\n' "$(cat "$(dirname "$tool")/alpine.tar.sha256")" | sha256sum --strict -c -
```

## Map the layers to the sources

The tab-separated `alpine-sources.tsv` identifies each source package by origin, revision and aports commit. The last two columns list installed APK names. A dash means that no package from that row is installed in the respective image.

- `both` rows remain unchanged across the original and updated package databases.
- `base` rows cover the original BusyBox 1.37.0-r31 and OpenSSL 3.5.9-r0 in the pinned layers.
- `update` covers OpenSSL 3.5.10-r0 on both architectures. `update-x86_64` selects BusyBox 1.37.0-r34 and `update-aarch64` selects the signed 1.37.0-r32 rehearsal packages. The Caddy and npm-free runtime Dockerfiles identify the original image indexes. The Node column describes the runtime after adding libgcc, libatomic and libstdc++. Its original Alpine layer lacks those three packages. `install-node-alpine-fixes.sh` records the target architectures, package hashes and installation steps.
- `build` rows preserve the utmps and skalibs inputs for BusyBox. The r32 and r34 commits have identical file contents in those two recipe directories. The original recipe used utmps 0.1.3.2-r0 and skalibs 2.14.5.0-r0. The replacement used 0.1.3.3-r0 and 2.15.0.0-r0. These appear in the Alpine builder logs for [original AMD64](https://build.alpinelinux.org/buildlogs/build-edge-x86_64/main/busybox/busybox-1.37.0-r31.log), [original ARM64](https://build.alpinelinux.org/buildlogs/build-edge-aarch64/main/busybox/busybox-1.37.0-r31.log), [updated AMD64](https://build.alpinelinux.org/buildlogs/build-3-24-x86_64/main/busybox/busybox-1.37.0-r34.log) and [updated ARM64](https://build.alpinelinux.org/buildlogs/build-3-24-aarch64/main/busybox/busybox-1.37.0-r32.log).

Each `aports-<origin>-<version>.tar.gz` contains the recipe directory under `main/<origin>`, including the original modes, patches, configuration and install hooks. The other 25 inputs use the exact filenames in the APKBUILD SHA-512 lists. Identical inputs are shared. The alpine-base recipe generates alpine-release directly.

For a rebuild, use an isolated Alpine builder on each target architecture. Review the selected recipe, materialize its directory and put its matching external inputs in the builder's distfiles directory. Follow [Alpine's package build instructions](https://wiki.alpinelinux.org/wiki/Creating_an_Alpine_package). For BusyBox retain the matching `busyboxconfig`, patch series, helper sources and installation scripts. The original builds used abuild 3.16.0-r0 and the replacements used 3.17.0-r0. Retain both sets of inputs even where only the new executable is visible.

## Outstanding before distribution

Native CI exercises an isolated transfer and selected package rebuilds on AMD64 and ARM64. The aligned BusyBox r31 check uses a different skalibs version. The installed libzstd differs from fresh builds. Inspect the rebuild logs and the candidate README for limitations. Compare the actual release layers against the inventory again. Reconcile notices, modifications, linkage and exceptions per shipped component, including the GCC runtime libraries, the LGPL alternatives and the Mozilla certificate data. Check the source and notice requirements for all other components separately.

The proposed delivery path is to accompany the binaries with the reviewed sources at the same distribution location. Test access as an unauthenticated recipient, preserve the exact sources for each distributed version and supply the access instructions with the release. See [BusyBox distribution guidance](https://busybox.net/license.html), [GPLv2 section 3](https://opensource.org/license/gpl-2-0) and [MPL 2.0 section 3](https://www.mozilla.org/en-US/MPL/2.0/). No written offer or distribution authorization is made here.
