# Alpine 3.24.4, native build tools only. No project inputs or keys in the image.
FROM docker.io/library/alpine@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
RUN apk add --no-cache abuild=3.17.0-r0 gcc=15.2.0-r5 alpine-sdk bash busybox-extras su-exec \
    linux-headers openssl-dev openssl-libs-static zlib-dev zlib-static bison flex texinfo gawk \
    zip gmp-dev mpfr-dev mpc1-dev isl-dev libucontext-dev meson samurai cmake libcap-dev \
    libidn2-dev libunistring-dev libpsl-dev nghttp2-dev libev-dev c-ares-dev brotli-dev \
    zstd-dev groff perl scdoc lua5.5 lua5.5-dev lua5.5-lzlib grep python3-dev py3-gpep517 \
    py3-setuptools py3-wheel gtest-dev cunit-dev cmocka-dev \
    && adduser -D buildozer && addgroup buildozer abuild
