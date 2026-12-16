# PTO Calendar PostgreSQL 16 security-remediation image.
#
# LOCAL BUILD/TEST SOURCE ONLY. This Dockerfile does not publish, push, deploy,
# change compose/policy, or alter scanner behavior.

# Build with an empty context. This file intentionally has no COPY from the
# repository, database, .env, credentials, or any other local path.
#
# Base is the immutable multi-arch Docker Official index observed 2026-12-01.
# The native Docker build selects the matching amd64/arm64 child. Do not replace
# this digest with a tag or with an architecture-specific child in the runtime
# Dockerfile: the multi-arch index is the production pin.
FROM docker.io/library/postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d AS gosu-builder

# Signed Alpine v3.24 repositories are already configured in the base.
# Build the exact upstream gosu source revision, not a downloaded binary.
ENV GOSU_VERSION=1.20 \
    GOSU_COMMIT=29b939aa5bd4dc588af765b8248f6e39150d2565 \
    GOPATH=/go \
    GOMODCACHE=/go/pkg/mod \
    GOTOOLCHAIN=local \
    CGO_ENABLED=0

RUN apk add --no-cache go=1.26.12-r0 git

# Preserve the notices from the exact source tarball used by Alpine.
RUN set -eu; \
    wget -O /tmp/krb5.tgz https://web.mit.edu/kerberos/dist/krb5/1.22/krb5-1.22.4.tar.gz; \
    echo '969021454c4bf0c0498dfe39741df95162df00245bffb60e48686f3ff49df63456639071b61e87fa8880aff706d63f21826cd71e51070b885152e985afce00e5  /tmp/krb5.tgz' | sha512sum -c -; \
    mkdir -p /out/krb5; \
    tar -xzOf /tmp/krb5.tgz krb5-1.22.4/NOTICE > /out/krb5/krb5-NOTICE.txt; \
    tar -xzOf /tmp/krb5.tgz krb5-1.22.4/src/lib/gssapi/LICENSE > /out/krb5/krb5-GSSAPI-LICENSE.txt

RUN git clone --depth 1 --branch "${GOSU_VERSION}" \
        https://github.com/tianon/gosu.git /src/gosu \
 && test "$(git -C /src/gosu rev-parse HEAD)" = "${GOSU_COMMIT}" \
 && test "$(git -C /src/gosu describe --tags --exact-match)" = "${GOSU_VERSION}"

WORKDIR /src/gosu
RUN go version \
 && go mod download \
 && go mod verify \
 && go build -v -trimpath -ldflags '-d -w' -buildvcs=true \
        -o /out/gosu github.com/tianon/gosu \
 && go version -m /out/gosu > /out/gosu-buildinfo.txt \
 && grep -Fq "go1.26.12" /out/gosu-buildinfo.txt \
 && grep -Fq "vcs.revision=${GOSU_COMMIT}" /out/gosu-buildinfo.txt \
 && grep -Fq "vcs.modified=false" /out/gosu-buildinfo.txt \
 && /out/gosu --version

FROM docker.io/library/postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d

LABEL org.opencontainers.image.base.name="docker.io/library/postgres:16-alpine" \
      org.opencontainers.image.base.digest="sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d" \
      org.opencontainers.image.title="PTO Calendar PostgreSQL 16" \
      org.opencontainers.image.description="PostgreSQL 16.16 Alpine 3.24.4 with signed upstream libxml2 2.13.9-r5, OpenSSL 3.5.10-r0 and gosu 1.20 rebuilt from exact source with Go 1.26.12" \
      org.opencontainers.image.source="https://github.com/lhsalas/pto-calendar" \
      io.pto.postgres-image.base="postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d" \
      io.pto.postgres-image.libxml2="2.13.9-r5" \
      io.pto.postgres-image.openssl="3.5.10-r0" \
      io.pto.postgres-image.gosu.version="1.20" \
      io.pto.postgres-image.gosu.commit="29b939aa5bd4dc588af765b8248f6e39150d2565" \
      io.pto.postgres-image.go.version="go1.26.12"

