#!/usr/bin/env node
// Native Node tests: no npm install, container daemon, DB or network required.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  evaluateImage,
  rawWarningOnly,
  validatePolicy,
  verifyRawInventory,
} from '../security/image-risk-policy.mjs';
import { productionImages } from '../security/production-images.mjs';
import './private-scan.test.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ciWorkflow = resolve(root, '.github/workflows/ci.yml');
const routeStatusHeading = '\n      - name: Require conclusive scan routing\n';
const normalizeExpression = (value) => value.replace(/\s+/g, ' ').trim();
// #334: pin the full exception expression. No other route or environment
// toggle can opt out; both ref checks prevent a tag from matching the PR route.
const PR_ONLY_GUARD = `
  !cancelled() &&
  !(
  needs.security-route.result == 'success' &&
  needs.security-route.outputs.skip == 'true' &&
  github.repository == 'lhsalas/pto-calendar' &&
  github.event_name == 'pull_request' &&
  github.ref_type == 'branch' &&
  startsWith(github.ref, 'refs/pull/') &&
  endsWith(github.ref, '/merge')
  )
`;
const committed = JSON.parse(
  readFileSync(resolve(root, 'infra/security/image-risk-acceptances.json'), 'utf8'),
);

function prOnlyGuard(ci = readFileSync(ciWorkflow, 'utf8')) {
  const security = ci.split('\n  security:\n')[1].split('\n  e2e:\n')[0];
  const jobLevelGuards = security.match(/^ {4}if\s*:/gm) ?? [];
  assert.equal(
    jobLevelGuards.length,
    1,
    'the security job may carry only the PR-only waiver guard',
  );
  const block = /^ {4}if:\s*>-\n((?: {6,}.*\n)+)/m.exec(security)?.[1];
  assert.ok(block, 'the security job must carry the exact PR-only waiver guard');
  const guard = normalizeExpression(block);
  assert.equal(guard, normalizeExpression(PR_ONLY_GUARD));
  return guard;
}
const image = `fixture:1@sha256:${'a'.repeat(64)}`;
const otherImage = `other:1@sha256:${'b'.repeat(64)}`;
const legacySource = '/fixture/.trivyignore.yaml';
const target = 'Node.js';
const path = 'usr/local/lib/node_modules/npm/node_modules/undici/package.json';
const finding = {
  VulnerabilityID: 'CVE-2026-109383',
  PkgName: 'undici',
  PkgPath: path,
  InstalledVersion: '6.28.0',
  FixedVersion: '6.28.1',
  Severity: 'HIGH',
};
const entry = {
  image,
  targets: [target],
  packages: [
    {
      name: 'undici',
      target,
      path,
      installedVersion: '6.28.0',
      severity: 'HIGH',
      advisories: [finding.VulnerabilityID],
    },
  ],
};
const policy = { ...committed, images: [entry] };
delete policy.mode; // Historical acceptance fixtures only.
const metadata = (reference) => ({
  RepoDigests: [reference.replace(/:[^:@/]+@/, '@')],
  Reference: reference.replace(/:[^:@/]+@/, '@'),
  ImageID: `sha256:${'c'.repeat(64)}`,
  ImageConfig: { os: 'linux', architecture: 'arm64' },
});
const report = {
  SchemaVersion: 2,
  ArtifactName: image,
  ArtifactType: 'container_image',
  Metadata: metadata(image),
  Results: [
    {
      Target: target,
      Class: 'lang-pkgs',
      Type: 'node-pkg',
      Packages: [{ Name: 'undici', Version: '6.28.0', FilePath: path }],
      Vulnerabilities: [finding],
    },
  ],
};
// Actual Trivy 0.76.2 output from a synthetic custom-rule scan, not credentials.
// Secret results have NO Type, Packages or Vulnerabilities fields.
const secretResult = {
  Target: 'settings.py',
  Class: 'secret',
  Secrets: [
    {
      RuleID: 'schema-test-rule',
      Category: 'general',
      Severity: 'HIGH',
      Title: 'Synthetic schema test marker (not credentials)',
      StartLine: 1,
      EndLine: 1,
      Code: {
        Lines: [
          {
            Number: 1,
            Content: 'marker = "***********************************" # Synthetic, not a credential',
            IsCause: true,
            Annotation: '',
            Truncated: false,
            Highlighted:
              'marker = "***********************************" # Synthetic, not a credential',
            FirstCause: true,
            LastCause: true,
          },
          {
            Number: 2,
            Content: '',
            IsCause: false,
            Annotation: '',
            Truncated: false,
            FirstCause: false,
            LastCause: false,
          },
        ],
      },
      Match: 'marker = "***********************************" # Synthetic, not a credential',
      Offset: 10,
    },
  ],
};
const clone = (value) => structuredClone(value);
// #294: the exact owner-authorized CVE-2026-86144 tuple, reproduced from the
// real pinned PostgreSQL image report that Trivy 0.76.2 produced for it.
const postgresImage =
  'postgres:16-alpine@sha256:f4610795587492cd4fb887c2dc3de301b813278bb6f616992061141b5f15ac36';
const postgresTarget = `${postgresImage} (alpine 3.24.3)`;
const gosuTarget = 'usr/local/bin/gosu';
const libxml2Finding = {
  VulnerabilityID: 'CVE-2026-86144',
  PkgName: 'libxml2',
  InstalledVersion: '2.13.9-r2',
  FixedVersion: '2.13.9-r3',
  Severity: 'HIGH',
  Status: 'fixed',
};
// The old #294 policy is test-only. Keep exercising exact-match behavior
// after removing the retired digest's exception from the committed policy.
const historicalPostgresPolicy = {
  ...policy,
  images: [
    {
      image: postgresImage,
      targets: [postgresTarget, gosuTarget],
      packages: [
        {
          name: 'libxml2',
          target: postgresTarget,
          path: postgresTarget,
          installedVersion: '2.13.9-r2',
          severity: 'HIGH',
          advisories: ['CVE-2026-86144'],
        },
      ],
    },
  ],
};
const postgresReport = {
  SchemaVersion: 2,
  ArtifactName: postgresImage,
  ArtifactType: 'container_image',
  Metadata: metadata(postgresImage),
  Results: [
    {
      Target: postgresTarget,
      Class: 'os-pkgs',
      Type: 'alpine',
      Packages: [
        { Name: 'krb5-libs', Version: '1.22.2-r1' },
        { Name: 'libxml2', Version: '2.13.9-r2' },
        { Name: 'libxslt', Version: '1.1.43-r3' },
      ],
      Vulnerabilities: [libxml2Finding],
    },
    {
      Target: gosuTarget,
      Class: 'lang-pkgs',
      Type: 'gobinary',
      Packages: [{ Name: 'stdlib', Version: 'v1.26.8' }],
    },
  ],
};
const evaluatePostgres = (raw = postgresReport) =>
  evaluateImage(
    postgresImage,
    raw,
    clone(raw),
    historicalPostgresPolicy,
    legacySource,
    '2026-11-15',
  );
const evaluate = (raw = report, legacy = clone(raw), acceptance = policy, reference = image) =>
  evaluateImage(reference, raw, legacy, acceptance, legacySource, '2026-11-15');

test('committed policy covers exactly the current pinned production inventory', () => {
  validatePolicy(committed);
  assert.deepEqual(committed.images.map((item) => item.image).sort(), productionImages());
  const hash = createHash('sha256')
    .update(readFileSync(resolve(root, '.trivyignore.yaml')))
    .digest('hex');
  assert.equal(committed.legacyIgnoreSha256, hash, 'legacy scope/expiry must not change silently');
});

test('all eleven original CI jobs and the full scanning procedure remain', () => {
  const ci = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8');
  for (const job of [
    'lint',
    'typecheck',
    'test-backend-unit',
    'test-backend-integration',
    'test-frontend',
    'build',
    'deployment-config',
    'security-route',
    'security',
    'e2e',
    'docker-smoke',
    'coverage-gate',
  ]) {
    assert.ok(ci.includes(`\n  ${job}:\n`), `missing required job: ${job}`);
  }
  const security = ci.split('\n  security:\n')[1].split('\n  e2e:\n')[0];
  const [scan, routeStatus, ...extra] = security.split(routeStatusHeading);
  assert.ok(routeStatus && !extra.length, 'one route status step must follow the full scan');
  assert.doesNotMatch(routeStatus, /^ {6}- /m, 'route status must be the last step');
  assert.doesNotMatch(security, /continue-on-error|contents: write|security-events: write/);
  assert.match(security, /contents: read/);
  assert.match(scan, /run: node infra\/security\/audit\.mjs/);
  assert.match(scan, /version: v0\.76\.2/);
  assert.match(scan, /run: node infra\/security\/scan-production-images\.mjs/);
  assert.match(scan, /if: always\(\)/);
  assert.match(scan, /if-no-files-found: error/);
  assert.match(scan, /retention-days: 30/);
  assert.match(security, /^ {4}permissions:\n {6}contents: read$/m);
  assert.equal(
    (scan.match(/^ {6}- /gm) ?? []).length,
    6,
    'all six original scanner steps must precede the routing result',
  );
  assert.deepEqual(security.match(/^ {4}needs:.*$/gm), ['    needs: security-route']);
  assert.doesNotMatch(security, /^ {4}(?:outputs|env|continue-on-error)\s*:/m);
  assert.doesNotMatch(security, /waive_security_scan|PTO_SOURCE_DELIVERY|source-scan-waiver/i);
  assert.match(ci, /^on:\n  pull_request:\n/m);
  assert.match(ci, /^  push:\n    branches: \[master\]\n    tags: \['v\*\.\*\.\*'\]$/m);
  assert.match(ci, /^  schedule:\n    - cron: '30 6 \* \* 1'$/m);
  assert.doesNotMatch(prOnlyGuard(ci), /steps\.|secrets\.|env\.|vars\./);
});

