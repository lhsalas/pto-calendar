# PTO Calendar Node.js runtime base image with the CVE-2026-124709 OpenSSL fix.
#
# LOCAL BUILD/TEST SOURCE ONLY. This file does not publish, push, deploy,
# change compose/policy, or alter scanner behavior.
#
# Build with an EMPTY context. There is deliberately no COPY or ADD in this
# file: the image contains only the pinned official base plus signed upstream
# Alpine packages. No repository checkout, test fixture, .env, credential, or
# scanner result can enter the image.
#
# The base is the immutable Docker Official multi-arch index observed on
# 2026-12-01. The official Node 24.23.0 Alpine 3.24 image still ships the
# vulnerable libcrypto3/libssl3 3.5.9-r0 pair, so this derivative upgrades that
# pair from the same signed Alpine v3.24 main repository. A native Docker build
# selects the matching amd64/arm64 child. Do not replace the digest with a tag
# or an architecture-specific child.

FROM docker.io/library/node:24.23.0-alpine3.24@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c

LABEL org.opencontainers.image.base.name="docker.io/library/node:24.23.0-alpine3.24" \
      org.opencontainers.image.base.digest="sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c" \
      org.opencontainers.image.title="PTO Calendar Node.js runtime base" \
      org.opencontainers.image.description="Node.js 24.23.0 on Alpine 3.24.4 with the signed upstream libcrypto3/libssl3 3.5.10-r0 pair" \
      org.opencontainers.image.source="https://github.com/lhsalas/pto-calendar" \
      io.pto.node-image.openssl="3.5.10-r0"

# Upgrade only the paired OpenSSL packages from the signed Alpine v3.24 main
# repository already configured in the base. The exact assertions fail closed
# if the repository stops resolving 3.5.10-r0. No repository, key, URL,
# --repository, or --allow-untrusted option is added. The two APKs are retained
# so validate.sh can re-verify signatures and payload hashes offline.
RUN apk upgrade --no-cache libcrypto3 libssl3 \
 && test "$(cat /etc/alpine-release)" = "3.24.4" \
 && test "$(node -v)" = "v24.23.0" \
 && apk info -e 'libcrypto3=3.5.10-r0' >/dev/null \
 && apk info -e 'libssl3=3.5.10-r0' >/dev/null \
 && install -d -m 0755 /usr/share/node-image/provenance \
 && apk fetch --no-cache -o /usr/share/node-image/provenance libcrypto3 libssl3 \
 && test -f /usr/share/node-image/provenance/libcrypto3-3.5.10-r0.apk \
 && test -f /usr/share/node-image/provenance/libssl3-3.5.10-r0.apk \
 && apk verify /usr/share/node-image/provenance/libcrypto3-3.5.10-r0.apk \
 && apk verify /usr/share/node-image/provenance/libssl3-3.5.10-r0.apk \
 && cd /usr/share/node-image/provenance \
 && sha256sum libcrypto3-3.5.10-r0.apk \
               libssl3-3.5.10-r0.apk > packages.sha256
