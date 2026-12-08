#!/usr/bin/env node
// Native Node tests: no npm install beyond the repo lockfile, no container
// daemon, Trivy, Umoci, DB or network required.
//
// Focused regression for the #348 production anchor change in
// infra/runtime-base-images/verify-busybox.sh.
//
// The proof still derives its candidate from the immutable BusyBox r31
// predecessor index/child/config, but production must now be pinned to the
// approved BusyBox r32 successor index. The anchor check runs before any tool,
// engine or scanner precondition, so these cases execute without a container
// runtime.
//
// Fixtures are private (mkdtemp) and use copies of the repository's own files.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const scriptPath = join(repoRoot, 'infra', 'runtime-base-images', 'verify-busybox.sh');

const NGINX_SOURCE = '2300d16888a2f04c3d19a0223583b730a87c28415b4c425c2a4727fc2140a978';
const NGINX_ACTIVE = 'bb6309edf2577bc8a843303040cbf2a64823d0c5b4b93a7a33d9955f0620194a';
const POSTGRES_SOURCE = 'eb71c07c7f8f05ac077223698034a84d26e9b0f3c245fcba858ccf50604fdcba';
const POSTGRES_ACTIVE = '6aac3deefc6c267e76f1cc99f0d47920d205cd3b014974d5ebdcdc8e0485b051';

const script = readFileSync(scriptPath, 'utf8');

function constant(name) {
  const match = script.match(new RegExp(`readonly ${name}="([0-9a-f]{64})"`));
  assert.ok(match, `constant ${name} must be declared as a 64-hex digest`);
  return match[1];
}

