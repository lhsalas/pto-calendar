FROM docker.io/library/node:26.15.0-alpine3.24@sha256:5ad993aa6dbdfde1ee44f2e9d3cfba127e9985815965d4269b7ade77b54a8392
LABEL org.opencontainers.image.description="PTO verification candidate with npm 12.2.3 and project tar 8 backports"
LABEL org.opencontainers.image.source="https://github.com/lhsalas/pto-calendar" io.pto-calendar.family="node"
RUN --mount=type=bind,source=install-node-alpine-fixes.sh,target=/tmp/fixes.sh sh /tmp/fixes.sh && rm -r /usr/local/lib/node_modules/npm
COPY npm/ /usr/local/lib/node_modules/npm/
COPY LICENSE /usr/local/LICENSE
COPY NOTICE.txt /usr/share/doc/pto-calendar/NOTICE.txt
RUN test "$(npm --version)" = 12.2.3 && test "$(npx --version)" = 12.2.3
