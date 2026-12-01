FROM ghcr.io/lhsalas/pto-calendar-node:24.23.0-alpine3.24-openssl-3.5.10-r0-40d8d374adeb-46723311545-1@sha256:e593bb44a83dc8c85bce8f80262af6a69e19f4106abbe169b4fb2ed6e99a812f AS build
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
