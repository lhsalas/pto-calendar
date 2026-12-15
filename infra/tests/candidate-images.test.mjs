import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkCandidate } from '../runtime-base-images/candidates/check.mjs';

const config = 'sha256:' + '1'.repeat(64);
const pkg = (Name, Version) => ({ Name, Version });
function fixture() {
  return {
    SchemaVersion: 2,
    ArtifactType: 'container_image',
    Trivy: { Version: '0.76.2' },
    Metadata: {
      ImageID: config,
      ImageConfig: { os: 'linux', architecture: 'arm64' },
      OS: { Family: 'alpine', Name: '3.24.4' },
    },
    Results: [
      {
        Class: 'os-pkgs',
        Type: 'alpine',
        Target: 'node.tar (alpine 3.24.4)',
        Packages: [
          ...['libcrypto3', 'libssl3'].map((name) => pkg(name, '3.5.10-r0')),
          ...['busybox', 'busybox-binsh', 'ssl_client'].map((name) => pkg(name, '1.37.0-r32')),
          ...Array.from({ length: 14 }, (_, i) => pkg('other' + i, '1.0')),
        ],
      },
      {
        Class: 'lang-pkgs',
        Type: 'node-pkg',
        Target: 'Node.js',
        Packages: [
          pkg('npm', '12.2.3'),
          pkg('node-gyp', '13.2.0'),
          {
            ...pkg('tar', '8.1.8'),
            FilePath: 'usr/local/lib/node_modules/npm/node_modules/tar/package.json',
          },
        ],
      },
    ],
  };
}
const check = (report) => checkCandidate(report, 'node', 'arm64', config);
const finding = {
  VulnerabilityID: 'CVE-2026-1001',
  PkgName: 'tar',
  InstalledVersion: '8.1.8',
  Severity: 'HIGH',
};

test('candidate scan reports unfixed warnings and rejects fixable findings', () => {
  const report = fixture();
  assert.deepEqual(check(report), []);
  report.Results[1].Vulnerabilities = [finding];
  assert.equal(check(report)[0].id, finding.VulnerabilityID);
  for (const Severity of ['HIGH', 'CRITICAL']) {
    report.Results[1].Vulnerabilities = [{ ...finding, Severity, FixedVersion: '9' }];
    assert.throws(() => check(report), /fixable/);
  }
});

for (const [label, mutate] of [
  ['wrong native platform', (r) => (r.Metadata.ImageConfig.architecture = 'amd64')],
  ['different archive', (r) => (r.Metadata.ImageID = 'sha256:' + '2'.repeat(64))],
  ['missing OS updates', (r) => r.Results[0].Packages.shift()],
  ['missing language inventory', (r) => r.Results.pop()],
  ['old or duplicate tar', (r) => r.Results[1].Packages.push(pkg('tar', '7.5.22'))],
  ['unexpected npm location', (r) => (r.Results[1].Packages[2].FilePath = 'tmp/package.json')],
  [
    'malformed severity',
    (r) => (r.Results[0].Vulnerabilities = [{ ...finding, Severity: 'invalid' }]),
  ],
  [
    'missing fix information',
    (r) => (r.Results[1].Vulnerabilities = [{ ...finding, Status: 'fixed' }]),
  ],
  ['hidden findings', (r) => (r.Results[0].ExperimentalModifiedFindings = [])],
  [
    'secret match',
    (r) => r.Results.push({ Class: 'secret', Target: 'example', Secrets: [{ Severity: 'LOW' }] }),
  ],
  ['scanner error', (r) => (r.Results[0].Errors = ['error'])],
]) {
  test('reject ' + label, () => {
    const report = fixture();
    mutate(report);
    assert.throws(() => check(report));
  });
}

test('native proof is read-only and cannot publish or deploy', () => {
  const read = (name) => readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
  const workflow = read('.github/workflows/candidate-images.yml');
  assert.match(workflow, /on:\n  pull_request:/);
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.match(workflow, /arch: amd64\s+runner: ubuntu-24.04\s/);
  assert.match(workflow, /arch: arm64\s+runner: ubuntu-24.04-arm/);
  assert.match(workflow, /persist-credentials: false/);
  assert.doesNotMatch(
    workflow,
    /workflow_dispatch|pull_request_target|\bpush:|: write|secrets\.|environment:|upload-artifact/,
  );
  for (const line of workflow.matchAll(/uses: (\S+)/g))
    assert.match(line[1], /^actions\/(checkout|setup-node)@[a-f0-9]{40}$/);
  for (const name of ['verify.sh', 'smoke.sh', 'prepare-npm.sh']) {
    assert.doesNotMatch(
      read('infra/runtime-base-images/candidates/' + name),
      /\b(login|push|publish)\b|deploy\.sh/,
    );
  }
});