test('tag refs always run the whole Security scan, including malformed tag metadata', () => {
  // A tag ref or tag ref type individually fails the negated conjunction.
  const guard = prOnlyGuard();
  assert.match(guard, /github\.ref_type == 'branch'/);
  assert.match(guard, /startsWith\(github\.ref, 'refs\/pull\/'\)/);
  assert.doesNotMatch(guard, /\|\||refs\/tags\//);
});

test('every push, schedule, and future non-PR event still scans', () => {
  const guard = prOnlyGuard();
  assert.deepEqual(
    [...guard.matchAll(/github\.event_name == '([a-z_]+)'/g)].map((match) => match[1]),
    ['pull_request'],
  );
  assert.doesNotMatch(guard, /refs\/heads\/|pull_request_target|\|\|/);
});

test('the PR waiver is canonical-repository only and does not depend on the PR payload', () => {
  const guard = prOnlyGuard();
  assert.match(guard, /github\.repository == 'lhsalas\/pto-calendar' && /);
  // It must also work with an empty payload for a PR from a fork to this repo.
  assert.doesNotMatch(guard, /github\.event\.|github\.(?:head|base)_ref/);
});

test('failed, skipped or empty route validation cannot opt out of the scan', () => {
  assert.match(
    prOnlyGuard(),
    /^!cancelled\(\) && !\( needs\.security-route\.result == 'success' && needs\.security-route\.outputs\.skip == 'true' && /,
  );
});

test('a route failure still fails the named Security scan after successful scanners', async () => {
  const ci = readFileSync(ciWorkflow, 'utf8');
  const security = ci.split('\n  security:\n')[1].split('\n  e2e:\n')[0];
  const status = security.split(routeStatusHeading)[1];
  assert.match(status, /^ {8}if: \$\{\{ !cancelled\(\) \}\}$/m);
  assert.match(status, /^ {10}ROUTE_RESULT: \$\{\{ needs\.security-route\.result \}\}$/m);
  assert.match(status, /^ {10}ROUTE_SKIP: \$\{\{ needs\.security-route\.outputs\.skip \}\}$/m);
  const script = /^ {8}run: \|\n((?: {10}.*\n)+)/m.exec(status)?.[1];
  assert.ok(script, 'missing route result shell step');

  const runStatus = (routeResult, skip) => {
    const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-c', script], {
      env: { PATH: '/usr/bin:/bin', ROUTE_RESULT: routeResult, ROUTE_SKIP: skip },
      encoding: 'utf8',
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result.status;
  };

  assert.equal(runStatus('success', 'false'), 0);
  for (const [result, skip] of [
    ['failure', 'false'],
    ['skipped', ''],
    ['cancelled', 'false'],
    ['', 'false'],
    ['success', ''],
    ['success', 'true'],
  ]) {
    assert.equal(runStatus(result, skip), 1, `${result}/${skip}`);
  }

  // Exercise the real replacement verifier (the #308 production release gate),
  // never a live API or a deployment. Every job other than the route-dependent
  // Security scan passes, and the run itself is reported as successful, so the
  // rejection can only come from the named Security scan job.
  const deploy = readFileSync(resolve(root, '.github/workflows/deploy-oci.yml'), 'utf8');
  const gateStep = deploy.split('\n      - name: Verify CI succeeded for this commit\n')[1];
  assert.ok(gateStep, 'the production release gate step must exist');
  const gateBlock = gateStep.split('\n          script: |\n')[1];
  assert.ok(gateBlock, 'the production release gate must be an inline script');
  const gateLines = [];
  for (const line of gateBlock.split('\n')) {
    if (/^ {6}- (?:name|uses|run|if|env|id|with)\b/.test(line)) break;
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(line)) break;
    gateLines.push(line);
  }
  const code = gateLines.join('\n');
  const jobList = /const EXPECTED_JOBS = \[([\s\S]*?)\];/.exec(code)?.[1];
  assert.ok(jobList);
  const originals = [...jobList.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.ok(originals.includes('Security scan'));
  const stepList = /const REQUIRED_SECURITY_STEPS = \[([\s\S]*?)\];/.exec(code)?.[1];
  assert.ok(stepList);
  const requiredSteps = [...stepList.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.ok(requiredSteps.includes('Require conclusive scan routing'));
  const TAG = 'v2.0.7';
  const sha = 'a'.repeat(40);
  const runId = 1;
  const trustedSha = 'b'.repeat(40);
  const trustedTree = 'c'.repeat(40);
  const releaseTree = 'd'.repeat(40);
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const verify = new AsyncFunction('github', 'context', 'core', 'process', code);
  const snapshotEntry = (path, mode, type, entrySha) => ({ path, mode, type, sha: entrySha });
  const treeEntries = [
    snapshotEntry('.github/workflows/ci.yml', '100644', 'blob', 'e'.repeat(40)),
    snapshotEntry('.nvmrc', '100644', 'blob', 'f'.repeat(40)),
    snapshotEntry('.trivyignore.yaml', '100644', 'blob', '0'.repeat(40)),
    snapshotEntry('infra/security', '040000', 'tree', '1'.repeat(40)),
    snapshotEntry('backend/Dockerfile', '100644', 'blob', '2'.repeat(40)),
    snapshotEntry('frontend/Dockerfile', '100644', 'blob', '3'.repeat(40)),
    snapshotEntry('docker-compose.prod.yml', '100644', 'blob', '4'.repeat(40)),
  ];
  const verifyRelease = async (routeResult) => {
    const scanResult = runStatus(routeResult, 'false') === 0 ? 'success' : 'failure';
    const jobs = originals.map((name) => ({
      name,
      status: 'completed',
      conclusion: name === 'Security scan' ? scanResult : 'success',
      run_id: runId,
      run_attempt: 1,
      head_sha: sha,
      started_at: '2026-01-02T00:05:00Z',
      steps:
        name === 'Security scan'
          ? requiredSteps.map((stepName) => ({
              name: stepName,
              status: 'completed',
              conclusion: 'success',
            }))
          : [{ name: 'Set up job', status: 'completed', conclusion: 'success' }],
    }));
    const run = {
      id: runId,
      workflow_id: 303070139,
      name: 'CI',
      path: '.github/workflows/ci.yml',
      event: 'push',
      head_branch: TAG,
      head_sha: sha,
      run_attempt: 1,
      run_number: 299,
      status: 'completed',
      conclusion: 'success',
      repository: { id: 1281882910 },
      head_repository: { id: 1281882910 },
      created_at: '2026-01-02T00:00:00Z',
      run_started_at: '2026-01-02T00:00:00Z',
    };
    let passed = false;
    let failure;
    await verify(
      {
        rest: {
          repos: {
            get: async () => ({
              data: {
                id: 1281882910,
                full_name: 'lhsalas/pto-calendar',
                default_branch: 'master',
              },
            }),
          },
          git: {
            getRef: async ({ ref }) => {
              // The Git API takes the short form and answers with the
              // canonical full ref.
              assert.equal(ref, `tags/${TAG}`);
              return { data: { ref: `refs/tags/${TAG}`, object: { type: 'commit', sha } } };
            },
            getTag: async () => assert.fail('the fixture uses a lightweight tag'),
            getBlob: async ({ file_sha }) => {
              const source = treeEntries.find((entry) => entry.sha === file_sha);
              const bytes = readFileSync(resolve(root, source.path));
              return {
                data: {
                  sha: file_sha,
                  encoding: 'base64',
                  size: bytes.length,
                  content: bytes.toString('base64'),
                },
              };
            },
            getCommit: async ({ commit_sha }) => {
              assert.ok(commit_sha === trustedSha || commit_sha === sha, commit_sha);
              return {
                data: {
                  sha: commit_sha,
                  tree: { sha: commit_sha === trustedSha ? trustedTree : releaseTree },
                },
              };
            },
            getTree: async ({ tree_sha, recursive }) => {
              assert.equal(recursive, '1');
              assert.ok(tree_sha === trustedTree || tree_sha === releaseTree, tree_sha);
              return { data: { sha: tree_sha, truncated: false, tree: treeEntries } };
            },
          },
          issues: {
            get: async ({ issue_number }) => {
              assert.equal(issue_number, 247);
              return {
                data: {
                  id: 6355669911,
                  number: 247,
                  state: 'closed',
                  state_reason: 'completed',
                  // Closed strictly before the chosen attempt started.
                  closed_at: '2026-01-01T00:00:00Z',
                  created_at: '2025-12-01T00:00:00Z',
                  html_url: 'https://github.com/lhsalas/pto-calendar/issues/247',
                  repository_url: 'https://api.github.com/repos/lhsalas/pto-calendar',
                },
              };
            },
          },
          actions: {
            getWorkflow: async () => ({
              data: {
                id: 303070139,
                name: 'CI',
                path: '.github/workflows/ci.yml',
                state: 'active',
              },
            }),
            getWorkflowRun: async ({ run_id }) => {
              assert.equal(run_id, runId);
              return { data: run };
            },
            listWorkflowRuns: async ({ head_sha, event }) => {
              assert.equal(head_sha, sha);
              assert.equal(event, 'push');
              return { data: { total_count: 1, workflow_runs: [run] } };
            },
            listJobsForWorkflowRunAttempt: async ({ run_id, attempt_number }) => {
              assert.equal(run_id, runId);
              assert.equal(attempt_number, 1);
              return { data: { total_count: jobs.length, jobs } };
            },
          },
        },
      },
      {
        repo: { owner: 'lhsalas', repo: 'pto-calendar' },
        eventName: 'workflow_run',
        ref: 'refs/heads/master',
        payload: {
          workflow_run: {
            id: runId,
            run_attempt: 1,
            event: 'push',
            head_branch: TAG,
            head_sha: sha,
          },
        },
      },
      {
        info: () => {},
        notice: () => assert.fail('the complete fixture must not be ignored'),
        setFailed: (message) => {
          failure = message;
        },
        setOutput: (key, value) => {
          if (key === 'accepted' && value === 'true') passed = true;
        },
      },
      { env: { DEPLOY_RUN_ATTEMPT: '1', DEPLOY_WORKFLOW_SHA: trustedSha } },
    );
    return { passed, failure };
  };
  assert.deepEqual(await verifyRelease('success'), { passed: true, failure: undefined });
  const failedRoute = await verifyRelease('failure');
  assert.equal(failedRoute.passed, false);
  assert.match(failedRoute.failure, /Security scan.*concluded 'failure'/);
});

test('the permissionless route step recognizes only exact numeric PR merge refs', (t) => {
  const ci = readFileSync(ciWorkflow, 'utf8');
  const route = ci.split('\n  security-route:\n')[1].split('\n  security:\n')[0];
  assert.match(route, /^ {4}permissions: \{\}$/m);
  assert.match(route, /^ {4}outputs:\n {6}skip: \$\{\{ steps\.classify\.outputs\.skip \}\}$/m);
  assert.doesNotMatch(route, /uses:|github\.event\.|GH_TOKEN|GITHUB_TOKEN|secrets\./);
  assert.doesNotMatch(route, /^ {4}(?:if|needs):/m);
  const script = /^ {8}run: \|\n((?: {10}.*\n)+)/m.exec(route)?.[1];
  assert.ok(script, 'the route step must use explicit shell validation');
  const directory = mkdtempSync(join(tmpdir(), 'scan-route-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const output = join(directory, 'output');
  const pr = {
    PATH: '/usr/bin:/bin',
    HOME: directory,
    GITHUB_OUTPUT: output,
    GITHUB_REPOSITORY: 'lhsalas/pto-calendar',
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_REF_TYPE: 'branch',
    GITHUB_REF: 'refs/pull/335/merge',
  };
  const cases = [
    ['valid PR without payload, including forks', {}, true],
    ['another positive PR number', { GITHUB_REF: 'refs/pull/1/merge' }, true],
    ['empty ref', { GITHUB_REF: '' }, false],
    ['nonnumeric PR ref', { GITHUB_REF: 'refs/pull/not-a-number/merge' }, false],
    ['extra segment', { GITHUB_REF: 'refs/pull/123/extra/merge' }, false],
    ['empty number', { GITHUB_REF: 'refs/pull//merge' }, false],
    ['zero', { GITHUB_REF: 'refs/pull/0/merge' }, false],
    ['leading zero', { GITHUB_REF: 'refs/pull/0335/merge' }, false],
    ['wrong case', { GITHUB_REF: 'REFS/PULL/335/MERGE' }, false],
    ['non-merge ref', { GITHUB_REF: 'refs/pull/335/head' }, false],
    ['tag ref', { GITHUB_REF: 'refs/tags/v1.2.3' }, false],
    ['tag type', { GITHUB_REF_TYPE: 'tag' }, false],
    ['missing ref type', { GITHUB_REF_TYPE: '' }, false],
    ['missing event', { GITHUB_EVENT_NAME: '' }, false],
    ['push', { GITHUB_EVENT_NAME: 'push' }, false],
    ['schedule', { GITHUB_EVENT_NAME: 'schedule' }, false],
    ['PR target event', { GITHUB_EVENT_NAME: 'pull_request_target' }, false],
    ['noncanonical repo', { GITHUB_REPOSITORY: 'fork/pto-calendar' }, false],
  ];
  for (const [name, overrides, expected] of cases) {
    writeFileSync(output, '');
    const result = spawnSync(
      'bash',
      ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script],
      {
        env: { ...pr, ...overrides },
        encoding: 'utf8',
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    assert.equal(readFileSync(output, 'utf8'), `skip=${expected}\n`, name);
  }
});

test('missing or unrecognized branch types and non-merge refs still scan', () => {
  assert.match(
    prOnlyGuard(),
    /github\.ref_type == 'branch' && startsWith\(github\.ref, 'refs\/pull\/'\) && endsWith\(github\.ref, '\/merge'\) \)$/,
  );
});

test('the old source-scan opt-in cannot pause master or scheduled scans', () => {
  const ci = readFileSync(ciWorkflow, 'utf8');
  prOnlyGuard(ci);
  assert.doesNotMatch(ci, /PTO_TAG_ONLY_SECURITY_SCAN/);
});

test('exact tuple is accepted visibly without changing the raw report', () => {
  const raw = clone(report);
  const before = JSON.stringify(raw);
  const result = evaluate(raw);
  assert.equal(result.rawBlocking, 1);
  assert.equal(result.accepted.length, 1);
  assert.equal(result.rejected.length, 0);
  assert.equal(result.legacyAccepted.length, 0);
  assert.equal(JSON.stringify(raw), before);
});

for (const [field, value] of [
  ['VulnerabilityID', 'CVE-2026-999999'],
  ['PkgName', 'unrelated'],
  ['PkgPath', 'usr/lib/node_modules/undici/package.json'],
  ['InstalledVersion', '6.29.0'],
  ['Severity', 'CRITICAL'],
]) {
  test(`changed ${field} cannot inherit acceptance`, () => {
    const raw = clone(report);
    raw.Results[0].Vulnerabilities[0][field] = value;
    const result = evaluate(raw);
    assert.equal(result.accepted.length, 0);
    assert.equal(result.rejected.length, 1);
  });
}

test('same advisory in another target cannot inherit acceptance', () => {
  const raw = clone(report);
  raw.Results.push({ ...clone(raw.Results[0]), Target: 'unrelated' });
  const result = evaluate(raw);
  assert.equal(result.accepted.length, 1);
  assert.equal(result.rejected.length, 1);
});

test('the historical CVE-2026-86144 tuple is accepted visibly without changing the raw report', () => {
  const raw = clone(postgresReport);
  const before = JSON.stringify(raw);
  const result = evaluatePostgres(raw);
  assert.equal(result.rawBlocking, 1);
  assert.equal(result.accepted.length, 1);
  assert.equal(result.rejected.length, 0);
  assert.equal(result.legacyAccepted.length, 0);
  assert.deepEqual(result.accepted[0], {
    id: 'CVE-2026-86144',
    package: 'libxml2',
    target: postgresTarget,
    path: postgresTarget,
    installedVersion: '2.13.9-r2',
    severity: 'HIGH',
    fixedVersion: '2.13.9-r3',
  });
  assert.equal(JSON.stringify(raw), before);
});

for (const [label, mutate] of [
  [
    'advisory',
    (raw) => {
      raw.Results[0].Vulnerabilities[0].VulnerabilityID = 'CVE-2026-999999';
    },
  ],
  [
    'installed version',
    (raw) => {
      raw.Results[0].Vulnerabilities[0].InstalledVersion = '2.13.9-r3';
    },
  ],
  [
    'severity',
    (raw) => {
      raw.Results[0].Vulnerabilities[0].Severity = 'CRITICAL';
    },
  ],
  [
    'path',
    (raw) => {
      raw.Results[0].Vulnerabilities[0].PkgPath = 'usr/lib/libxml2.so';
    },
  ],
]) {
  test(`the historical CVE-2026-86144 acceptance cannot be inherited with a changed ${label}`, () => {
    const raw = clone(postgresReport);
    mutate(raw);
    const result = evaluatePostgres(raw);
    assert.equal(result.accepted.length, 0);
    assert.equal(result.rejected.length, 1);
  });
}

test('the historical CVE-2026-86144 acceptance cannot be inherited by another image digest', () => {
  const otherDigest = `postgres:16-alpine@sha256:${'d'.repeat(64)}`;
  const raw = clone(postgresReport);
  raw.ArtifactName = otherDigest;
  raw.Metadata = metadata(otherDigest);
  assert.throws(
    () =>
      evaluateImage(
        otherDigest,
        raw,
        clone(raw),
        historicalPostgresPolicy,
        legacySource,
        '2026-11-15',
      ),
    /no explicit review/,
  );
});

test('the retired CVE-2026-86144 exception is test-only and remains exactly scoped', () => {
  const matches = historicalPostgresPolicy.images.flatMap((entry) =>
    entry.packages.flatMap((pkg) =>
      pkg.advisories
        .filter((id) => id === 'CVE-2026-86144')
        .map(() => ({ image: entry.image, ...pkg })),
    ),
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].image, postgresImage);
  assert.equal(matches[0].name, 'libxml2');
  assert.equal(matches[0].target, postgresTarget);
  assert.equal(matches[0].path, postgresTarget);
  assert.equal(matches[0].installedVersion, '2.13.9-r2');
  assert.equal(matches[0].severity, 'HIGH');
  assert.deepEqual(matches[0].advisories, ['CVE-2026-86144']);
  assert.ok(
    committed.images.every((entry) =>
      entry.packages.every((pkg) => !pkg.advisories.includes('CVE-2026-86144')),
    ),
  );
  assert.ok(committed.images.every((entry) => entry.image !== postgresImage));
});

test('all temporary acceptances are retired', () => {
  const total = committed.images.reduce(
    (sum, entry) => sum + entry.packages.reduce((count, pkg) => count + pkg.advisories.length, 0),
    0,
  );
  assert.equal(total, 0);
  assert.equal(committed.mode, 'strict');
  assert.throws(() => validatePolicy({ ...committed, images: [entry] }));
  assert.throws(() => validatePolicy({ ...committed, legacyIgnoreSha256: '0'.repeat(64) }));
  const strict = { ...committed, images: [{ ...entry, packages: [] }] };
  const evaluated = evaluateImage(image, report, clone(report), strict, legacySource, '2027-01-01');
  assert.equal(evaluated.accepted.length, 0);
  assert.equal(evaluated.rejected.length, 1);
  assert.ok(
    committed.images.every(
      (entry) => entry.packages.length === 0 || entry.image.startsWith('caddy:'),
    ),
  );
});

test('Nginx, Node and PostgreSQL images keep exact inventory coverage without exceptions', () => {
  for (const [prefix, runtimeTargets] of [
    ['ghcr.io/lhsalas/pto-calendar-nginx:', []],
    ['node:', ['Node.js']],
    ['ghcr.io/lhsalas/pto-calendar-postgres:', [gosuTarget]],
  ]) {
    const entry = committed.images.find((candidate) => candidate.image.startsWith(prefix));
    assert.ok(entry);
    assert.deepEqual(entry.targets, [`${entry.image} (alpine 3.24.4)`, ...runtimeTargets]);
    assert.deepEqual(entry.packages, []);
  }
});

test('changed digest and unknown clean image both fail closed', () => {
  for (const vulnerabilities of [[finding], []]) {
    const raw = clone(report);
    raw.ArtifactName = otherImage;
    raw.Results[0].Vulnerabilities = vulnerabilities;
    assert.throws(() => evaluate(raw, clone(raw), policy, otherImage), /no explicit review/);
  }
});

test('known, covered image can genuinely have zero blocking findings', () => {
  const raw = clone(report);
  delete raw.Results[0].Vulnerabilities;
  assert.equal(evaluate(raw).rawBlocking, 0);
  assert.equal(evaluate(raw).accepted.length, 0);
});

for (const side of ['raw', 'converted']) {
  for (const key of ['UnrecognizedFindings', 'Vulnerabilities', 'FutureFindings', 'BOM']) {
    test(`envelope: ${side} cannot move unreviewed CRITICAL findings into ${key}`, () => {
      const raw = clone(report);
      const converted = clone(report);
      for (const candidate of [raw, converted]) delete candidate.Results[0].Vulnerabilities;
      (side === 'raw' ? raw : converted)[key] = [
        { ...finding, VulnerabilityID: 'CVE-2026-999999', Severity: 'CRITICAL' },
      ];
      assert.throws(() => evaluate(raw, converted));
    });
  }
  for (const [label, change] of [
    [
      'ReportID number',
      (r) => {
        r.ReportID = 42;
      },
    ],
    [
      'ReportID null',
      (r) => {
        r.ReportID = null;
      },
    ],
    [
      'ArtifactID object',
      (r) => {
        r.ArtifactID = {};
      },
    ],
    [
      'ArtifactID null',
      (r) => {
        r.ArtifactID = null;
      },
    ],
    [
      'CreatedAt array',
      (r) => {
        r.CreatedAt = [];
      },
    ],
    [
      'CreatedAt invalid timestamp',
      (r) => {
        r.CreatedAt = 'not-a-timestamp';
      },
    ],
    [
      'Trivy array',
      (r) => {
        r.Trivy = [];
      },
    ],
    [
      'Trivy null',
      (r) => {
        r.Trivy = null;
      },
    ],
    [
      'Trivy string',
      (r) => {
        r.Trivy = '0.76.2';
      },
    ],
    [
      'Trivy.Version number',
      (r) => {
        r.Trivy = { Version: 42 };
      },
    ],
    [
      'Trivy unknown field',
      (r) => {
        r.Trivy = { UnrecognizedFindings: [] };
      },
    ],
    [
      'Trivy.Server string',
      (r) => {
        r.Trivy = { Server: 'not-an-object' };
      },
    ],
    [
      'Metadata array',
      (r) => {
        r.Metadata = [];
      },
    ],
    [
      'Results object',
      (r) => {
        r.Results = {};
      },
    ],
    [
      'SchemaVersion string',
      (r) => {
        r.SchemaVersion = '2';
      },
    ],
    [
      'ArtifactName array',
      (r) => {
        r.ArtifactName = [];
      },
    ],
    [
      'ArtifactType object',
      (r) => {
        r.ArtifactType = {};
      },
    ],
  ]) {
    test(`envelope: malformed ${side} ${label} blocks`, () => {
      const raw = clone(report);
      const converted = clone(report);
      change(side === 'raw' ? raw : converted);
      assert.throws(() => evaluate(raw, converted));
    });
  }
}

test('envelope: genuine optional metadata types preserve clean omitempty results', () => {
  const raw = clone(report);
  // Report/TrivyInfo values serialized by the pinned standalone scanner.
  raw.Trivy = { Version: '0.76.2' };
  raw.ReportID = '01a1e128-a6c0-710e-83a4-2d70cb46332b';
  raw.CreatedAt = '2026-11-15T16:41:40.160069868-05:00';
  raw.ArtifactID = 'sha256:abc';
  delete raw.Results[0].Vulnerabilities;
  assert.equal(evaluate(raw).rawBlocking, 0);
  assert.deepEqual(evaluate(raw).rejected, []);
  for (const key of ['Trivy', 'ReportID', 'CreatedAt', 'ArtifactID']) delete raw[key];
  assert.equal(evaluate(raw).rawBlocking, 0);
  raw.Results.push(clone(secretResult));
  assert.equal(evaluate(raw).rejected[0].kind, 'secret');
});

for (const [label, change] of [
  [
    'missing RepoDigests',
    (m) => {
      delete m.RepoDigests;
    },
  ],
  [
    'wrong RepoDigests',
    (m) => {
      m.RepoDigests = [`fixture@sha256:${'f'.repeat(64)}`];
    },
  ],
  [
    'empty RepoDigests',
    (m) => {
      m.RepoDigests = [];
    },
  ],
  [
    'null RepoDigests',
    (m) => {
      m.RepoDigests = null;
    },
  ],
  [
    'non-array RepoDigests',
    (m) => {
      m.RepoDigests = m.RepoDigests[0];
    },
  ],
  [
    'non-string digest',
    (m) => {
      m.RepoDigests = [42];
    },
  ],
  [
    'wrong repository',
    (m) => {
      m.RepoDigests = [m.RepoDigests[0].replace('fixture@', 'elsewhere@')];
    },
  ],
  [
    'config digest substituted for pin',
    (m) => {
      m.RepoDigests = [`fixture@${m.ImageID}`];
    },
  ],
  [
    'mixed image identities',
    (m) => {
      m.RepoDigests.push(otherImage.replace(/:[^:@/]+@/, '@'));
    },
  ],
  [
    'duplicate digest identities',
    (m) => {
      m.RepoDigests.push(m.RepoDigests[0]);
    },
  ],
  [
    'missing Reference',
    (m) => {
      delete m.Reference;
    },
  ],
  [
    'wrong Reference',
    (m) => {
      m.Reference = otherImage.replace(/:[^:@/]+@/, '@');
    },
  ],
  [
    'malformed Reference',
    (m) => {
      m.Reference = { digest: m.Reference };
    },
  ],
  [
    'missing ImageID',
    (m) => {
      delete m.ImageID;
    },
  ],
  [
    'malformed ImageID',
    (m) => {
      m.ImageID = 'not-an-image-id';
    },
  ],
]) {
  test(`review: ${label} fails despite unchanged ArtifactName`, () => {
    const raw = clone(report);
    change(raw.Metadata);
    assert.throws(() => evaluate(raw));
  });
}

test('review: converted identity cannot differ from raw selected image configuration', () => {
  const converted = clone(report);
  converted.Metadata.ImageID = `sha256:${'d'.repeat(64)}`;
  assert.throws(() => evaluate(report, converted));
});

for (const [label, change] of [
  [
    'unsupported Class',
    (r) => {
      r.Class = 'future-class';
    },
  ],
  [
    'unsupported Type',
    (r) => {
      r.Type = 'future-package-format';
    },
  ],
  [
    'missing Class',
    (r) => {
      delete r.Class;
    },
  ],
  [
    'missing Type',
    (r) => {
      delete r.Type;
    },
  ],
  [
    'mismatched Class/Type',
    (r) => {
      r.Class = 'os-pkgs';
    },
  ],
  [
    'renamed vulnerability array',
    (r) => {
      r.UnrecognizedFindings = r.Vulnerabilities;
      delete r.Vulnerabilities;
    },
  ],
  [
    'unknown findings field alongside known findings',
    (r) => {
      r.FutureFindings = [];
    },
  ],
  [
    'unexpected scanner field',
    (r) => {
      r.Misconfigurations = [];
    },
  ],
  [
    'renamed fix availability',
    (r) => {
      r.Vulnerabilities[0].PatchedVersion = r.Vulnerabilities[0].FixedVersion;
      delete r.Vulnerabilities[0].FixedVersion;
    },
  ],
  [
    'malformed package value',
    (r) => {
      r.Packages.push({ Name: 42 });
    },
  ],
  [
    'malformed optional version',
    (r) => {
      r.Packages.push({ Name: 'extra', Version: [] });
    },
  ],
  [
    'malformed advisory array value',
    (r) => {
      r.Vulnerabilities[0].VendorIDs = [42];
    },
  ],
  [
    'null optional advisory field',
    (r) => {
      r.Vulnerabilities[0].FixedVersion = null;
    },
  ],
  [
    'malformed suppression value',
    (r) => {
      r.ExperimentalModifiedFindings = [null];
    },
  ],
]) {
  test(`review: ${label} in both reports cannot masquerade as a clean schema`, () => {
    const raw = clone(report);
    change(raw.Results[0]);
    assert.throws(() => evaluate(raw));
  });
}

test('global threshold stays HIGH/CRITICAL with a published fix', () => {
  const raw = clone(report);
  raw.Results[0].Vulnerabilities = [
    { ...finding, VulnerabilityID: 'CVE-2026-999991', Severity: 'MEDIUM' },
    { ...finding, VulnerabilityID: 'CVE-2026-999992', FixedVersion: '' },
    { ...finding, VulnerabilityID: 'CVE-2026-999993', Severity: 'CRITICAL' },
  ];
  const result = evaluate(raw);
  assert.equal(result.rawBlocking, 1);
  assert.deepEqual(
    result.rejected.map((item) => item.id),
    ['CVE-2026-999993'],
  );
});

for (const [label, fixedVersion] of [
  ['absent', undefined],
  ['empty', ''],
]) {
  test(`HIGH/CRITICAL ${label} FixedVersion is warning-only, never blocking`, () => {
    const raw = clone(report);
    const warning = { ...finding, VulnerabilityID: 'CVE-2026-116587' };
    if (fixedVersion === undefined) delete warning.FixedVersion;
    else warning.FixedVersion = fixedVersion;
    raw.Results[0].Vulnerabilities.push(warning);
    const result = evaluate(raw);
    assert.equal(result.rawBlocking, 1);
    assert.equal(result.accepted.length, 1);
    assert.equal(result.rejected.length, 0);
    assert.deepEqual(result.warningOnly, [
      {
        id: 'CVE-2026-116587',
        package: 'undici',
        target,
        installedVersion: '6.28.0',
        severity: 'HIGH',
      },
    ]);
  });
}

test('warning-only includes CRITICAL but not lower severities without a fix', () => {
  const raw = clone(report);
  raw.Results[0].Vulnerabilities.push(
    { ...finding, VulnerabilityID: 'CVE-2026-116588', Severity: 'CRITICAL', FixedVersion: '' },
    { ...finding, VulnerabilityID: 'CVE-2026-116589', Severity: 'MEDIUM', FixedVersion: '' },
    { ...finding, VulnerabilityID: 'CVE-2026-116590', Severity: 'LOW', FixedVersion: '' },
  );
  assert.deepEqual(
    evaluate(raw).warningOnly.map((item) => item.id),
    ['CVE-2026-116588'],
  );
});

test('unexpected whitespace-only FixedVersion stays blocking and is not warning-only', () => {
  const raw = clone(report);
  raw.Results[0].Vulnerabilities[0].FixedVersion = '   ';
  const result = evaluate(raw);
  assert.equal(result.rawBlocking, 1);
  assert.deepEqual(result.warningOnly, []);
});

test('warning-only exposes raw findings that legacy conversion suppresses', () => {
  const raw = clone(report);
  const old = { ...finding, VulnerabilityID: 'CVE-2026-19534', FixedVersion: '' };
  raw.Results[0].Vulnerabilities.push(old);
  const legacy = clone(report);
  legacy.Results[0].ExperimentalModifiedFindings = [
    { Type: 'vulnerability', Status: 'ignored', Source: legacySource, Finding: old },
  ];
  const result = evaluate(raw, legacy);
  assert.equal(result.rawBlocking, 1);
  assert.equal(result.legacyAccepted.length, 0);
  assert.deepEqual(
    result.warningOnly.map((item) => item.id),
    ['CVE-2026-19534'],
  );
});

test('raw warning evidence is policy-independent, strict and read-only', () => {
  const raw = clone(report);
  raw.Results[0].Vulnerabilities.push({
    ...finding,
    VulnerabilityID: 'CVE-2026-116587',
    FixedVersion: '',
  });
  const before = JSON.stringify(raw);
  assert.deepEqual(
    rawWarningOnly(image, raw).map((item) => item.id),
    ['CVE-2026-116587'],
  );
  assert.equal(JSON.stringify(raw), before);

  const suppressed = clone(raw);
  suppressed.Results[0].ExperimentalModifiedFindings = [{}];
  assert.throws(() => rawWarningOnly(image, suppressed), /must not suppress/);

  const malformed = clone(raw);
  delete malformed.Metadata.RepoDigests;
  assert.throws(() => rawWarningOnly(image, malformed));

  const withSecret = clone(raw);
  withSecret.Results.push(clone(secretResult));
  assert.deepEqual(
    rawWarningOnly(image, withSecret).map((item) => item.id),
    ['CVE-2026-116587'],
  );
  withSecret.Results[1].Secrets[0].Severity = 'NONE';
  assert.throws(() => rawWarningOnly(image, withSecret), /unknown secret severity/);
});

test('raw inventory coverage requires the full expected policy inventory', () => {
  const raw = clone(report);
  assert.deepEqual(verifyRawInventory(image, raw, policy, '2026-11-15'), { status: 'verified' });
  for (const [label, mutate] of [
    [
      'missing packages',
      (candidate) => {
        delete candidate.Results[0].Packages;
      },
    ],
    [
      'empty packages',
      (candidate) => {
        candidate.Results[0].Packages = [];
      },
    ],
    [
      'missing target',
      (candidate) => {
        candidate.Results[0].Target = 'unrelated-target';
      },
    ],
    [
      'missing tuple',
      (candidate) => {
        candidate.Results[0].Packages[0].Version = '6.29.0';
      },
    ],
  ]) {
    const changed = clone(raw);
    mutate(changed);
    assert.deepEqual(
      verifyRawInventory(image, changed, policy, '2026-11-15'),
      { status: 'incomplete', reason: 'expected inventory coverage missing' },
      label,
    );
  }
  assert.deepEqual(verifyRawInventory(image, raw, committed, '2026-11-15'), {
    status: 'incomplete',
    reason: 'image missing from policy inventory',
  });
  assert.deepEqual(verifyRawInventory(image, raw, policy, '2026-12-15'), {
    status: 'incomplete',
    reason: 'policy invalid or expired',
  });
  assert.deepEqual(
    verifyRawInventory(image, raw, { ...policy, owner: 'someone else' }, '2026-11-15'),
    {
      status: 'incomplete',
      reason: 'policy invalid or expired',
    },
  );
});

test('expiry starts at 00:00 UTC; approval and expiry cannot silently move', () => {
  validatePolicy(policy, '2026-12-14');
  for (const today of ['2026-11-14', '2026-12-15', '2027-01-01']) {
    assert.throws(() => validatePolicy(policy, today), /expired or not yet authorized/);
  }
  for (const [key, value] of [
    ['expiresOn', '2027-01-15'],
    ['approvedOn', '2026-11-16'],
    ['owner', 'someone else'],
    ['issue', 247],
    ['remediationIssue', 273],
  ]) {
    assert.throws(() => validatePolicy({ ...policy, [key]: value }, '2026-11-15'));
  }
});

test('wildcard paths, advisory globs, duplicate tuples and mutable images are invalid', () => {
  for (const change of [
    (p) => {
      p.images[0].packages[0].path = '*undici*';
    },
    (p) => {
      p.images[0].packages[0].advisories = ['CVE-*'];
    },
    (p) => {
      p.images[0].packages.push(clone(p.images[0].packages[0]));
    },
    (p) => {
      p.images.push(clone(p.images[0]));
    },
    (p) => {
      p.images[0].image = 'fixture:latest';
    },
    (p) => {
      p.images[0].targets = [];
    },
  ]) {
    const invalid = clone(policy);
    change(invalid);
    assert.throws(() => validatePolicy(invalid, '2026-11-15'));
  }
});

for (const [label, change] of [
  [
    'schema',
    (r) => {
      r.SchemaVersion = 3;
    },
  ],
  [
    'artifact type',
    (r) => {
      r.ArtifactType = 'filesystem';
    },
  ],
  [
    'image identity',
    (r) => {
      r.ArtifactName = otherImage;
    },
  ],
  [
    'platform',
    (r) => {
      r.Metadata.ImageConfig.architecture = 'amd64';
    },
  ],
  [
    'OS',
    (r) => {
      r.Metadata.ImageConfig.os = 'windows';
    },
  ],
  [
    'missing metadata',
    (r) => {
      delete r.Metadata;
    },
  ],
  [
    'missing results',
    (r) => {
      delete r.Results;
    },
  ],
  [
    'empty results',
    (r) => {
      r.Results = [];
    },
  ],
  [
    'missing target',
    (r) => {
      delete r.Results[0].Target;
    },
  ],
  [
    'duplicate target',
    (r) => {
      r.Results.push(clone(r.Results[0]));
    },
  ],
  [
    'missing coverage',
    (r) => {
      delete r.Results[0].Packages;
    },
  ],
  [
    'empty coverage',
    (r) => {
      r.Results[0].Packages = [];
    },
  ],
  [
    'missing affected package',
    (r) => {
      r.Results[0].Packages[0].Name = 'unrelated';
    },
  ],
  [
    'malformed findings',
    (r) => {
      r.Results[0].Vulnerabilities = {};
    },
  ],
  [
    'null findings',
    (r) => {
      r.Results[0].Vulnerabilities = null;
    },
  ],
  [
    'invalid severity',
    (r) => {
      r.Results[0].Vulnerabilities[0].Severity = 'NONE';
    },
  ],
  [
    'missing package',
    (r) => {
      delete r.Results[0].Vulnerabilities[0].PkgName;
    },
  ],
  [
    'malformed path',
    (r) => {
      r.Results[0].Vulnerabilities[0].PkgPath = {};
    },
  ],
  [
    'malformed fixed version',
    (r) => {
      r.Results[0].Vulnerabilities[0].FixedVersion = [];
    },
  ],
]) {
  test(`${label} report fails closed`, () => {
    const raw = clone(report);
    change(raw);
    assert.throws(() => evaluate(raw));
  });
}

function withLegacy() {
  const raw = clone(report);
  const old = { ...finding, VulnerabilityID: 'CVE-2026-19534' };
  raw.Results[0].Vulnerabilities.push(old);
  const legacy = clone(report);
  legacy.Results[0].ExperimentalModifiedFindings = [
    {
      Type: 'vulnerability',
      Status: 'ignored',
      Source: legacySource,
      Finding: old,
    },
  ];
  return { raw, legacy };
}

test('strict mode rejects even a fully reconciled legacy suppression', () => {
  const { raw, legacy } = withLegacy();
  const strict = { ...committed, images: [{ ...entry, packages: [] }] };
  assert.throws(
    () => evaluateImage(image, raw, legacy, strict, legacySource, '2027-01-01'),
    /unexpected suppression/,
  );
});

test('unchanged legacy filtering is visible and reconciled with every raw finding', () => {
  const { raw, legacy } = withLegacy();
  const result = evaluate(raw, legacy);
  assert.equal(result.rawBlocking, 2);
  assert.equal(result.accepted.length, 1);
  assert.equal(result.legacyAccepted.length, 1);
});

for (const [label, change] of [
  [
    'finding removed',
    (r) => {
      r.Results[0].Vulnerabilities = [];
    },
  ],
  [
    'finding changed',
    (r) => {
      r.Results[0].Vulnerabilities[0].Severity = 'LOW';
    },
  ],
  [
    'suppression source changed',
    (r) => {
      r.Results[0].ExperimentalModifiedFindings[0].Source = '/elsewhere';
    },
  ],
  [
    'suppression status changed',
    (r) => {
      r.Results[0].ExperimentalModifiedFindings[0].Status = 'accepted';
    },
  ],
  [
    'suppression type changed',
    (r) => {
      r.Results[0].ExperimentalModifiedFindings[0].Type = 'secret';
    },
  ],
  [
    'package coverage changed',
    (r) => {
      r.Results[0].Packages.push({ Name: 'extra' });
    },
  ],
]) {
  test(`legacy tampering (${label}) fails closed`, () => {
    const { raw, legacy } = withLegacy();
    change(legacy);
    assert.throws(() => evaluate(raw, legacy));
  });
}

test('suppressed raw report cannot masquerade as unfiltered evidence', () => {
  const { legacy } = withLegacy();
  assert.throws(() => evaluate(legacy), /raw report must not suppress/);
});

test('secrets are never covered by a vulnerability acceptance or hidden by conversion', () => {
  const raw = clone(report);
  raw.Results.push(clone(secretResult));
  assert.equal(evaluate(raw).rejected[0].kind, 'secret');
  const legacy = clone(raw);
  legacy.Results.pop();
  assert.throws(() => evaluate(raw, legacy), /hide secrets/);
  raw.Results[1].Secrets[0].Severity = 'UNKNOWN-SCHEMA';
  assert.throws(() => evaluate(raw), /unknown secret severity/);
});

test('genuine secret shape omits Type and unrelated arrays, but keeps findings blocking', () => {
  const raw = clone(report);
  raw.Results.push(clone(secretResult));
  const result = evaluate(raw);
  assert.equal(result.accepted.length, 1);
  assert.equal(result.rejected.length, 1);
  assert.deepEqual(result.rejected[0], {
    id: 'schema-test-rule',
    target: 'settings.py',
    severity: 'HIGH',
    kind: 'secret',
  });
});

for (const [label, change] of [
  [
    'unexpected Type',
    (r) => {
      r.Type = 'node-pkg';
    },
  ],
  [
    'null Type',
    (r) => {
      r.Type = null;
    },
  ],
  [
    'package findings on secret result',
    (r) => {
      r.Vulnerabilities = [];
    },
  ],
  [
    'renamed secret array',
    (r) => {
      r.OtherSecrets = r.Secrets;
      delete r.Secrets;
    },
  ],
  [
    'malformed secret entry',
    (r) => {
      r.Secrets = [null];
    },
  ],
  [
    'malformed RuleID',
    (r) => {
      r.Secrets[0].RuleID = [];
    },
  ],
  [
    'malformed Category',
    (r) => {
      r.Secrets[0].Category = {};
    },
  ],
  [
    'malformed line number',
    (r) => {
      r.Secrets[0].StartLine = '1';
    },
  ],
  [
    'malformed Match',
    (r) => {
      r.Secrets[0].Match = [];
    },
  ],
  [
    'malformed code lines',
    (r) => {
      r.Secrets[0].Code.Lines = {};
    },
  ],
  [
    'unknown secret field',
    (r) => {
      r.Secrets[0].OtherFinding = {};
    },
  ],
]) {
  test(`secret schema rejects ${label} in raw and converted reports`, () => {
    const raw = clone(report);
    const secret = clone(secretResult);
    change(secret);
    raw.Results.push(secret);
    assert.throws(() => evaluate(raw));
  });
}

function fixture(t) {
  const directory = mkdtempSync(
    join(existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir(), 'image-risk-test-'),
  );
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const put = (name, content) => {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), content);
  };
  for (const name of [
    'production-images.mjs',
    'image-risk-policy.mjs',
    'scan-production-images.mjs',
  ]) {
    mkdirSync(join(directory, 'infra/security'), { recursive: true });
    copyFileSync(resolve(root, 'infra/security', name), join(directory, 'infra/security', name));
  }
  put('backend/Dockerfile', `FROM ${image} AS build\nFROM ${image} AS runtime\n`);
  put('frontend/Dockerfile', `FROM --platform=linux/arm64 ${otherImage} AS frontend\n`);
  put('docker-compose.prod.yml', `services:\n  proxy:\n    image: '${otherImage}'\n`);
  put('.trivyignore.yaml', 'vulnerabilities: []\n');
  const acceptance = clone(policy);
  acceptance.legacyIgnoreSha256 = createHash('sha256')
    .update('vulnerabilities: []\n')
    .digest('hex');
  acceptance.images.push({ ...clone(entry), image: otherImage });
  const savePolicy = () =>
    put('infra/security/image-risk-acceptances.json', JSON.stringify(acceptance));
  savePolicy();
  const clean = clone(report);
  clean.ArtifactName = otherImage;
  clean.Metadata = metadata(otherImage);
  clean.Results[0].Vulnerabilities = [];
  put('reports.json', JSON.stringify({ [image]: report, [otherImage]: clean }));
  put(
    'trivy-stub.mjs',
    `#!/usr/bin/env node
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const flag = (key) => args[args.indexOf(key) + 1];
appendFileSync('calls.jsonl', JSON.stringify(args) + '\\n');
assert.equal(flag('--exit-code'), '0');
assert.equal(flag('--config'), '');
const mode = process.env.IMAGE_RISK_TEST_MODE;
if (args[0] === 'image') {
  assert.equal(flag('--platform'), 'linux/arm64');
  assert.equal(flag('--image-src'), 'remote');
  assert.equal(flag('--scanners'), 'vuln,secret');
  assert.equal(flag('--severity'), 'UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL');
  assert.equal(flag('--ignorefile'), '');
  assert.ok(args.includes('--ignore-unfixed=false'));
  const reference = args.at(-1);
  const raw = JSON.parse(readFileSync('reports.json'))[reference];
  const addWarning = (fixedVersion, overrides = {}) => {
    const warning = {
      VulnerabilityID: 'CVE-2026-116587',
      PkgName: 'undici',
      PkgPath: 'usr/local/lib/node_modules/npm/node_modules/undici/package.json',
      InstalledVersion: '6.28.0',
      Severity: 'HIGH',
      ...overrides,
    };
    if (fixedVersion !== undefined) warning.FixedVersion = fixedVersion;
    raw.Results[0].Vulnerabilities.push(warning);
  };
  if (reference.startsWith('fixture:')) {
    if (mode === 'missing-report') process.exit(0);
    if (mode === 'malformed-report') {
      writeFileSync(flag('--output'), '{not JSON');
      process.exit(0);
    }
    if (mode === 'new-advisory') raw.Results[0].Vulnerabilities[0].VulnerabilityID = 'CVE-2026-999999';
    if (mode === 'warning-missing-fixed') addWarning();
    if (mode === 'warning-empty-fixed') addWarning('');
    if (mode === 'warning-convert-error') addWarning();
    if (mode === 'warning-mixed-new') {
      addWarning('');
      raw.Results[0].Vulnerabilities[0].VulnerabilityID = 'CVE-2026-999999';
    }
    if (mode === 'warning-secret') {
      addWarning();
      raw.Results.push({
        Target: 'settings.py',
        Class: 'secret',
        Secrets: [
          {
            RuleID: 'schema-test-rule',
            Category: 'general',
            Severity: 'HIGH',
            Title: 'Synthetic schema test marker (not credentials)',
            StartLine: 1,
            EndLine: 1,
            Code: { Lines: [{ Number: 1, Content: 'SYNTHETIC_SECRET_CODE_9f3c' }] },
            Match: 'SYNTHETIC_SECRET_MATCH_9f3c',
          },
        ],
      });
    }
    if (mode === 'warning-overflow') {
      const longName = 'x'.repeat(2000);
      for (let index = 0; index < 150; index += 1) {
        addWarning('', {
          VulnerabilityID: 'CVE-2026-' + (200000 + index),
          PkgName: longName,
          InstalledVersion: '6.28.' + index,
        });
      }
    }
    if (mode === 'warning-missing-packages') {
      addWarning();
      delete raw.Results[0].Packages;
    }
    if (mode === 'warning-empty-packages') {
      addWarning();
      raw.Results[0].Packages = [];
    }
    if (mode === 'warning-missing-target') {
      addWarning();
      raw.Results[0].Target = 'unrelated-target';
    }
    if (mode === 'warning-missing-tuple') {
      addWarning();
      raw.Results[0].Packages[0].Version = '6.29.0';
    }
    if (mode === 'missing-packages') delete raw.Results[0].Packages;
    if (mode === 'empty-packages') raw.Results[0].Packages = [];
    if (mode === 'missing-target') raw.Results[0].Target = 'unrelated-target';
    if (mode === 'missing-tuple') raw.Results[0].Packages[0].Version = '6.29.0';
    if (mode === 'identity-missing') delete raw.Metadata.RepoDigests;
    if (mode === 'identity-mismatch') raw.Metadata.RepoDigests = ['fixture@sha256:' + 'f'.repeat(64)];
    if (mode === 'schema-unsupported-type') raw.Results[0].Type = 'future-package-format';
    if (mode === 'schema-renamed-findings') {
      raw.Results[0].UnrecognizedFindings = raw.Results[0].Vulnerabilities;
      delete raw.Results[0].Vulnerabilities;
    }
  }
  if (mode === 'warning-scan-error' && !reference.startsWith('fixture:')) addWarning();
  writeFileSync(flag('--output'), JSON.stringify(raw));
  if (mode === 'scan-error' && reference.startsWith('fixture:')) process.exit(7);
  if (mode === 'warning-scan-error' && reference.startsWith('fixture:')) process.exit(7);
} else {
  assert.equal(args[0], 'convert');
  assert.ok(args.includes('--show-suppressed'));
  assert.ok(flag('--ignorefile').endsWith('.trivyignore.yaml'));
  const raw = JSON.parse(readFileSync(args.at(-1)));
  if (
    (mode === 'convert-error' || mode === 'warning-convert-error') &&
    raw.ArtifactName.startsWith('fixture:')
  ) {
    process.exit(8);
  }
  writeFileSync(flag('--output'), JSON.stringify(raw));
}
`,
  );
  // Use a Node wrapper rather than relying on executable-mode portability.
  put(
    'trivy-stub',
    `#!/bin/sh\nexec "${process.execPath}" "${join(directory, 'trivy-stub.mjs')}" "$@"\n`,
  );
  // Test-only clock for the owner-approved expiry boundary; production dates
  // are never changed.
  put(
    'date-preload.cjs',
    `const RealDate = Date;
const fixed = new RealDate(process.env.FIXTURE_TIME).getTime();
global.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length === 0 ? [fixed] : args));
  }
  static now() {
    return fixed;
  }
};
`,
  );
  const output = join(directory, 'evidence');
  const run = (mode, options = {}) => {
    const env = {
      ...process.env,
      IMAGE_SCAN_OUTPUT: output,
      TRIVY_BIN: join(directory, 'trivy-stub'),
      IMAGE_RISK_TEST_MODE: mode ?? '',
      GITHUB_STEP_SUMMARY: join(directory, 'step-summary.md'),
    };
    env.FIXTURE_TIME = options.fixedDate ? '2026-12-15T00:00:00.000Z' : '2026-12-14T23:59:59.999Z';
    env.NODE_OPTIONS =
      `${env.NODE_OPTIONS ?? ''} --require ${join(directory, 'date-preload.cjs')}`.trim();
    return spawnSync(
      process.execPath,
      [join(directory, 'infra/security/scan-production-images.mjs')],
      { cwd: directory, encoding: 'utf8', env },
    );
  };
  chmodSync(join(directory, 'trivy-stub'), 0o700);
  const calls = () =>
    readFileSync(join(directory, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const summary = () => JSON.parse(readFileSync(join(output, 'summary.json'), 'utf8'));
  return { directory, output, put, acceptance, savePolicy, run, calls, summary };
}

function warningEvidenceOf(f, target = image) {
  return f.summary().warningEvidence.images.find((item) => item.image === target);
}

test('strict runner rejects a former match at the deadline and keeps both inventories', (t) => {
  const f = fixture(t);
  f.acceptance.mode = 'strict';
  for (const item of f.acceptance.images) item.packages[0].advisories = [];
  f.savePolicy();
  const result = f.run(undefined, { fixedDate: true });
  assert.equal(result.status, 1);
  const summary = f.summary();
  assert.deepEqual(summary.errors, []);
  assert.equal(summary.status, 'strict');
  assert.equal(summary.exceptionsRetiredOn, '2026-12-15');
  assert.equal(summary.warningEvidence.status, 'complete');
  assert.deepEqual(
    summary.images.map((r) => r.rejected.length),
    [1, 0],
  );
  assert.match(result.stdout, /No exceptions permitted/);
});

test('runner retains complete evidence, logs and conspicuous accepted-risk summaries', (t) => {
  const f = fixture(t);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const summary = f.summary();
  assert.equal(summary.passedPolicy, true);
  assert.deepEqual(Object.keys(summary.warningEvidence).sort(), [
    'images',
    'omitted',
    'rendered',
    'status',
    'warnings',
  ]);
  assert.equal(summary.warningEvidence.status, 'complete');
  assert.equal(summary.warningEvidence.warnings, 0);
  assert.equal(summary.warningEvidence.rendered, 0);
  assert.equal(summary.warningEvidence.omitted, 0);
  assert.deepEqual(
    summary.images.map((item) => item.accepted.length),
    [1, 0],
  );
  assert.match(result.stdout, /accepted risk, NOT remediated/);
  const stepSummary = readFileSync(join(f.directory, 'step-summary.md'), 'utf8');
  assert.match(stepSummary, /#247 stays OPEN, priority:high/);
  assert.match(stepSummary, /None reported in the validated raw reports/);
  assert.doesNotMatch(stepSummary, /Warning coverage is \*\*INCOMPLETE\*\*/);
  assert.equal(warningEvidenceOf(f, image).status, 'verified');
  assert.equal(warningEvidenceOf(f, image).warningOnly.length, 0);
  for (const prefix of ['00', '01']) {
    for (const suffix of ['raw.json', 'legacy.json', 'scan.log', 'convert.log']) {
      assert.ok(existsSync(join(f.output, `${prefix}-${suffix}`)));
    }
  }
  assert.equal(
    JSON.parse(readFileSync(join(f.output, '00-raw.json'))).Results[0].Vulnerabilities.length,
    1,
  );
  assert.equal(f.calls().length, 4);
});

for (const mode of [
  'scan-error',
  'convert-error',
  'missing-report',
  'malformed-report',
  'new-advisory',
  'identity-missing',
  'identity-mismatch',
  'schema-unsupported-type',
  'schema-renamed-findings',
]) {
  test(`runner blocks ${mode} and still attempts every image`, (t) => {
    const f = fixture(t);
    const result = f.run(mode);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(f.summary().passedPolicy, false);
    assert.deepEqual(
      f
        .calls()
        .filter((args) => args[0] === 'image')
        .map((args) => args.at(-1)),
      [image, otherImage],
    );
    assert.ok(existsSync(join(f.output, '01-raw.json')));
    assert.match(
      readFileSync(join(f.output, 'accepted-risk.md'), 'utf8'),
      /Policy result: \*\*FAIL/,
    );
  });
}

for (const mode of ['warning-missing-fixed', 'warning-empty-fixed']) {
  test(`runner keeps ${mode} non-blocking and publishes safe warning details`, (t) => {
    const f = fixture(t);
    const result = f.run(mode);
    assert.equal(result.status, 0, result.stderr);
    const summary = f.summary();
    assert.equal(summary.passedPolicy, true);
    const scanned = summary.images.find((item) => item.image === image);
    assert.equal(scanned.rawBlocking, 1);
    assert.equal(scanned.accepted.length, 1);
    assert.equal(scanned.rejected.length, 0);
    assert.deepEqual(scanned.warningOnly, [
      {
        id: 'CVE-2026-116587',
        package: 'undici',
        target,
        installedVersion: '6.28.0',
        severity: 'HIGH',
      },
    ]);
    assert.deepEqual(warningEvidenceOf(f).warningOnly, scanned.warningOnly);
    assert.equal(summary.warningEvidence.status, 'complete');
    for (const output of [
      result.stdout,
      readFileSync(join(f.directory, 'step-summary.md'), 'utf8'),
      readFileSync(join(f.output, 'accepted-risk.md'), 'utf8'),
    ]) {
      assert.match(output, /Warning-only HIGH\/CRITICAL findings/);
      assert.match(output, /no fixed version reported by scanner/);
      assert.match(output, /NOT remediated/);
      assert.match(output, /#247/);
      assert.ok(output.includes(image));
      assert.ok(output.includes(target));
      assert.ok(output.includes('CVE-2026-116587'));
      assert.ok(output.includes('6.28.0'));
    }
    assert.ok(existsSync(join(f.output, '00-raw.json')));
  });
}

test('a new fixable finding still fails while warning-only findings stay reported', (t) => {
  const f = fixture(t);
  const result = f.run('warning-mixed-new');
  assert.equal(result.status, 1, result.stderr);
  const summary = f.summary();
  assert.equal(summary.passedPolicy, false);
  const scanned = summary.images.find((item) => item.image === image);
  assert.deepEqual(
    scanned.rejected.map((item) => item.id),
    ['CVE-2026-999999'],
  );
  assert.equal(scanned.warningOnly.length, 1);
  assert.equal(summary.warningEvidence.status, 'complete');
  assert.equal(warningEvidenceOf(f).status, 'verified');
  assert.equal(warningEvidenceOf(f).warningOnly.length, 1);
  const markdown = readFileSync(join(f.output, 'accepted-risk.md'), 'utf8');
  assert.match(markdown, /Policy result: \*\*FAIL/);
  assert.match(markdown, /rejected=1/);
  assert.match(markdown, /no fixed version reported by scanner/);
});

test('a HIGH secret still fails while warning-only findings stay reported', (t) => {
  const f = fixture(t);
  const result = f.run('warning-secret');
  assert.equal(result.status, 1, result.stderr);
  const summary = f.summary();
  const scanned = summary.images.find((item) => item.image === image);
  assert.equal(scanned.warningOnly.length, 1);
  assert.deepEqual(
    scanned.rejected.map((item) => item.kind),
    ['secret'],
  );
  assert.doesNotMatch(JSON.stringify(scanned), /"(?:Match|Code)"/);
  assert.match(result.stdout, /no fixed version reported by scanner/);
  const markdown = readFileSync(join(f.output, 'accepted-risk.md'), 'utf8');
  assert.match(markdown, /Policy result: \*\*FAIL/);
  const printed = [
    JSON.stringify(summary),
    result.stdout,
    markdown,
    readFileSync(join(f.directory, 'step-summary.md'), 'utf8'),
  ].join('\n');
  assert.doesNotMatch(printed, /SYNTHETIC_SECRET_MATCH_9f3c/);
  assert.doesNotMatch(printed, /SYNTHETIC_SECRET_CODE_9f3c/);
});

test('a scan error still fails and other images keep warning-only findings visible', (t) => {
  const f = fixture(t);
  const result = f.run('warning-scan-error');
  assert.equal(result.status, 1, result.stderr);
  const summary = f.summary();
  assert.equal(summary.passedPolicy, false);
  assert.equal(summary.errors.length, 1);
  assert.match(summary.errors[0].error, /failed/);
  const scanned = summary.images.find((item) => item.image === otherImage);
  assert.equal(scanned.warningOnly.length, 1);
  assert.equal(summary.warningEvidence.status, 'incomplete');
  const evidence = summary.warningEvidence.images.find((item) => item.image === image);
  assert.equal(evidence.status, 'incomplete');
  assert.equal(evidence.reason, 'raw scan did not complete');
  assert.equal(evidence.warningOnly, undefined);
  const markdown = readFileSync(join(f.output, 'accepted-risk.md'), 'utf8');
  assert.match(markdown, /Policy result: \*\*FAIL/);
  assert.match(markdown, /- ERROR/);
  assert.match(markdown, /no fixed version reported by scanner/);
  assert.match(markdown, /Warning coverage is \*\*INCOMPLETE\*\*/);
  assert.doesNotMatch(markdown, /- None reported/);
  assert.deepEqual(
    f
      .calls()
      .filter((args) => args[0] === 'image')
      .map((args) => args.at(-1)),
    [image, otherImage],
  );
});

test('warning-only summary, logs and Markdown stay single-line and safe', (t) => {
  const f = fixture(t);
  const reports = JSON.parse(readFileSync(join(f.directory, 'reports.json'), 'utf8'));
  const base = reports[image].Results[0].Vulnerabilities[0];
  reports[image].Results[0].Vulnerabilities.push({
    ...base,
    VulnerabilityID: 'CVE-2026-116587\n## injected',
    PkgName: 'undici\r\n- injected ##[ :::',
    InstalledVersion: '6.28.0\t`break`',
    Severity: 'HIGH',
    FixedVersion: '',
  });
  f.put('reports.json', JSON.stringify(reports));
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const warning = f.summary().images.find((item) => item.image === image).warningOnly[0];
  for (const value of Object.values(warning)) {
    assert.doesNotMatch(value, /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
    assert.doesNotMatch(value, /##\[|::/);
  }
  const evidenceWarning = warningEvidenceOf(f).warningOnly[0];
  for (const value of Object.values(evidenceWarning)) {
    assert.doesNotMatch(value, /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
    assert.doesNotMatch(value, /##\[|::/);
  }
  const markdown = readFileSync(join(f.output, 'accepted-risk.md'), 'utf8');
  assert.doesNotMatch(markdown, /\n## injected/);
  assert.doesNotMatch(markdown, /\n- injected/);
  assert.match(markdown, /no fixed version reported by scanner/);
  assert.doesNotMatch(result.stdout, /\n## injected/);
  assert.doesNotMatch(result.stdout, /##\[|::/);
});

test('verified raw warnings survive same-image conversion failure', (t) => {
  const f = fixture(t);
  const result = f.run('warning-convert-error');
  assert.equal(result.status, 1, result.stderr);
  const summary = f.summary();
  assert.equal(summary.warningEvidence.status, 'complete');
  assert.equal(summary.warningEvidence.warnings, 1);
  assert.equal(warningEvidenceOf(f).status, 'verified');
  assert.equal(warningEvidenceOf(f).reason, undefined);
  assert.equal(warningEvidenceOf(f).warningOnly.length, 1);
  assert.equal(
    summary.images.some((item) => item.image === image),
    false,
  );
  assert.equal(
    summary.images.some((item) => item.image === otherImage),
    true,
  );
  assert.equal(summary.errors.length, 1);
  const markdown = readFileSync(join(f.output, 'accepted-risk.md'), 'utf8');
  assert.match(markdown, /no fixed version reported by scanner/);
  assert.match(markdown, /- ERROR/);
  assert.doesNotMatch(markdown, /- None reported/);
  assert.match(result.stdout, /no fixed version reported by scanner/);
});

function assertWarningSurvivesPolicyFailure(f, result, reason) {
  assert.equal(result.status, 1, result.stderr);
  const summary = f.summary();
  assert.equal(summary.passedPolicy, false);
  assert.equal(summary.warningEvidence.status, 'incomplete');
  assert.equal(summary.warningEvidence.warnings, 1);
  assert.equal(warningEvidenceOf(f).status, 'incomplete');
  assert.equal(warningEvidenceOf(f).reason, reason);
  assert.equal(warningEvidenceOf(f).warningOnly.length, 1);
  assert.equal(summary.images.length, 0);
  assert.equal(summary.errors.length, 2);
  const markdown = readFileSync(join(f.output, 'accepted-risk.md'), 'utf8');
  assert.match(result.stdout, /no fixed version reported by scanner/);
  assert.match(markdown, /Policy result: \*\*FAIL/);
  assert.match(markdown, /Warning coverage is \*\*INCOMPLETE\*\*/);
  assert.match(markdown, /no fixed version reported by scanner/);
  assert.doesNotMatch(markdown, /- None reported/);
  return summary;
}

test('observed raw warnings survive missing policy input', (t) => {
  const f = fixture(t);
  rmSync(join(f.directory, 'infra/security/image-risk-acceptances.json'));
  assertWarningSurvivesPolicyFailure(
    f,
    f.run('warning-missing-fixed'),
    'policy unavailable or malformed',
  );
});

test('observed raw warnings survive malformed policy input', (t) => {
  const f = fixture(t);
  f.put('infra/security/image-risk-acceptances.json', '{not JSON');
  assertWarningSurvivesPolicyFailure(
    f,
    f.run('warning-missing-fixed'),
    'policy unavailable or malformed',
  );
});

test('observed raw warnings survive the owner-approved expiry boundary', (t) => {
  const f = fixture(t);
  const result = f.run('warning-missing-fixed', { fixedDate: true });
  const summary = assertWarningSurvivesPolicyFailure(f, result, 'policy invalid or expired');
  assert.ok(summary.errors.every((item) => /expired or not yet authorized/.test(item.error)));
});

for (const mode of [
  'warning-missing-packages',
  'warning-empty-packages',
  'warning-missing-target',
  'warning-missing-tuple',
]) {
  test(`observed warnings survive incomplete expected inventory: ${mode}`, (t) => {
    const f = fixture(t);
    const result = f.run(mode);
    assert.equal(result.status, 1, result.stderr);
    const summary = f.summary();
    assert.equal(summary.passedPolicy, false);
    assert.equal(summary.warningEvidence.status, 'incomplete');
    assert.equal(summary.warningEvidence.warnings, 1);
    const evidence = warningEvidenceOf(f);
    assert.equal(evidence.status, 'incomplete');
    assert.equal(evidence.reason, 'expected inventory coverage missing');
    assert.equal(evidence.warningOnly.length, 1);
    assert.ok(
      summary.errors.some(
        (item) => item.image === image && /missing package coverage/.test(item.error),
      ),
    );
    assert.equal(summary.errors.length, 1);
    assert.equal(
      summary.images.some((item) => item.image === otherImage),
      true,
    );
    const markdown = readFileSync(join(f.output, 'accepted-risk.md'), 'utf8');
    assert.match(result.stdout, /no fixed version reported by scanner/);
    assert.match(markdown, /Warning coverage is \*\*INCOMPLETE\*\*/);
    assert.match(markdown, /no fixed version reported by scanner/);
    assert.doesNotMatch(markdown, /- None reported/);
  });
}

for (const mode of ['missing-packages', 'empty-packages', 'missing-target', 'missing-tuple']) {
  test(`incomplete expected inventory without warnings never says none: ${mode}`, (t) => {
    const f = fixture(t);
    const result = f.run(mode);
    assert.equal(result.status, 1, result.stderr);
    const summary = f.summary();
    assert.equal(summary.warningEvidence.status, 'incomplete');
    assert.equal(summary.warningEvidence.warnings, 0);
    assert.equal(summary.warningEvidence.rendered, 0);
    assert.equal(summary.warningEvidence.omitted, 0);
    const evidence = warningEvidenceOf(f);
    assert.equal(evidence.status, 'incomplete');
    assert.equal(evidence.reason, 'expected inventory coverage missing');
    assert.deepEqual(evidence.warningOnly, []);
    assert.equal(summary.errors.length, 1);
    assert.match(summary.errors[0].error, /missing package coverage/);
    const markdown = readFileSync(join(f.output, 'accepted-risk.md'), 'utf8');
    assert.match(markdown, /Warning coverage is \*\*INCOMPLETE\*\*/);
    assert.doesNotMatch(markdown, /- .*: target .*package .*installed .*advisory/);
    assert.doesNotMatch(markdown, /- None reported/);
  });
}

test('unknown digest keeps observed warnings with incomplete coverage', (t) => {
  const f = fixture(t);
  f.acceptance.images.shift();
  f.savePolicy();
  const result = f.run('warning-missing-fixed');
  assert.equal(result.status, 1, result.stderr);
  const summary = f.summary();
  assert.equal(summary.passedPolicy, false);
  assert.equal(summary.warningEvidence.status, 'incomplete');
  assert.equal(summary.warningEvidence.warnings, 1);
  const evidence = warningEvidenceOf(f);
  assert.equal(evidence.status, 'incomplete');
  assert.equal(evidence.reason, 'image missing from policy inventory');
  assert.equal(evidence.warningOnly.length, 1);
  assert.ok(
    summary.errors.some((item) => item.image === image && /no explicit review/.test(item.error)),
  );
  assert.equal(summary.errors.length, 1);
  assert.equal(
    summary.images.some((item) => item.image === otherImage),
    true,
  );
  const markdown = readFileSync(join(f.output, 'accepted-risk.md'), 'utf8');
  assert.match(result.stdout, /no fixed version reported by scanner/);
  assert.match(markdown, /Warning coverage is \*\*INCOMPLETE\*\*/);
  assert.match(markdown, /no fixed version reported by scanner/);
  assert.doesNotMatch(markdown, /- None reported/);
});

for (const [label, prepare] of [
  ['missing', (f) => rmSync(join(f.directory, 'infra/security/image-risk-acceptances.json'))],
  ['malformed', (f) => f.put('infra/security/image-risk-acceptances.json', '{not JSON')],
]) {
  test(`policy ${label} without warnings is incomplete, not none`, (t) => {
    const f = fixture(t);
    prepare(f);
    const result = f.run();
    assert.equal(result.status, 1, result.stderr);
    const summary = f.summary();
    assert.equal(summary.warningEvidence.status, 'incomplete');
    assert.equal(summary.warningEvidence.warnings, 0);
    assert.equal(summary.warningEvidence.rendered, 0);
    assert.equal(summary.warningEvidence.omitted, 0);
    assert.equal(warningEvidenceOf(f).status, 'incomplete');
    assert.equal(warningEvidenceOf(f).reason, 'policy unavailable or malformed');
    assert.deepEqual(warningEvidenceOf(f).warningOnly, []);
    assert.equal(summary.images.length, 0);
    assert.equal(summary.errors.length, 2);
    const markdown = readFileSync(join(f.output, 'accepted-risk.md'), 'utf8');
    assert.match(markdown, /Warning coverage is \*\*INCOMPLETE\*\*/);
    assert.doesNotMatch(markdown, /- None reported/);
  });
}

for (const mode of ['missing-report', 'malformed-report']) {
  test(`warning coverage is incomplete and never says none for ${mode}`, (t) => {
    const f = fixture(t);
    const result = f.run(mode);
    assert.equal(result.status, 1, result.stderr);
    const summary = f.summary();
    assert.equal(summary.warningEvidence.status, 'incomplete');
    assert.equal(warningEvidenceOf(f).status, 'incomplete');
    assert.equal(warningEvidenceOf(f).reason, 'raw report missing or invalid');
    assert.equal(warningEvidenceOf(f).warningOnly, undefined);
    assert.equal(warningEvidenceOf(f, otherImage).status, 'verified');
    assert.equal(warningEvidenceOf(f, otherImage).reason, undefined);
    assert.equal(summary.warningEvidence.warnings, 0);
    assert.equal(
      summary.images.some((item) => item.image === otherImage),
      true,
    );
    assert.equal(f.calls().filter((args) => args[0] === 'image').length, 2);
    const markdown = readFileSync(join(f.output, 'accepted-risk.md'), 'utf8');
    assert.match(markdown, /Warning coverage is \*\*INCOMPLETE\*\*/);
    assert.doesNotMatch(markdown, /- None reported/);
    assert.match(markdown, /summary\.json/);
  });
}

test('step summary bounds rendered warnings while summary retains full evidence', (t) => {
  const f = fixture(t);
  const result = f.run('warning-overflow');
  assert.equal(result.status, 0, result.stderr);
  const summary = f.summary();
  assert.equal(summary.warningEvidence.status, 'complete');
  assert.equal(summary.warningEvidence.warnings, 150);
  assert.ok(summary.warningEvidence.rendered > 0);
  assert.ok(summary.warningEvidence.omitted > 0);
  assert.equal(
    summary.warningEvidence.rendered + summary.warningEvidence.omitted,
    summary.warningEvidence.warnings,
  );
  assert.equal(warningEvidenceOf(f).warningOnly.length, 150);
  const longName = 'x'.repeat(2000);
  assert.ok(warningEvidenceOf(f).warningOnly.every((item) => item.package === longName));
  assert.ok(JSON.stringify(summary).includes(longName));
  const markdown = readFileSync(join(f.output, 'accepted-risk.md'), 'utf8');
  const stepSummary = readFileSync(join(f.directory, 'step-summary.md'), 'utf8');
  for (const output of [result.stdout, markdown, stepSummary]) {
    assert.match(
      output,
      new RegExp(`\\*\\*${summary.warningEvidence.omitted}\\*\\* more warning-only`),
    );
    assert.match(output, /summary\.json/);
    assert.match(output, /production-image-security/);
    assert.doesNotMatch(output, /x{2000}/);
  }
  assert.ok(Buffer.byteLength(stepSummary, 'utf8') < 64 * 1024);
  assert.equal(stepSummary, markdown);
});

for (const problem of ['unknown-digest', 'legacy-changed', 'policy-missing', 'policy-malformed']) {
  test(`runner blocks ${problem} without skipping later raw scans`, (t) => {
    const f = fixture(t);
    if (problem === 'unknown-digest') {
      f.acceptance.images.shift();
      f.savePolicy();
    } else if (problem === 'legacy-changed') {
      f.put('.trivyignore.yaml', 'vulnerabilities: []\n# changed\n');
    } else if (problem === 'policy-missing') {
      rmSync(join(f.directory, 'infra/security/image-risk-acceptances.json'));
    } else {
      f.put('infra/security/image-risk-acceptances.json', '{not JSON');
    }
    assert.equal(f.run().status, 1);
    assert.equal(f.summary().passedPolicy, false);
    assert.equal(f.calls().filter((args) => args[0] === 'image').length, 2);
  });
}

test('runner rejects stale output without overwriting previous evidence', (t) => {
  const f = fixture(t);
  assert.equal(f.run().status, 0);
  const before = readFileSync(join(f.output, 'summary.json'), 'utf8');
  const result = f.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fresh report directory/);
  assert.equal(readFileSync(join(f.output, 'summary.json'), 'utf8'), before);
  assert.equal(f.calls().length, 4);
});

for (const source of [
  'FROM fixture:latest',
  'FROM fixture:latest AS build',
  'FROM --platform=linux/arm64 fixture:latest AS build',
  'FROM ${BASE_IMAGE} AS build',
  `FROM ${image} AS build unexpected`,
  'FROM scratch',
  '# no image references',
]) {
  test(`enumeration error is blocking: ${source}`, (t) => {
    const f = fixture(t);
    f.put('backend/Dockerfile', `${source}\n`);
    assert.throws(() => productionImages(f.directory), /production image/);
    assert.equal(f.run().status, 1);
    const summary = f.summary();
    assert.equal(summary.passedPolicy, false);
    assert.equal(summary.warningEvidence.status, 'incomplete');
    assert.equal(summary.warningEvidence.images.length, 0);
    assert.equal(existsSync(join(f.directory, 'calls.jsonl')), false);
    const markdown = readFileSync(join(f.output, 'accepted-risk.md'), 'utf8');
    assert.match(markdown, /Warning coverage is \*\*INCOMPLETE\*\*/);
    assert.doesNotMatch(markdown, /- None reported/);
  });
}

test('enumeration rejects unpinned Compose references and missing source files', (t) => {
  const f = fixture(t);
  f.put('docker-compose.prod.yml', 'services:\n  proxy:\n    image: nginx:latest\n');
  assert.throws(() => productionImages(f.directory), /digest-pinned/);
  rmSync(join(f.directory, 'backend/Dockerfile'));
  assert.equal(f.run().status, 1);
  assert.match(f.summary().errors[0].error, /failed/);
});

const unreviewedImage = `unreviewed:1@sha256:${'e'.repeat(64)}`;
for (const [label, declaration] of [
  ['flow service', `  unreviewed: { image: '${unreviewedImage}' }\n`],
  ['flow service with quoted image key', `  unreviewed: { "image": "${unreviewedImage}" }\n`],
  ['quoted image key', `  unreviewed:\n    'image': '${unreviewedImage}'\n`],
  ['JSON image key', `  unreviewed:\n    "image": "${unreviewedImage}"\n`],
  ['escaped image key', `  unreviewed:\n    "\\u0069mage": "${unreviewedImage}"\n`],
  ['explicit image key', `  unreviewed:\n    ? image\n    : '${unreviewedImage}'\n`],
  ['flow alias', `  unreviewed: &hidden { image: '${unreviewedImage}' }\n`],
]) {
  test(`review: valid unreviewed Compose ${label} cannot escape the runner`, (t) => {
    const f = fixture(t);
    f.put(
      'docker-compose.prod.yml',
      `services:\n  reviewed:\n    image: '${otherImage}'\n${declaration}`,
    );
    const result = f.run();
    assert.equal(result.status, 1, 'unreviewed service silently escaped scanning/policy');
    assert.equal(f.summary().passedPolicy, false);
  });
}

test('review: a JSON/flow Compose document cannot escape enumeration', (t) => {
  const f = fixture(t);
  f.put(
    'docker-compose.prod.yml',
    JSON.stringify({
      services: { reviewed: { image: otherImage }, unreviewed: { image: unreviewedImage } },
    }),
  );
  assert.equal(f.run().status, 1);
  assert.equal(f.summary().passedPolicy, false);
});
