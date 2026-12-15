import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildWeeklyReport } from '../security/weekly-security-report.mjs';

const image = `fixture:1@sha256:${'a'.repeat(64)}`;
const digest = `fixture@sha256:${'a'.repeat(64)}`;
const empty = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 };
const expiresOn = '2026-12-15';
const target = 'test image';
const policy = {
  approvedOn: '2026-11-15',
  expiresOn,
  owner: 'Repository maintainers',
  issue: 273,
  remediationIssue: 247,
  legacyIgnoreSha256: 'c'.repeat(64),
  images: [
    {
      image,
      targets: [target],
      packages: [
        {
          name: 'pkg-example',
          target,
          path: target,
          installedVersion: '1.0.0',
          severity: 'HIGH',
          advisories: ['CVE-2026-1001'],
        },
      ],
    },
  ],
};
const lock = {
  lockfileVersion: 3,
  packages: { 'backend/node_modules/pkg-prod': {}, 'node_modules/pkg-dev': {} },
};
const workflow = readFileSync(
  new URL('../../.github/workflows/weekly-security-report.yml', import.meta.url),
  'utf8',
);

function audit(entries = []) {
  const vulnerabilities = Object.fromEntries(entries);
  const counts = { ...empty, total: entries.length };
  for (const [, finding] of entries) counts[finding.severity] += 1;
  return {
    auditReportVersion: 2,
    metadata: { vulnerabilities: counts },
    vulnerabilities,
  };
}

function npm(production = [], development = []) {
  return { production: audit(production), development: audit(development) };
}

function raw({ vulnerabilities = [], secrets } = {}) {
  return {
    SchemaVersion: 2,
    ArtifactName: image,
    ArtifactType: 'container_image',
    Metadata: {
      ImageID: `sha256:${'b'.repeat(64)}`,
      RepoDigests: [digest],
      Reference: digest,
      ImageConfig: { os: 'linux', architecture: 'arm64' },
    },
    Results: [
      {
        Class: 'os-pkgs',
        Type: 'alpine',
        Target: target,
        Packages: [{ Name: 'pkg-example', Version: '1.0.0' }],
        Vulnerabilities: vulnerabilities,
      },
      ...(secrets ? [{ Class: 'secret', Target: 'test/private/path', Secrets: secrets }] : []),
    ],
  };
}

const vuln = (severity, number = 1) => ({
  VulnerabilityID: `CVE-2026-${1000 + number}`,
  PkgName: 'pkg-example',
  InstalledVersion: '1.0.0',
  FixedVersion: '1.0.1',
  Severity: severity,
});

function summary(passedPolicy = true) {
  return {
    passedPolicy,
    expiresOn,
    images: [{ image, rejected: passedPolicy ? [] : [{}] }],
    errors: [],
    warningEvidence: { status: 'complete', images: [{ image, status: 'verified' }] },
  };
}

function render(overrides = {}) {
  return buildWeeklyReport({
    npm: npm(),
    images: [image],
    readImage: () => raw(),
    summary: summary(),
    policy,
    lock,
    npmStatus: '0',
    imageStatus: '0',
    today: '2026-12-03',
    ...overrides,
  });
}

test('reports both audit graphs and image rows with critical findings first', () => {
  const reports = npm(
    [['pkg-prod', { severity: 'high', range: '<1.0.1', fixAvailable: true }]],
    [
      [
        'pkg-dev',
        {
          severity: 'moderate',
          via: [{ url: 'https://github.com/advisories/GHSA-2345-cfgh-jmpq' }],
          fixAvailable: { version: '2.0.0' },
        },
      ],
      ['pkg-prod', { severity: 'high', range: '<1.0.1', fixAvailable: true }],
    ],
  );
  const { count, issue, full, scansPassed } = render({
    npm: reports,
    readImage: () => raw({ vulnerabilities: [vuln('LOW'), vuln('CRITICAL', 2), vuln('HIGH', 3)] }),
    summary: summary(false),
    npmStatus: '1',
    imageStatus: '1',
  });
  assert.equal(count, 6);
  assert.equal(scansPassed, false);
  assert.equal(issue, full);
  const levels = [...issue.matchAll(/^\| (CRITICAL|HIGH|MEDIUM|LOW) \|/gm)].map((m) => m[1]);
  assert.deepEqual(levels, ['CRITICAL', 'HIGH', 'HIGH', 'HIGH', 'MEDIUM', 'LOW']);
  assert.match(issue, /\| `CVE-2026-1002` \| `pkg-example` \| Reported/);
  assert.match(
    issue,
    /\| MEDIUM \| npm full graph \| `GHSA-2345-cfgh-jmpq` \| `pkg-dev` \| Reported/,
  );
  assert.match(issue, /Existing image policy:\*\* Failed \(blocking findings\)/);
});

