#!/usr/bin/env bash
# Exercise the real Dockerfile stages and proxy configs, using only synthetic data.
set -euo pipefail
engine=$1 prefix=$2 repo=$3 work=$4
cd "$work"
net=${prefix#localhost/}
containers=()
cleanup() {
  for id in "${containers[@]}"; do "$engine" rm -fv "$id" >/dev/null || true; done
  "$engine" network rm "$net" >/dev/null
}
# Copy tracked app files only. No VM .env or registry credentials enter this context.
mkdir app
# Preserve normal permissions for public assets copied into the Nginx stage.
git -C "$repo" archive HEAD -- package.json package-lock.json backend frontend .dockerignore |
  (umask 022; tar -C app -xf -)
cp "$repo/Caddyfile" Caddyfile
inventory=$(node "$repo/infra/security/production-images.mjs")
postgres=$(printf '%s\n' "$inventory" | grep '^ghcr.io/lhsalas/pto-calendar-postgres:')
nginx=$(printf '%s\n' "$inventory" | grep '^ghcr.io/lhsalas/pto-calendar-nginx:')
postgres="${postgres%%:*}@${postgres#*@}"
nginx="${nginx%%:*}@${nginx#*@}"
"$engine" pull "$postgres" >/dev/null
"$engine" pull "$nginx" >/dev/null
# Only replace the Node FROMs and the signed updates now in that base.
# Use the digest alone for Nginx so Podman and Docker resolve the same index.
for component in frontend backend; do
  sed -E "s|^FROM node:[^ ]+ AS |FROM $prefix:node AS |; /install-node-alpine-fixes/d; s|^FROM ghcr.io/lhsalas/pto-calendar-nginx:[^ ]+ AS |FROM $nginx AS |" \
    "app/$component/Dockerfile" > "$component.Dockerfile"
done
[[ $(grep -Fc "FROM $nginx AS " frontend.Dockerfile) == 1 ]]
[[ $(grep -Fc "FROM $prefix:node AS " backend.Dockerfile) == 2 ]]
[[ $(grep -Fc "FROM $prefix:node AS " frontend.Dockerfile) == 1 ]]
"$engine" build --pull=false -t "$prefix:builder" -f backend.Dockerfile --target build app
for component in frontend backend; do
  "$engine" build --pull=false -t "$prefix:$component" -f "$component.Dockerfile" app
done
mkdir empty
"$engine" build --pull=false --network none -t "$prefix:runtime-backend" \
  --build-arg "PRIVATE=$prefix:backend" --build-arg "RUNTIME=$prefix:runtime" \
  -f "$repo/infra/runtime-base-images/candidates/runtime-backend.Dockerfile" empty

# Start each path with a separate empty database, volumes and network.
builder=builder
frontend=frontend
bootstrap=(npx --offline tsx backend/prisma/bootstrap.ts)
exercise() (
  local backend=$1
  shift
  "$engine" network create --internal "$net" >/dev/null
  trap cleanup EXIT
  start() {
    local id
    id=$("$engine" run -d --network "$net" "$@")
    containers+=("$id")
  }
  start --network-alias db -e POSTGRES_USER=pto -e POSTGRES_PASSWORD=pto -e POSTGRES_DB=pto_test "$postgres"
  db=${containers[0]}
  # Wait for the final server, since initdb also starts a temporary socket.
  local ready=false
  for _ in {1..45}; do
    if "$engine" exec "$db" pg_isready -h 127.0.0.1 -U pto -d pto_test >/dev/null; then
      ready=true
      break
    fi
    sleep 1
  done
  [[ $ready == true ]] || { echo 'PostgreSQL readiness timed out' >&2; exit 1; }
  if [[ $backend == adopted-backend ]]; then
    "$engine" exec "$db" "${probe[@]}" >/dev/null
    echo 'Verified direct PostgreSQL health check from Compose'
  fi
  envs=(-e NODE_ENV=test -e PORT=3000 -e "SESSION_SECRET=$(openssl rand -hex 32)"
        -e 'DATABASE_URL=postgresql://pto:pto@db:5432/pto_test?schema=public')
  "$engine" run --rm --network "$net" "${envs[@]}" "$prefix:$backend" "$@" migrate deploy --config=backend/prisma.config.ts
  # The bootstrap prints a setup link. Discard it and verify the row via SQL.
  "$engine" run --rm --network "$net" "${envs[@]}" -e LEAD_EMAIL=probe@example.com \
    "$prefix:$builder" "${bootstrap[@]}" >/dev/null 2>&1
  "$engine" exec "$db" createdb -U pto pto_restore_test
  "$engine" exec "$db" pg_dump -U pto pto_test | \
    "$engine" exec -i "$db" psql -Xq -v ON_ERROR_STOP=1 -U pto pto_restore_test >/dev/null
  [[ $("$engine" exec "$db" psql -At -U pto pto_restore_test -c \
    "select count(*) from users where email='probe@example.com' and setup_token_hash is not null") == 1 ]]

  start --network-alias backend "${envs[@]}" "$prefix:$backend"
  start --network-alias nginx "$prefix:$frontend"
  "$engine" exec "${containers[2]}" nginx -t
  start -e HOST=localhost -e ACME_EMAIL=ops@example.com \
    -v "$work/Caddyfile:/etc/caddy/Caddyfile:ro,Z" "$prefix:caddy"
  edge=${containers[3]}
  curl_tls=("$engine" exec "$edge" curl -fsS --http2 --cacert /data/caddy/pki/authorities/local/root.crt)
  for _ in {1..45}; do
    if "${curl_tls[@]}" https://localhost/health > health.json 2>/dev/null; then break; fi
    sleep 1
  done
  jq -e '.status == "ok"' health.json >/dev/null
  "${curl_tls[@]}" https://localhost/ready | jq -e '.status == "ready" and .db == "ok"' >/dev/null
  echo "Database readiness verified through Caddy, Nginx and Prisma"
  [[ $("$engine" exec "$edge" curl -sS -o /dev/null -w '%{http_code}' http://localhost/) == 308 ]]
  "${curl_tls[@]}" https://localhost/ > index.html
  grep -q '<div id="root"' index.html
  "${curl_tls[@]}" https://localhost/favicon.svg > favicon.svg
  cmp app/frontend/public/favicon.svg favicon.svg
  echo 'Public asset verified through Caddy and Nginx'
  "${curl_tls[@]}" -I https://localhost/ > response
  grep -q '^HTTP/2 200' response
  [[ $(grep -ic '^strict-transport-security:' response) == 1 ]]
  grep -iq '^strict-transport-security: max-age=31536000; includeSubDomains; preload' response
  grep -iq '^content-security-policy:' response
  echo "$backend migration, bootstrap, database restore and HTTPS smoke passed"
)
exercise backend npx --offline prisma
exercise runtime-backend node node_modules/prisma/build/index.js

if [[ -n ${ADOPTION_DATABASE_SOURCE:-} ]]; then
  src="$repo/infra/runtime-base-images/candidates"
  # Copy the same tracked application inputs as the first two exercises.
  node "$src/adoption.mjs" --local "$prefix" adoption
  tar -C app --exclude=./backend/Dockerfile --exclude=./frontend/Dockerfile -cf - . | (umask 022; tar -C adoption -xf -)
  mkdir -p adoption/infra/runtime-base-images/candidates
  cp "$src"/{npm.sha256,prepare-npm.sh} adoption/infra/runtime-base-images/candidates/
  cp Caddyfile adoption/
  postgres="$prefix:postgres"
  builder=adopted-builder
  frontend=adopted-frontend
  # Resolve configuration only. Use the isolated network above, no host ports.
  : > empty.env
  DB_USER=pto DB_NAME=pto_test DB_PASSWORD=fixture SESSION_SECRET=fixture CORS_ORIGIN=https://localhost HOST=localhost \
    ACME_EMAIL=ops@example.com RATE_LIMIT_REDIS_URL=rediss://example.invalid \
    docker compose --env-file "$work/empty.env" --profile bootstrap -f adoption/docker-compose.prod.yml config --format json > stack.json
  jq -e --arg pg "$postgres" --arg edge "$prefix:caddy" '
    .services.db.image == $pg and .services.caddy.image == $edge and
    .services.db.healthcheck.test == ["CMD","pg_isready","-U","pto","-d","pto_test"] and
    .services.bootstrap.build.target == "build" and
    .services.bootstrap.command == ["npx","--offline","tsx","backend/prisma/bootstrap.ts"] and
    .services.migrate.command == ["node","node_modules/prisma/build/index.js","migrate","deploy","--config=backend/prisma.config.ts"]' stack.json >/dev/null
  mapfile -t probe < <(jq -r '.services.db.healthcheck.test[1:][]' stack.json)
  mapfile -t bootstrap < <(jq -r '.services.bootstrap.command[]' stack.json)
  mapfile -t migrate < <(jq -r '.services.migrate.command[0:2][]' stack.json)
  docker build --pull=false -t "$prefix:$builder" -f adoption/backend/Dockerfile --target build adoption
  # Match every npm file in the reconstructed build stage to the scanned tree.
  docker run --rm --network none "$prefix:$builder" sh -eo pipefail -c \
    'cd /usr/local/lib/node_modules/npm && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum' |
    cmp - expected.sha256
  for component in frontend backend; do
    docker build --pull=false -t "$prefix:adopted-$component" -f "adoption/$component/Dockerfile" adoption
  done
  docker run --rm --network none "$prefix:adopted-backend" sh -ec '
    test "$(id -u)" = 1000
    for cmd in npm npx corepack yarn; do if command -v "$cmd"; then exit 1; fi; done
    files=$(find /app \( -path "*/node_modules/npm" -o -path "*/@npmcli/agent" -o -name proxy-agent-negotiate \))
    test -z "$files"'
  exercise adopted-backend "${migrate[@]}"
fi
