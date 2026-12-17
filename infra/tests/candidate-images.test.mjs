import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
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
      DiffIDs: [config],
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
function inputs(image = fixture(), kind = 'node') {
  const filesystem = structuredClone(image);
  filesystem.ArtifactType = 'filesystem';
  filesystem.ArtifactName = 'localhost';
  filesystem.Metadata = { OS: filesystem.Metadata.OS };
  filesystem.Results[0].Target = 'localhost (alpine 3.24.4)';
  if (kind === 'caddy') filesystem.Results.pop();
  for (const result of filesystem.Results) delete result.Vulnerabilities;
  const merge = {
    configShaVerified: true,
    diffIdsVerified: true,
    layers: 1,
    regularFiles: 300,
    anchors: { etcHosts: true, etcHostname: true },
  };
  return { image, filesystem, merge };
}
const check = (reports) => checkCandidate(reports, 'node', 'arm64', config);

test('BusyBox versions must match the native archive and filesystem', () => {
  const reports = inputs();
  reports.image.Metadata.ImageConfig.architecture = 'amd64';
  const verify = () => checkCandidate(reports, 'node', 'amd64', config);
  for (const report of [reports.image, reports.filesystem]) {
    for (const name of ['busybox', 'busybox-binsh', 'ssl_client']) {
      assert.throws(verify, new RegExp('unexpected ' + name + ' inventory'));
      report.Results[0].Packages.find((pkg) => pkg.Name === name).Version = '1.37.0-r34';
    }
  }
  verify();
  reports.image.Metadata.ImageConfig.architecture = 'arm64';
  assert.throws(() => check(reports), /unexpected busybox inventory/);
});

test('npm-free runtime requires the GCC libraries and only Alpine in both scans', () => {
  const report = fixture();
  const npm = report.Results.pop();
  const os = report.Results[0];
  os.Target = 'runtime.tar (alpine 3.24.4)';
  os.Packages.splice(
    -3,
    3,
    ...['libatomic', 'libgcc', 'libstdc++'].map((n) => pkg(n, '15.2.0-r5')),
  );
  const reports = inputs(report, 'runtime');
  const verify = () => checkCandidate(reports, 'runtime', 'arm64', config);
  assert.deepEqual(verify(), []);
  for (const scan of [reports.image, reports.filesystem]) {
    scan.Results.push(npm);
    assert.throws(verify, /unexpected candidate inventory/);
    scan.Results.pop();
    const lib = scan.Results[0].Packages.at(-1);
    lib.Version = '15.2.0-r4';
    assert.throws(verify, /unexpected libstdc/);
    lib.Version = '15.2.0-r5';
  }
});

const secret = {
  Class: 'secret',
  Target: 'example',
  Secrets: [
    {
      RuleID: 'fixture',
      Category: 'general',
      Title: 'Synthetic marker',
      Severity: 'LOW',
      StartLine: 1,
      EndLine: 1,
      Code: { Lines: [] },
      Match: 'synthetic-marker',
    },
  ],
};
const finding = {
  VulnerabilityID: 'CVE-2026-1001',
  PkgName: 'tar',
  InstalledVersion: '8.1.8',
  Severity: 'HIGH',
};

test('Caddy requires the rebuilt Go inventory and the fixed Brotli package', () => {
  const report = fixture();
  const [os, app] = report.Results;
  os.Target = 'caddy.tar (alpine 3.24.4)';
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
    pkg('golang.org/x/crypto', 'v0.60.0'),
    pkg('golang.org/x/net', 'v0.64.0'),
  ];
  const verify = () => checkCandidate(inputs(report, 'caddy'), 'caddy', 'arm64', config);
  assert.deepEqual(verify(), []);
  os.Packages.at(-1).Version = '1.2.0-r0';
  assert.throws(verify, /brotli-libs/);
  os.Packages.at(-1).Version = '1.2.1-r0';
  app.Packages.at(-2).Version = 'v0.58.0';
  assert.throws(verify, /x\/crypto/);
  app.Packages.at(-2).Version = 'v0.60.0';
  app.Packages.at(-1).Version = 'v0.62.0';
  assert.throws(verify, /x\/net/);
});

