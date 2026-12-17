// Exercise the two repositories in separate subprocesses without GitHub, GHCR
// or a real signing key. The app fixture never receives the scanner's inputs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  applicationRequest,
  controllerRequest,
  github,
  inventoryHash,
  publicKey as reviewedPin,
  signedStatus,
  verifiedCount,
  verifyScan,
  waitForScan,
} from '../security/private-scan.mjs';

const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const sha = 'a'.repeat(40);
const app = 'lhsalas/pto-calendar';
const path = '.github/workflows/ci.yml';
const ref = 'refs/tags/v2.0.1';
const caller = {
  GITHUB_REPOSITORY: app,
  GITHUB_REPOSITORY_ID: '1281882910',
  GITHUB_WORKFLOW_REF: `${app}/${path}@${ref}`,
  GITHUB_REF: ref,
  GITHUB_EVENT_NAME: 'push',
  GITHUB_SHA: sha,
  GITHUB_RUN_ID: '595',
  GITHUB_RUN_ATTEMPT: '2',
};
const controller = {
  GITHUB_REPOSITORY: `${app}-images`,
  GITHUB_REPOSITORY_ID: '1498766540',
  GITHUB_ACTOR_ID: '26900968',
  GITHUB_TRIGGERING_ACTOR: 'lhsalas',
  GITHUB_REF: 'refs/heads/master',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_RUN_ATTEMPT: '1',
  APP_SHA: sha,
  APP_RUN_ID: '595',
  APP_ATTEMPT: '2',
  GITHUB_RUN_ID: '878',
};
const run = {
  repository: { id: 1281882910 },
  head_repository: { id: 1281882910 },
  path,
  workflow_id: 303070139,
  id: 595,
  run_attempt: 2,
  status: 'in_progress',
  conclusion: null,
  head_sha: sha,
  head_branch: 'v2.0.1',
  event: 'push',
};
const images = ['nginx', 'postgres', 'private-caddy', 'private-node'].map(
  (family, i) =>
    `ghcr.io/lhsalas/pto-calendar-${family}:candidate-1@sha256:${String(i).repeat(64)}`,
);
const policy = {
  ...JSON.parse(readFileSync(new URL('../security/image-risk-acceptances.json', import.meta.url))),
  images: images.map((image) => ({ image, targets: ['Alpine'], packages: [] })),
};
const hash = inventoryHash(images, policy);
const request = applicationRequest(caller, hash);
const now = 1800000000;
const valid = signedStatus(request, '878', '42', 3, privateKey, now);

test('the controller accepts only the approved master SHA and a matching active application run', () => {
  assert.deepEqual(controllerRequest(controller, hash, run), request);
  for (const change of [
    { head_repository: { id: 2 } },
    { repository: { id: 1 } },
    { path: 'invalid' },
    { workflow_id: 7 },
    { status: 'completed' },
    { conclusion: 'cancelled' },
    { run_attempt: 1 },
    { id: 1 },
    { event: 'pull_request' },
    { head_sha: 'b'.repeat(40) },
    { head_branch: 'topic' },
    { head_branch: 'v1.1.1-a..b' },
  ]) {
    assert.throws(() => controllerRequest(controller, hash, { ...run, ...change }));
  }
  for (const change of [
    { GITHUB_REPOSITORY_ID: '123' },
    { GITHUB_REF: ref },
    { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_ACTOR_ID: '123' },
    { GITHUB_TRIGGERING_ACTOR: 'other' },
    { GITHUB_RUN_ATTEMPT: '2' },
    { APP_SHA: '0'.repeat(40) },
  ]) {
    assert.throws(() => controllerRequest({ ...controller, ...change }, hash, run));
  }
  for (const change of [
    { GITHUB_WORKFLOW_REF: 'unknown' },
    { GITHUB_REPOSITORY_ID: '456' },
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_EVENT_NAME: 'schedule' },
    { GITHUB_RUN_ID: '1/2' },
  ]) {
    assert.throws(() => applicationRequest({ ...caller, ...change }, hash));
  }
});

