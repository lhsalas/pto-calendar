// The controller scans every production image. Only this signed, per-attempt
// result crosses into the public repository. Commit statuses are transport,
// never the authority for a pass.
import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { evaluateImage, validatePolicy } from './image-risk-policy.mjs';
import { productionImages } from './production-images.mjs';

const app = 'lhsalas/pto-calendar';
const controller = 'lhsalas/pto-calendar-images';
const appId = 1281882910;
const controllerId = 1498766540;
const workflows = new Map([
  ['.github/workflows/ci.yml', 303070139],
  ['.github/workflows/weekly-security-report.yml', 441607098],
]);
const positive = /^[1-9][0-9]{0,15}$/;
const sha = /^[a-f0-9]{40}$/;
const releases = /^v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;
const keyPath = new URL('./private-scan.pub', import.meta.url);
const policyPath = new URL('./image-risk-acceptances.json', import.meta.url);
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
export function publicKey() {
  const pem = readFileSync(keyPath, 'utf8');
  const key = createPublicKey(pem);
  assert.equal(key.asymmetricKeyType, 'ed25519');
  // createPublicKey also accepts private PEM. Require exactly one public SPKI.
  assert.ok(key.export({ format: 'pem', type: 'spki' }) === pem, 'expected canonical public key');
  return pem;
}

function signingKey(input) {
  let key;
  try {
    key = createPrivateKey(input);
  } catch {
    throw new Error('invalid private scan signing key');
  } finally {
    input.fill(0);
  }
  assert.equal(key.asymmetricKeyType, 'ed25519');
  const derived = createPublicKey(key).export({ format: 'pem', type: 'spki' });
  assert.ok(derived === publicKey(), 'signing key does not match the reviewed public key');
  return key;
}
const clock = () => Math.floor(Date.now() / 1000);
const markerDigests = new Set([
  'bc44a969d60e5ed9a6d4403ac6598ff70ba890038ca3eb0fe7193625f009682c',
  'dc0199a9a96e7b8324856bee4f2bac54fed4529b0af0c3741305c16882d66c97',
  '28aa2937f1ea31832be50271786654ea0b1d6bf2f98cd9a6112e0453efc37157',
  '280621eed74766dd4c7baee3e7b63d37c5ffb38e998995db917be34bca29bf8f',
  '9f0f5720ecbf177162bbe0ad775b364039dbc11fc1635ca63eb7b3e54e1380aa',
  '3372ea1764d2581fda4fe3c4a88c3c1b668750cc5f5e8471b0d0d06242fbcd6f',
]);

export function isMarkerDigest(digest) {
  return markerDigests.has(digest.slice(-64));
}

export function inventoryHash(images, policy) {
  validatePolicy(policy);
  assert.equal(policy.mode, 'strict');
  assert.deepEqual(policy.images.map((item) => item.image).sort(), [...images].sort());
  const families = images.map((image) => {
    const match =
      /^ghcr\.io\/lhsalas\/pto-calendar-(private-caddy|private-node|nginx|postgres):[a-z0-9][a-z0-9._-]{0,127}@sha256:[0-9a-f]{64}$/.exec(
        image,
      );
    assert.ok(
      match && !image.includes(':bootstrap-access-') && !isMarkerDigest(image),
      'unexpected production pin',
    );
    return match[1];
  });
  assert.deepEqual(families.sort(), ['nginx', 'postgres', 'private-caddy', 'private-node']);
  return createHash('sha256')
    .update(JSON.stringify([[...images].sort(), policy]))
    .digest('hex');
}

function request(path, event, ref, revision, id, attempt, inventory) {
  assert.ok(workflows.has(path));
  assert.ok(event === 'push' || event === 'schedule');
  assert.ok(
    ref === 'refs/heads/master' ||
      (event === 'push' &&
        ref.startsWith('refs/tags/') &&
        releases.test(ref.slice(10)) &&
        !ref.includes('..')),
  );
  if (path.endsWith('weekly-security-report.yml')) assert.equal(event, 'schedule');
  assert.match(revision, sha);
  assert.match(id, positive);
  assert.match(attempt, positive);
  assert.match(inventory, /^[a-f0-9]{64}$/);
  return {
    appId,
    controllerId,
    path,
    event,
    ref,
    revision,
    id,
    attempt,
    inventory,
    platform: 'linux/arm64',
  };
}

