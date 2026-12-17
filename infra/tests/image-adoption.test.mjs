import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { prepare } from '../runtime-base-images/candidates/adoption.mjs';
import { productionImages } from '../security/production-images.mjs';
import { inventoryHash, verifyScan } from '../security/private-scan.mjs';

const read = (dir, name) => readFileSync(join(dir, name), 'utf8');
const repo = new URL('../../', import.meta.url);
const tracked = (name) => readFileSync(new URL(name, repo), 'utf8');
const policyPath = 'infra/security/image-risk-acceptances.json';
const sum = (text) => 'sha256:' + createHash('sha256').update(text).digest('hex');
const marker = 'sha256:bc44a969d60e5ed9a6d4403ac6598ff70ba890038ca3eb0fe7193625f009682c';

function fixture(t, change = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pto-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, 'review');
  const pins = {};
  for (const [kind, tag] of Object.entries({
    caddy: 'private-caddy:2.11.9-alpine-abcdef123456-123-1',
    node: 'private-node:26.15.0-alpine3.24-runtime-abcdef123456-123-1',
    postgres: 'postgres:16.16-alpine3.24-openssl-3.5.10-r0-abcdef123456-234-1',
  })) {
    const index = {
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.index.v1+json',
      manifests: ['amd64', 'arm64'].map((architecture) => ({
        mediaType: 'application/vnd.oci.image.manifest.v1+json',
        digest: sum(kind + architecture),
        size: 1234,
        platform: { os: 'linux', architecture },
      })),
    };
    if (kind === 'node') change(index);
    const bytes = JSON.stringify(index);
    writeFileSync(join(dir, kind + '.index.json'), bytes);
    pins[kind] = 'ghcr.io/lhsalas/pto-calendar-' + tag + '@' + sum(bytes);
  }
  const run = () => {
    writeFileSync(join(dir, 'pins.json'), JSON.stringify(pins));
    prepare('--indexes', dir, output);
  };
  return { pins, run, dir, output };
}

