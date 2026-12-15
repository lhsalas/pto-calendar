# Smoke fixture. Only the prepared application crosses the build boundary.
ARG PRIVATE
ARG RUNTIME
FROM ${PRIVATE} AS prepared
FROM ${RUNTIME}
WORKDIR /app
ENV NODE_ENV=production
COPY --from=prepared /app/ /app/
RUN test "$(id -u)" = 1000 && ! command -v npm && ! command -v npx && \
    files=$(find /app \( -path '*/node_modules/npm' -o -path '*/@npmcli/agent' -o -name proxy-agent-negotiate \)) && \
    test -z "$files"
EXPOSE 3000
CMD ["node", "backend/dist/index.js"]
