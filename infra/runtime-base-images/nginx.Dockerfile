# PTO Calendar Nginx runtime base image with the CVE-2026-124709 OpenSSL fix.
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
# 2026-12-01. A native Docker build selects the matching amd64/arm64 child.
# Do not replace this digest with a tag or an architecture-specific child.

FROM docker.io/library/nginx:1.30-alpine-slim@sha256:e9eaa7298465eab06d618c51556fdcf3fb5061f9ff40bd28ee898fbd7ee7f900

LABEL org.opencontainers.image.base.name="docker.io/library/nginx:1.30-alpine-slim" \
      org.opencontainers.image.base.digest="sha256:e9eaa7298465eab06d618c51556fdcf3fb5061f9ff40bd28ee898fbd7ee7f900" \
      org.opencontainers.image.title="PTO Calendar Nginx runtime base" \
      org.opencontainers.image.description="Nginx 1.30.8 on Alpine 3.24.4 with the signed upstream libcrypto3/libssl3 3.5.10-r0 pair" \
      org.opencontainers.image.source="https://github.com/lhsalas/pto-calendar" \
      io.pto.nginx-image.openssl="3.5.10-r0"

# Upgrade only the paired OpenSSL packages from the signed Alpine v3.24 main
# repository already configured in the base. The exact assertions fail closed
# if the repository stops resolving 3.5.10-r0. No repository, key, URL,
# --repository, or --allow-untrusted option is added. The two APKs are retained
# so validate.sh can re-verify signatures and payload hashes offline.
RUN apk upgrade --no-cache libcrypto3 libssl3 \
 && test "$(cat /etc/alpine-release)" = "3.24.4" \
 && apk info -e 'nginx=1.30.8-r1' >/dev/null \
 && apk info -e 'libcrypto3=3.5.10-r0' >/dev/null \
 && apk info -e 'libssl3=3.5.10-r0' >/dev/null \
 && install -d -m 0755 /usr/share/nginx-image/provenance \
 && apk fetch --no-cache -o /usr/share/nginx-image/provenance libcrypto3 libssl3 \
 && test -f /usr/share/nginx-image/provenance/libcrypto3-3.5.10-r0.apk \
 && test -f /usr/share/nginx-image/provenance/libssl3-3.5.10-r0.apk \
 && apk verify /usr/share/nginx-image/provenance/libcrypto3-3.5.10-r0.apk \
 && apk verify /usr/share/nginx-image/provenance/libssl3-3.5.10-r0.apk \
 && cd /usr/share/nginx-image/provenance \
 && sha256sum libcrypto3-3.5.10-r0.apk \
               libssl3-3.5.10-r0.apk > packages.sha256
