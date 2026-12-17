import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildWeeklyReport } from '../security/weekly-security-report.mjs';

const empty = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 };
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

function render(overrides = {}) {
  return buildWeeklyReport({ npm: npm(), lock, npmStatus: '0', ...overrides });
}

test('automatic workflows only audit npm and leave fallback image verification manual', () => {
  for (const name of ['ci', 'deploy-oci', 'weekly-security-report']) {
    const contents = readFileSync(
      new URL('../../.github/workflows/' + name + '.yml', import.meta.url),
      'utf8',
    );
    assert.doesNotMatch(
      contents,
      /trivy|scan-production-images|IMAGE_SCAN_|production-image-security|image-risk-acceptances/i,
    );
  }
  for (const name of ['busybox-image-proof', 'production-base-images']) {
    const contents = readFileSync(
      new URL('../../.github/workflows/' + name + '.yml', import.meta.url),
      'utf8',
    );
    assert.match(contents, /^on:\n(?:  #.*\n)*  workflow_dispatch:$/m);
    assert.doesNotMatch(contents, /^  (?:pull_request|push|schedule|workflow_run):/m);
  }
  assert.match(workflow, /node infra\/security\/audit\.mjs/);
  assert.match(workflow, /"\$data\/npm.json" "\$data\/public"/);
});

test('reports both npm graphs with critical findings first', () => {
  const reports = npm(
    [['pkg-prod', { severity: 'critical', fixAvailable: true }]],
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
    npmStatus: '1',
  });
  assert.equal(count, 3);
  assert.equal(scansPassed, false);
  assert.equal(issue, full);
  const levels = [...issue.matchAll(/^\| (CRITICAL|HIGH|MEDIUM|LOW) \|/gm)].map((m) => m[1]);
  assert.deepEqual(levels, ['CRITICAL', 'HIGH', 'MEDIUM']);
  assert.match(issue, /\| CRITICAL \| npm production \| — \| `pkg-prod` \| Reported/);
  assert.match(
    issue,
    /\| MEDIUM \| npm full graph \| `GHSA-2345-cfgh-jmpq` \| `pkg-dev` \| Reported/,
  );
});

test('only emits public IDs and committed package names; no paths, prose or opaque values', () => {
  const marker = 'OpaqueSecretAbc987';
  const path = 'private/path/to/secret';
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
  });
  for (const output of [issue, full]) {
    assert.match(output, /Package name withheld/);
    for (const forbidden of [marker, path, 'evil.invalid']) {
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

test('fails closed on missing reports, conflicting counts and inconsistent exits', () => {
  for (const graph of ['production', 'development']) {
    const input = npm();
    input[graph].metadata.vulnerabilities.total = 1;
    assert.throws(() => render({ npm: input }));
    assert.throws(() => render({ npm: { ...npm(), [graph]: undefined } }));
    for (const severity of ['high', 'critical']) {
      const blocked = { ...npm(), [graph]: audit([['pkg-prod', { severity }]]) };
      assert.throws(() => render({ npm: blocked }));
      assert.equal(render({ npm: blocked, npmStatus: '1' }).scansPassed, false);
    }
  }
  for (const npmStatus of ['1', '2', '', undefined]) assert.throws(() => render({ npmStatus }));
  assert.equal(render().scansPassed, true);
  assert.equal(render().count, 0);
});

test('caps issue size without hiding counts or removing rows from the full report', () => {
  const findings = Array.from({ length: 81 }, (_, i) => [
    'pkg-' + i,
    { severity: i === 0 ? 'critical' : 'low' },
  ]);
  const { issue, full, count } = render({
    npm: npm(findings),
    npmStatus: '1',
    bodyLimit: 1900,
  });
  assert.equal(count, 81);
  assert.ok(Buffer.byteLength(issue) <= 1900);
  assert.match(issue, /Finding rows:\*\* 81/);
  assert.match(issue, /more rows are in the complete sanitized report/);
  assert.match(issue, /CRITICAL \| npm production/);
  assert.equal(full.match(/^\| (CRITICAL|LOW) \|/gm).length, 81);
  assert.ok(full.length > issue.length);
});

test('CI and weekly audits require complete findings and the expected child exit for both graphs', (t) => {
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
      *" --audit-level=info "*) ;;
      *) exit 3 ;;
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
  for (const capture of [false, true]) {
    for (const invalid of [
      run(clean, 0, capture, 'signal'),
      run(clean, 2, capture),
      run({ metadata: {} }, 0, capture),
      run({ ...clean, vulnerabilities: [] }, 0, capture),
      run({ ...clean, auditReportVersion: 1 }, 0, capture),
      run({ ...clean, metadata: blocked.metadata }, 0, capture),
      run({ ...blocked, vulnerabilities: { pkg: { severity: 'low' } } }, 1, capture),
      run({ ...blocked, vulnerabilities: { pkg: { severity: 'other' } } }, 1, capture),
    ]) {
      assert.equal(invalid.status, 1);
      assert.ok(!existsSync(output));
    }
  }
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
  assert.equal(run(lowerSeverity, 1, false).status, 0);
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

test('npm collector isolates diagnostics and records failure for the status job', (t) => {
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
  writeFileSync(stepOutput, '');
  const collected = runWorkflowStep('npm-audit', env);
  assert.equal(collected.status, 0);
  assert.ok(!`${collected.stdout}${collected.stderr}`.includes(marker));
  assert.ok(!existsSync(stepSummary));
  assert.match(readFileSync(join(data, 'npm.log'), 'utf8'), /FakeSecretXYZ123/);
  assert.equal(readFileSync(stepOutput, 'utf8'), 'exit_code=1\n');
  const { scansPassed } = render({
    npm: npm([], [['pkg-dev', { severity: 'high' }]]),
    npmStatus: '1',
  });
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
