FROM node:26.15.0-alpine3.24@sha256:5ad993aa6dbdfde1ee44f2e9d3cfba127e9985815965d4269b7ade77b54a8392 AS build
RUN --mount=type=bind,source=infra/runtime-base-images/install-node-alpine-fixes.sh,target=/tmp/install-node-alpine-fixes.sh sh /tmp/install-node-alpine-fixes.sh
RUN apk add --no-cache 'openssl=3.5.10-r0'
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
RUN npm ci --ignore-scripts --include-workspace-root
COPY backend ./backend
RUN npx prisma generate --config=backend/prisma.config.ts
RUN npm run build -w backend

FROM node:26.15.0-alpine3.24@sha256:5ad993aa6dbdfde1ee44f2e9d3cfba127e9985815965d4269b7ade77b54a8392 AS runtime
RUN --mount=type=bind,source=infra/runtime-base-images/install-node-alpine-fixes.sh,target=/tmp/install-node-alpine-fixes.sh sh /tmp/install-node-alpine-fixes.sh
RUN apk add --no-cache 'openssl=3.5.10-r0'
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
RUN npm ci --omit=dev --ignore-scripts --include-workspace-root
# Reuse Prisma's native engine from generation so migrations work offline.
COPY --from=build /app/node_modules/@prisma/engines/schema-engine-* ./node_modules/@prisma/engines/
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/backend/dist ./backend/dist
COPY --from=build /app/backend/prisma ./backend/prisma
COPY --from=build /app/backend/prisma.config.ts ./backend/prisma.config.ts
EXPOSE 3000
CMD ["node", "backend/dist/index.js"]