test('only exact reviewed image families and digests may use the controller', () => {
  const changed = structuredClone(policy);
  changed.images[1].targets.push('new coverage');
  assert.notEqual(inventoryHash(images, changed), hash);
  assert.throws(() => inventoryHash(images.slice(1), policy));
  for (const image of [
    images[1],
    images[2].replace('caddy', 'other'),
    images[2].replace('candidate', 'bootstrap-access'),
    images[2].replace(
      '2'.repeat(64),
      'bc44a969d60e5ed9a6d4403ac6598ff70ba890038ca3eb0fe7193625f009682c',
    ),
    images[2].replace('ghcr.io', 'untrusted.test'),
    images[2].replace('private-', ''),
  ]) {
    const pins = images.with(2, image);
    assert.throws(() =>
      inventoryHash(pins, {
        ...policy,
        images: pins.map((pin) => ({ image: pin, targets: ['a'], packages: [] })),
      }),
    );
  }
});

test('signature binds the pass, count, freshness, report, platform, policy, revision, tag, workflow and attempt', () => {
  const verify = (r = request, status = valid, at = now) => verifiedCount(r, status, publicKey, at);
  assert.equal(verify(), 3);
  for (const change of [
    { revision: '0'.repeat(40) },
    { event: 'schedule' },
    { path: 'weekly' },
    { ref: 'refs/tags/v2.0.2' },
    { appId: 3 },
    { controllerId: 4 },
    { inventory: 'b'.repeat(64) },
    { platform: 'linux/amd64' },
    { id: '594' },
    { attempt: '1' },
  ]) {
    assert.throws(() => verify({ ...request, ...change }));
  }
  for (const change of [
    { state: 'failure' },
    { description: valid.description.replace('.3.', '.0.') },
    { target_url: valid.target_url + '5' },
    { target_url: 'https://other.test/' },
    { context: 'other' },
    { description: valid.description + '=' },
    { description: valid.description.replace(String(now), String(now + 1)) },
  ]) {
    assert.throws(() => verify(request, { ...valid, ...change }));
  }
  assert.throws(() => verify(request, valid, now + 1801), /stale/);
  assert.throws(() => verify(request, valid, now - 61), /stale/);
  const wrong = generateKeyPairSync('ed25519').privateKey;
  assert.throws(
    () => verify(request, signedStatus(request, '878', '42', 3, wrong, now)),
    /signature/,
  );
});

test('GitHub reads retry transient failures, allow only public run metadata without auth, and reject denied statuses', async () => {
  const endpoint = 'actions/runs/595/attempts/2';
  const exercise = async (path, replies) => {
    let calls = 0;
    return github(
      path,
      'test-token',
      async (url, { headers, redirect }) => {
        assert.equal(url, `https://api.github.com/repos/${app}/${path}`);
        assert.equal(redirect, 'error');
        assert.equal(headers.Accept, 'application/vnd.github+json');
        assert.equal(headers['X-GitHub-Api-Version'], '2026-03-10');
        assert.ok(headers['User-Agent']);
        const status = replies[calls++];
        assert.equal(
          headers.Authorization,
          replies[0] === 403 && calls > 1 ? undefined : 'Bearer test-token',
        );
        if (status === 'timeout') throw new DOMException('timeout', 'TimeoutError');
        return { status, json: () => calls };
      },
      async () => {},
    );
  };
  assert.equal(await exercise(endpoint, [503, 'timeout', 200]), 3);
  assert.equal(await exercise(endpoint, [403, 200]), 2);
  await assert.rejects(exercise(endpoint, [503, 502, 503, 200]), /retries exhausted/);
  await assert.rejects(
    exercise(`commits/${sha}/statuses?per_page=100`, [403, 200]),
    /request failed/,
  );
  await assert.rejects(exercise(endpoint, [401, 200]), /request failed/);
});