test('candidate scan reports unfixed warnings and rejects fixable findings', () => {
  const reports = inputs();
  assert.deepEqual(check(reports), []);
  reports.image.Results[1].Vulnerabilities = [finding];
  assert.equal(check(reports)[0].id, finding.VulnerabilityID);
  for (const Severity of ['HIGH', 'CRITICAL']) {
    reports.image.Results[1].Vulnerabilities = [{ ...finding, Severity, FixedVersion: '9' }];
    assert.throws(() => check(reports), /fixable/);
  }
});

for (const [label, mutate, expected] of [
  [
    'wrong native platform',
    (r) => (r.Metadata.ImageConfig.architecture = 'amd64'),
    /native architecture/,
  ],
  [
    'different archive',
    (r) => (r.Metadata.ImageID = 'sha256:' + '2'.repeat(64)),
    /archive identity/,
  ],
  [
    'missing OS update',
    (r) => (r.Results[0].Packages[0].Version = '3.5.9-r0'),
    /libcrypto3 inventory/,
  ],
  ['missing OS target', (r) => delete r.Results[0].Target, /OS target/],
  ['missing language inventory', (r) => r.Results.pop(), /candidate inventory/],
  [
    'old or duplicate tar',
    (r) => r.Results[1].Packages.push(pkg('tar', '7.5.22')),
    /tar inventory/,
  ],
  [
    'unexpected npm location',
    (r) => (r.Results[1].Packages[2].FilePath = 'tmp/package.json'),
    /npm package location/,
  ],
  ['missing private undici', (r) => r.Results[1].Packages.pop(), /undici inventory/],
  [
    'wrong private undici',
    (r) => (r.Results[1].Packages.at(-1).Version = '6.29.1'),
    /undici inventory/,
  ],
  [
    'malformed severity',
    (r) => (r.Results[0].Vulnerabilities = [{ ...finding, Severity: 'invalid' }]),
    /unknown severity/,
  ],
  [
    'missing fix information',
    (r) => (r.Results[1].Vulnerabilities = [{ ...finding, Status: 'fixed' }]),
    /missing fixed version/,
  ],
  [
    'hidden findings',
    (r) => (r.Results[0].ExperimentalModifiedFindings = []),
    /candidate suppression/,
  ],
  ['secret match', (r) => r.Results.push(secret), /candidate contains secrets/],
  ['scanner error', (r) => (r.Results[0].Errors = ['error']), /unsupported result field: Errors/],
]) {
  test('reject ' + label, () => {
    const reports = inputs();
    mutate(reports.image);
    assert.throws(() => check(reports), expected);
  });
}

for (const [label, mutate, expected] of [
  ['wrong schema', (r) => (r.SchemaVersion = 1), /candidate schema/],
  ['wrong scanner', (r) => (r.Trivy.Version = '0.75.0'), /scanner version/],
  ['wrong type', (r) => (r.ArtifactType = 'container_image'), /artifact type/],
  ['wrong hostname', (r) => (r.ArtifactName = 'other'), /filesystem target/],
  ['missing results', (r) => delete r.Results, /malformed report Results/],
  ['empty results', (r) => (r.Results = []), /candidate inventory/],
  ['errors', (r) => (r.Errors = ['error']), /unsupported report envelope field/],
  [
    'metadata suppression',
    (r) => (r.Metadata.Ignored = true),
    /unsupported filesystem metadata field/,
  ],
  [
    'result suppression',
    (r) => (r.Results[0].ExperimentalModifiedFindings = []),
    /candidate suppression/,
  ],
  ['partial scan', (r) => r.Results[0].Packages.pop(), /OS package count/],
  ['secret match', (r) => r.Results.push(secret), /candidate contains secrets/],
  ['hidden errors', (r) => (r.Results[0].Error = 'error'), /unsupported result field: Error/],
]) {
  test('reject filesystem report with ' + label, () => {
    const reports = inputs();
    mutate(reports.filesystem);
    assert.throws(() => check(reports), expected);
  });
}

