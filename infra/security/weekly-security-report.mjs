import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXPIRY,
  rawWarningOnly,
  validatePolicy,
  validateReviewedImageInventory,
} from './image-risk-policy.mjs';
import { IMAGE_PATTERN, productionImages } from './production-images.mjs';
import { weeklyCount } from './private-scan.mjs';

const hasPrivatePins = (images) => images.some((image) => image.includes('pto-calendar-private-'));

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

function imageFindings(image, raw, source, entry) {
  // Raw and reviewed-inventory validation must both pass.
  validateReviewedImageInventory(image, raw, entry);
  rawWarningOnly(image, raw);
  const publicPackages = new Map(entry.packages.map(({ name }) => [name, name]));
  return raw.Results.flatMap((result) => [
    ...(result.Vulnerabilities ?? []).map((vuln) => [
      vuln.Severity,
      source,
      advisory(vuln.VulnerabilityID) || 'Advisory ID withheld',
      publicPackage(vuln.PkgName, publicPackages),
      vuln.FixedVersion ? 'Reported' : 'Not reported',
    ]),
    ...(result.Secrets ?? []).map((secret) => [
      secret.Severity,
      source,
      '—',
      'Potential secret (details withheld)',
      'Review privately',
    ]),
  ]);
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

function policyResult(summary, images, policy, today) {
  const strict = policy.mode === 'strict';
  if (strict) {
    assert.equal(summary?.status, 'strict');
    assert.equal(summary.exceptionsRetiredOn, EXPIRY);
    assert.equal(summary.errors.length, 0);
  } else {
    assert.equal(summary?.expiresOn, EXPIRY);
  }
  assert.equal(policy.expiresOn, EXPIRY);
  assert.equal(typeof summary.passedPolicy, 'boolean');
  assert.ok(Array.isArray(summary.errors) && Array.isArray(summary.images));
  const expected = [...images].sort();
  if (summary.errors.length > 0) {
    // Expiry is expected only when all raw reports have been collected and
    // the unchanged evaluator reached its deadline check for every image.
    // Reject other errors. Validating the recorded inventory as of approval
    // below does not extend an acceptance or turn the expired result green.
    assert.ok(today >= EXPIRY && !summary.passedPolicy && summary.images.length === 0);
    assert.deepEqual(summary.errors.map(({ image }) => image).sort(), expected);
    assert.ok(
      summary.errors.every(
        ({ error }) => error === 'temporary acceptance expired or not yet authorized',
      ),
    );
    validatePolicy(policy, policy.approvedOn);
    return 'Expired (scan remains failing)';
  }
  validatePolicy(policy, today);
  assert.equal(summary.warningEvidence?.status, 'complete');
  assert.deepEqual(summary.images.map(({ image }) => image).sort(), expected);
  assert.ok(summary.warningEvidence.images.every(({ status }) => status === 'verified'));
  assert.deepEqual(summary.warningEvidence.images.map(({ image }) => image).sort(), expected);
  assert.ok(summary.images.every(({ rejected }) => Array.isArray(rejected)));
  if (strict) {
    for (const result of summary.images) {
      assert.deepEqual(result.accepted, []);
      assert.deepEqual(result.legacyAccepted, []);
    }
  }
  assert.equal(
    summary.passedPolicy,
    summary.images.every(({ rejected }) => rejected.length === 0),
  );
  return summary.passedPolicy ? 'Passed' : 'Failed (blocking findings)';
}

export function buildWeeklyReport({
  npm,
  images,
  readImage,
  summary,
  receipt,
  policy,
  lock,
  npmStatus,
  imageStatus,
  today = new Date().toISOString().slice(0, 10),
  bodyLimit = 58_000,
}) {
  assert.ok(images.length > 0 && images.every((image) => IMAGE_PATTERN.test(image)));
  assert.equal(new Set(images).size, images.length);
  assert.ok(Array.isArray(policy?.images));
  const privateScan = hasPrivatePins(images);
  const privateFindings = privateScan ? weeklyCount(images, policy, receipt) : 0;
  const status = privateScan
    ? 'Passed (signed private scan)'
    : policyResult(summary, images, policy, today);
  const publicImages = privateScan ? [] : images;
  const publicPackages = npmPublicPackages(lock);
  const npmRows = [
    ...npmFindings(npm.production, 'npm production', publicPackages),
    ...npmFindings(npm.development, 'npm full graph', publicPackages),
  ];
  assert.equal(
    npmStatus,
    npmRows.some(([severity]) => ['HIGH', 'CRITICAL'].includes(severity)) ? '1' : '0',
  );
  assert.equal(imageStatus, privateScan || summary.passedPolicy ? '0' : '1');
  const rows = [
    ...npmRows,
    ...publicImages.flatMap((image, index) => {
      const entries = policy.images.filter((entry) => entry.image === image);
      assert.equal(entries.length, 1, 'missing or duplicate reviewed image');
      return imageFindings(image, readImage(image, index), `Image ${index + 1}`, entries[0]);
    }),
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
    `**Existing image policy:** ${status}. This scheduled report does not certify a release.`,
    '',
    privateScan
      ? `The table covers npm only. The private controller reported ${privateFindings} Linux ARM64 image finding(s). Review the full results in the private repository.`
      : 'The container inventory is scanned on Linux ARM64. Rows show raw findings, including accepted and unfixed findings. npm reports one row per package per graph; the full graph includes production and development dependencies.',
    'Only public advisory identifiers and package names already present in the repository are listed. For withheld details, recheck the affected image or package graph privately.',
    '',
    ...publicImages.map((image, index) => `- Image ${index + 1}: \`${image}\``),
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
  return {
    count: rows.length + privateFindings,
    full,
    issue,
    scansPassed: npmStatus === '0' && imageStatus === '0',
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [npmPath, imageDir, reportDir] = process.argv.slice(2);
    const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
    const images = productionImages();
    const { count, full, issue, scansPassed } = buildWeeklyReport({
      npm: readJson(npmPath),
      images,
      readImage: (_image, index) =>
        readJson(join(imageDir, `${String(index).padStart(2, '0')}-raw.json`)),
      ...(hasPrivatePins(images)
        ? { receipt: readJson(join(imageDir, 'private-result.json')) }
        : { summary: readJson(join(imageDir, 'summary.json')) }),
      policy: readJson(new URL('./image-risk-acceptances.json', import.meta.url)),
      lock: readJson(new URL('../../package-lock.json', import.meta.url)),
      npmStatus: process.env.NPM_AUDIT_STATUS,
      imageStatus: process.env.IMAGE_SCAN_STATUS,
    });
    writeFileSync(join(reportDir, 'report.md'), full, { flag: 'wx' });
    writeFileSync(join(reportDir, 'issue.md'), issue, { flag: 'wx' });
    console.log(`has_findings=${count > 0}`);
    console.log(`scans_passed=${scansPassed}`);
  } catch {
    // Scanner/registry data is untrusted, so no raw error text reaches a log.
    console.error('Weekly security report not produced: missing or invalid scan evidence.');
    process.exitCode = 1;
  }
}
