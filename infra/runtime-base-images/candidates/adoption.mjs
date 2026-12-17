// Prepare a review directory only. Never edit the checkout or contact a registry.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { productionImages } from '../../security/production-images.mjs';
import { inventoryHash, isMarkerDigest } from '../../security/private-scan.mjs';
import { validatePolicy } from '../../security/image-risk-policy.mjs';

const script = fileURLToPath(import.meta.url);
const root = resolve(dirname(script), '../../..');
const policyPath = 'infra/security/image-risk-acceptances.json';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Keep the transformation narrow. Re-review even a new FROM, volume or command.
const sources = {
  'backend/Dockerfile': '592c5b48a480d2e3daa977a6e808975a25dc1caa8e91440427c720e1f4b8148b',
  'frontend/Dockerfile': 'a0ed4826b542399b4d1a0d553fec1b266d8c1f626d9f332f21fecf11020d7fd2',
  'docker-compose.prod.yml': '9cd0dc844b2afb074d135a5ad9a2ce36672cd45c951135fc5d261f46126789a0',
  [policyPath]: 'd1331fdaa0ecbfd51215390a8a5dbb784a30d2e6d0a9cddb878ff48bf3049b99',
};

const versions = {
  caddy: 'private-caddy:2.11.9-alpine',
  node: 'private-node:26.15.0-alpine3.24-runtime',
  postgres: 'postgres:16.16-alpine3.24-openssl-3.5.10-r0',
};

function reviewedIndexes(directory, previous) {
  const pins = JSON.parse(readFileSync(join(directory, 'pins.json'), 'utf8'));
  assert.deepEqual(Object.keys(pins).sort(), Object.keys(versions));
  const seen = new Set(previous.images.map(({ image }) => image.split('@')[1]));
  let pair;
  for (const [kind, version] of Object.entries(versions)) {
    const ref = pins[kind];
    const prefix = 'ghcr.io/lhsalas/pto-calendar-' + version + '-';
    assert.ok(typeof ref === 'string' && ref.startsWith(prefix), 'unexpected package or version');
    const match = /^([a-f0-9]{12}-[1-9]\d{0,15}-1)@(sha256:[a-f0-9]{64})$/.exec(
      ref.slice(prefix.length),
    );
    assert.ok(match && match[0] === ref.slice(prefix.length), 'invalid run tag or digest');
    const [, run, digest] = match;
    if (kind === 'caddy') pair = run;
    if (kind === 'node') assert.equal(run, pair, 'mixed controller runs');
    assert.ok(!isMarkerDigest(digest), 'marker index');
    assert.ok(!seen.has(digest), 'stale or duplicate index');
    seen.add(digest);
    const bytes = readFileSync(join(directory, kind + '.index.json'));
    assert.equal('sha256:' + sha256(bytes), digest, 'index digest mismatch');
    const index = JSON.parse(bytes);
    assert.equal(index.schemaVersion, 2);
    assert.ok(
      [
        'application/vnd.oci.image.index.v1+json',
        'application/vnd.docker.distribution.manifest.list.v2+json',
      ].includes(index.mediaType),
    );
    assert.ok(Array.isArray(index.manifests));
    assert.deepEqual(
      index.manifests.map((m) => m?.platform?.architecture).sort(),
      ['amd64', 'arm64'],
      'expected one manifest per architecture',
    );
    for (const child of index.manifests) {
      assert.equal(child.platform.os, 'linux', 'expected a Linux manifest');
      assert.ok(
        [
          'application/vnd.oci.image.manifest.v1+json',
          'application/vnd.docker.distribution.manifest.v2+json',
        ].includes(child.mediaType),
      );
      assert.ok(Number.isSafeInteger(child.size) && child.size > 0, 'invalid manifest size');
      assert.match(child.digest, /^sha256:[a-f0-9]{64}$/);
      assert.ok(!isMarkerDigest(child.digest), 'marker child');
      assert.ok(!seen.has(child.digest), 'duplicate child');
      seen.add(child.digest);
    }
  }
  return pins;
}

// Separate scratch stage for the tools needed to reconstruct the already
// reviewed npm tree. Only its verified npm directory goes into build stages.
function tools(node) {
  return `FROM ${node} AS tools
USER root
COPY infra/runtime-base-images/candidates/prepare-npm.sh infra/runtime-base-images/candidates/npm.sha256 /prepare/
RUN apk add --no-cache bash=5.3.9-r1 coreutils=9.11-r0 curl=8.23.0-r0 jq=1.8.2-r0 tar=1.35-r5 && bash /prepare/prepare-npm.sh /prepared

`;
}

function withNpm(node, stage) {
  return `FROM ${node} AS ${stage}
USER root
COPY --from=tools /prepared/npm/ /usr/local/lib/node_modules/npm/
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx && test "$(npm --version)" = 12.2.3
`;
}

