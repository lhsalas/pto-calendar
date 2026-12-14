FROM node:26.15.0-alpine3.24@sha256:5ad993aa6dbdfde1ee44f2e9d3cfba127e9985815965d4269b7ade77b54a8392 AS build
RUN --mount=type=bind,source=infra/runtime-base-images/install-node-alpine-fixes.sh,target=/tmp/install-node-alpine-fixes.sh sh /tmp/install-node-alpine-fixes.sh
WORKDIR /app
COPY package.json package-lock.json ./
COPY frontend/package.json ./frontend/package.json
RUN npm ci --ignore-scripts --include-workspace-root
COPY frontend ./frontend
ENV VITE_API_BASE_URL=
RUN npm run build -w frontend

FROM ghcr.io/lhsalas/pto-calendar-nginx:1.30.8-alpine3.24-slim-openssl-3.5.10-r0-9fe89f7d4a76-47964424691-1@sha256:bb6309edf2577bc8a843303040cbf2a64823d0c5b4b93a7a33d9955f0620194a AS runtime
COPY --from=build /app/frontend/dist /usr/share/nginx/html
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