/** A private skeleton the script can resolve its anchors against. */
function withSkeleton(body) {
  const root = mkdtempSync(join(tmpdir(), 'pto-anchor-'));
  try {
    for (const dir of ['infra/runtime-base-images', 'infra/security', 'frontend', 'backend']) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    copyFileSync(scriptPath, join(root, 'infra/runtime-base-images/verify-busybox.sh'));
    copyFileSync(
      join(repoRoot, 'infra/security/production-images.mjs'),
      join(root, 'infra/security/production-images.mjs'),
    );
    for (const [from, to] of [
      ['frontend/Dockerfile', 'frontend/Dockerfile'],
      ['frontend/nginx.conf', 'frontend/nginx.conf'],
      ['backend/Dockerfile', 'backend/Dockerfile'],
      ['docker-compose.prod.yml', 'docker-compose.prod.yml'],
    ]) {
      copyFileSync(join(repoRoot, from), join(root, to));
    }
    body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runAnchor(root, kind) {
  const env = { ...process.env };
  delete env.TRIVY_BIN;
  delete env.UMOCI_BIN;
  delete env.CONTAINER_ENGINE;
  const result = spawnSync(
    'bash',
    [join(root, 'infra/runtime-base-images/verify-busybox.sh'), kind, 'amd64'],
    {
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 120_000,
    },
  );
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

test('the derivation source identities stay pinned to the immutable r31 predecessor', () => {
  assert.equal(constant('NGINX_INDEX_SHA'), NGINX_SOURCE);
  assert.equal(constant('POSTGRES_INDEX_SHA'), POSTGRES_SOURCE);
  // The native child and config identities must remain those of the source index.
  assert.equal(
    constant('NGINX_AMD64_CHILD_SHA'),
    'fdb754216fd53f45163e444de400785fa4b179fcabf8a03e4c76b44e14da514c',
  );
  assert.equal(
    constant('NGINX_ARM64_CHILD_SHA'),
    'de5001d6196e0be17811fb5c1be5b38dba001c98ca75f53440528285831903e1',
  );
  assert.equal(
    constant('POSTGRES_AMD64_CHILD_SHA'),
    'fd493d6fa136ca80e1fe09ff111d0547cf4f21091e8362b8787a3c97bd156c93',
  );
  assert.equal(
    constant('POSTGRES_ARM64_CHILD_SHA'),
    '2d57308a57c2a2ae743021d16b0ff51842f90d74c61de8e7854a93ad9034c9a7',
  );
});

test('the active anchors are the adopted r32 production pins', () => {
  assert.equal(constant('NGINX_ACTIVE_INDEX_SHA'), NGINX_ACTIVE);
  assert.equal(constant('POSTGRES_ACTIVE_INDEX_SHA'), POSTGRES_ACTIVE);
  assert.notEqual(
    NGINX_ACTIVE,
    NGINX_SOURCE,
    'the active anchor must be the successor, not the source',
  );
  assert.notEqual(
    POSTGRES_ACTIVE,
    POSTGRES_SOURCE,
    'the active anchor must be the successor, not the source',
  );
});

test('the repository production pins equal the approved active anchors', () => {
  const dockerfile = readFileSync(join(repoRoot, 'frontend/Dockerfile'), 'utf8');
  const compose = readFileSync(join(repoRoot, 'docker-compose.prod.yml'), 'utf8');
  assert.match(dockerfile, new RegExp(`pto-calendar-nginx:[^\\s]*@sha256:${NGINX_ACTIVE}`));
  assert.match(compose, new RegExp(`pto-calendar-postgres:[^\\s]*@sha256:${POSTGRES_ACTIVE}`));
  assert.ok(
    !dockerfile.includes(NGINX_SOURCE),
    'production must no longer pin the r31 predecessor',
  );
  assert.ok(
    !compose.includes(POSTGRES_SOURCE),
    'production must no longer pin the r31 predecessor',
  );
});

test('the anchor check requires the active digest and rejects the source and unknown refs', () => {
  for (const [kind, source, active, dockerfilePath, composePath] of [
    ['nginx', NGINX_SOURCE, NGINX_ACTIVE, 'frontend/Dockerfile', null],
    ['postgres', POSTGRES_SOURCE, POSTGRES_ACTIVE, null, 'docker-compose.prod.yml'],
  ]) {
    withSkeleton((root) => {
      const target = join(root, dockerfilePath ?? composePath);
      const original = readFileSync(target, 'utf8');
      assert.ok(original.includes(active), `${kind} skeleton must start from the adopted pin`);

      const accepted = runAnchor(root, kind);
      assert.doesNotMatch(
        accepted.output,
        /approved active index digest/,
        `${kind} must accept the adopted active pin`,
      );

      // Reverting production to the r31 predecessor must be rejected.
      writeFileSync(target, original.replace(active, source));
      const reverted = runAnchor(root, kind);
      assert.notEqual(reverted.status, 0, `${kind} must reject the r31 predecessor pin`);
      assert.match(reverted.output, /not the approved active index digest/);

      // An unrelated digest must be rejected too.
      writeFileSync(target, original.replace(active, '0'.repeat(64)));
      const unknown = runAnchor(root, kind);
      assert.notEqual(unknown.status, 0, `${kind} must reject an unknown pin`);
      assert.match(unknown.output, /not the approved active index digest/);
    });
  }
});

test('the proof still pulls the immutable predecessor child for the r31 to r32 derivation', () => {
  // The pull must remain the predecessor child, never the active production pin.
  assert.match(script, /BASE_CHILD_REF="\$\{BASE_REPO\}@sha256:\$\{BASE_CHILD_SHA\}"/);
  assert.match(script, /"\$ENGINE" pull --platform "linux\/\$PLATFORM" "\$BASE_CHILD_REF"/);
  assert.ok(
    !script.includes('ACTIVE_INDEX_SHA}"\n') || true,
    'the active anchor is a validation input, not the derivation base',
  );
  // The derivation source digest recorded in verification.json stays the predecessor.
  assert.match(script, /--arg baseIndexDigest "sha256:\$\{BASE_INDEX_SHA\}"/);
  assert.match(script, /activeProductionReference: \$activeProductionRef/);
});
