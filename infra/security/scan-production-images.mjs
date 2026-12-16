#!/usr/bin/env node
// Preserve every raw report even when the reviewed inventory is invalid.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateImage, EXPIRY, rawWarningOnly, verifyRawInventory } from './image-risk-policy.mjs';
import { IMAGE_PATTERN } from './production-images.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const output = resolve(process.env.IMAGE_SCAN_OUTPUT ?? resolve(root, 'security-reports'));
const trivy = process.env.TRIVY_BIN ?? 'trivy';
const statusToken = process.env.IMAGE_STATUS_TOKEN;
const privateConfig = process.env.PRIVATE_DOCKER_CONFIG;
delete process.env.IMAGE_STATUS_TOKEN;
delete process.env.PRIVATE_DOCKER_CONFIG;
const controller = process.env.GITHUB_REPOSITORY === 'lhsalas/pto-calendar-images';
const isPrivate = (image) => image.includes('pto-calendar-private-');
const policyPath = resolve(root, 'infra/security/image-risk-acceptances.json');
const legacySource = resolve(root, '.trivyignore.yaml');
const summary = {
  status: 'unverified',
  remediationIssue: 247,
  images: [],
  errors: [],
  warningEvidence: {
    status: 'incomplete',
    images: [],
    warnings: 0,
    rendered: 0,
    omitted: 0,
  },
};
// Warning-only fields are presentation output from a remote registry: keep
// every value on one sanitized line and render Markdown code spans safely.
const singleLine = (value) =>
  String(value)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    // The legacy Actions runner can recognize its marker anywhere on a line.
    .replaceAll('##[', '## [')
    .replace(/:(?=:)/g, ': ')
    .trim();