export function applicationRequest(env, inventory) {
  assert.equal(env.GITHUB_REPOSITORY, app);
  assert.equal(env.GITHUB_REPOSITORY_ID, String(appId));
  const path = [...workflows.keys()].find(
    (p) => env.GITHUB_WORKFLOW_REF === `${app}/${p}@${env.GITHUB_REF}`,
  );
  return request(
    path,
    env.GITHUB_EVENT_NAME,
    env.GITHUB_REF,
    env.GITHUB_SHA,
    env.GITHUB_RUN_ID,
    env.GITHUB_RUN_ATTEMPT,
    inventory,
  );
}

export function controllerRequest(env, inventory, run) {
  assert.equal(env.GITHUB_REPOSITORY, controller);
  assert.equal(env.GITHUB_REPOSITORY_ID, String(controllerId));
  assert.equal(env.GITHUB_REF, 'refs/heads/master');
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1');
  assert.equal(env.GITHUB_ACTOR_ID, '26900968');
  assert.equal(env.GITHUB_TRIGGERING_ACTOR, 'lhsalas');
  assert.equal(run.repository.id, appId);
  assert.equal(run.head_repository.id, appId);
  assert.equal(run.workflow_id, workflows.get(run.path));
  assert.equal(String(run.id), env.APP_RUN_ID);
  assert.equal(String(run.run_attempt), env.APP_ATTEMPT);
  assert.equal(run.status, 'in_progress');
  assert.equal(run.conclusion, null);
  assert.equal(run.head_sha, env.APP_SHA);
  const ref = run.head_branch === 'master' ? 'refs/heads/master' : `refs/tags/${run.head_branch}`;
  return request(
    run.path,
    run.event,
    ref,
    run.head_sha,
    env.APP_RUN_ID,
    env.APP_ATTEMPT,
    inventory,
  );
}