for (const [field, value, expected] of [
  ['layers', 2, /layer count mismatch/],
  ['configShaVerified', false, /unverified config hash/],
  ['diffIdsVerified', false, /unverified layer hashes/],
  ['regularFiles', 0, /empty scan tree/],
  ['regularFiles', '300', /empty scan tree/],
  ['anchors', {}, /missing inherited files/],
]) {
  test(`reject invalid merge metadata ${field}=${value}`, () => {
    const reports = inputs();
    reports.merge[field] = value;
    assert.throws(() => check(reports), expected);
  });
}

test('CLI requires both reports and merge evidence without logging secret matches', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'candidate-check-'));
  t.after(() => rmSync(cwd, { recursive: true }));
  const cli = fileURLToPath(
    new URL('../runtime-base-images/candidates/check.mjs', import.meta.url),
  );
  const run = () =>
    spawnSync(process.execPath, [cli, 'image', 'filesystem', 'merge', 'node', 'arm64', config], {
      cwd,
      encoding: 'utf8',
    });
  const reports = inputs();
  for (const [file, contents] of Object.entries(reports)) {
    writeFileSync(join(cwd, file), JSON.stringify(contents));
  }
  assert.equal(run().status, 0);
  reports.filesystem.Results.push(secret);
  for (const data of ['', '{', JSON.stringify(reports.filesystem)]) {
    writeFileSync(join(cwd, 'filesystem'), data);
    const { status, stdout, stderr } = run();
    assert.equal(status, 1);
    assert.equal(stdout, '');
    assert.match(stderr, /^Candidate failed identity, coverage, vulnerability or secret checks\n$/);
  }
  writeFileSync(join(cwd, 'filesystem'), JSON.stringify(inputs().filesystem));
  writeFileSync(join(cwd, 'merge'), '{}');
  assert.equal(run().status, 1);
});

test('native proof is read-only and cannot publish or deploy', () => {
  const read = (name) => readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
  const workflow = read('.github/workflows/candidate-images.yml');
  assert.match(workflow, /on:\n  pull_request:/);
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.match(workflow, /arch: amd64\s+runner: ubuntu-24.04\s/);
  assert.match(workflow, /arch: arm64\s+runner: ubuntu-24.04-arm/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /verify\.sh "\$ARCH" --dry-run/);
  assert.doesNotMatch(workflow, /registry\.sh|--stage|CANDIDATE_PUBLICATION_SHA/);
  assert.doesNotMatch(
    workflow,
    /workflow_dispatch|pull_request_target|\bpush:|: write|secrets\.|environment:|upload-artifact/,
  );
  const elevated = /--privileged|docker\.sock|--network[= ]host|\bsudo\b/;
  assert.doesNotMatch(workflow, elevated);
  for (const line of workflow.matchAll(/uses: (\S+)/g))
    assert.match(line[1], /^actions\/(checkout|setup-node)@[a-f0-9]{40}$/);
  for (const name of [
    'verify.sh',
    'private-controller.sh',
    'accept.sh',
    'handoff.py',
    'runtime.Dockerfile',
    'runtime-backend.Dockerfile',
    'notices.py',
    'alpine_sources.py',
    'smoke.sh',
    'prepare-npm.sh',
    'test-npm.sh',
    'test-library-replacement.sh',
    'test-npm-downloads.mjs',
  ]) {
    const script = read('infra/runtime-base-images/candidates/' + name);
    assert.doesNotMatch(script, /\b(login|push|publish)\b|deploy\.sh/);
    assert.doesNotMatch(script, elevated);
  }
});