test('status read is bounded, keeps only signed fields and never falls back to a prior success', async () => {
  const pass = signedStatus(request, '878', '42', 1, privateKey);
  const sleep = async () => {};
  let reads = 0;
  const read = async (endpoint, token) => {
    assert.equal(token, 'read-only');
    assert.equal(endpoint, `commits/${sha}/statuses?per_page=100`);
    return ++reads === 1 ? [{ context: 'unrelated' }] : [{ ...pass, untrusted: 'ignore' }];
  };
  assert.deepEqual(await waitForScan(request, publicKey, 'read-only', read, sleep), {
    receipt: pass,
    findings: 1,
  });
  await assert.rejects(
    waitForScan(
      request,
      publicKey,
      'read-only',
      async () => [{ ...pass, state: 'error' }, pass],
      sleep,
    ),
  );
  await assert.rejects(
    waitForScan(request, publicKey, 'read-only', async () => [], sleep),
    /no signed/,
  );
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'private-scan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const d of ['infra/security', 'backend', 'frontend', 'public', 'auth'])
    mkdirSync(join(dir, d), { recursive: true });
  const put = (name, data, mode = 0o600) =>
    writeFileSync(join(dir, name), typeof data === 'string' ? data : JSON.stringify(data), {
      mode,
    });
  const get = (name) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
  for (const name of [
    'production-images',
    'image-risk-policy',
    'private-scan',
    'scan-production-images',
    'weekly-security-report',
  ]) {
    copyFileSync(
      new URL(`../security/${name}.mjs`, import.meta.url),
      join(dir, `infra/security/${name}.mjs`),
    );
  }
  put('backend/Dockerfile', `FROM ${images[3]}`);
  put('frontend/Dockerfile', `FROM ${images[0]}`);
  put(
    'docker-compose.prod.yml',
    `services:\n  db:\n    image: ${images[1]}\n  proxy:\n    image: ${images[2]}\n`,
  );
  put('infra/security/image-risk-acceptances.json', policy);
  put('infra/security/private-scan.pub', publicKey);
  put('.trivyignore.yaml', 'vulnerabilities: []\n');
  put(
    'github.mjs',
    `
    import assert from 'node:assert/strict';
    globalThis.fetch=async(url,options)=>{
      assert.equal(process.env.SCAN_SIGNING_KEY,undefined);
      const privateJob=process.env.GITHUB_REPOSITORY.endsWith('-images');
      assert.equal(url,'https://api.github.com/repos/${app}/'+(privateJob?
        'actions/runs/595/attempts/2':'commits/${sha}/statuses?per_page=100'));
      assert.equal(options.headers.Authorization,privateJob?'Bearer controller-read':'Bearer app-token');
      return {status:200,json:()=>JSON.parse(process.env.RESPONSE)};
    };
  `,
  );
  const exec = (script, env, args = [], input) =>
    spawnSync(
      process.execPath,
      ['--import', './github.mjs', `infra/security/${script}.mjs`, ...args],
      {
        cwd: dir,
        encoding: 'utf8',
        input,
        timeout: 10000,
        env: {
          PATH: process.env.PATH,
          RUNNER_TEMP: dir,
          RESPONSE: JSON.stringify(run),
          ...(script === 'private-scan' ? { RUN_READ_TOKEN: 'controller-read' } : {}),
          ...env,
        },
      },
    );
  return { dir, get, put, exec };
}

test('the repository ships a single canonical Ed25519 public key', () => {
  assert.equal(createPublicKey(reviewedPin()).asymmetricKeyType, 'ed25519');
});

test('check-key verifies only the Ed25519 pair offline and cannot create a receipt', (t) => {
  const f = fixture(t);
  // A key can be configured before any private pin or application run exists.
  rmSync(join(f.dir, 'backend/Dockerfile'));
  const check = (key) => f.exec('private-scan', { RUN_READ_TOKEN: '' }, ['check-key'], key);
  const spki = createPublicKey(publicKey).export({ format: 'der', type: 'spki' });
  const fingerprint = createHash('sha256').update(spki).digest('hex');
  const paired = check(privateKey);
  assert.equal(paired.status, 0, paired.stderr);
  assert.equal(paired.stdout, `Ed25519 SPKI SHA-256 ${fingerprint}\n`);
  assert.equal(paired.stderr, '');

  const other = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' });
  const wrongType = generateKeyPairSync('x25519').privateKey.export({
    format: 'pem',
    type: 'pkcs8',
  });
  for (const key of [other, wrongType, publicKey, '', 'invalid-secret-input']) {
    const result = check(key);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /BEGIN |invalid-secret-input/);
  }
  for (const untrusted of [privateKey, publicKey + publicKey]) {
    f.put('infra/security/private-scan.pub', untrusted);
    const result = check(privateKey);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /expected canonical public key/);
    assert.doesNotMatch(result.stderr, /BEGIN /);
  }
  assert.ok(!readdirSync(f.dir).includes('status.json'));
});