export async function github(endpoint, token, get = fetch, pause = sleep) {
  assert.ok(token);
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'pto-calendar-image-evidence',
    'X-GitHub-Api-Version': '2026-03-10',
    Authorization: `Bearer ${token}`,
  };
  const url = `https://api.github.com/repos/${app}/${endpoint}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await pause(attempt * 1000);
    let response;
    try {
      response = await get(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: { ...headers },
      });
    } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'TypeError') continue;
      throw error;
    }
    if (response.status >= 500 && response.status <= 599) continue;
    // A controller installation token can be limited to its own repository.
    // Only the public application's run metadata can be read anonymously.
    // Package, visibility and commit-status checks never use this fallback.
    if (
      headers.Authorization &&
      /^actions\/runs\/\d+\/attempts\/\d+$/.test(endpoint) &&
      [403, 404].includes(response.status)
    ) {
      delete headers.Authorization;
      continue;
    }
    assert.equal(response.status, 200, 'GitHub evidence request failed');
    return response.json();
  }
  throw new Error('GitHub evidence request retries exhausted');
}

async function activeRequest(env, inventory) {
  assert.match(env.APP_RUN_ID, positive);
  assert.match(env.APP_ATTEMPT, positive);
  const run = await github(
    `actions/runs/${env.APP_RUN_ID}/attempts/${env.APP_ATTEMPT}`,
    env.RUN_READ_TOKEN,
  );
  return controllerRequest(env, inventory, run);
}

// The signed ARM64 v3.24 r32 binary includes ash and awk. Alpine lists
// both fixes, but a Trivy database can lag behind the distribution feed.
// Review these together with the package pin on the next ARM64 upgrade.
function verifyArm64BusyBox(results) {
  const os = results.filter((r) => r.Class === 'os-pkgs' && r.Type === 'alpine');
  assert.equal(os.length, 1, 'expected one Alpine package inventory');
  const version = '1.37.0-r32';
  for (const name of ['busybox', 'busybox-binsh', 'ssl_client']) {
    const matches = os[0].Packages.filter((pkg) => pkg.Name === name);
    assert.equal(matches.length, 1, 'incomplete or duplicate ARM64 BusyBox inventory');
    const pkg = matches[0];
    assert.ok(
      pkg.Version === version && pkg.SrcName === 'busybox' && pkg.SrcVersion === version,
      'unexpected ARM64 BusyBox revision or source',
    );
  }
  for (const [id, fix] of [
    ['CVE-2026-38754', '1.37.0-r33'],
    ['CVE-2026-38753', '1.37.0-r34'],
  ]) {
    const matches = (os[0].Vulnerabilities ?? []).filter(
      (v) => v.PkgName === 'busybox' && v.VulnerabilityID === id,
    );
    assert.ok(
      matches.length === 1 &&
        matches[0].DataSource?.ID === 'alpine' &&
        matches[0].InstalledVersion === version &&
        matches[0].FixedVersion === fix,
      'incomplete ARM64 BusyBox advisory coverage',
    );
  }
}

// A valid success requires a complete, strict Trivy evaluation, never just
// a zero exit from downloading a package or uploading a report.
export function verifyScan(directory, images, policy) {
  inventoryHash(images, policy);
  const summary = readJson(join(directory, 'summary.json'));
  assert.equal(summary.status, 'strict');
  assert.equal(summary.passedPolicy, true);
  assert.deepEqual(summary.errors, []);
  assert.equal(summary.warningEvidence.status, 'complete');
  assert.deepEqual(
    summary.images.map((result) => result.image),
    images,
  );
  assert.deepEqual(
    summary.warningEvidence.images.map((e) => [e.image, e.status]),
    images.map((image) => [image, 'verified']),
  );
  let findings = 0;
  for (const [i, result] of summary.images.entries()) {
    for (const key of ['accepted', 'legacyAccepted', 'rejected']) assert.deepEqual(result[key], []);
    assert.equal(result.rawBlocking, 0);
    const prefix = join(directory, String(i).padStart(2, '0'));
    const raw = readJson(`${prefix}-raw.json`);
    const legacy = readJson(`${prefix}-legacy.json`);
    assert.equal(raw.Trivy?.Version, '0.76.2');
    const checked = evaluateImage(result.image, raw, legacy, policy, '.trivyignore.yaml');
    assert.equal(checked.rawBlocking, 0, 'blocking raw findings');
    assert.deepEqual(checked.rejected, []);
    // The policy compares package lists and finding tuples. Check advisory
    // provenance separately on both copies, including for retained Nginx.
    verifyArm64BusyBox(raw.Results);
    verifyArm64BusyBox(legacy.Results);
    for (const target of raw.Results) {
      assert.equal(target.Secrets?.length ?? 0, 0, 'private scan found secrets');
      findings += target.Vulnerabilities?.length ?? 0;
    }
  }
  return findings;
}

const context = (r) => `pto-private-arm64/${r.id}/${r.attempt}`;
function message(r, url, time, count) {
  return Buffer.from(JSON.stringify(['pto-image-scan-v1', r, url, time, count, 'pass']));
}

export function signedStatus(r, run, artifact, count, privateKey, now = clock()) {
  assert.match(run, positive);
  assert.match(artifact, positive);
  assert.ok(Number.isSafeInteger(count) && count >= 0 && count < 1000000);
  const url = `https://github.com/${controller}/actions/runs/${run}/artifacts/${artifact}`;
  const signature = sign(null, message(r, url, now, count), privateKey).toString('base64url');
  return {
    state: 'success',
    context: context(r),
    target_url: url,
    description: `v1.${now}.${count}.${signature}`,
  };
}