test('only the npm-free archive can reach handoff after both stack probes', () => {
  const read = (name) =>
    readFileSync(new URL('../runtime-base-images/candidates/' + name, import.meta.url), 'utf8');
  const verify = read('verify.sh');
  assert.match(verify, /for kind in caddy node runtime; do/);
  assert.match(
    verify,
    /if \[\[ \$kind == node \]\]; then\s+rm node\.tar\s+else\s+(?:#[^\n]*\s+)*busybox=\$\(jq/,
  );
  assert.ok(verify.includes('receipts+=("$archive_sha" "$config" "$db" "$busybox")'));
  const filter = verify.match(/busybox=\$\(jq -er '([^']+)' "\$kind\.json"\)/);
  assert.ok(filter);
  const validate = verify.indexOf('node "$src/check.mjs"');
  assert.ok(validate >= 0 && validate < filter.index);
  for (const version of ['1.37.0-r32', '1.37.0-r34']) {
    const report = fixture();
    report.Results[0].Packages.find((pkg) => pkg.Name === 'busybox').Version = version;
    const result = spawnSync('jq', ['-er', filter[1]], {
      input: JSON.stringify(report),
      encoding: 'utf8',
    });
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), version);
  }
  assert.match(verify, /smoke\.sh".*\nremove_images[\s\S]*mv runtime\.tar bundle\/node\.tar/);
  assert.match(
    read('runtime.Dockerfile'),
    /^FROM docker\.io\/library\/alpine:3\.24\.4@sha256:[a-f0-9]{64}\n/,
  );
  assert.match(
    read('runtime-backend.Dockerfile'),
    /FROM \$\{RUNTIME\}\n[^]*COPY --from=prepared \/app\/ \/app\//,
  );
  assert.match(
    read('smoke.sh'),
    /exercise backend npx --offline prisma\nexercise runtime-backend node node_modules\/prisma\/build\/index\.js/,
  );
});

test('both npm probes run as non-root without external networking', () => {
  const verify = readFileSync(
    new URL('../runtime-base-images/candidates/verify.sh', import.meta.url),
    'utf8',
  );
  for (const script of ['test-npm.sh', 'test-npm-downloads.mjs']) {
    const commands = verify.split('\n').filter((line) => line.includes('/' + script + '"'));
    assert.equal(commands.length, 1);
    assert.match(
      commands[0],
      /run --rm -i --network none --user 1000:1000 -e HOME=\/tmp "\$image"/,
    );
  }
});

test('native Caddy library replacement uses isolated non-root containers before export', () => {
  const read = (name) =>
    readFileSync(new URL('../runtime-base-images/candidates/' + name, import.meta.url), 'utf8');
  const verify = read('verify.sh');
  const probe = read('test-library-replacement.sh');
  assert.match(
    verify,
    /bash "\$src\/test-library-replacement\.sh" "\$engine" "\$prefix"[\s\S]*save -o/,
  );
  const runs = probe.split('\n').filter((line) => line.includes('"$engine" run'));
  assert.equal(runs.length, 2);
  for (const run of runs) assert.match(run, /--network none --user 1000:1000/);
  assert.match(runs[0], /"\$prefix:tools"/);
  assert.match(runs[1], /"\$prefix:caddy"/);
  assert.match(probe, /< libraries\.tar/);
  for (const lib of ['libidn2-2.3.8', 'libunistring-1.4.2'])
    assert.ok(probe.includes(`grep -Fx "loaded ${lib}" request`));
});

test('dry runs and approved staging check both Alpine pins before the build', () => {
  const verify = readFileSync(
    new URL('../runtime-base-images/candidates/verify.sh', import.meta.url),
    'utf8',
  );
  assert.match(
    verify,
    /--dry-run\) stage=false ;;\s+--stage\)\s+bash "\$src\/private-controller\.sh"\s+stage=true ;;\s+\*\) exit 2 ;;\s+esac\s+python3 -I -B "\$src\/alpine_sources\.py" check-staging\s+engine=/,
  );
});

