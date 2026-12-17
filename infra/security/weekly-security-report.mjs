import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const severities = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO', 'UNKNOWN'];
const npmLevels = new Map([
  ['critical', 'CRITICAL'],
  ['high', 'HIGH'],
  ['moderate', 'MEDIUM'],
  ['low', 'LOW'],
  ['info', 'INFO'],
]);

const advisoryPattern =
  /^(?:CVE-\d{4}-\d{4,8}|GHSA-(?:[23456789cfghjmpqrvwx]{4}-){2}[23456789cfghjmpqrvwx]{4})$/;

function advisory(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value) || !advisoryPattern.test(value)) return '';
  return `\`${value}\``;
}

function publicPackage(value, known) {
  // The value must come from a committed public inventory, not just look safe.
  const committed = known.get(value);
  return typeof committed === 'string' &&
    !/[\r\n]/.test(committed) &&
    /^[a-zA-Z0-9_@][a-zA-Z0-9_@./-]{0,179}$/.test(committed)
    ? `\`${committed}\``
    : 'Package name withheld';
}

function npmPublicPackages(lock) {
  assert.equal(lock?.lockfileVersion, 3);
  assert.ok(lock.packages && typeof lock.packages === 'object');
  const names = Object.keys(lock.packages)
    .filter((path) => path.startsWith('node_modules/') || path.includes('/node_modules/'))
    .map((path) => path.split('node_modules/').at(-1));
  return new Map(names.map((name) => [name, name]));
}

function npmFindings(report, graph, publicPackages) {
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
    const ids = (Array.isArray(finding.via) ? finding.via : [])
      .flatMap((entry) => {
        const prefix = 'https://github.com/advisories/';
        const url = entry?.url;
        return typeof url === 'string' && url.startsWith(prefix)
          ? [advisory(url.slice(prefix.length))]
          : [];
      })
      .filter(Boolean);
    return [
      severity,
      graph,
      [...new Set(ids)].slice(0, 5).join(', ') || '—',
      publicPackage(name, publicPackages),
      fix === true || typeof fix?.version === 'string' ? 'Reported' : 'Not reported',
    ];
  });
  for (const level of npmLevels.keys()) {
    assert.equal(counts[level], seen.get(level) ?? 0);
  }
  return rows;
}

export function buildWeeklyReport({ npm, lock, npmStatus, bodyLimit = 58_000 }) {
  const publicPackages = npmPublicPackages(lock);
  const rows = [
    ...npmFindings(npm.production, 'npm production', publicPackages),
    ...npmFindings(npm.development, 'npm full graph', publicPackages),
  ];
  assert.equal(
    npmStatus,
    rows.some(([severity]) => ['HIGH', 'CRITICAL'].includes(severity)) ? '1' : '0',
  );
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
    '',
    'Each row represents one package in one npm graph. The full graph includes production and development dependencies.',
    'Only committed package names and public advisory identifiers are listed. Review withheld details privately.',
    '',
    '| Severity | Source | Advisory | Finding | Fix available |',
    '| --- | --- | --- | --- | --- |',
    '',
  ].join('\n');
  const lines = rows.map((row) => `| ${row.join(' | ')} |\n`);
  const full = intro + lines.join('');
  // Leave room for the issue link and truncation notice, and keep the complete
  // severity-ranked report in the sanitized artifact.
  let count = 0;
  let bytes = Buffer.byteLength(intro);
  assert.ok(bytes < bodyLimit - 250, 'report header is too large for an issue');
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
  return { count: rows.length, full, issue, scansPassed: npmStatus === '0' };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [npmPath, reportDir] = process.argv.slice(2);
    const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
    const { count, full, issue, scansPassed } = buildWeeklyReport({
      npm: readJson(npmPath),
      lock: readJson(new URL('../../package-lock.json', import.meta.url)),
      npmStatus: process.env.NPM_AUDIT_STATUS,
    });
    writeFileSync(join(reportDir, 'report.md'), full, { flag: 'wx' });
    writeFileSync(join(reportDir, 'issue.md'), issue, { flag: 'wx' });
    console.log(`has_findings=${count > 0}`);
    console.log(`scans_passed=${scansPassed}`);
  } catch {
    // Registry data is untrusted, so no raw error text reaches a log.
    console.error('Weekly security report not produced: missing or invalid scan evidence.');
    process.exitCode = 1;
  }
}