# Upgrade libxml2 and OpenSSL first, all from the base's signed
# Alpine v3.24 repositories. The exact assertions fail closed if the repository
# no longer resolves the intended revisions. The APKs are retained in the
# provenance directory so validate.sh can re-verify their signatures offline.
RUN apk upgrade --no-cache libxml2 libcrypto3 libssl3 \
 && apk info -e 'libxml2=2.13.9-r5' >/dev/null \
 && apk info -e 'libcrypto3=3.5.10-r0' >/dev/null \
 && apk info -e 'libssl3=3.5.10-r0' >/dev/null \
 && install -d -m 0755 /usr/share/postgres-image/provenance \
 && apk fetch --no-cache -o /usr/share/postgres-image/provenance \
        libxml2 libcrypto3 libssl3 \
 && test -f /usr/share/postgres-image/provenance/libxml2-2.13.9-r5.apk \
 && test -f /usr/share/postgres-image/provenance/libcrypto3-3.5.10-r0.apk \
 && test -f /usr/share/postgres-image/provenance/libssl3-3.5.10-r0.apk \
 && apk verify /usr/share/postgres-image/provenance/libxml2-2.13.9-r5.apk \
 && apk verify /usr/share/postgres-image/provenance/libcrypto3-3.5.10-r0.apk \
 && apk verify /usr/share/postgres-image/provenance/libssl3-3.5.10-r0.apk \
 && cd /usr/share/postgres-image/provenance \
 && sha256sum libxml2-2.13.9-r5.apk \
               libcrypto3-3.5.10-r0.apk \
               libssl3-3.5.10-r0.apk > packages.sha256

RUN install -d -m 0755 \
        /usr/share/licenses/pto-postgres \
        /usr/share/postgres-image

# BEGIN verified Kerberos update
# The BusyBox proof reuses this block on its pinned PostgreSQL predecessor.
COPY --from=gosu-builder /out/krb5/ /usr/share/licenses/pto-postgres/
RUN set -eu; \
    cd /usr/share/licenses/pto-postgres; \
    echo 'a11085f3471c71bead67a61038d45cb60b306434ccaaaeef2f59ffb4b474077e  krb5-NOTICE.txt' | sha256sum -c -; \
    echo 'c4ab82b506f53b97e7bf7ee2b71152da792e0d5578da4089ed17b4dd8798aedf  krb5-GSSAPI-LICENSE.txt' | sha256sum -c -; \
    cd /usr/share/postgres-image/provenance; \
    case "$(apk --print-arch)" in \
      x86_64) hash=c5a1ead1ac402f4afe3974f4d10c2de3d29bd48c04bfb62501202c88dccc1b37 ;; \
      aarch64) hash=7f2a9e3f392569faa3c74fe97d4349cc69052e1036c4a0b39d528431e027425d ;; \
      *) exit 1 ;; \
    esac; \
    apk --no-network info -e 'krb5-libs=1.22.3-r0' >/dev/null; \
    apk fetch --no-cache -o . krb5-libs; \
    echo "$hash  krb5-libs-1.22.4-r0.apk" | sha256sum -c -; \
    apk verify krb5-libs-1.22.4-r0.apk; \
    cp /etc/apk/world /tmp/world.krb5; \
    apk --no-network add --upgrade ./krb5-libs-1.22.4-r0.apk; \
    cat /tmp/world.krb5 > /etc/apk/world; \
    rm /tmp/world.krb5; \
    apk --no-network add --simulate; \
    apk --no-network info -e 'krb5-libs=1.22.4-r0' >/dev/null; \
    tar -xzOf krb5-libs-1.22.4-r0.apk usr/lib/libkrb5.so.3.3 | cmp - /usr/lib/libkrb5.so.3.3; \
    sha256sum krb5-libs-1.22.4-r0.apk >> packages.sha256
# END verified Kerberos update