export function verifiedCount(r, status, key, now = clock()) {
  assert.equal(status.context, context(r));
  assert.equal(status.state, 'success');
  assert.match(
    status.target_url,
    /^https:\/\/github\.com\/lhsalas\/pto-calendar-images\/actions\/runs\/[1-9]\d{0,15}\/artifacts\/[1-9]\d{0,15}$/,
  );
  const match = /^v1\.(\d{10})\.(0|[1-9]\d{0,5})\.([A-Za-z0-9_-]{86})$/.exec(status.description);
  assert.ok(match, 'invalid private scan receipt');
  const [, stamp, count, encoded] = match;
  assert.ok(+stamp <= now + 60 && +stamp >= now - 1800, 'stale private scan receipt');
  const publicPart = createPublicKey(key);
  assert.equal(publicPart.asymmetricKeyType, 'ed25519');
  const signature = Buffer.from(encoded, 'base64url');
  assert.equal(signature.toString('base64url'), encoded);
  assert.ok(
    verify(null, message(r, status.target_url, +stamp, +count), publicPart, signature),
    'private scan signature does not match this CI attempt',
  );
  return +count;
}

export async function waitForScan(r, key, token, read = github, pause = sleep) {
  console.log(`Waiting for the private controller scan for run ${r.id}, attempt ${r.attempt}`);
  const deadline = clock() + 1200;
  for (let i = 0; i < 40 && clock() < deadline; i++) {
    const rows = await read(`commits/${r.revision}/statuses?per_page=100`, token);
    // Newest first. Never fall back to an older result for the same attempt.
    const status = rows.find((entry) => entry.context === context(r));
    if (status) {
      const findings = verifiedCount(r, status, key);
      return {
        findings,
        receipt: {
          state: status.state,
          context: status.context,
          target_url: status.target_url,
          description: status.description,
        },
      };
    }
    if (i < 39) await pause(30000);
  }
  throw new Error('no signed private scan for this attempt');
}

export async function receiveScan(images, directory, token) {
  assert.ok(token);
  const r = applicationRequest(process.env, inventoryHash(images, readJson(policyPath)));
  const { findings, receipt } = await waitForScan(r, publicKey(), token);
  writeFileSync(join(directory, 'private-result.json'), JSON.stringify(receipt), { flag: 'wx' });
  console.log(
    `Verified private ARM64 scan of ${images.length} production pins, ${findings} finding(s), none blocking.`,
  );
}

// Re-verify independently before generating a weekly report. Never copy a
// Trivy result or an arbitrary status string into a public issue.
export function weeklyCount(images, policy, receipt) {
  const r = applicationRequest(process.env, inventoryHash(images, policy));
  return verifiedCount(r, receipt, publicKey());
}

async function main() {
  assert.equal(process.argv.length, 3);
  if (process.argv[2] === 'check-key') {
    // Offline pairing check. No GitHub credentials, image inventory or receipt.
    const key = signingKey(readFileSync(0));
    const spki = createPublicKey(key).export({ format: 'der', type: 'spki' });
    console.log(`Ed25519 SPKI SHA-256 ${createHash('sha256').update(spki).digest('hex')}`);
    return;
  }
  assert.ok(['preflight', 'sign'].includes(process.argv[2]));
  const env = process.env;
  const images = productionImages();
  const policy = readJson(policyPath);
  const inventory = inventoryHash(images, policy);
  const r = await activeRequest(env, inventory);
  if (process.argv[2] === 'preflight') {
    publicKey();
  } else {
    const count = verifyScan(env.IMAGE_SCAN_OUTPUT, images, policy);
    // Read the key only after the current attempt and full reports pass.
    const status = signedStatus(
      r,
      env.GITHUB_RUN_ID,
      env.REPORT_ID,
      count,
      signingKey(readFileSync(0)),
    );
    verifiedCount(r, status, publicKey());
    writeFileSync(join(env.RUNNER_TEMP, 'status.json'), JSON.stringify(status), {
      flag: 'wx',
      mode: 0o600,
    });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
