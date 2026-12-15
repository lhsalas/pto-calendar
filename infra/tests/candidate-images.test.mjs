import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkCandidate } from '../runtime-base-images/candidates/check.mjs';

const config = 'sha256:' + '1'.repeat(64);
const pkg = (Name, Version) => ({ Name, Version });
const bundled = (name, version, path = 'node_modules/' + name) => ({
  ...pkg(name, version),
  FilePath: 'usr/local/lib/node_modules/npm/' + (path ? path + '/' : '') + 'package.json',
});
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
          bundled('npm', '12.2.3', ''),
          bundled('node-gyp', '13.2.0'),
          bundled('tar', '8.1.8'),
          bundled('pacote', '22.0.1'),
          bundled('libnpmdiff', '9.0.5'),
          bundled('minizlib', '3.1.0'),
          bundled('undici', '6.29.1'),
          bundled('undici', '8.14.1', 'node_modules/node-gyp/node_modules/undici'),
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

test('Caddy requires the rebuilt Go inventory and the fixed Brotli package', () => {
  const report = fixture();
  const [os, app] = report.Results;
  os.Packages.push(
    ...Array.from({ length: 12 }, (_, i) => pkg('other' + (i + 14), '1.0')),
    pkg('brotli-libs', '1.2.1-r0'),
  );
  app.Type = 'gobinary';
  app.Target = 'usr/bin/caddy';
  app.Packages = [
    pkg('stdlib', 'v1.27.5'),
    pkg('github.com/caddyserver/caddy/v2', 'v2.11.9'),
    pkg('github.com/klauspost/compress', 'v1.20.2'),
    pkg('golang.org/x/net', 'v0.62.0'),
  ];
  const verify = () => checkCandidate(report, 'caddy', 'arm64', config);
  assert.deepEqual(verify(), []);
  os.Packages.at(-1).Version = '1.2.0-r0';
  assert.throws(verify, /brotli-libs/);
  os.Packages.at(-1).Version = '1.2.1-r0';
  app.Packages.pop();
  assert.throws(verify, /x\/net/);
});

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
  ['missing OS target', (r) => delete r.Results[0].Target],
  ['missing language inventory', (r) => r.Results.pop()],
  ['old or duplicate tar', (r) => r.Results[1].Packages.push(pkg('tar', '7.5.22'))],
  ['unexpected npm location', (r) => (r.Results[1].Packages[2].FilePath = 'tmp/package.json')],
  ['missing private undici', (r) => r.Results[1].Packages.pop()],
  ['wrong private undici', (r) => (r.Results[1].Packages.at(-1).Version = '6.29.1')],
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
  const elevated = /--privileged|docker\.sock|--network[= ]host|\bsudo\b/;
  assert.doesNotMatch(workflow, elevated);
  for (const line of workflow.matchAll(/uses: (\S+)/g))
    assert.match(line[1], /^actions\/(checkout|setup-node)@[a-f0-9]{40}$/);
  for (const name of ['verify.sh', 'smoke.sh', 'prepare-npm.sh']) {
    const script = read('infra/runtime-base-images/candidates/' + name);
    assert.doesNotMatch(script, /\b(login|push|publish)\b|deploy\.sh/);
    assert.doesNotMatch(script, elevated);
  }
});
