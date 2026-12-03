import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rawWarningOnly } from './image-risk-policy.mjs';
import { productionImages } from './production-images.mjs';

const severities = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO', 'UNKNOWN'];
const npmLevels = new Map([
  ['critical', 'CRITICAL'],
  ['high', 'HIGH'],
  ['moderate', 'MEDIUM'],
  ['low', 'LOW'],
  ['info', 'INFO'],
]);

function token(value, fallback = '—') {
  // Only selected identifier/version fields are rendered, never scan titles,
  // paths, URLs, raw logs, or any field of a secret except its severity.
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 180 &&
    !/[^a-zA-Z0-9_@<>=~^*./:+, -]/.test(value)
    ? `\`${value}\``
    : fallback;
}

function imageFindings(image, raw, source) {
  // Reuse strict digest, architecture and unsuppressed-report validation. It
  // is intentionally independent of whether the release policy accepts a row.
  rawWarningOnly(image, raw);
  return raw.Results.flatMap((result) => [
    ...(result.Vulnerabilities ?? []).map((vuln) => [
      vuln.Severity,
      source,
      `${token(vuln.VulnerabilityID)} · ${token(vuln.PkgName)}`,
      token(vuln.InstalledVersion),
      token(vuln.FixedVersion, 'Not reported'),
    ]),
    ...(result.Secrets ?? []).map((secret) => [
      secret.Severity,
      source,
      'Potential secret (details withheld)',
      '—',
      'Review privately',
    ]),
  ]);
}

function npmFindings(report, graph) {
  assert.equal(report?.auditReportVersion, 2);
  assert.ok(!report.error);
  const entries = report.vulnerabilities;
  const counts = report.metadata?.vulnerabilities;
  assert.ok(entries && typeof entries === 'object' && !Array.isArray(entries));
  assert.ok(counts && Object.keys(counts).length === npmLevels.size + 1);
  assert.equal(counts?.total, Object.keys(entries).length);
  const seen = new Map();
  const rows = Object.entries(entries).map(([name, finding]) => {
    const severity = npmLevels.get(finding.severity);
    assert.ok(severity, 'unknown npm severity');
    seen.set(finding.severity, (seen.get(finding.severity) ?? 0) + 1);
    const fix = finding.fixAvailable;
    return [
      severity,
      graph,
      token(name, 'Package name withheld'),
      token(finding.range),
      fix === true ? 'Available' : token(fix?.version, 'Not reported'),
    ];
  });
  for (const level of npmLevels.keys()) {
    assert.equal(counts[level], seen.get(level) ?? 0);
  }
  return rows;
}

export function buildWeeklyReport(npm, images, readImage, policyPassed, bodyLimit = 58_000) {
  assert.ok(images.length && typeof policyPassed === 'boolean');
  const rows = [
    ...npmFindings(npm.production, 'npm production'),
    ...npmFindings(npm.development, 'npm full graph'),
    ...images.flatMap((image, index) =>
      imageFindings(image, readImage(image, index), `Image ${index + 1}`),
    ),
  ];
  for (const [severity] of rows) assert.ok(severities.includes(severity), 'unknown severity');
  rows.sort(
    (a, b) =>
      severities.indexOf(a[0]) - severities.indexOf(b[0]) ||
      a.join('\0').localeCompare(b.join('\0')),
  );
  const totals = severities
    .map((level) => `${level}: ${rows.filter(([severity]) => severity === level).length}`)
    .join(' · ');
  const intro = [
    `**Finding rows:** ${rows.length} (${totals})`,
    `**Existing image policy:** ${policyPassed ? 'Passed' : 'Failed'}. This scheduled report does not certify a release.`,
    '',
    'The container inventory is scanned on Linux ARM64. Rows show raw findings, including accepted and unfixed findings. npm reports one row per package per graph; the full graph includes production and development dependencies.',
    '',
    ...images.map((image, index) => `- Image ${index + 1}: \`${image}\``),
    '',
    '| Severity | Source | Finding | Installed / affected | Fix reported |',
    '| --- | --- | --- | --- | --- |',
    '',
  ].join('\n');
  const lines = rows.map((row) => `| ${row.join(' | ')} |\n`);
  const full = intro + lines.join('');
  // Leave room for the issue link and truncation notice, and keep the complete
  // severity-ranked report in the sanitized artifact.
  let count = 0;
  let bytes = Buffer.byteLength(intro);
  assert.ok(bytes < bodyLimit - 250, 'image inventory is too large for an issue');
  for (const line of lines) {
    bytes += Buffer.byteLength(line);
    if (bytes > bodyLimit - 250) break;
    count += 1;
  }
  const issue =
    count === lines.length
      ? full
      : intro +
        lines.slice(0, count).join('') +
        `\n${lines.length - count} more rows are in the complete sanitized report attached to this run.`;
  return { count: rows.length, full, issue };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [npmPath, imageDir, reportDir] = process.argv.slice(2);
    const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
    const { passedPolicy } = readJson(join(imageDir, 'summary.json'));
    const { count, full, issue } = buildWeeklyReport(
      readJson(npmPath),
      productionImages(),
      (_image, index) => readJson(join(imageDir, `${String(index).padStart(2, '0')}-raw.json`)),
      passedPolicy,
    );
    writeFileSync(join(reportDir, 'report.md'), full, { flag: 'wx' });
    writeFileSync(join(reportDir, 'issue.md'), issue, { flag: 'wx' });
    console.log(`has_findings=${count > 0}`);
  } catch {
    // Scanner/registry data is untrusted, so no raw error text reaches a log.
    console.error('Weekly security report not produced: missing or invalid scan evidence.');
    process.exitCode = 1;
  }
}
