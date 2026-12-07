FROM node:26.14.0-alpine3.24@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f AS build
RUN --mount=type=bind,source=infra/runtime-base-images/install-node-alpine-fixes.sh,target=/tmp/install-node-alpine-fixes.sh sh /tmp/install-node-alpine-fixes.sh
WORKDIR /app
COPY package.json package-lock.json ./
COPY frontend/package.json ./frontend/package.json
RUN npm ci --ignore-scripts --include-workspace-root
COPY frontend ./frontend
ENV VITE_API_BASE_URL=
RUN npm run build -w frontend

FROM ghcr.io/lhsalas/pto-calendar-nginx:1.30.8-alpine3.24-slim-openssl-3.5.10-r0-40d8d374adeb-46723311545-1@sha256:2300d16888a2f04c3d19a0223583b730a87c28415b4c425c2a4727fc2140a978 AS runtime
COPY --from=build /app/frontend/dist /usr/share/nginx/html
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
