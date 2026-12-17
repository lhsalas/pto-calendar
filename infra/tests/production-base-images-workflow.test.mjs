#!/usr/bin/env node
// Native Node tests: no npm install beyond the repo lockfile, no container
// daemon, DB or network required.
//
// Guards the dynamic GitHub Actions matrix shape of
// .github/workflows/production-base-images.yml and exercises the real `plan`
// script for every supported and rejected selection. `strategy.matrix` must be
// a mapping: a dynamic combination list has to be supplied through `include`,
// never as a bare top-level JSON array, which fails workflow evaluation before
// any job can be scheduled.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const workflowPath = join(repoRoot, '.github', 'workflows', 'production-base-images.yml');
const workflow = parse(readFileSync(workflowPath, 'utf8'));

const proof = parse(
  readFileSync(join(repoRoot, '.github/workflows/busybox-image-proof.yml'), 'utf8'),
);
const verifier = readFileSync(
  join(repoRoot, 'infra/runtime-base-images/verify-busybox.sh'),
  'utf8',
);

test('the PostgreSQL rebuild uses the reviewed compiler and exact pinned recipe', () => {
  const recipe = readFileSync(join(repoRoot, 'infra/postgres-image/Dockerfile'), 'utf8');
  const digest = createHash('sha256').update(recipe).digest('hex');
  assert.ok(verifier.includes(`readonly GOSU_RECIPE_SHA="${digest}"`));
  assert.match(recipe, /RUN apk add --no-cache go=1\.26\.12-r0 git\n/);
  assert.match(recipe, /GOSU_COMMIT=29b939aa5bd4dc588af765b8248f6e39150d2565/);
  assert.ok(proof.on.pull_request.paths.includes('infra/postgres-image/Dockerfile'));
  const baseCheck = verifier.indexOf('\nassert_candidate_dockerfile\n');
  const recipeCheck = verifier.indexOf('sha256sum < "$recipe"');
  const builder = verifier.indexOf("printf 'FROM %s AS gosu-builder");
  assert.ok(baseCheck >= 0 && baseCheck < recipeCheck && recipeCheck < builder);
  const licenses = Array.from(
    recipe.matchAll(/\/usr\/share\/licenses\/pto-postgres\/([\w.-]+\.txt)$/gm),
    (m) => m[1],
  );
  assert.equal(licenses.length, 6);
  assert.deepEqual(
    Array.from(verifier.matchAll(/^\s*cmp \S+ "\$notices\/([^"]+)";/gm), (m) => m[1]),
    licenses,
  );
  assert.match(verifier, /COPY --from=gosu-builder \/payload\/ \//);
  const update = recipe
    .split('# BEGIN verified Kerberos update\n')[1]
    .split('# END verified Kerberos update')[0];
  const check = update.indexOf('apk verify krb5-libs-1.22.4-r0.apk');
  assert.ok(check > update.indexOf('sha256sum -c -') && check > 0);
  assert.ok(update.indexOf('apk --no-network add --upgrade ./krb5-libs-1.22.4-r0.apk') > check);
  assert.match(update, /libkrb5\.so\.3\.3 \| cmp - \/usr\/lib\/libkrb5\.so\.3\.3/);
  assert.match(verifier, /scan_pkg_version krb5-libs/);
  assert.match(verifier, /gosu postgres id -u/);
  assert.match(verifier, /su-exec nobody id -u/);
});

test('the saved gosu inventory rejects stale Go, revision drift, missing and extra packages', () => {
  const filter = verifier.match(
    /report_jq -e '(\s*\[\.Results\[\] \| select\(\.Target == "usr\/local\/bin\/gosu"\)[^']+)'/,
  );
  assert.ok(filter);
  const packages = [
    { Name: 'github.com/tianon/gosu', Version: 'v0.0.0-20261025094355-29b939aa5bd4' },
    { Name: 'github.com/moby/sys/user', Version: 'v0.4.1' },
    { Name: 'golang.org/x/sys', Version: 'v0.1.0' },
    { Name: 'stdlib', Version: 'v1.26.12' },
  ];
  const run = (Packages) =>
    spawnSync('jq', ['-e', filter[1]], {
      input: JSON.stringify({
        Results: [{ Target: 'usr/local/bin/gosu', Packages }],
      }),
    }).status;
  assert.equal(run(packages), 0);
  assert.equal(run(packages.with(3, { Name: 'stdlib', Version: 'v1.26.11' })), 1);
  assert.equal(run(packages.with(0, { ...packages[0], Version: 'v1.19.0' })), 1);
  assert.equal(run(packages.slice(1)), 1);
  assert.equal(run([...packages, packages[0]]), 1);
});