test('only emits public IDs and committed package names; no paths, prose or opaque values', () => {
  const marker = 'OpaqueSecretAbc987';
  const path = 'private/path/to/secret';
  const secret = {
    RuleID: 'test-rule',
    Category: 'test',
    Severity: 'HIGH',
    Title: marker,
    Match: marker,
    StartLine: 1,
    EndLine: 1,
    Code: { Lines: [{ Number: 1, Content: marker, IsCause: true }] },
  };
  const candidate = raw({
    vulnerabilities: [
      {
        ...vuln('HIGH'),
        VulnerabilityID: marker,
        PkgName: path,
        InstalledVersion: marker,
        FixedVersion: path,
        PkgPath: path,
        Title: marker,
      },
      {
        ...vuln('LOW', 2),
        VulnerabilityID: path,
        PkgName: marker,
      },
    ],
    secrets: [secret],
  });
  const reports = npm([
    [
      marker,
      {
        severity: 'low',
        via: [
          { url: `https://github.com/advisories/${marker}` },
          { url: `https://evil.invalid/${path}` },
        ],
        range: path,
        fixAvailable: { name: marker, version: path },
      },
    ],
  ]);
  const { issue, full } = render({
    npm: reports,
    readImage: () => candidate,
    summary: summary(false),
    imageStatus: '1',
  });
  for (const output of [issue, full]) {
    assert.match(output, /\| HIGH \| Image 1 \| — \| Potential secret \(details withheld\) \|/);
    assert.match(output, /\| Advisory ID withheld \| Package name withheld \|/);
    for (const forbidden of [marker, path, secret.RuleID, 'test/private/path', 'evil.invalid']) {
      assert.ok(!output.includes(forbidden));
    }
  }
});