function scan(f) {
  f.put(
    'trivy',
    `#!/usr/bin/env node
    const assert=require('node:assert/strict');
    const fs=require('node:fs');
    const args=process.argv.slice(2);
    const input=args.at(-1);
    const image=args[0]==='image';
    const privateImage=image && input.includes('private-');
    assert.equal(process.env.PRIVATE_DOCKER_CONFIG,undefined);
    assert.equal(process.env.IMAGE_STATUS_TOKEN,undefined);
    assert.equal(process.env.TRIVY_PASSWORD,undefined);
    assert.equal(process.env.DOCKER_CONFIG,privateImage ? process.cwd()+'/auth':undefined);
    if(privateImage) console.error('sensitive Trivy diagnostic');
    if(image) {
      assert.equal(args[args.indexOf('--platform')+1],'linux/arm64');
      assert.equal(args[args.indexOf('--scanners')+1],'vuln,secret');
    } else assert.equal(args[0],'convert');
    const digest=input.replace(/:[^:]+@/,'@');
    const raw=image ? {
      SchemaVersion:2,Trivy:{Version:'0.76.2'},ArtifactName:input,ArtifactType:'container_image',
      Metadata:{ImageID:'sha256:'+'b'.repeat(64),RepoDigests:[digest],Reference:digest,ImageConfig:{os:'linux',architecture:'arm64'}},
      Results:[{Class:'os-pkgs',Type:'alpine',Target:'Alpine',Packages:[{Name:'private-pkg',Version:'1'},
        ...['busybox','busybox-binsh','ssl_client'].map(Name=>({Name,Version:'1.37.0-r32',SrcName:'busybox',SrcVersion:'1.37.0-r32'}))],
        Vulnerabilities:[{VulnerabilityID:'CVE-2026-1111',PkgName:'private-pkg',InstalledVersion:'1',Severity:'HIGH'},
          ...[['CVE-2026-38754','1.37.0-r33'],['CVE-2026-38753','1.37.0-r34']].map(([VulnerabilityID,FixedVersion])=>({
            VulnerabilityID,FixedVersion,PkgName:'busybox',InstalledVersion:'1.37.0-r32',Severity:'MEDIUM',DataSource:{ID:'alpine'}
          }))]}]
    }: JSON.parse(fs.readFileSync(input));
    fs.writeFileSync(args[args.indexOf('--output')+1],JSON.stringify(raw));
  `,
    0o700,
  );
  const reports = join(f.dir, 'reports');
  const result = f.exec('scan-production-images', {
    ...controller,
    PRIVATE_DOCKER_CONFIG: join(f.dir, 'auth'),
    IMAGE_SCAN_OUTPUT: reports,
    TRIVY_BIN: join(f.dir, 'trivy'),
    TRIVY_PASSWORD: 'must-be-cleared',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(readFileSync(join(reports, '02-scan.log'), 'utf8'), /sensitive/);
  return reports;
}

function workflowStep(name) {
  const step = workflow('private-image-scan')
    .split(`      - name: ${name}\n`)[1]
    .split('\n      - ')[0];
  return step.split('        run: |\n')[1].replace(/^          /gm, '');
}

test('controller scans exact pins, re-evaluates the retained evidence, and release CI stores only the signed result', (t) => {
  const f = fixture(t);
  const preflight = f.exec('private-scan', controller, ['preflight']);
  assert.equal(preflight.status, 0, preflight.stderr);
  const reports = scan(f);
  const step = workflowStep('Re-evaluate retained reports and sign one attempt');
  const sign = (key, response = run) =>
    spawnSync('bash', ['-c', step], {
      cwd: f.dir,
      env: {
        ...controller,
        PATH: process.env.PATH,
        RUNNER_TEMP: f.dir,
        NODE_OPTIONS: '--import=./github.mjs',
        RUN_READ_TOKEN: 'controller-read',
        RESPONSE: JSON.stringify(response),
        IMAGE_SCAN_OUTPUT: reports,
        REPORT_ID: '233',
        SCAN_SIGNING_KEY: key,
      },
      encoding: 'utf8',
      timeout: 10000,
    });
  const wrongKey = generateKeyPairSync('ed25519').privateKey.export({
    format: 'pem',
    type: 'pkcs8',
  });
  for (const [key, response, reason] of [
    ['', run, /invalid private scan signing key/],
    ['invalid-test-material', run, /invalid private scan signing key/],
    [wrongKey, run, /does not match the reviewed public key/],
    [privateKey, { ...run, status: 'completed' }, /in_progress/],
  ]) {
    const result = sign(key, response);
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    assert.doesNotMatch(
      result.stderr + result.stdout,
      /BEGIN |invalid-test-material|controller-read/,
    );
    assert.ok(!readdirSync(f.dir).includes('status.json'));
  }
  // A stale database can omit both Alpine advisories in otherwise matching
  // reports. Refuse the receipt before attempting to parse a signing key.
  const original = f.get('reports/01-raw.json');
  const stale = structuredClone(original);
  stale.Results[0].Vulnerabilities = stale.Results[0].Vulnerabilities.slice(0, 1);
  for (const stage of ['raw', 'legacy']) f.put(`reports/01-${stage}.json`, stale);
  const denied = sign('invalid-test-material');
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /BusyBox advisory coverage/);
  assert.doesNotMatch(denied.stderr, /invalid-test-material/);
  assert.ok(!readdirSync(f.dir).includes('status.json'));
  for (const stage of ['raw', 'legacy']) f.put(`reports/01-${stage}.json`, original);
  const signed = sign(privateKey);
  assert.equal(signed.status, 0, signed.stderr);
  assert.equal(signed.stdout + signed.stderr, '');
  assert.equal(statSync(join(f.dir, 'status.json')).mode & 0o777, 0o600);
  const status = f.get('status.json');
  assert.match(sign(privateKey).stderr, /EEXIST/);
  assert.deepEqual(f.get('status.json'), status);
  assert.equal(verifiedCount(request, status, publicKey), 12);
  assert.deepEqual(Object.keys(status).sort(), ['context', 'description', 'state', 'target_url']);
  const release = f.exec('scan-production-images', {
    ...caller,
    IMAGE_SCAN_OUTPUT: 'release',
    IMAGE_STATUS_TOKEN: 'app-token',
    RESPONSE: JSON.stringify([{ ...status, untrusted: 'private-pkg' }]),
    TRIVY_BIN: 'must-never-be-run',
  });
  assert.equal(release.status, 0, release.stderr);
  assert.deepEqual(readdirSync(join(f.dir, 'release')).sort(), [
    'enumeration.log',
    'private-result.json',
  ]);
  assert.deepEqual(f.get('release/private-result.json'), status);
  assert.doesNotMatch(
    release.stdout + release.stderr + JSON.stringify(status),
    /private-pkg|CVE-|PRIVATE KEY|app-token/,
  );
  const forged = f.exec('scan-production-images', {
    ...caller,
    IMAGE_SCAN_OUTPUT: 'bad',
    IMAGE_STATUS_TOKEN: 'app-token',
    RESPONSE: JSON.stringify([{ ...status, description: 'invalid-private-diagnostic' }]),
  });
  assert.equal(forged.status, 1);
  assert.match(forged.stderr, /Missing or invalid signed private scan/);
  assert.doesNotMatch(forged.stderr, /invalid-private-diagnostic/);
  assert.deepEqual(readdirSync(join(f.dir, 'bad')), ['enumeration.log']);
  const noConfig = f.exec('scan-production-images', {
    ...controller,
    IMAGE_SCAN_OUTPUT: 'missing',
  });
  assert.equal(noConfig.status, 1);
  assert.match(noConfig.stderr, /controller credentials required/);
});

test('even a passing summary cannot hide changed reports, secrets or incomplete coverage', (t) => {
  const f = fixture(t);
  const reports = scan(f);
  const check = () => verifyScan(reports, images, policy);
  assert.equal(check(), 12);
  const summary = f.get('reports/summary.json');
  f.put('reports/summary.json', { ...summary, passedPolicy: false });
  assert.throws(check);
  const failed = f.exec(
    'private-scan',
    { ...controller, IMAGE_SCAN_OUTPUT: reports, REPORT_ID: '233' },
    ['sign'],
    privateKey,
  );
  assert.equal(failed.status, 1);
  assert.ok(!readdirSync(f.dir).includes('status.json'));
  f.put('reports/summary.json', summary);
  const original = f.get('reports/02-raw.json');
  for (const [mutate, expected] of [
    [(raw) => (raw.Metadata.ImageConfig.architecture = 'amd64'), /architecture/],
    [(raw) => (raw.Trivy.Version = '0.0.0'), /0\.76\.2/],
    [(raw) => (raw.Results[0].Packages = []), /missing package coverage/],
    [(raw) => (raw.Results[0].Vulnerabilities[0].FixedVersion = '2'), /blocking raw findings/],
    [
      (raw) =>
        raw.Results.push({
          Target: 'example',
          Class: 'secret',
          Secrets: [
            {
              Severity: 'LOW',
              RuleID: 'example',
              Category: 'token',
              Title: 'example',
              Match: 'redacted',
              StartLine: 1,
              EndLine: 1,
              Code: {},
            },
          ],
        }),
      /private scan found secrets/,
    ],
  ]) {
    const changed = structuredClone(original);
    mutate(changed);
    for (const name of ['raw', 'legacy']) f.put(`reports/02-${name}.json`, changed);
    assert.throws(check, expected);
  }
  f.put('reports/02-raw.json', original);
  assert.throws(check, /coverage or hide secrets/);
  rmSync(join(reports, '02-legacy.json'));
  assert.throws(check, /ENOENT/);
});

test('weekly CLI verifies its own receipt and shows only aggregate private counts alongside npm', (t) => {
  const f = fixture(t);
  const weeklyPath = '.github/workflows/weekly-security-report.yml';
  const master = 'refs/heads/master';
  const env = {
    ...caller,
    GITHUB_REF: master,
    GITHUB_EVENT_NAME: 'schedule',
    GITHUB_WORKFLOW_REF: `${app}/${weeklyPath}@${master}`,
    NPM_AUDIT_STATUS: '0',
    IMAGE_SCAN_STATUS: '0',
  };
  const audit = {
    auditReportVersion: 2,
    vulnerabilities: {},
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } },
  };
  f.put('npm.json', { production: audit, development: audit });
  f.put('package-lock.json', { lockfileVersion: 3, packages: {} });
  const render = () => f.exec('weekly-security-report', env, ['npm.json', '.', 'public']);
  assert.equal(render().status, 1);
  f.put('private-result.json', signedStatus(request, '123', '44', 2, privateKey));
  assert.equal(render().status, 1);
  const weekly = controllerRequest(controller, hash, {
    ...run,
    head_branch: 'master',
    path: weeklyPath,
    event: 'schedule',
    workflow_id: 441607098,
  });
  assert.deepEqual(weekly, applicationRequest(env, hash));
  f.put('private-result.json', signedStatus(weekly, '123', '44', 2, privateKey));
  env.IMAGE_SCAN_STATUS = '1';
  assert.equal(render().status, 1);
  env.IMAGE_SCAN_STATUS = '0';
  const result = render();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /has_findings=true\nscans_passed=true/);
  const issue = readFileSync(join(f.dir, 'public/issue.md'), 'utf8');
  assert.match(issue, /2 Linux ARM64/);
  assert.doesNotMatch(issue, /private-caddy|private-node|artifacts\/44|sha256:/);
});

