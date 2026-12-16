FROM docker.io/library/alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
LABEL org.opencontainers.image.description="PTO Node.js runtime without npm"
LABEL org.opencontainers.image.vendor="PTO Calendar" org.opencontainers.image.title="PTO Calendar runtime with Node.js" \
      org.opencontainers.image.url="https://github.com/lhsalas/pto-calendar" \
      io.pto-calendar.notices="/usr/share/doc/pto-calendar/NOTICE.txt"
LABEL org.opencontainers.image.source="https://github.com/lhsalas/pto-calendar-images" io.pto-calendar.family="node-runtime"
RUN --mount=type=bind,source=install-node-alpine-fixes.sh,target=/tmp/fixes.sh \
    sh /tmp/fixes.sh && apk add --no-cache libatomic=15.2.0-r5 libgcc=15.2.0-r5 libstdc++=15.2.0-r5 \
    && addgroup -g 1000 node && adduser -D -u 1000 -G node node
COPY node /usr/local/bin/node
COPY LICENSE /usr/local/LICENSE
COPY NOTICE.txt /usr/share/doc/pto-calendar/NOTICE.txt
USER 1000:1000
CMD ["node"]
