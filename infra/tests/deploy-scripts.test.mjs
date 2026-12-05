#!/usr/bin/env node
// Static checks for the OCI deployment scripts, systemd units, and production
// Compose contract. These checks intentionally require no Docker daemon.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const files = {
  setup: resolve(root, 'infra/deploy/setup.sh'),
  deploy: resolve(root, 'infra/deploy/deploy.sh'),
  backup: resolve(root, 'infra/deploy/backup.sh'),
  restore: resolve(root, 'infra/deploy/restore-oci.sh'),
  schemaSanitizer: resolve(root, 'infra/deploy/sql-sanitize-schema.sed'),
  dataSanitizer: resolve(root, 'infra/deploy/sql-sanitize-data.sed'),
  genericRestore: resolve(root, 'bin/restore-backup.mjs'),
  auditScript: resolve(root, 'infra/security/audit.mjs'),
  productionImagesScript: resolve(root, 'infra/security/production-images.mjs'),
  imageScanScript: resolve(root, 'infra/security/scan-production-images.mjs'),
  imageRiskTests: resolve(root, 'infra/tests/image-risk.test.mjs'),
  ociReleaseGateTests: resolve(root, 'infra/tests/oci-production-release-gate.test.mjs'),
  ciWorkflow: resolve(root, '.github/workflows/ci.yml'),
  deployWorkflow: resolve(root, '.github/workflows/deploy-oci.yml'),
  dependabotConfig: resolve(root, '.github/dependabot.yml'),
  nodeVersionFile: resolve(root, '.nvmrc'),
  trivyIgnore: resolve(root, '.trivyignore.yaml'),
  service: resolve(root, 'infra/db/pto-calendar-backup.service'),
  timer: resolve(root, 'infra/db/pto-calendar-backup.timer'),
  compose: resolve(root, 'docker-compose.prod.yml'),
  caddy: resolve(root, 'Caddyfile'),
  deployDocs: resolve(root, 'docs/deploy.md'),
};

let failures = 0;
function check(label, condition) {
  if (condition) {
    console.log(`  ok    ${label}`);
  } else {
    console.error(`  FAIL  ${label}`);
    failures += 1;
  }
}

const scripts = [files.setup, files.deploy, files.backup, files.restore];
console.log('OCI scripts:');
for (const file of scripts) {
  const label = file.replace(`${root}/`, '');
  check(`${label} exists`, existsSync(file));
  if (!existsSync(file)) continue;
  check(`${label} parses`, (() => {
    try {
      execFileSync('bash', ['-n', file], { stdio: 'pipe' });
      return true;
    } catch {
      return false;
    }
  })());
  const body = readFileSync(file, 'utf8');
  check(`${label} uses strict mode`, /^set -Eeuo pipefail$/m.test(body));
  check(`${label} is executable`, (statSync(file).mode & 0o111) !== 0);
}

const setup = readFileSync(files.setup, 'utf8');
const deploy = readFileSync(files.deploy, 'utf8');
const backup = readFileSync(files.backup, 'utf8');
const restore = readFileSync(files.restore, 'utf8');
const compose = readFileSync(files.compose, 'utf8');
const caddy = readFileSync(files.caddy, 'utf8');

console.log('\nOCI runtime contract:');
check('Compose uses the reviewed PostgreSQL 16 package by immutable digest',
  /^\s+image: ghcr\.io\/lhsalas\/pto-calendar-postgres:16\.\d+-alpine3\.24-openssl-3\.5\.10-r0-[0-9a-f]{12}-[0-9]+-[0-9]+@sha256:[0-9a-f]{64}$/m.test(compose));