for (const [name, job] of [
  ['native PR proof', proof.jobs.verify],
  ['publisher', workflow.jobs.publish],
]) {
  for (const [kind, version] of [
    ['postgres', '16.16'],
    ['nginx', '1.30.8'],
  ]) {
    test(`${name} requires the exact native ${kind} receipt before loading the archive`, () => {
      const step = job.steps.find((s) => s.run?.includes('.versions.go'));
      const filter = step?.run.match(/--arg version "\$version" '([^']+)' verification\.json/);
      assert.ok(filter);
      assert.ok(step.run.indexOf(filter[0]) < step.run.indexOf('docker load'));
      for (const arch of ['amd64', 'arm64', 'unknown']) {
        const tag = `pto-${kind}-verified:${arch}`;
        const sha = 'c'.repeat(64);
        const pin = arch === 'arm64' ? 'r32' : 'r34';
        const run = (go, versions = {}, source = {}, scan = {}, route = 'busybox-pinned') =>
          spawnSync(
            'jq',
            [
              '-e',
              '--arg',
              'arch',
              arch,
              '--arg',
              'tag',
              tag,
              '--arg',
              'sha',
              sha,
              '--arg',
              'kind',
              kind,
              '--arg',
              'version',
              version,
              '--arg',
              'source',
              route,
              filter[1],
            ],
            {
              input: JSON.stringify({
                status: 'passed',
                nativeArchitecture: { verified: true, arch, platform: `linux/${arch}` },
                image: { tag, archive: 'image.tar', archiveSha256: sha },
                source: { kind: 'busybox-' + pin, busyboxTo: '1.37.0-' + pin, ...source },
                versions: {
                  busybox: '1.37.0-' + pin,
                  krb5Libs: '1.22.4-r0',
                  [kind]: version,
                  openssl: '3.5.10-r0',
                  libxml2: '2.13.9-r5',
                  gosu: '1.20',
                  go,
                  ...versions,
                },
                scan: {
                  tool: 'trivy',
                  version: '0.76.2',
                  ignoreFile: false,
                  ignoreUnfixed: false,
                  allSeverities: true,
                  scanners: ['vuln', 'secret'],
                  blockingFixableHighCritical: 0,
                  imageConfigSecrets: true,
                  secretFindings: 0,
                  mergedFilesystemSecretFindings: 0,
                  mergedFilesystemSecretScan: { archiveDerived: true },
                  ...scan,
                },
                policy: { secretFindingsBlockingAtAnySeverity: true },
              }),
            },
          ).status;
        if (arch === 'unknown') {
          assert.equal(run('go1.26.12'), 1);
          continue;
        }
        assert.equal(run('go1.26.12'), 0);
        if (kind === 'postgres') {
          assert.equal(run('go1.26.11'), 1);
          assert.equal(run(undefined), 1);
          for (const krb5Libs of [undefined, '1.22.3-r0']) {
            assert.equal(run('go1.26.12', { krb5Libs }), 1);
          }
          if (job === workflow.jobs.publish) {
            assert.equal(run('go1.26.12', {}, {}, {}, 'upstream'), 1);
          }
        }
        for (const other of [pin === 'r32' ? 'r34' : 'r32', 'r31', 'r35']) {
          const busybox = '1.37.0-' + other;
          assert.equal(
            run('go1.26.12', { busybox }, { kind: 'busybox-' + other, busyboxTo: busybox }),
            1,
          );
        }
        assert.equal(run('go1.26.12', { busybox: undefined }), 1);
        assert.equal(run('go1.26.12', {}, { kind: 'upstream' }), 1);
        assert.equal(run('go1.26.12', {}, { busyboxTo: undefined }), 1);
        assert.equal(run('go1.26.12', {}, {}, { blockingFixableHighCritical: 1 }), 1);
        assert.equal(run('go1.26.12', {}, {}, { secretFindings: 1 }), 1);
        assert.equal(run('go1.26.12', {}, {}, { mergedFilesystemSecretFindings: 1 }), 1);
        assert.equal(run('go1.26.12', {}, {}, { mergedFilesystemSecretScan: undefined }), 1);
      }
    });
  }
}