const workflow = (name) =>
  readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8');

test('the signing job checks live master revisions, workflow bytes and same-run artifact metadata before using a key', (t) => {
  const f = fixture(t);
  const step = workflowStep('Recheck both master revisions and the private report identity');
  const source = workflow('private-image-scan');
  mkdirSync(join(f.dir, '.github/workflows'), { recursive: true });
  f.put('.github/workflows/private-image-scan.yml', source);
  const commands = `
  git() {
    case "$*" in
      'rev-parse HEAD') echo "$CHECKOUT" ;;
      'ls-remote --exit-code https://github.com/lhsalas/pto-calendar.git refs/heads/master') printf '%s\\trefs/heads/master\\n' "$APP_HEAD" ;;
      *) exit 1 ;;
    esac
  }
  gh() {
    local repo=repos/lhsalas/pto-calendar-images
    case "$*" in
      "api $repo") echo "$REPO" ;;
      "api $repo/branches/master --jq .commit.sha") echo "$CONTROLLER_HEAD" ;;
      "api $repo/contents/.github/workflows/private-image-scan.yml?ref=$GITHUB_SHA --jq .content") echo "$SOURCE" ;;
      "api $repo/actions/artifacts/233") echo "$ARTIFACT" ;;
      *) exit 1 ;;
    esac
  }
  `;
  const repo = {
    id: 1498766540,
    owner: { id: 26900968 },
    private: true,
    full_name: controller.GITHUB_REPOSITORY,
    default_branch: 'master',
  };
  const head = 'c'.repeat(40);
  const digest = 'd'.repeat(64);
  const origin = {
    id: 878,
    repository_id: repo.id,
    head_repository_id: repo.id,
    head_branch: 'master',
    head_sha: head,
  };
  const artifact = {
    id: 233,
    name: 'private-arm64-reports',
    expired: false,
    digest: 'sha256:' + digest,
    workflow_run: origin,
  };
  const check = (changes = {}) =>
    spawnSync('bash', ['-c', commands + step], {
      cwd: f.dir,
      encoding: 'utf8',
      timeout: 5000,
      env: {
        ...controller,
        PATH: process.env.PATH,
        GITHUB_SHA: head,
        REPORT_ID: '233',
        REPORT_DIGEST: digest,
        REPO: JSON.stringify(repo),
        APP_HEAD: sha,
        CHECKOUT: sha,
        CONTROLLER_HEAD: head,
        SOURCE: Buffer.from(source).toString('base64'),
        ARTIFACT: JSON.stringify(artifact),
        ...changes,
      },
    });
  const result = check();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(check({ REPORT_DIGEST: artifact.digest }).status, 0);
  for (const changes of [
    { REPORT_ID: '233/other' },
    { REPORT_DIGEST: 'unknown' },
    { CHECKOUT: head },
    { APP_HEAD: head },
    { CONTROLLER_HEAD: sha },
    { SOURCE: Buffer.from('different').toString('base64') },
    { REPO: JSON.stringify({ ...repo, private: false }) },
    { REPO: JSON.stringify({ ...repo, owner: { id: 1 } }) },
    ...[
      { id: 1 },
      { name: 'other' },
      { expired: true },
      { digest: 'sha256:' + 'e'.repeat(64) },
      ...[
        { id: 1 },
        { repository_id: 1 },
        { head_repository_id: 1 },
        { head_branch: 'other' },
        { head_sha: sha },
      ].map((change) => ({ workflow_run: { ...origin, ...change } })),
    ].map((change) => ({ ARTIFACT: JSON.stringify({ ...artifact, ...change }) })),
  ])
    assert.notEqual(check(changes).status, 0, JSON.stringify(changes));
});