# Binary and complete Go build metadata; no source tree or .git directory is
# copied into the final image.
COPY --from=gosu-builder /out/gosu /usr/local/bin/gosu
COPY --from=gosu-builder /out/gosu-buildinfo.txt /usr/share/postgres-image/gosu-buildinfo.txt

# Applicable redistributable licenses for the added binary. Upstream gosu 1.20
# is Apache-2.0 (its LICENSE and main.go identify Apache-2.0), despite a common
# assumption that gosu is MIT; do not mislabel it. The signed Alpine Go toolchain
# carries the Go Authors BSD text and patent grant under its vendored source tree
# (the package omits a top-level LICENSE); the two statically linked modules are
# Apache-2.0 (moby/sys/user) and BSD-3-Clause (x/sys) with the Go patent grant.
COPY --from=gosu-builder /src/gosu/LICENSE \
    /usr/share/licenses/pto-postgres/gosu-Apache-2.0.txt
COPY --from=gosu-builder /go/pkg/mod/github.com/moby/sys/user@v0.4.1/LICENSE \
    /usr/share/licenses/pto-postgres/moby-sys-user-Apache-2.0.txt
COPY --from=gosu-builder /go/pkg/mod/golang.org/x/sys@v0.1.0/LICENSE \
    /usr/share/licenses/pto-postgres/golang-x-sys-BSD-3-Clause.txt
COPY --from=gosu-builder /go/pkg/mod/golang.org/x/sys@v0.1.0/PATENTS \
    /usr/share/licenses/pto-postgres/golang-x-sys-PATENTS.txt
COPY --from=gosu-builder /usr/lib/go/src/vendor/golang.org/x/sys/LICENSE \
    /usr/share/licenses/pto-postgres/go-stdlib-BSD-3-Clause.txt
COPY --from=gosu-builder /usr/lib/go/src/vendor/golang.org/x/sys/PATENTS \
    /usr/share/licenses/pto-postgres/go-stdlib-PATENTS.txt

RUN chmod 0755 /usr/local/bin/gosu \
 && /usr/local/bin/gosu --version \
 && /usr/local/bin/gosu nobody true \
 && test -L /usr/local/bin/su-exec \
 && /usr/local/bin/su-exec nobody true \
 && test -s /usr/share/licenses/pto-postgres/gosu-Apache-2.0.txt \
 && grep -Fq 'Apache License' /usr/share/licenses/pto-postgres/gosu-Apache-2.0.txt \
 && test -s /usr/share/licenses/pto-postgres/go-stdlib-BSD-3-Clause.txt \
 && grep -Fq 'Copyright 2009 The Go Authors' /usr/share/licenses/pto-postgres/go-stdlib-BSD-3-Clause.txt \
 && test -s /usr/share/licenses/pto-postgres/go-stdlib-PATENTS.txt \
 && grep -Fq 'Additional IP Rights Grant' /usr/share/licenses/pto-postgres/go-stdlib-PATENTS.txt \
 && test -s /usr/share/licenses/pto-postgres/moby-sys-user-Apache-2.0.txt \
 && grep -Fq 'Apache License' /usr/share/licenses/pto-postgres/moby-sys-user-Apache-2.0.txt \
 && test -s /usr/share/licenses/pto-postgres/golang-x-sys-BSD-3-Clause.txt \
 && test -s /usr/share/licenses/pto-postgres/golang-x-sys-PATENTS.txt \
 && test -s /usr/share/postgres-image/gosu-buildinfo.txt \
 && test -d /usr/share/postgres-image/provenance \
 && apk info -e 'libcrypto3=3.5.10-r0' >/dev/null \
 && apk info -e 'libssl3=3.5.10-r0' >/dev/null \
 && test -s /usr/share/postgres-image/provenance/libxml2-2.13.9-r5.apk \
 && test -s /usr/share/postgres-image/provenance/libcrypto3-3.5.10-r0.apk \
 && test -s /usr/share/postgres-image/provenance/libssl3-3.5.10-r0.apk
