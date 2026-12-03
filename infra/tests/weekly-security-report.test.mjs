import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildWeeklyReport } from '../security/weekly-security-report.mjs';

const image = `fixture:1@sha256:${'a'.repeat(64)}`;
const digest = `fixture@sha256:${'a'.repeat(64)}`;
const empty = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 };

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
      { Class: 'os-pkgs', Type: 'alpine', Target: 'test image', Vulnerabilities: vulnerabilities },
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

test('reports both audit graphs and image rows with critical findings first', () => {
  const reports = npm(
    [['pkg-prod', { severity: 'high', range: '<1.0.1', fixAvailable: true }]],
    [
      ['pkg-dev', { severity: 'moderate', range: '<2', fixAvailable: { version: '2.0.0' } }],
      ['pkg-prod', { severity: 'high', range: '<1.0.1', fixAvailable: true }],
    ],
  );
  const { count, issue, full } = buildWeeklyReport(
    reports,
    [image],
    () => raw({ vulnerabilities: [vuln('LOW'), vuln('CRITICAL', 2), vuln('HIGH', 3)] }),
    false,
  );
  assert.equal(count, 6);
  assert.equal(issue, full);
  const levels = [...issue.matchAll(/^\| (CRITICAL|HIGH|MEDIUM|LOW) \|/gm)].map((m) => m[1]);
  assert.deepEqual(levels, ['CRITICAL', 'HIGH', 'HIGH', 'HIGH', 'MEDIUM', 'LOW']);
  assert.match(issue, /`CVE-2026-1002` · `pkg-example` \| `1.0.0` \| `1.0.1`/);
  assert.match(issue, /\| MEDIUM \| npm full graph \| `pkg-dev` \| `<2` \| `2.0.0`/);
  assert.match(issue, /Existing image policy:\*\* Failed/);
});

test('withholds all secret details and never includes scanner prose or links', () => {
  const marker = 'never-publish-this-value';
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
    vulnerabilities: [{ ...vuln('HIGH'), Title: marker }],
    secrets: [secret],
  });
  const { issue, full } = buildWeeklyReport(npm(), [image], () => candidate, true);
  for (const output of [issue, full]) {
    assert.match(output, /\| HIGH \| Image 1 \| Potential secret \(details withheld\) \|/);
    for (const forbidden of [marker, secret.RuleID, 'test/private/path']) {
      assert.ok(!output.includes(forbidden));
    }
  }
});

test('does not render injected Markdown, mentions or extra lines from identifiers', () => {
  const reports = npm([['bad`|@everyone\n# injected', { severity: 'high', range: '1\n' }]]);
  const { issue } = buildWeeklyReport(reports, [image], () => raw(), true);
  assert.match(issue, /\| HIGH \| npm production \| Package name withheld \| — \|/);
  assert.doesNotMatch(issue, /@everyone|# injected|`1\n/);
});

test('fails closed on missing or malformed scans, and clean reports have zero rows', () => {
  assert.throws(() => buildWeeklyReport(npm(), [], () => raw(), true));
  assert.throws(() => buildWeeklyReport(npm(), [image], () => null, true));
  assert.throws(() => buildWeeklyReport(npm(), [image], () => raw(), null));
  const wrongTarget = raw();
  wrongTarget.ArtifactName = 'different-image';
  assert.throws(() => buildWeeklyReport(npm(), [image], () => wrongTarget, true));
  const badNpm = npm();
  badNpm.production.metadata.vulnerabilities.high = 1;
  assert.throws(() => buildWeeklyReport(badNpm, [image], () => raw(), true));
  assert.equal(buildWeeklyReport(npm(), [image], () => raw(), true).count, 0);
});

test('caps issue size without hiding counts or removing rows from the full report', () => {
  const findings = [vuln('CRITICAL'), ...Array.from({ length: 80 }, (_, i) => vuln('LOW', i + 2))];
  const { issue, full, count } = buildWeeklyReport(
    npm(),
    [image],
    () => raw({ vulnerabilities: findings }),
    false,
    1600,
  );
  assert.equal(count, 81);
  assert.ok(Buffer.byteLength(issue) <= 1600);
  assert.match(issue, /Finding rows:\*\* 81/);
  assert.match(issue, /more rows are in the complete sanitized report/);
  assert.match(issue, /CVE-2026-1001/);
  assert.match(full, /CVE-2026-1081/);
  assert.doesNotMatch(issue, /CVE-2026-1081/);
});

test('npm report capture preserves normal and blocking exits, and never overwrites evidence', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'weekly-audit-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const fakeNpm = join(directory, 'npm');
  const fixture = join(directory, 'fixture.json');
  const output = join(directory, 'report.json');
  const auditScript = fileURLToPath(new URL('../security/audit.mjs', import.meta.url));
  writeFileSync(fakeNpm, '#!/bin/sh\ncat "$AUDIT_FIXTURE"\nexit "$AUDIT_STATUS"\n', {
    mode: 0o700,
  });
  const run = (report, status, capture) => {
    writeFileSync(fixture, JSON.stringify(report));
    const result = spawnSync(process.execPath, [auditScript], {
      cwd: directory,
      env: {
        PATH: `${directory}${delimiter}/usr/bin${delimiter}/bin`,
        AUDIT_FIXTURE: fixture,
        AUDIT_STATUS: String(status),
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
  assert.equal(run({ error: 'unavailable' }, 1, true).status, 1);
  assert.ok(!existsSync(output));
  assert.equal(run(blocked, 1, true).status, 1);
  const original = readFileSync(output, 'utf8');
  assert.deepEqual(JSON.parse(original), { production: blocked, development: blocked });
  assert.equal(run(clean, 0, true).status, 1);
  assert.equal(readFileSync(output, 'utf8'), original);
});
