FROM ghcr.io/lhsalas/pto-calendar-node:24.23.0-alpine3.24-openssl-3.5.10-r0-40d8d374adeb-46723311545-1@sha256:e593bb44a83dc8c85bce8f80262af6a69e19f4106abbe169b4fb2ed6e99a812f AS build
RUN apk add --no-cache openssl
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
RUN npm ci --ignore-scripts --include-workspace-root
COPY backend ./backend
RUN npx prisma generate --config=backend/prisma.config.ts
RUN npm run build -w backend

FROM ghcr.io/lhsalas/pto-calendar-node:24.23.0-alpine3.24-openssl-3.5.10-r0-40d8d374adeb-46723311545-1@sha256:e593bb44a83dc8c85bce8f80262af6a69e19f4106abbe169b4fb2ed6e99a812f AS runtime
RUN apk add --no-cache openssl
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
RUN npm ci --omit=dev --ignore-scripts --include-workspace-root
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/backend/dist ./backend/dist
COPY --from=build /app/backend/prisma ./backend/prisma
COPY --from=build /app/backend/prisma.config.ts ./backend/prisma.config.ts
EXPOSE 3000
CMD ["node", "backend/dist/index.js"]