function dockerfile(source, node, backend) {
  const stages = source
    .replace(/^RUN --mount=.*install-node-alpine-fixes.*\n/gm, '')
    .replace(/^FROM node:\S+ AS build\n/, withNpm(node, 'build'))
    .replace(/^FROM node:\S+ AS runtime\n/m, withNpm(node, 'prepared'));
  assert.ok(!stages.includes('FROM node:') && !stages.includes('install-node-alpine-fixes'));
  if (!backend) return tools(node) + stages;
  const end = stages.indexOf('EXPOSE 3000');
  assert.ok(end > 0 && stages.includes(' AS prepared\n'));
  return (
    tools(node) +
    stages.slice(0, end) +
    `
FROM ${node} AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=prepared /app/ /app/
RUN test "$(id -u)" = 1000 && ! command -v npm && ! command -v npx && test -s node_modules/prisma/build/index.js
` +
    stages.slice(end)
  );
}

function replaceOnce(text, before, after) {
  assert.equal(text.split(before).length, 2, 'expected exactly one ' + before);
  return text.replace(before, after);
}

export function prepare(mode, input, output, base = root) {
  assert.ok(mode === '--local' || mode === '--indexes');
  const files = {};
  for (const [name, hash] of Object.entries(sources)) {
    const content = readFileSync(join(base, name), 'utf8');
    assert.equal(sha256(content), hash, 'review current ' + name);
    files[name] = content;
  }
  const previous = JSON.parse(files[policyPath]);
  validatePolicy(previous);
  assert.equal(previous.mode, 'strict');
  const images = productionImages(base);
  assert.equal(images.length, 4, 'expected exactly four production image families');
  assert.deepEqual(
    previous.images.map(({ image }) => image).sort(),
    images,
    'review the active image inventory',
  );
  function current(prefix) {
    const matches = images.filter((image) => image.startsWith(prefix + ':'));
    assert.equal(matches.length, 1, 'expected exactly one ' + prefix);
    return matches[0];
  }
  const caddy = current('caddy');
  const nginx = current('ghcr.io/lhsalas/pto-calendar-nginx');
  const postgres = current('ghcr.io/lhsalas/pto-calendar-postgres');
  current('node');
  let pins;
  if (mode === '--local') {
    // Non-digest local names deliberately cannot pass the release enumerator.
    assert.match(input, /^localhost\/pto-proof-tmp\.[a-z0-9]+$/);
    pins = { caddy: input + ':caddy', node: input + ':runtime', postgres: input + ':postgres' };
  } else {
    pins = reviewedIndexes(input, previous);
  }
  const compose = replaceOnce(
    replaceOnce(files['docker-compose.prod.yml'], caddy, pins.caddy),
    postgres,
    pins.postgres,
  );
  const readiness = replaceOnce(
    compose,
    '        - CMD-SHELL\n        - pg_isready -U ${DB_USER:-pto} -d ${DB_NAME:-pto}\n',
    '        - CMD\n        - pg_isready\n        - -U\n        - "${DB_USER:-pto}"\n        - -d\n        - "${DB_NAME:-pto}"\n',
  );
  const migration = replaceOnce(
    readiness,
    '      - npx\n      - prisma\n',
    '      - node\n      - node_modules/prisma/build/index.js\n',
  );
  const rendered = {
    'backend/Dockerfile': dockerfile(files['backend/Dockerfile'], pins.node, true),
    'frontend/Dockerfile': dockerfile(files['frontend/Dockerfile'], pins.node, false),
    'docker-compose.prod.yml': replaceOnce(
      migration,
      '      - npx\n      - tsx\n',
      '      - npx\n      - --offline\n      - tsx\n',
    ),
  };
  // Refuse existing output directories, including paths inside the checkout
  // that already contain application sources.
  mkdirSync(output, { mode: 0o700 });
  const write = (name, data) => {
    const path = join(output, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, { flag: 'wx' });
  };
  if (mode === '--indexes') {
    const os = (image) => image + ' (alpine 3.24.4)';
    const entry = (image, ...targets) => ({
      image,
      targets: [os(image), ...targets],
      packages: [],
    });
    const policy = {
      ...previous,
      images: [
        previous.images.find((row) => row.image === nginx),
        entry(pins.postgres, 'usr/local/bin/gosu'),
        entry(pins.caddy, 'usr/bin/caddy'),
        entry(pins.node),
      ],
    };
    inventoryHash([nginx, ...Object.values(pins)], policy);
    rendered[policyPath] = JSON.stringify(policy, null, 2) + '\n';
  }
  for (const [name, content] of Object.entries(rendered)) write(name, content);
  if (mode === '--indexes')
    inventoryHash(
      productionImages(output),
      JSON.parse(readFileSync(join(output, policyPath), 'utf8')),
    );
}

if (process.argv[1] === script) {
  assert.equal(
    process.argv.length,
    5,
    'adoption.mjs --local PREFIX NEW_DIR | --indexes REVIEW_DIR NEW_DIR',
  );
  prepare(...process.argv.slice(2));
  console.log('Prepared review files only. No registry verification or release approval.');
}