test('only the private controller can transfer approved archives and obtain package write access', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/candidate-publisher.yml', import.meta.url),
    'utf8',
  );
  assert.match(workflow, /on:\n  workflow_dispatch:\n    inputs:\n      publish:/);
  assert.match(workflow, /type: boolean\s+default: false/);
  assert.match(workflow, /permissions: \{\}/);
  assert.doesNotMatch(
    workflow,
    /pull_request|\bpush:|schedule:|workflow_run:|secrets\.|deploy-oci/,
  );
  for (const match of workflow.matchAll(/uses: (\S+)/g))
    assert.match(match[1], /^actions\/[\w-]+@[a-f0-9]{40}$/);
  const [source, rest] = workflow.split('\n  verify:\n');
  const [verify, publish] = rest.split('\n  publish:\n');
  assert.match(source, /github\.repository == 'lhsalas\/pto-calendar' && inputs\.publish == false/);
  assert.match(
    source,
    /repository: lhsalas\/pto-calendar\s+ref: refs\/heads\/master\s+persist-credentials: false/,
  );
  assert.match(source, /path: controller\s+persist-credentials: false/);
  assert.doesNotMatch(source, /needs\.source/);
  assert.match(source, /cmp "\$workflow" "controller\/\$workflow"/);
  assert.match(source, /\[\[ \$PUBLISH == false \|\| \$revision == "\$APPROVED_SHA" \]\]/);
  assert.match(source, /\[\[ \$PUBLISH == false && \$revision == "\$GITHUB_SHA" \]\]/);
  assert.match(verify, /needs: source/);
  assert.match(verify, /false\) mode=--dry-run/);
  assert.match(verify, /true\) \[\[ "\$APPROVED_SHA" == "\$SOURCE_SHA" \]\]; mode=--stage/);
  for (const job of [source, verify]) {
    assert.match(job, /permissions:\s+contents: read/);
    assert.doesNotMatch(job, /: write|GHCR_TOKEN|registry\.sh/);
  }
  for (const job of [source, publish]) {
    assert.match(job, /github\.event_name == 'workflow_dispatch'/);
    assert.match(job, /github\.ref == 'refs\/heads\/master'/);
  }
  for (const job of [verify, publish]) {
    assert.match(
      job,
      /repository: lhsalas\/pto-calendar\s+ref: \$\{\{ needs\.source\.outputs\.revision \}\}\s+persist-credentials: false/,
    );
  }
  const upload = verify.slice(verify.indexOf('- name: Transfer verified archives'));
  for (const block of [source, upload, publish]) {
    assert.match(
      block,
      /github\.repository == 'lhsalas\/pto-calendar-images' &&\s+github\.event\.repository\.private == true/,
    );
  }
  for (const job of [upload, publish]) {
    assert.match(
      job,
      /inputs\.publish == true &&\s+vars\.CANDIDATE_PUBLICATION_SHA == needs\.source\.outputs\.revision/,
    );
  }
  assert.equal(workflow.match(/uses: actions\/upload-artifact@/g)?.length, 1);
  assert.match(verify, /private-controller\.sh --transfer[\s\S]+uses: actions\/upload-artifact@/);
  assert.match(upload, /steps\.proof\.outputs\.digest/);
  assert.deepEqual(
    Array.from(upload.matchAll(/steps\.proof\.outputs\.path \}\}\/(\S+)/g), (m) => m[1]),
    ['caddy.tar', 'node.tar', 'verification.json'],
  );
  assert.match(upload, /retention-days: 1/);
  assert.match(publish, /needs: \[source, verify\]\s+if: >-\s+needs\.verify\.result == 'success'/);
  assert.match(publish, /permissions:\s+contents: read\s+packages: write/);
  assert.match(publish, /registry\.sh prepare[\s\S]+GHCR_TOKEN:[\s\S]+registry\.sh push/);
  assert.equal(publish.match(/github\.token/g)?.length, 1);
});