function runPlan(kind, source, publish = 'false') {
  const scratch = mkdtempSync(join(tmpdir(), 'pto-plan-'));
  const output = join(scratch, 'github-output');
  const summary = join(scratch, 'github-summary');
  const result = spawnSync(
    'bash',
    ['-c', 'cat > "$0" <<\'PLAN_EOF\'\n' + planRun + '\nPLAN_EOF\nbash "$0"'],
    {
      cwd: scratch,
      env: {
        ...process.env,
        KIND: kind,
        SOURCE: source,
        PUBLISH: publish,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
      },
      encoding: 'utf8',
    },
  );
  let verifyMatrix = null;
  let publishMatrix = null;
  try {
    const text = readFileSync(output, 'utf8');
    for (const line of text.split('\n')) {
      if (line.startsWith('verify_matrix='))
        verifyMatrix = JSON.parse(line.slice('verify_matrix='.length));
      if (line.startsWith('publish_matrix='))
        publishMatrix = JSON.parse(line.slice('publish_matrix='.length));
    }
  } catch {
    // A rejected selection is expected to produce no output file content.
  }
  rmSync(scratch, { recursive: true, force: true });
  return { status: result.status, verifyMatrix, publishMatrix, stderr: result.stderr ?? '' };
}

const planStep = workflow.jobs.plan.steps.find((step) => step.id === 'plan');
assert.ok(planStep, 'the plan job must expose a step with id: plan');
const planRun = planStep.run;

test('dynamic matrices are mappings that supply combinations through include', () => {
  for (const jobName of ['verify', 'publish']) {
    const strategy = workflow.jobs[jobName].strategy;
    assert.equal(typeof strategy.matrix, 'object', `${jobName}.strategy.matrix must be a mapping`);
    assert.ok(!Array.isArray(strategy.matrix), `${jobName}.strategy.matrix must not be an array`);
    assert.equal(
      typeof strategy.matrix.include,
      'string',
      `${jobName}.strategy.matrix.include must be a fromJSON expression`,
    );
    assert.match(
      strategy.matrix.include,
      /^\$\{\{ fromJSON\(needs\.plan\.outputs\.(verify|publish)_matrix\) \}\}$/,
      `${jobName}.strategy.matrix.include must read the plan output`,
    );
  }
});

test('the plan job publishes both matrix outputs', () => {
  assert.deepEqual(Object.keys(workflow.jobs.plan.outputs).sort(), [
    'publish_matrix',
    'verify_matrix',
  ]);
});

test('only a fresh owner dispatch can publish archives verified in that attempt', () => {
  const { verify, publish } = workflow.jobs;
  assert.match(publish.if, /github\.repository_id == '1281882910' &&/);
  assert.match(publish.if, /github\.actor_id == '26900968' &&/);
  assert.match(publish.if, /github\.run_attempt == '1' &&/);
  const upload = verify.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'));
  const download = publish.steps.find((step) =>
    step.uses?.startsWith('actions/download-artifact@'),
  );
  const prefix = 'verified-${{ github.run_attempt }}-${{ matrix.kind }}-';
  assert.equal(upload.with.name, prefix + '${{ matrix.arch }}');
  assert.equal(download.with.pattern, prefix + '*');
  assert.equal(download.with['merge-multiple'], false);
  assert.equal(download.with['digest-mismatch'], 'error');
  const archives = publish.steps.find((step) => step.id === 'archives');
  assert.ok(
    archives.run.includes(
      'dir="$RUNNER_TEMP/base-image-artifacts/verified-$GITHUB_RUN_ATTEMPT-$KIND-$arch"',
    ),
  );
});

test('dispatch-only, master-only and publish opt-in guards are preserved', () => {
  for (const jobName of ['plan', 'verify', 'publish']) {
    const condition = workflow.jobs[jobName].if;
    assert.match(
      condition,
      /github\.repository == 'lhsalas\/pto-calendar'/,
      `${jobName} repository guard`,
    );
    assert.match(
      condition,
      /github\.event_name == 'workflow_dispatch'/,
      `${jobName} dispatch guard`,
    );
    assert.match(condition, /github\.ref == 'refs\/heads\/master'/, `${jobName} master guard`);
  }
  assert.match(
    workflow.jobs.verify.if,
    /needs\.plan\.result == 'success'/,
    'verify must require the plan job',
  );
  assert.match(
    workflow.jobs.publish.if,
    /needs\.verify\.result == 'success'/,
    'publish must require verify',
  );
  assert.match(workflow.jobs.publish.if, /inputs\.publish == true/, 'publish must stay opt-in');
  assert.deepEqual(workflow.permissions, {}, 'workflow permissions must stay empty');
  assert.deepEqual(workflow.jobs.plan.permissions, {}, 'plan permissions must stay empty');
  assert.deepEqual(workflow.jobs.verify.permissions, { contents: 'read' }, 'verify permissions');
  assert.deepEqual(workflow.jobs.publish.permissions, { packages: 'write' }, 'publish permissions');
});