test('the private scanner needs no additional actions and checks the pinned Trivy archive before extraction', () => {
  const job = workflow('private-image-scan');
  const approved = new Set(
    [...workflow('candidate-publisher').matchAll(/uses: (\S+)/g)].map(([, ref]) => ref),
  );
  for (const [, ref] of job.matchAll(/uses: (\S+)/g)) assert.ok(approved.has(ref), ref);
  const [before, collect] = job.split('      - name: Collect ARM64 Trivy evidence');
  const install = before.split('      - name: Install checksum-verified Trivy 0.76.2')[1];
  const [, asset, digest] = workflow('busybox-image-proof').match(
    /asset: (trivy_0\.76\.2_Linux-64bit\.tar\.gz)\s+sha256: ([a-f0-9]{64})/,
  );
  assert.ok(install.includes(`TRIVY_ASSET: ${asset}\n`));
  assert.ok(install.includes(`TRIVY_SHA: ${digest}\n`));
  assert.match(
    install,
    /set -euo pipefail[\s\S]*sha256sum --check --strict\s+tar -xzf "\$TRIVY_ASSET" -- trivy/,
  );
  assert.doesNotMatch(install, /github\.token|secrets\./);
  assert.ok(collect.includes('TRIVY_BIN: ${{ runner.temp }}/trivy-bin/trivy'));
});