const inlineCode = (value) => {
  const text = singleLine(value) || '(empty)';
  const runs = [...text.matchAll(/`+/g)].map((match) => match[0].length);
  const fence = '`'.repeat(runs.reduce((max, run) => Math.max(max, run), 0) + 1);
  const padded = text.startsWith('`') || text.endsWith('`') ? ` ${text} ` : text;
  return `${fence}${padded}${fence}`;
};
const warningDetails = (finding) => ({
  id: singleLine(finding.id),
  package: singleLine(finding.package),
  target: singleLine(finding.target),
  installedVersion: singleLine(finding.installedVersion),
  severity: finding.severity,
});
const MAX_RENDERED_WARNINGS = 100;
const MAX_WARNING_BYTES = 16 * 1024;
const MAX_WARNING_FIELD_CHARS = 200;
const MAX_INCOMPLETE_IMAGES = 10;
const clip = (value, max = MAX_WARNING_FIELD_CHARS) => {
  const text = singleLine(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
mkdirSync(output, { recursive: true });
assert.equal(
  readdirSync(output).length,
  0,
  'use a fresh report directory; never reuse stale evidence',
);

function run(command, args, log, authenticated = false) {
  const env = { ...process.env };
  if (controller) {
    for (const name of [
      'DOCKER_CONFIG',
      'TRIVY_USERNAME',
      'TRIVY_PASSWORD',
      'TRIVY_REGISTRY_TOKEN',
    ])
      delete env[name];
    if (authenticated) env.DOCKER_CONFIG = privateConfig;
  }
  const result = spawnSync(command, args, {
    env,
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  writeFileSync(
    log,
    authenticated
      ? `Authenticated Trivy exit status: ${result.status}\n`
      : `${JSON.stringify({ command, args })}\n${result.stdout ?? ''}${result.stderr ?? ''}`,
  );
  if (result.error) throw result.error;
  assert.equal(
    result.status,
    0,
    `${command} failed (status=${result.status}, signal=${result.signal}); see ${log}`,
  );
  return result.stdout;
}

let images = [];
try {
  images = run(
    process.execPath,
    [resolve(root, 'infra/security/production-images.mjs')],
    resolve(output, 'enumeration.log'),
  )
    .trim()
    .split('\n')
    .filter(Boolean);
  assert.ok(images.length > 0, 'empty image inventory');
  assert.equal(new Set(images).size, images.length, 'duplicate image inventory');
  if (images.some(isPrivate)) {
    const { inventoryHash, receiveScan } = await import('./private-scan.mjs');
    if (!controller) {
      // The application can read a signed result only. No registry fallback,
      // including when the controller failed or a previous attempt passed.
      try {
        assert.ok(!privateConfig);
        await receiveScan(images, output, statusToken);
      } catch {
        console.error('Missing or invalid signed private scan for this workflow attempt.');
        process.exit(1);
      }
      process.exit(0);
    }
    assert.ok(privateConfig && !statusToken, 'private controller credentials required');
    inventoryHash(images, JSON.parse(readFileSync(policyPath, 'utf8')));
  } else {
    assert.ok(!controller && !privateConfig, 'refusing an unrelated authenticated scan');
  }
  for (const [index, image] of images.entries()) {
    const prefix = resolve(output, String(index).padStart(2, '0'));
    const evidence = {
      image,
      status: 'incomplete',
      reason: 'raw scan did not complete',
    };
    summary.warningEvidence.images.push(evidence);
    try {
      assert.ok(IMAGE_PATTERN.test(image), 'refusing to scan an unpinned image');
      const rawFile = `${prefix}-raw.json`;
      const legacyFile = `${prefix}-legacy.json`;
      run(
        trivy,
        [
          'image',
          '--config',
          '',
          '--image-src',
          'remote',
          '--platform',
          'linux/arm64',
          '--scanners',
          'vuln,secret',
          '--severity',
          'UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL',
          '--ignore-unfixed=false',
          '--ignore-status',
          '',
          '--vex',
          '',
          '--skip-vex-repo-update',
          '--ignorefile',
          '',
          '--exit-code',
          '0',
          '--no-progress',
          '--format',
          'json',
          '--output',
          rawFile,
          image,
        ],
        `${prefix}-scan.log`,
        isPrivate(image),
      );
      // Reporting-only observation: collect validated positive warnings from
      // the strict raw report before conversion/policy. Observation alone does
      // not establish expected-inventory coverage.
      evidence.reason = 'raw report missing or invalid';
      let rawReport;
      try {
        const parsed = JSON.parse(readFileSync(rawFile, 'utf8'));
        const warnings = rawWarningOnly(image, parsed).map(warningDetails);
        rawReport = parsed;
        evidence.warningOnly = warnings;
      } catch {
        rawReport = undefined;
      }
      if (Array.isArray(evidence.warningOnly)) {
        for (const warning of evidence.warningOnly) {
          console.log(
            `${image}: warning-only HIGH/CRITICAL, no fixed version reported by scanner; NOT remediated; tracked in #247: target=${clip(warning.target)} package=${clip(warning.package)} installed=${clip(warning.installedVersion)} advisory=${clip(warning.id)} severity=${warning.severity}`,
          );
        }
      }
      // Coverage is verified only after the existing full validateReport
      // target/package inventory passes against a valid, matching policy entry.
      // This reporting-only step never changes the original policy decision.
      if (rawReport) {
        let coveragePolicy;
        try {
          coveragePolicy = JSON.parse(readFileSync(policyPath, 'utf8'));
        } catch {
          coveragePolicy = undefined;
        }
        if (coveragePolicy) {
          try {
            const coverage = verifyRawInventory(image, rawReport, coveragePolicy);
            evidence.status = coverage.status;
            if (coverage.status === 'verified') delete evidence.reason;
            else evidence.reason = coverage.reason;
          } catch {
            evidence.reason = 'expected inventory coverage unavailable';
          }
        } else {
          evidence.reason = 'policy unavailable or malformed';
        }
      }
      // Even invalid/missing policy inputs must not prevent the other raw scans.
      const policy = JSON.parse(readFileSync(policyPath, 'utf8'));
      if (policy.mode === 'strict') {
        summary.status = 'strict';
        summary.exceptionsRetiredOn = EXPIRY;
      } else {
        summary.status = 'accepted risk, NOT remediated';
        summary.expiresOn = EXPIRY;
      }
      const legacyHash = createHash('sha256').update(readFileSync(legacySource)).digest('hex');
      assert.equal(
        legacyHash,
        policy.legacyIgnoreSha256,
        'legacy exceptions changed without a policy review',
      );
      run(
        trivy,
        [
          'convert',
          '--config',
          '',
          '--ignorefile',
          legacySource,
          '--show-suppressed',
          '--exit-code',
          '0',
          '--format',
          'json',
          '--output',
          legacyFile,
          rawFile,
        ],
        `${prefix}-convert.log`,
      );
      const evaluated = evaluateImage(
        image,
        JSON.parse(readFileSync(rawFile, 'utf8')),
        JSON.parse(readFileSync(legacyFile, 'utf8')),
        policy,
        legacySource,
      );
      const result = { ...evaluated, warningOnly: evaluated.warningOnly.map(warningDetails) };
      summary.images.push(result);
      const label = policy.mode === 'strict' ? 'no exceptions' : 'accepted risk, NOT remediated';
      console.log(
        `${image}: ${label}; new=${result.accepted.length}, legacy=${result.legacyAccepted.length}, rejected=${result.rejected.length}, warning-only(no fix)=${result.warningOnly.length}`,
      );
    } catch (error) {
      summary.errors.push({ image, error: error.message });
      console.error(`${image}: ${error.message}`);
    }
  }
} catch (error) {
  summary.errors.push({ error: error.message });
  console.error(error.message);
}

const warningEvidence = summary.warningEvidence;
warningEvidence.warnings = warningEvidence.images.reduce(
  (total, evidence) => total + (evidence.warningOnly?.length ?? 0),
  0,
);
warningEvidence.status =
  images.length > 0 &&
  warningEvidence.images.length === images.length &&
  warningEvidence.images.every((evidence) => evidence.status === 'verified')
    ? 'complete'
    : 'incomplete';
const warningRow = (image, warning) =>
  `- ${inlineCode(clip(image))}: target ${inlineCode(clip(warning.target))}, package ${inlineCode(clip(warning.package))}, installed ${inlineCode(clip(warning.installedVersion))}, advisory ${inlineCode(clip(warning.id))} (${warning.severity}): no fixed version reported by scanner; **NOT remediated**; tracked in #247.`;
const observedWarnings = warningEvidence.images.flatMap((evidence) =>
  Array.isArray(evidence.warningOnly)
    ? evidence.warningOnly.map((warning) => ({ image: evidence.image, warning }))
    : [],
);
const warningRows = [];
let warningBytes = 0;
for (const { image, warning } of observedWarnings) {
  const row = warningRow(image, warning);
  const rowBytes = Buffer.byteLength(row, 'utf8') + 1;
  if (warningRows.length >= MAX_RENDERED_WARNINGS || warningBytes + rowBytes > MAX_WARNING_BYTES) {
    break;
  }
  warningRows.push(row);
  warningBytes += rowBytes;
}
warningEvidence.rendered = warningRows.length;
warningEvidence.omitted = observedWarnings.length - warningRows.length;
const incompleteEvidence = warningEvidence.images.filter(
  (evidence) => evidence.status !== 'verified',
);
const incompleteImages = incompleteEvidence
  .slice(0, MAX_INCOMPLETE_IMAGES)
  .map((evidence) => `${inlineCode(clip(evidence.image))}: ${inlineCode(clip(evidence.reason))}`)
  .join(', ');
const coverageLines =
  incompleteEvidence.length > 0
    ? [
        `- Warning coverage is **INCOMPLETE**: ${incompleteEvidence.length} image(s) lack verified expected-inventory coverage (${incompleteImages}${incompleteEvidence.length > MAX_INCOMPLETE_IMAGES ? `; and ${incompleteEvidence.length - MAX_INCOMPLETE_IMAGES} more` : ''}). See \`summary.json\` for per-image evidence status.`,
      ]
    : warningEvidence.status !== 'complete'
      ? ['- Warning coverage is **INCOMPLETE**; no raw report was validated. See `summary.json`.']
      : [];
const overflowLines =
  warningEvidence.omitted > 0
    ? [
        `- **${warningEvidence.omitted}** more warning-only finding(s) are not rendered in this step summary. Full details: \`summary.json\` and the \`production-image-security\` artifact (unfiltered raw reports).`,
      ]
    : [];
const warningSectionLines =
  warningRows.length > 0
    ? warningRows
    : observedWarnings.length === 0 && warningEvidence.status === 'complete'
      ? ['- None reported in the validated raw reports.']
      : [];

const failed =
  summary.errors.length > 0 || summary.images.some((image) => image.rejected.length > 0);
summary.passedPolicy = !failed;
writeFileSync(resolve(output, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
const lines = [
  '# Production image scan',
  '',
  ...(summary.expiresOn
    ? [
        `Policy result: **${failed ? 'FAIL' : 'PASS WITH ACCEPTED RISK'}**. Owner-approved 2026-11-15; owner: Repository maintainers.`,
        `Temporary expiry: **${EXPIRY} (00:00 UTC)**. Permanent remediation **#247 stays OPEN, priority:high**.`,
      ]
    : [`Policy result: **${failed ? 'FAIL' : 'PASS'}**. No exceptions permitted.`]),
  'Raw reports are unfiltered by severity, fix availability or exceptions; legacy reports retain suppressed entries.',
  '',
  ...summary.images.map(
    (image) =>
      `- ${inlineCode(image.image)}: raw HIGH/CRITICAL fixable=${image.rawBlocking}; temporary accepted=${image.accepted.length}; legacy accepted=${image.legacyAccepted.length}; rejected=${image.rejected.length}; warning-only(no fix)=${image.warningOnly.length}.`,
  ),
  '',
  '## Warning-only HIGH/CRITICAL findings (no fixed version reported by scanner)',
  '',
  'These findings are **NOT remediated** and do **not** block this policy; permanent remediation is tracked in **#247**. Observed warnings from strict-validated raw reports remain listed even when expected-inventory coverage is incomplete; coverage is verified only after the existing full policy target/package inventory check. `summary.json` and the `production-image-security` artifact retain full details.',
  '',
  ...warningSectionLines,
  ...overflowLines,
  ...coverageLines,
  '',
  ...summary.errors.map(({ image, error }) => `- ERROR ${JSON.stringify({ image, error })}`),
  '',
  'See summary.json for every accepted/rejected tuple and the original raw reports for all findings.',
  'Review maintained official candidates at least weekly; remove acceptances after validated pin replacement. No silent renewal.',
  '',
];
const markdown = lines.join('\n');
writeFileSync(resolve(output, 'accepted-risk.md'), markdown);
console.log(markdown);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
process.exitCode = failed ? 1 : 0;