test('inputs are passed through env, never interpolated into run blocks', () => {
  for (const [jobName, job] of Object.entries(workflow.jobs)) {
    for (const [index, step] of (job.steps ?? []).entries()) {
      if (typeof step.run !== 'string') continue;
      assert.doesNotMatch(
        step.run,
        /\$\{\{/,
        `${jobName} step ${index} must not interpolate an expression into its run block`,
      );
    }
  }
});

test('the default upstream all selection plans three families on both architectures', () => {
  const { status, verifyMatrix, publishMatrix } = runPlan('all', 'upstream');
  assert.equal(status, 0);
  assert.equal(verifyMatrix.length, 6);
  assert.deepEqual(
    publishMatrix.map((entry) => entry.kind),
    ['postgres', 'nginx', 'node'],
  );
  const pairs = verifyMatrix.map((entry) => `${entry.kind}/${entry.arch}`).sort();
  assert.deepEqual(pairs, [
    'nginx/amd64',
    'nginx/arm64',
    'node/amd64',
    'node/arm64',
    'postgres/amd64',
    'postgres/arm64',
  ]);
  for (const entry of verifyMatrix) {
    for (const key of ['kind', 'arch', 'runner', 'asset', 'sha256', 'umoci_sha256']) {
      assert.equal(typeof entry[key], 'string', `verify matrix entry is missing ${key}`);
      assert.notEqual(entry[key], '', `verify matrix entry has an empty ${key}`);
    }
    assert.match(entry.sha256, /^[0-9a-f]{64}$/);
    assert.match(entry.umoci_sha256, /^[0-9a-f]{64}$/);
  }
});

test('upstream PostgreSQL is verification-only even when selected through all', () => {
  for (const kind of ['all', 'postgres']) {
    assert.notEqual(runPlan(kind, 'upstream', 'true').status, 0);
    assert.equal(runPlan(kind, 'upstream').status, 0);
  }
  assert.equal(runPlan('nginx', 'upstream', 'true').status, 0);
});

test('each supported busybox-pinned family plans exactly its own two architectures', () => {
  for (const kind of ['nginx', 'postgres']) {
    const { status, verifyMatrix, publishMatrix } = runPlan(kind, 'busybox-pinned');
    assert.equal(status, 0, `${kind} busybox-pinned must plan`);
    assert.equal(verifyMatrix.length, 2);
    assert.deepEqual(verifyMatrix.map((entry) => entry.arch).sort(), ['amd64', 'arm64']);
    assert.ok(verifyMatrix.every((entry) => entry.kind === kind));
    assert.deepEqual(publishMatrix, [{ kind }]);
  }
});

test('each single upstream family plans exactly its own two architectures', () => {
  for (const kind of ['postgres', 'nginx', 'node']) {
    const { status, verifyMatrix, publishMatrix } = runPlan(kind, 'upstream');
    assert.equal(status, 0, `${kind} upstream must plan`);
    assert.equal(verifyMatrix.length, 2);
    assert.deepEqual(publishMatrix, [{ kind }]);
  }
});

test('unsupported selections fail closed without emitting a matrix', () => {
  const rejected = [
    ['all', 'busybox-pinned'],
    ['node', 'busybox-pinned'],
    ['bogus', 'upstream'],
    ['all', 'bogus'],
    ['bogus', 'busybox-pinned'],
  ];
  for (const [kind, source] of rejected) {
    const { status, verifyMatrix, publishMatrix } = runPlan(kind, source);
    assert.notEqual(status, 0, `kind=${kind} source=${source} must be rejected`);
    assert.equal(verifyMatrix, null, `kind=${kind} source=${source} must not emit a verify matrix`);
    assert.equal(
      publishMatrix,
      null,
      `kind=${kind} source=${source} must not emit a publish matrix`,
    );
  }
});

test('the busybox-pinned verify step enables the hand-off and stays non-publishing', () => {
  const step = workflow.jobs.verify.steps.find(
    (candidate) =>
      typeof candidate.run === 'string' && candidate.run.includes('PTO_BUSYBOX_EXPORT_DIR'),
  );
  assert.ok(step, 'the busybox-pinned verify step must exist');
  assert.match(step.run, /export PTO_BUSYBOX_EXPORT_DIR="\$RUNNER_TEMP\/verified"/);
  assert.match(step.run, /export CONTAINER_ENGINE=docker/);
  assert.match(step.run, /bash infra\/runtime-base-images\/verify-busybox\.sh "\$KIND" "\$ARCH"/);
  for (const forbidden of ['docker login', 'docker push', 'imagetools create', 'ghcr.io']) {
    assert.ok(
      !step.run.includes(forbidden),
      `the busybox-pinned verify step must not contain ${forbidden}`,
    );
  }
});