test('does not render injected Markdown, mentions or extra lines from identifiers', () => {
  const reports = npm([['bad`|@everyone\n# injected', { severity: 'high', range: '1\n' }]]);
  const { issue } = render({ npm: reports, npmStatus: '1' });
  assert.match(issue, /\| HIGH \| npm production \| — \| Package name withheld \|/);
  assert.doesNotMatch(issue, /@everyone|# injected|`1\n/);
});

test('fails closed on missing targets, packages, reports, and inconsistent exits', () => {
  assert.throws(() => render({ images: [] }));
  assert.throws(() => render({ readImage: () => null }));
  assert.throws(() => render({ summary: null }));
  assert.throws(() => render({ imageStatus: '137' }));
  assert.throws(() => render({ npmStatus: '1' }));
  const wrongTarget = raw();
  wrongTarget.ArtifactName = 'different-image';
  assert.throws(() => render({ readImage: () => wrongTarget }));
  const incomplete = raw();
  incomplete.Results[0].Target = 'different target';
  assert.throws(() => render({ readImage: () => incomplete }), /missing package coverage/);
  incomplete.Results[0].Target = target;
  incomplete.Results[0].Packages[0].Version = '2.0.0';
  assert.throws(() => render({ readImage: () => incomplete }), /missing package coverage/);
  const badNpm = npm();
  badNpm.production.metadata.vulnerabilities.high = 1;
  assert.throws(() => render({ npm: badNpm }));
  assert.equal(render().count, 0);
  assert.equal(render().scansPassed, true);
});

test('strict inventory reports blockers after expiry and rejects any accepted finding', () => {
  const inventory = structuredClone(policy);
  inventory.mode = 'strict';
  inventory.legacyIgnoreSha256 = '0944c6a1e87ece8c4cd87aa66493cd2991597e526caa656be1de2e38dae52513';
  inventory.images[0].packages[0].advisories = [];
  const result = summary(false);
  delete result.expiresOn;
  result.status = 'strict';
  result.exceptionsRetiredOn = expiresOn;
  const row = result.images[0];
  row.accepted = [];
  row.legacyAccepted = [];
  const options = {
    today: '2027-02-01',
    policy: inventory,
    summary: result,
    imageStatus: '1',
    readImage: () => raw({ vulnerabilities: [vuln('CRITICAL')] }),
  };
  assert.match(render(options).issue, /Failed \(blocking findings\)/);
  for (const key of ['accepted', 'legacyAccepted']) {
    row[key].push({});
    assert.throws(() => render(options));
    row[key].pop();
  }
});

test('distinguishes expiry, blocking findings, and incomplete scan or evaluation evidence', () => {
  const expired = {
    ...summary(false),
    images: [],
    errors: [{ image, error: 'temporary acceptance expired or not yet authorized' }],
    warningEvidence: { status: 'incomplete' },
  };
  const result = render({ today: expiresOn, summary: expired, imageStatus: '1' });
  assert.equal(result.scansPassed, false);
  assert.match(result.issue, /Expired \(scan remains failing\)/);
  assert.throws(() => render({ summary: expired, imageStatus: '1' }));
  assert.throws(() =>
    render({ today: expiresOn, summary: expired, imageStatus: '1', readImage: () => null }),
  );
  expired.errors[0].error = 'conversion error containing a private path';
  assert.throws(() => render({ today: expiresOn, summary: expired, imageStatus: '1' }));
  const notCovered = summary(false);
  notCovered.warningEvidence.images[0].status = 'incomplete';
  assert.throws(() => render({ summary: notCovered, imageStatus: '1' }));
});

test('caps issue size without hiding counts or removing rows from the full report', () => {
  const findings = [vuln('CRITICAL'), ...Array.from({ length: 80 }, (_, i) => vuln('LOW', i + 2))];
  const { issue, full, count } = render({
    readImage: () => raw({ vulnerabilities: findings }),
    summary: summary(false),
    imageStatus: '1',
    bodyLimit: 1900,
  });
  assert.equal(count, 81);
  assert.ok(Buffer.byteLength(issue) <= 1900);
  assert.match(issue, /Finding rows:\*\* 81/);
  assert.match(issue, /more rows are in the complete sanitized report/);
  assert.match(issue, /CVE-2026-1001/);
  assert.match(full, /CVE-2026-1081/);
  assert.doesNotMatch(issue, /CVE-2026-1081/);
});

test('npm report capture requires the expected child exit for both graphs', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'weekly-audit-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const fakeNpm = join(directory, 'npm');
  const fixture = join(directory, 'fixture.json');
  const output = join(directory, 'report.json');
  const auditScript = fileURLToPath(new URL('../security/audit.mjs', import.meta.url));
  writeFileSync(
    fakeNpm,
    `#!/bin/sh
    case " $* " in
      *" --audit-level=info "*) [ -n "$NPM_AUDIT_OUTPUT" ] || exit 3 ;;
      *) [ -z "$NPM_AUDIT_OUTPUT" ] || exit 3 ;;
    esac
    case " $* " in
      *" --omit=dev "*) status=$AUDIT_PRODUCTION_STATUS ;;
      *) status=$AUDIT_FULL_STATUS ;;
    esac
    cat "$AUDIT_FIXTURE"
    if [ "$status" = signal ]; then kill -TERM "$$"; fi
    exit "$status"
    `,
    { mode: 0o700 },
  );
  const run = (report, status, capture, fullStatus = status) => {
    writeFileSync(fixture, JSON.stringify(report));
    const result = spawnSync(process.execPath, [auditScript], {
      cwd: directory,
      env: {
        PATH: `${directory}${delimiter}/usr/bin${delimiter}/bin`,
        AUDIT_FIXTURE: fixture,
        AUDIT_PRODUCTION_STATUS: String(status),
        AUDIT_FULL_STATUS: String(fullStatus),
        NPM_AUDIT_OUTPUT: capture ? output : '',
      },
      encoding: 'utf8',
    });
    assert.ifError(result.error);
    return result;
  };

  const clean = audit();
  const blocked = audit([['pkg', { severity: 'high', fixAvailable: false }]]);
  assert.equal(run(clean, 0, false).status, 0);
  assert.equal(run(blocked, 1, false).status, 1);
  assert.ok(!existsSync(output));
  for (const invalid of [
    run(clean, 2, true),
    run(clean, 0, true, 2),
    run(clean, 'signal', true),
    run(clean, 1, true),
    run(blocked, 0, true),
    run({ error: 'unavailable' }, 1, true),
  ]) {
    assert.equal(invalid.status, 1);
    assert.ok(!existsSync(output));
  }
  const lowerSeverity = audit([['pkg', { severity: 'low', fixAvailable: true }]]);
  assert.equal(run(lowerSeverity, 1, true).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), {
    production: lowerSeverity,
    development: lowerSeverity,
  });
  rmSync(output);
  assert.equal(run(blocked, 1, true).status, 1); // Still captures real blocking findings.
  const original = readFileSync(output, 'utf8');
  assert.deepEqual(JSON.parse(original), { production: blocked, development: blocked });
  assert.equal(run(clean, 0, true).status, 1);
  assert.equal(readFileSync(output, 'utf8'), original);
});

