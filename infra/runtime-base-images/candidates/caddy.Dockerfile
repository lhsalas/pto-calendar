FROM docker.io/library/caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
LABEL org.opencontainers.image.description="PTO verification candidate with standard Caddy modules rebuilt using Go 1.27.5"
LABEL org.opencontainers.image.vendor="PTO Calendar" org.opencontainers.image.title="PTO Calendar proxy with Caddy" \
      org.opencontainers.image.url="https://github.com/lhsalas/pto-calendar" \
      org.opencontainers.image.licenses="" io.pto-calendar.notices="/usr/share/doc/pto-calendar/NOTICE.txt"
LABEL org.opencontainers.image.source="https://github.com/lhsalas/pto-calendar-images" io.pto-calendar.family="caddy"
RUN --mount=type=bind,source=install-node-alpine-fixes.sh,target=/tmp/fixes.sh sh /tmp/fixes.sh
COPY caddy /usr/bin/caddy
COPY NOTICE.txt /usr/share/doc/pto-calendar/NOTICE.txt
RUN chmod 0755 /usr/bin/caddy && setcap cap_net_bind_service=+p /usr/bin/caddy && caddy version | grep '^v2.11.9 '