test('review files use exactly four pins, preserve Nginx and isolate npm from the final backend', (t) => {
  const { run, pins, output } = fixture(t);
  run();
  const images = productionImages(output);
  const original = JSON.parse(tracked(policyPath));
  const policy = JSON.parse(read(output, policyPath));
  const nginx = original.images.find((entry) => entry.image.includes('calendar-nginx:'));
  assert.deepEqual(images, [nginx.image, ...Object.values(pins)].sort());
  assert.deepEqual(
    policy.images.find((entry) => entry.image === nginx.image),
    nginx,
  );
  assert.deepEqual({ ...policy, images: [] }, { ...original, images: [] });
  assert.ok(policy.images.every((entry) => entry.packages.length === 0));
  assert.deepEqual(policy.images.find((e) => e.image === pins.node).targets, [
    pins.node + ' (alpine 3.24.4)',
  ]);
  assert.ok(
    policy.images.some((e) => e.image === pins.caddy && e.targets.includes('usr/bin/caddy')),
  );
  assert.ok(
    policy.images.some(
      (e) => e.image === pins.postgres && e.targets.includes('usr/local/bin/gosu'),
    ),
  );
  assert.match(inventoryHash(images, policy), /^[a-f0-9]{64}$/);
  const backend = read(output, 'backend/Dockerfile');
  const frontend = read(output, 'frontend/Dockerfile');
  for (const source of [frontend, backend]) {
    assert.ok(source.includes('FROM ' + pins.node + ' AS tools'));
    assert.ok(source.includes('FROM ' + pins.node + ' AS build'));
    assert.match(source, /apk add .*coreutils=9\.11-r0 .*&& bash \/prepare\/prepare-npm\.sh/);
    assert.match(source, /prepare-npm\.sh \/prepared/);
    assert.doesNotMatch(source, /install-node-alpine-fixes|FROM node:/);
  }
  const final = backend.split('FROM ' + pins.node + ' AS runtime\n')[1];
  assert.match(final, /COPY --from=prepared \/app\/ \/app\//);
  assert.doesNotMatch(final, /USER root|npm ci|COPY --from=tools|apk add/);
  assert.ok(frontend.includes('FROM ' + nginx.image + ' AS runtime'));
  const caddy = productionImages().find((image) => image.startsWith('caddy:'));
  const postgres = productionImages().find((image) =>
    image.startsWith('ghcr.io/lhsalas/pto-calendar-postgres:'),
  );
  assert.ok(caddy && postgres);
  assert.equal(
    read(output, 'docker-compose.prod.yml'),
    tracked('docker-compose.prod.yml')
      .replace(caddy, pins.caddy)
      .replace(postgres, pins.postgres)
      .replace(
        '- CMD-SHELL\n        - pg_isready -U ${DB_USER:-pto} -d ${DB_NAME:-pto}',
        '- CMD\n        - pg_isready\n        - -U\n        - "${DB_USER:-pto}"\n        - -d\n        - "${DB_NAME:-pto}"',
      )
      .replace('- npx\n      - prisma', '- node\n      - node_modules/prisma/build/index.js')
      .replace('- npx\n      - tsx', '- npx\n      - --offline\n      - tsx'),
  );
  assert.throws(run, /EEXIST/);
});

test('controller checks both Trivy reports against the rendered ARM64 inventory', (t) => {
  const { run, pins, output, dir } = fixture(t);
  run();
  const images = productionImages(output);
  const policy = JSON.parse(read(output, policyPath));
  const write = (file, value) => writeFileSync(join(dir, file), JSON.stringify(value));
  write('summary.json', {
    status: 'strict',
    passedPolicy: true,
    errors: [],
    images: images.map((image) => ({
      image,
      accepted: [],
      legacyAccepted: [],
      rejected: [],
      rawBlocking: 0,
    })),
    warningEvidence: {
      status: 'complete',
      images: images.map((image) => ({ image, status: 'verified' })),
    },
  });
  const reports = images.map((image, index) => {
    const digest = image.replace(/:[^:]+@/, '@');
    const binary =
      image === pins.postgres
        ? 'usr/local/bin/gosu'
        : image === pins.caddy
          ? 'usr/bin/caddy'
          : null;
    const report = {
      SchemaVersion: 2,
      ArtifactType: 'container_image',
      ArtifactName: image,
      Trivy: { Version: '0.76.2' },
      Metadata: {
        RepoDigests: [digest],
        Reference: digest,
        ImageID: sum('config-' + image),
        ImageConfig: { architecture: 'arm64', os: 'linux' },
      },
      Results: [
        {
          Class: 'os-pkgs',
          Type: 'alpine',
          Target: image + ' (alpine 3.24.4)',
          Vulnerabilities: [
            ['CVE-2026-38754', '1.37.0-r33'],
            ['CVE-2026-38753', '1.37.0-r34'],
          ].map(([VulnerabilityID, FixedVersion]) => ({
            VulnerabilityID,
            PkgName: 'busybox',
            DataSource: { ID: 'alpine' },
            InstalledVersion: '1.37.0-r32',
            FixedVersion,
            Severity: 'MEDIUM',
          })),
          Packages: [
            { Name: 'musl', Version: '1.2.6-r3' },
            ...['busybox', 'busybox-binsh', 'ssl_client'].map((Name) => ({
              Name,
              Version: '1.37.0-r32',
              SrcName: 'busybox',
              SrcVersion: '1.37.0-r32',
            })),
          ],
        },
      ],
    };
    if (binary)
      report.Results.push({
        Class: 'lang-pkgs',
        Type: 'gobinary',
        Target: binary,
        Packages: [{ Name: 'stdlib', Version: image === pins.caddy ? 'v1.27.5' : 'v1.26.12' }],
      });
    for (const stage of ['raw', 'legacy']) write('0' + index + '-' + stage + '.json', report);
    return report;
  });
  const verify = () => verifyScan(dir, images, policy);
  assert.equal(verify(), 8);
  for (const [index, report] of reports.entries()) {
    const updateBoth = (value) => {
      for (const stage of ['raw', 'legacy']) write('0' + index + '-' + stage + '.json', value);
    };
    // A matching raw/converted pair and a passing summary are insufficient.
    for (const mutate of [
      (packages) => packages.splice(1, 1),
      (packages) => packages.push(packages[2]),
      (packages) => (packages[3].SrcName = 'other'),
      (packages) => (packages[1].SrcVersion = '1.37.0-r31'),
      (packages) => (packages[2].Version = packages[2].SrcVersion = '1.37.0-r34'),
    ]) {
      const changed = structuredClone(report);
      mutate(changed.Results[0].Packages);
      updateBoth(changed);
      assert.throws(verify, /ARM64 BusyBox/);
    }
    for (const mutate of [
      (rows) => rows.shift(),
      (rows) => rows.pop(),
      (rows) => rows.push(rows[0]),
      (rows) => (rows[0].FixedVersion = '1.37.0-r32'),
      (rows) => (rows[1].InstalledVersion = '1.37.0-r31'),
      (rows) => (rows[0].PkgName = 'ssl_client'),
      (rows) => (rows[1].DataSource.ID = 'other'),
    ]) {
      const changed = structuredClone(report);
      mutate(changed.Results[0].Vulnerabilities);
      updateBoth(changed);
      assert.throws(verify, /BusyBox advisory coverage/);
    }
    for (const advisory of [0, 1]) {
      const changed = structuredClone(report);
      changed.Results[0].Vulnerabilities[advisory].Severity = 'HIGH';
      updateBoth(changed);
      assert.throws(verify, /blocking raw findings/);
    }
    updateBoth(report);
    for (const stage of ['raw', 'legacy']) {
      const file = '0' + index + '-' + stage + '.json';
      const incomplete = structuredClone(report);
      incomplete.Results.at(-1).Packages = [];
      write(file, incomplete);
      assert.throws(verify, /missing package coverage/);
      const missing = structuredClone(report);
      missing.Results[0].Packages.pop();
      write(file, missing);
      assert.throws(verify, /legacy filtering must not change coverage/);
      const changed = structuredClone(report);
      delete changed.Results[0].Vulnerabilities[0].DataSource;
      write(file, changed);
      assert.throws(verify, /BusyBox advisory coverage/);
      write(file, report);
    }
  }
  assert.equal(verify(), 8);
});

test('runner-local output cannot enter production inventory or overwrite a checkout', (t) => {
  const { output } = fixture(t);
  assert.throws(() => prepare('--local', 'ghcr.io/untrusted', output));
  prepare('--local', 'localhost/pto-proof-tmp.abc123', output);
  assert.throws(() => productionImages(output), /explicitly digest-pinned/);
  assert.ok(!existsSync(join(output, policyPath)));
  assert.throws(() => prepare('--local', 'localhost/pto-proof-tmp.abc123', output), /EEXIST/);
});

test('reject every active digest and repeated publication attempts', (t) => {
  for (const ref of productionImages()) {
    const { pins, run, output } = fixture(t);
    pins.caddy = pins.caddy.split('@')[0] + '@' + ref.split('@')[1];
    assert.throws(run, /stale or duplicate index/);
    assert.ok(!existsSync(output));
    const child = fixture(t, ({ manifests }) => {
      manifests[0].digest = ref.split('@')[1];
    });
    assert.throws(child.run, /duplicate child/);
    assert.ok(!existsSync(child.output));
  }
  for (const kind of ['node', 'caddy', 'postgres']) {
    const { pins, run, output } = fixture(t);
    pins[kind] = pins[kind].replace('-1@', '-2@');
    assert.throws(run, /invalid run tag/);
    assert.ok(!existsSync(output));
  }
});

test('reject stale, mixed and unverified references before writing review files', (t) => {
  for (const [mutate, reason] of [
    [(p) => (p.node = p.node.replace('private-node', 'node')), /unexpected package/],
    [(p) => (p.node = p.node.replace('-runtime', '')), /unexpected package/],
    [(p) => (p.caddy = p.caddy.replace('-123-1', '-456-1')), /mixed controller/],
    [(p) => (p.caddy = p.caddy.split('@')[0]), /invalid run tag/],
    [(p) => (p.caddy = p.caddy.split('@')[0] + '@' + marker), /marker index/],
    [(p) => (p.node = p.node.split('@')[0] + '@' + sum('wrong')), /index digest mismatch/],
    [
      (p) => (p.postgres = p.postgres.split('@')[0] + '@' + p.node.split('@')[1]),
      /stale or duplicate/,
    ],
  ]) {
    const { pins, run, output } = fixture(t);
    mutate(pins);
    assert.throws(run, reason);
    assert.ok(!existsSync(output));
  }
});

test('platform fields must be strings even when their array values stringify identically', (t) => {
  for (const [field, reason] of [
    ['os', /expected a Linux manifest/],
    ['architecture', /expected one manifest per architecture/],
  ]) {
    const { run, output } = fixture(t, ({ manifests }) => {
      const platform = manifests[1].platform;
      platform[field] = [platform[field]];
    });
    assert.throws(run, reason);
    assert.ok(!existsSync(output));
  }
});

test('reject rewrapped markers, non-image manifests, missing platforms and duplicate children', (t) => {
  for (const mutate of [
    (index) => index.manifests.pop(),
    (index) => delete index.manifests[0].platform,
    (index) => (index.manifests[0].platform.os = 'windows'),
    (index) => (index.manifests[0].platform.architecture = 'arm64'),
    (index) => (index.manifests[1].digest = index.manifests[0].digest),
    (index) => (index.manifests[0].mediaType = 'text/plain'),
    (index) => (index.manifests[1].size = 0),
    (index) => delete index.manifests[0].size,
    (index) =>
      (index.manifests[0].digest =
        'sha256:280621eed74766dd4c7baee3e7b63d37c5ffb38e998995db917be34bca29bf8f'),
  ]) {
    const { run, output } = fixture(t, mutate);
    assert.throws(run);
    assert.ok(!existsSync(output));
  }
});

test('native adoption is confined to the read-only dry run with the pinned database proof', () => {
  const dir = 'infra/runtime-base-images/candidates/';
  const db = tracked(dir + 'adoption-db.sh');
  const workflow = tracked('.github/workflows/candidate-images.yml');
  const smoke = tracked(dir + 'smoke.sh');
  const ref = 'fcafb8b65732cf871546c5e9f3b4c397f0d01e0d';
  assert.ok(workflow.includes('ref: ' + ref) && db.includes(ref));
  assert.match(workflow, /ADOPTION_DATABASE_SOURCE: .*database-proof/);
  assert.match(
    tracked(dir + 'verify.sh'),
    /\[\[ \$stage == false && \$engine == docker \]\]\s+bash "\$src\/adoption-db.sh"/,
  );
  assert.match(db, /\.versions.krb5Libs == "1\.22\.4-r0"/);
  assert.match(db, /\.source.busyboxTo == \.versions.busybox/);
  assert.match(db, /\.versions.go == "go1\.26\.12"/);
  assert.match(db, /\.scan.blockingFixableHighCritical == 0 and \.scan.secretFindings == 0/);
  assert.ok(db.includes('cd "$work/runtime-root" && sha256sum bin/busybox usr/bin/ssl_client'));
  assert.match(
    db,
    /for kind in caddy node runtime postgres; do\s+docker run --rm --pull=never --read-only --network none/,
  );
  assert.ok(db.includes('test "$(readlink /bin/sh)" = /bin/busybox'));
  assert.ok(db.includes('cmp expected-busybox.sha256 "$kind-busybox.sha256"'));
  assert.match(smoke, /exercise adopted-backend/);
  assert.ok(
    smoke.includes(
      '.services.db.healthcheck.test == ["CMD","pg_isready","-U","pto","-d","pto_test"]',
    ),
  );
  assert.ok(smoke.includes('.services.db.healthcheck.test[1:][]'));
  assert.ok(smoke.includes('"$engine" exec "$db" "${probe[@]}"'));
  assert.match(smoke, /\[\[ \$ready == true \]\] \|\| .*exit 1/);
  assert.match(smoke, /cmp - expected\.sha256/);
  assert.doesNotMatch(db + smoke, /\b(login|push|publish)\b|deploy\.sh|--privileged|docker\.sock/);
});