test('only the private scanner has package reads, only the separate signer has a key', () => {
  const privateJob = workflow('private-image-scan');
  assert.deepEqual(privateJob.split('permissions: {}')[0].match(/^  \w+:/gm), [
    '  workflow_dispatch:',
  ]);
  assert.doesNotMatch(
    privateJob,
    /: write|GHCR_PULL_TOKEN|OCI_|docker push|deploy\.sh|continue-on-error|environment:/,
  );
  for (const [, action] of privateJob.matchAll(/uses: ([^\s]+)/g))
    assert.match(action, /@[a-f0-9]{40}$/);
  const [scanner, signer] = privateJob.split('\n  attest:\n');
  assert.match(scanner, /github\.repository_id == '1498766540'/);
  assert.match(scanner, /github\.actor_id == '26900968'/);
  assert.match(scanner, /github\.event\.repository\.private == true/);
  assert.match(scanner, /cmp .*private-image-scan\.yml controller\//);
  assert.match(scanner, /packages: read/);
  assert.match(scanner, /GHCR_TOKEN: \$\{\{ github\.token \}\}/);
  assert.doesNotMatch(scanner, /secrets\./);
  assert.match(signer, /needs\.scan\.result == 'success'/);
  for (const guard of [
    "github.repository == 'lhsalas/pto-calendar-images'",
    "github.actor_id == '26900968'",
    "github.triggering_actor == 'lhsalas'",
    "github.repository_id == '1498766540'",
    'github.event.repository.private == true',
    "github.ref == 'refs/heads/master'",
    "github.event_name == 'workflow_dispatch'",
    "github.run_attempt == '1'",
  ]) {
    assert.ok(scanner.includes(guard) && signer.includes(guard));
  }
  assert.match(signer, /artifact-ids: \$\{\{ needs\.scan\.outputs\.report-id \}\}/);
  assert.match(scanner, /report-digest: \$\{\{ steps\.reports\.outputs\.artifact-digest \}\}/);
  assert.match(signer, /REPORT_DIGEST: \$\{\{ needs\.scan\.outputs\.report-digest \}\}/);
  assert.match(signer, /digest-mismatch: error/);
  assert.deepEqual(privateJob.match(/secrets\.\w+/g), ['secrets.PRIVATE_SCAN_SIGNING_KEY']);
  const recheck = signer.indexOf('Recheck both master');
  const download = signer.indexOf('uses: actions/download-artifact@');
  const signing = signer.indexOf('Re-evaluate retained reports');
  assert.ok(recheck >= 0 && recheck < download && download < signing);
  assert.match(
    signer.slice(signing).split('\n      - ')[0],
    /SCAN_SIGNING_KEY: \$\{\{ secrets\.PRIVATE_SCAN_SIGNING_KEY \}\}/,
  );
  assert.match(
    signer,
    /name: signed-scan-status\s+path: .*\/status\.json\s+if-no-files-found: error\s+retention-days: 1\b/,
  );
  assert.doesNotMatch(signer, /packages:|GHCR_TOKEN|secret-tool|sign-private-scan/);
  for (const job of [
    workflow('ci').split('\n  security:\n')[1].split('\n  e2e:\n')[0],
    workflow('weekly-security-report').split('\n  scan-status:\n')[0],
  ]) {
    assert.match(job, /statuses: read/);
    assert.match(job, /IMAGE_STATUS_TOKEN: \$\{\{ github\.token \}\}/);
    assert.doesNotMatch(job, /secrets\.|packages:|: write|environment:/);
  }
});
