FROM node:26.15.0-alpine3.24@sha256:5ad993aa6dbdfde1ee44f2e9d3cfba127e9985815965d4269b7ade77b54a8392 AS runtime
RUN --mount=type=bind,source=install-node-alpine-fixes.sh,target=/tmp/install-node-alpine-fixes.sh sh /tmp/install-node-alpine-fixes.sh
LABEL org.opencontainers.image.source="https://github.com/lhsalas/pto-calendar"
WORKDIR /app
COPY app/pto-mcp.mjs THIRD-PARTY.txt ./
# An absent origin always fails the managed pair check, even with a mounted home.
ENV NODE_ENV=production PTO_API_ORIGIN=""
USER node
ENTRYPOINT ["node", "/app/pto-mcp.mjs"]
