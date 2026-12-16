#!/usr/bin/env node
// Owner workstation only. Read GitHub metadata, never an artifact or remote
// script. Finish every check before requesting the local signing key.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  appId,
  applicationRun,
  controller,
  controllerId,
  inventoryHash,
  publicKey,
  scanEvidence,
  signedStatus,
  signingKey,
  verifiedCount,
} from './private-scan.mjs';
import { productionImages } from './production-images.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const workflow = '.github/workflows/private-image-scan.yml';
const owner = 26900968;
const ids = /^[1-9][0-9]{0,15}$/;
const revision = /^[0-9a-f]{40}$/;
const runCommand = (file, args) =>
  execFileSync(file, args, {
    cwd: root,
    timeout: 15000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const get = (endpoint) =>
  JSON.parse(
    runCommand('/usr/bin/gh', [
      'api',
      '--hostname',
      'github.com',
      '--method',
      'GET',
      '-H',
      'X-GitHub-Api-Version: 2026-03-10',
      endpoint,
    ]),
  );

function checkArtifact(artifact, run) {
  assert.match(String(artifact.id), ids);
  assert.equal(artifact.expired, false);
  assert.match(artifact.digest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(artifact.workflow_run.id, run.id);
  assert.equal(artifact.workflow_run.repository_id, controllerId);
  assert.equal(artifact.workflow_run.head_repository_id, controllerId);
  assert.equal(artifact.workflow_run.head_sha, run.head_sha);
  assert.equal(artifact.workflow_run.head_branch, 'master');
}

export function reviewScan(args, inventory, approvedWorkflow, read, now = Date.now()) {
  const [sha, appRun, attempt, scanRun] = args;
  assert.match(sha, revision);
  for (const id of [appRun, attempt, scanRun]) assert.match(id, ids);
  const identity = read('user');
  assert.equal(identity.id, owner);
  assert.equal(identity.login, 'lhsalas');
  const repo = `repos/${controller}`;
  const details = read(repo);
  assert.equal(details.id, controllerId);
  assert.equal(details.full_name, controller);
  assert.equal(details.private, true);
  assert.equal(details.owner.id, owner);
  assert.equal(details.default_branch, 'master');
  const collaborators = read(`${repo}/collaborators?per_page=2`);
  assert.deepEqual(
    collaborators.map((c) => c.id),
    [owner],
    'controller access changed',
  );

  const run = read(`${repo}/actions/runs/${scanRun}`);
  assert.equal(String(run.id), scanRun);
  assert.equal(run.repository.id, controllerId);
  assert.equal(run.head_repository.id, controllerId);
  assert.equal(run.event, 'workflow_dispatch');
  assert.equal(run.actor.id, owner);
  assert.equal(run.triggering_actor.id, owner);
  assert.equal(run.run_attempt, 1);
  assert.equal(run.status, 'completed');
  assert.equal(run.conclusion, 'success');
  assert.equal(run.path, workflow);
  assert.equal(run.head_branch, 'master');
  assert.match(run.head_sha, revision);
  const started = Date.parse(run.run_started_at);
  assert.ok(started >= now - 1200000 && started <= now + 60000, 'stale controller run');
  assert.equal(read(`${repo}/branches/master`).commit.sha, run.head_sha);
  const source = read(`${repo}/contents/${workflow}?ref=${run.head_sha}`);
  assert.equal(source.type, 'file');
  assert.equal(source.encoding, 'base64');
  assert.ok(
    Buffer.from(source.content, 'base64').equals(approvedWorkflow),
    'controller workflow changed',
  );

  const list = read(`${repo}/actions/runs/${scanRun}/artifacts`);
  assert.equal(list.total_count, 2);
  assert.equal(list.artifacts.length, 2);
  for (const artifact of list.artifacts) checkArtifact(artifact, run);
  const reports = list.artifacts.find((a) => a.name === 'private-arm64-reports');
  const result = list.artifacts.find((a) => /^verified-arm64-(0|[1-9]\d{0,5})\.json$/.test(a.name));
  assert.ok(reports && result && reports.id !== result.id, 'missing scan artifacts');
  const count = Number(result.name.slice('verified-arm64-'.length, -'.json'.length));

  // Check the application last. A previous attempt cannot authorize a rerun.
  assert.equal(read(`repos/${app}/branches/master`).commit.sha, sha);
  const active = read(`repos/${app}/actions/runs/${appRun}`);
  assert.equal(active.repository.id, appId);
  assert.ok(Date.parse(active.run_started_at) <= started, 'scan predates application attempt');
  const request = applicationRun(
    { APP_SHA: sha, APP_RUN_ID: appRun, APP_ATTEMPT: attempt },
    inventory,
    active,
  );
  const report = String(reports.id);
  const evidence = scanEvidence(request, run.head_sha, scanRun, report, reports.digest, count);
  assert.equal(result.size_in_bytes, Buffer.byteLength(evidence));
  const digest = createHash('sha256').update(evidence).digest('hex');
  assert.equal(result.digest, `sha256:${digest}`, 'private verification digest mismatch');
  return { request, scanRun, report, count };
}

function main() {
  assert.ok(!process.env.GITHUB_ACTIONS && !process.env.CI, 'owner workstation only');
  assert.equal(process.argv.length, 7);
  const args = process.argv.slice(2, 6);
  const destination = process.argv[6];
  assert.ok(isAbsolute(destination), 'use a fresh absolute output path');
  assert.equal(runCommand('/usr/bin/git', ['rev-parse', 'HEAD']).toString().trim(), args[0]);
  assert.equal(
    runCommand('/usr/bin/git', ['status', '--porcelain']).length,
    0,
    'use a clean checkout',
  );
  const policy = JSON.parse(
    readFileSync(new URL('./image-risk-acceptances.json', import.meta.url)),
  );
  const inventory = inventoryHash(productionImages(), policy);
  const reviewed = readFileSync(join(root, workflow));
  const { request, scanRun, report, count } = reviewScan(args, inventory, reviewed, get);
  const key = signingKey(
    runCommand('/usr/bin/secret-tool', [
      'lookup',
      'application',
      'pto-calendar-private-scan',
      'account',
      'lhsalas',
    ]),
  );
  const status = signedStatus(request, scanRun, report, count, key);
  verifiedCount(request, status, publicKey());
  writeFileSync(destination, JSON.stringify(status), { flag: 'wx', mode: 0o600 });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch {
    // Subprocess diagnostics can include credential material.
    console.error(
      'No scan signed. Check the reviewed checkout, run, artifacts, key and unused output path.',
    );
    process.exitCode = 1;
  }
}