function runWorkflowStep(id, env) {
  // Run the exact inline shell body in an isolated fixture, not GitHub APIs.
  const step = workflow.split(/^ {6}- /m).find((part) => part.includes(`\n        id: ${id}\n`));
  assert.ok(step, `no workflow step ${id}`);
  const block = /^ {8}run: \|\n((?: {10}.*\n)+)/m.exec(step)?.[1];
  assert.ok(block, `no shell block for ${id}`);
  // Some developer shells add system directories on startup. Set PATH after
  // startup to ensure no fixture can fall through to the user's actual CLI.
  const script = `export PATH="$FIXTURE_PATH"\n${block}`;
  const result = spawnSync(
    'bash',
    ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script],
    {
      env: { ...env, FIXTURE_PATH: env.PATH, HOME: env.RUNNER_TEMP, BASH_ENV: '/dev/null' },
      encoding: 'utf8',
    },
  );
  assert.ifError(result.error);
  return result;
}

test('image collector isolates job summary diagnostics and records failure for the status job', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'weekly-collect-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const data = join(directory, 'weekly-security');
  mkdirSync(data);
  const stepSummary = join(directory, 'job-summary');
  const stepOutput = join(directory, 'job-output');
  const marker = 'raw scanner mismatch containing private/path and FakeSecretXYZ123';
  writeFileSync(
    join(directory, 'node'),
    `#!/bin/sh\nif [ -n "\${GITHUB_STEP_SUMMARY:-}" ]; then
       echo '${marker}' >> "$GITHUB_STEP_SUMMARY"
     fi
     if [ -n "\${GITHUB_OUTPUT:-}" ]; then
       echo '${marker}' >> "$GITHUB_OUTPUT"
     fi
     echo '${marker}' >&2
     exit 1\n`,
    { mode: 0o700 },
  );
  const env = {
    PATH: `${directory}:/usr/bin:/bin`,
    RUNNER_TEMP: directory,
    GITHUB_OUTPUT: stepOutput,
    GITHUB_STEP_SUMMARY: stepSummary,
  };
  for (const [step, log] of [
    ['npm-audit', 'npm.log'],
    ['images', 'images.log'],
  ]) {
    writeFileSync(stepOutput, '');
    const collected = runWorkflowStep(step, env);
    assert.equal(collected.status, 0);
    assert.ok(!`${collected.stdout}${collected.stderr}`.includes(marker));
    assert.ok(!existsSync(stepSummary));
    assert.match(readFileSync(join(data, log), 'utf8'), /FakeSecretXYZ123/);
    assert.equal(readFileSync(stepOutput, 'utf8'), 'exit_code=1\n');
  }
  const { scansPassed } = render({ summary: summary(false), imageStatus: '1' });
  assert.equal(runWorkflowStep('status', { ...env, SCANS_PASSED: String(scansPassed) }).status, 1);
  assert.equal(runWorkflowStep('status', { ...env, SCANS_PASSED: 'true' }).status, 0);
  assert.equal(runWorkflowStep('status', env).status, 1);
});

