FROM docker.io/library/caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
LABEL org.opencontainers.image.description="PTO verification candidate with standard Caddy modules rebuilt using Go 1.27.5"
RUN --mount=type=bind,source=install-node-alpine-fixes.sh,target=/tmp/fixes.sh sh /tmp/fixes.sh
COPY caddy /usr/bin/caddy
RUN setcap cap_net_bind_service=+p /usr/bin/caddy && caddy version | grep '^v2.11.9 '