check('Compose uses Caddy digest', /caddy:2-alpine@sha256:[0-9a-f]{64}/.test(compose));
check('Compose trusts exactly two proxy hops', /TRUST_PROXY_HOPS:\s+['"]2['"]/.test(compose));
check('Compose requires Upstash Redis URL', /RATE_LIMIT_REDIS_URL:\s+\$\{RATE_LIMIT_REDIS_URL:\?/.test(compose));
check('Compose uses secure lax cookies', /COOKIE_SECURE:\s+['"]true['"][\s\S]*?COOKIE_SAME_SITE:\s+lax/.test(compose));
check('Compose does not publish database ports', !/['"](?:127\.0\.0\.1:)?5432:5432['"]/.test(compose));
check('Compose does not publish Redis ports', !/['"](?:127\.0\.0\.1:)?6379:6379['"]/.test(compose));
check('Compose has a separate bootstrap profile', /profiles:\s*\n\s+- bootstrap/.test(compose));
check('bootstrap targets the full build image', /bootstrap:[\s\S]*?target: build/.test(compose));
check('Caddy owns HSTS', /Strict-Transport-Security/.test(caddy));
check('Caddy forwards the original proxy metadata',
  /header_up X-Forwarded-For[\s\S]*?header_up X-Forwarded-Proto[\s\S]*?header_up X-Forwarded-Host/.test(caddy));

console.log('\nRestore and secret-safety contract:');
check('OCI restore requires explicit production confirmation',
  /--confirm-production-target/.test(restore));
check('OCI restore rejects disposable-target bypass terminology',
  !/allow-disposable-target/.test(restore));
check('OCI restore validates archive basename', /basename.*ARCHIVE|ARCHIVE.*basename/.test(restore));
check('OCI restore verifies a strict checksum', /sha256sum --check --strict/.test(restore));
check('OCI restore limits archive members', /archive must contain exactly schema\.sql and data\.sql/.test(restore));
check('OCI restore strips source-role ownership and ACL metadata',
  /TARGET_SCHEMA/.test(restore) && /sql-sanitize-schema\.sed/.test(restore));
check('OCI restore strips unsupported source session metadata',
  /TARGET_DATA/.test(restore) && /sql-sanitize-data\.sed/.test(restore));

console.log('\nShared SQL sanitizer contract:');
for (const [name, file] of [['schema', files.schemaSanitizer], ['data', files.dataSanitizer]]) {
  check(`${name} sanitizer file exists`, existsSync(file));
  if (!existsSync(file)) continue;
  const rules = readFileSync(file, 'utf8');
  check(`${name} sanitizer removes transaction_timeout`, /SET transaction_timeout\[\[:space:\]\]\*=/.test(rules));
}
if (existsSync(files.schemaSanitizer)) {
  const rules = readFileSync(files.schemaSanitizer, 'utf8');
  check('schema sanitizer removes SET ROLE', /SET ROLE /.test(rules));
  check('schema sanitizer removes ALTER ... OWNER TO', /ALTER \.\* OWNER TO/.test(rules));
  check('schema sanitizer removes ALTER DEFAULT PRIVILEGES', /ALTER DEFAULT PRIVILEGES/.test(rules));
  check('schema sanitizer removes GRANT/REVOKE', /\(GRANT\|REVOKE\)/.test(rules));
}
const genericRestore = readFileSync(files.genericRestore, 'utf8');
check('generic disposable restore uses the shared sanitizers',
  /sql-sanitize-schema\.sed/.test(genericRestore) && /sql-sanitize-data\.sed/.test(genericRestore));
check('OCI restore recovers a missing target public schema before backup',
  /CREATE SCHEMA IF NOT EXISTS public/.test(restore));
check('OCI restore cleans a temporary working directory', /trap cleanup EXIT INT TERM/.test(restore));
check('OCI backup encrypts with AES-256', /--cipher-algo AES256/.test(backup));
check('OCI backup uses instance-principal Object Storage auth', /--auth instance_principal/.test(backup));
check('OCI backup cleans its temporary working directory', /trap cleanup EXIT INT TERM/.test(backup));
check('deployment requires an exact ref', /usage: \$0 <release-ref>/.test(deploy));
check('deployment can verify an expected commit SHA', /EXPECTED_SHA/.test(deploy));
check('setup requires a release ref', /require_env RELEASE_REF/.test(setup));
check('setup exposes a home-installed OCI CLI to deploy',
  /setfacl/.test(setup) && /usr\/local\/bin\/oci/.test(setup));
check('setup never enables insecure production cookies', /COOKIE_SECURE=true/.test(setup) && !/INSECURE_COOKIES_ALLOWED=true/.test(setup));
check('runtime scripts do not sudo back into deploy', !/sudo -u deploy/.test(`${deploy}\n${backup}`));

console.log('\nVulnerability scan contract:');
check('npm audit script exists', existsSync(files.auditScript));
check('production image script exists', existsSync(files.productionImagesScript));
check('production image scan runner exists', existsSync(files.imageScanScript));
if (existsSync(files.imageScanScript)) {
  const scan = readFileSync(files.imageScanScript, 'utf8');
  check('runner enumerates production images', /infra\/security\/production-images\.mjs/.test(scan));
  check('runner targets the production platform', /'--platform',\s*'linux\/arm64'/.test(scan));
}
if (existsSync(files.ciWorkflow)) {
  const ci = readFileSync(files.ciWorkflow, 'utf8');
  check('CI runs a security job', /^ {2}security:$/m.test(ci));
  check('CI security job audits the npm graphs', /infra\/security\/audit\.mjs/.test(ci));
  check('CI security job scans the production images', /infra\/security\/scan-production-images\.mjs/.test(ci));
  check('CI retains unfiltered reports even after failure',
    /name: Retain unfiltered image scans[\s\S]*?if: always\(\)[\s\S]*?path: security-reports\//.test(ci));
  check('CI is scheduled so advisories are noticed without a commit', /^ {2}schedule:$/m.test(ci));
}
check('daemon-free image risk regressions pass', (() => {
  try {
    execFileSync(process.execPath, ['--test', '--test-reporter=spec', files.imageRiskTests], { stdio: 'inherit' });
    return true;
  } catch {
    return false;
  }
})());
check('daemon-free OCI production release gate regressions pass', (() => {
  try {
    execFileSync(process.execPath, ['--test', '--test-reporter=spec', files.ociReleaseGateTests], { stdio: 'inherit' });
    return true;
  } catch {
    return false;
  }
})());
if (existsSync(files.deployWorkflow)) {
  const deployWorkflow = readFileSync(files.deployWorkflow, 'utf8');
  check('the OCI deployment waits for the security job', /'Security scan'/.test(deployWorkflow));
  // A non-push upstream event must be ignored before the CI conclusion is
  // inspected, so a failed pull-request run cannot report a failed deployment.
  // The same must hold for a push that is not an eligible release tag.
  const gateStep = deployWorkflow.split('\n      - name: Verify CI succeeded for this commit\n')[1] ?? '';
  const gateScript = gateStep.split('\n          script: |\n')[1] ?? '';
  const mainFlow = gateScript.slice(gateScript.indexOf('const eventName = context.eventName;'));
  const eventSkip = mainFlow.indexOf("if (upstream.event !== 'push')");
  const tagSkip = mainFlow.indexOf('if (!isReleaseTag(shortTag))');
  const conclusionCheck = mainFlow.indexOf('await select(workflow, shortTag, targetSha)');
  check(
    'the OCI deployment skips a non-push upstream event before checking its conclusion',
    eventSkip > -1 && conclusionCheck > -1 && eventSkip < conclusionCheck,
  );
  check(
    'the OCI deployment skips a non-release-tag push before checking its conclusion',
    tagSkip > -1 && conclusionCheck > -1 && tagSkip < conclusionCheck,
  );
  check(
    'the OCI deployment only deploys from the accepted release gate outputs',
    /needs\.verify\.outputs\.accepted == 'true'/.test(deployWorkflow) &&
      /TARGET_REF: \$\{\{ needs\.verify\.outputs\.tag_ref \}\}/.test(deployWorkflow) &&
      /TARGET_SHA: \$\{\{ needs\.verify\.outputs\.target_sha \}\}/.test(deployWorkflow),
  );
  check(
    'the OCI deployment binds the accepted outputs to the current deploy attempt',
    /needs\.verify\.outputs\.gate_attempt == format\('\{0\}', github\.run_attempt\)/.test(deployWorkflow) &&
      /DEPLOY_RUN_ATTEMPT: \$\{\{ github\.run_attempt \}\}/.test(deployWorkflow) &&
      /DEPLOY_WORKFLOW_SHA: \$\{\{ github\.workflow_sha \}\}/.test(deployWorkflow),
  );
}
check('Dependabot configuration exists', existsSync(files.dependabotConfig));

console.log('\nTrivy exception contract:');
check('the Trivy exception list exists', existsSync(files.trivyIgnore));
if (existsSync(files.trivyIgnore)) {
  const exceptions = readFileSync(files.trivyIgnore, 'utf8');
  const entries = exceptions.split(/\n {2}- id: /).slice(1);
  check('every exception names an advisory', entries.length > 0 && entries.every((e) => /^CVE-\d{4}-\d+/.test(e.trim())));
  check('every exception has an expiry date', entries.every((e) => /expired_at: \d{4}-\d{2}-\d{2}/.test(e)));
  check('every exception has a statement', entries.every((e) => /statement: >-/.test(e)));
  check('every exception is scoped to a path', entries.every((e) => /paths:\n {6}- ['"]/.test(e)));
  const today = new Date().toISOString().slice(0, 10);
  const expired = entries
    .map((e) => /expired_at: (\d{4}-\d{2}-\d{2})/.exec(e)?.[1])
    .filter((date) => date !== undefined && date < today);
  check(`no exception has expired (checked against ${today})`, expired.length === 0);
}

console.log('\nNode.js LTS update policy:');
if (existsSync(files.dependabotConfig) && existsSync(files.nodeVersionFile)) {
  const dependabot = readFileSync(files.dependabotConfig, 'utf8');
  const runtimeMajor = readFileSync(files.nodeVersionFile, 'utf8').trim().split('.')[0];
  const nextMajor = String(Number(runtimeMajor) + 1);

  // The Node.js type definitions have to match the runtime major, and the
  // runtime stays on the latest LTS line. Anything from the next major upwards
  // is ignored, so Dependabot only proposes updates inside the LTS line.
  const typesRule = /- dependency-name: '@types\/node'\n\s+versions:\n\s+- '>=(\d+)'/.exec(
    dependabot,
  );
  check('the @types/node update rule exists', typesRule !== null);
  if (typesRule) {
    check(
      `the @types/node update rule ignores the next major (>=${nextMajor})`,
      typesRule[1] === nextMajor,
    );
  }

  // The container base image has to match the pinned runtime major, so a
  // major bump of the image is never an automatic update.
  const dockerNodeRules = dependabot.match(
    /- dependency-name: node\n\s+update-types:\n\s+- version-update:semver-major/g,
  );
  check(
    'every Docker ecosystem ignores a major bump of the Node.js base image',
    dockerNodeRules !== null && dockerNodeRules.length === 3,
  );
}

console.log('\nSystemd units:');
for (const [name, file] of [['service', files.service], ['timer', files.timer]]) {
  check(`${name} unit exists`, existsSync(file));
  if (!existsSync(file)) continue;
  const body = readFileSync(file, 'utf8');
  check(`${name} has [Unit]`, /^\[Unit\]$/m.test(body));
  check(`${name} has [Install]`, /^\[Install\]$/m.test(body));
  if (name === 'service') {
    check('service runs as deploy', /^User=deploy$/m.test(body));
    check('service runs backup.sh', /ExecStart=\/opt\/pto-calendar\/infra\/deploy\/backup\.sh/.test(body));
  } else {
    check('timer runs daily in UTC', /OnCalendar=\*-\*-\* 03:00:00 UTC/.test(body));
    check('timer catches up after downtime', /^Persistent=true$/m.test(body));
  }
}

check('OCI deployment docs exist', existsSync(files.deployDocs));
if (existsSync(files.deployDocs)) {
  const docs = readFileSync(files.deployDocs, 'utf8');
  for (const section of [
    /^## 1\. Provision the OCI VM/m,
    /^## 2\. First-time setup/m,
    /^## 3\. Deploying releases/m,
    /^## 4\. Production acceptance/m,
    /^## 5\. Backups and restore/m,
    /^## 6\. Disaster recovery and rollback/m,
  ]) {
    check(`docs section ${section}`, section.test(docs));
  }
}

if (failures > 0) {
  console.error(`\n${failures} deployment assertion(s) failed`);
  process.exit(1);
}
console.log('\nAll OCI deployment assertions passed.');