test("publisher refreshes the same bot issue with each attempt's actual artifact", (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'weekly-publish-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const artifact = join(directory, 'weekly-report');
  const request = join(directory, 'request');
  mkdirSync(artifact);
  writeFileSync(
    join(directory, 'gh'),
    `#!/bin/sh
    case "$1 $2 $3" in
      "api --paginate --method") printf '%s\\n' '[]' "$PUBLICATION_FIXTURE" ;;
      "api --method PATCH")
        [ "$4" = "/repos/$GITHUB_REPOSITORY/issues/5" ] && [ "$5" = "-F" ] || exit 55
        printf '%s\\n' 'patch' > "$RUNNER_TEMP/request"
        cat "\${6#body=@}" >> "$RUNNER_TEMP/request" ;;
      "issue create --repo")
        for arg; do last=$arg; done
        printf '%s\\n' 'create' > "$RUNNER_TEMP/request"
        cat "$last" >> "$RUNNER_TEMP/request" ;;
      *) exit 55 ;;
    esac
    `,
    { mode: 0o700 },
  );
  const marker = '<!-- pto-weekly-security-run:123 -->';
  const original = {
    number: 5,
    body: `${marker}\n\nReport`,
    title: 'Renamed during triage',
    labels: [],
    state: 'closed',
    user: { login: 'github-actions[bot]', type: 'Bot' },
  };
  const publish = (items, artifactId, report, hasFindings = true) => {
    rmSync(request, { force: true });
    writeFileSync(join(artifact, 'issue.md'), report);
    return runWorkflowStep('publish', {
      PATH: `${directory}:/usr/bin:/bin`,
      RUNNER_TEMP: directory,
      GITHUB_REPOSITORY: 'lhsalas/pto-calendar',
      GITHUB_RUN_ID: '123',
      GITHUB_SERVER_URL: 'https://github.com',
      PUBLICATION_FIXTURE: JSON.stringify(items),
      HAS_FINDINGS: String(hasFindings),
      REPORT_ARTIFACT_ID: String(artifactId),
    });
  };

  // The issue job must use the artifact selected by the collector, not its
  // own attempt number (which can differ when only failed jobs are retried).
  assert.match(workflow, /name: weekly-security-report-\$\{\{ github\.run_attempt \}\}/);
  assert.match(workflow, /artifact-ids: \$\{\{ needs\.scan\.outputs\.report-artifact-id \}\}/);
  assert.doesNotMatch(workflow, /overwrite:/);
  const run = 'https://github.com/lhsalas/pto-calendar/actions/runs/123';
  const first = publish([], 11, '| HIGH | old finding |\n');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(
    readFileSync(request, 'utf8'),
    `create\n${marker}\n\nRun: ${run}\n\nSanitized report: ${run}/artifacts/11\n\n| HIGH | old finding |\n`,
  );
  const rerun = publish([original], 22, '| CRITICAL | new finding |\n');
  assert.equal(rerun.status, 0, rerun.stderr);
  assert.equal(
    readFileSync(request, 'utf8'),
    `patch\n${marker}\n\nRun: ${run}\n\nSanitized report: ${run}/artifacts/22\n\n| CRITICAL | new finding |\n`,
  );
  const cleared = publish([original], 33, 'Finding rows: 0\n', false);
  assert.equal(cleared.status, 0, cleared.stderr);
  assert.match(
    readFileSync(request, 'utf8'),
    /^patch\n[\s\S]*\/artifacts\/33\n\nFinding rows: 0\n$/,
  );
  const cleanFirstRun = publish([], 33, 'Finding rows: 0\n', false);
  assert.equal(cleanFirstRun.status, 0, cleanFirstRun.stderr);
  assert.match(cleanFirstRun.stdout, /No findings to file/);
  assert.ok(!existsSync(request));
  const forged = publish(
    [{ ...original, user: { login: 'someone', type: 'User' } }],
    11,
    '| HIGH | old finding |\n',
  );
  assert.equal(forged.status, 0, forged.stderr);
  assert.match(readFileSync(request, 'utf8'), /^create\n/);
  const ambiguous = publish([original, { ...original, number: 6 }], 44, '| HIGH | finding |\n');
  assert.notEqual(ambiguous.status, 0);
  assert.ok(!existsSync(request));
});
