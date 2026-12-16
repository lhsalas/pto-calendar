#!/usr/bin/env node
// Daemon-free, network-free regression suite for the OCI production release
// gate in .github/workflows/deploy-oci.yml. The real inline gate script is
// extracted from the workflow and driven with synthetic canonical GitHub REST
// fixtures; no live probe, no deployment, no secret and no daemon is used.
// The expected CI job and step names are derived from the real committed
// .github/workflows/ci.yml, not from duplicated constants.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import './oci-private-pulls.test.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const deployWorkflowPath = resolve(root, '.github/workflows/deploy-oci.yml');
const ciWorkflowPath = resolve(root, '.github/workflows/ci.yml');
const workflow = readFileSync(deployWorkflowPath, 'utf8');
const ci = readFileSync(ciWorkflowPath, 'utf8');

const OWNER = 'lhsalas';
const REPO = 'pto-calendar';
const FULL = `${OWNER}/${REPO}`;
const REPO_ID = 1281882910;
const WORKFLOW_ID = 303070139;
const ISSUE_ID = 6355669911;
const TAG = 'v2.0.7';
const TAG_REF = `refs/tags/${TAG}`;
const TAG_OBJECT = 'ff842533232a7f859df03c00b33e3a2c58505500';
const COMMIT = 'f7b02d56344f55bb55f0c3f649ef8878b19be936';
const RUN_ID = 39881940196;
const NEWER_RUN_ID = 39881940197;
const NEWER_RUN_NUMBER = 300;
const MASTER_RUN_ID = 39881685097;
const TRUSTED_SHA = '449bc97d9b49315767d5595faa729bd284a2b171';
const TRUSTED_TREE = '3100b30aab3956b78ffc51e039aae34000b44dcb';
const RELEASE_TREE = '58a7f541b5c07de5db8ef3db4bc5d9aa196f7a90';
const CI_BLOB = '4ecca0facb2b57d5548ca1e2fd3732c963ea7598';
const SECURITY_TREE = '84dc64d035067e693b6d5fbe97ce7e0054f54bad';
const TRIVY_BLOB = 'd3a4a9e21c27f9d5bd3b7ed9feddfb22b049b148';
const NVMRC_BLOB = 'd24adf64a0e5f07d9ad88170b671f4cf8313039e';
const NPMRC_BLOB = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4';
const SECRET_CONFIG_BLOB = '5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f7081';
const SECURITY_JOB = 'Security scan';

// The expected contract is read from the real committed CI workflow.
const ciJobNames = [...ci.matchAll(/^ {2}[a-z0-9-]+:\n {4}name: (.+)$/gm)].map((match) =>
  match[1].trim(),
);
const ciSecurityBlock = ci.split('\n  security:\n')[1].split('\n  e2e:\n')[0];
const ciSecurityStepNames = [...ciSecurityBlock.matchAll(/^ {6}- name: (.+)$/gm)].map((match) =>
  match[1].trim(),
);

// Whole-second timestamps derived from the current clock, so the fixture is
// always internally consistent and never depends on a frozen date.
const NOW = Math.floor(Date.now() / 1000) * 1000;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const ISSUE_CREATED_AT = iso(NOW - 7 * 86400 * 1000);
const ISSUE_CLOSED_AT = iso(NOW - 3600 * 1000);
const RUN_CREATED_AT = iso(NOW - 1800 * 1000);
const RUN_STARTED_AT = iso(NOW - 1800 * 1000);
const SECURITY_STARTED_AT = iso(NOW - 1700 * 1000);
const MASTER_ROW_AT = iso(NOW - 2400 * 1000);

function extractGateScript(text) {
  const after = text.split('\n      - name: Verify CI succeeded for this commit\n')[1];
  assert.ok(after, 'the gate step must be named "Verify CI succeeded for this commit"');
  const block = after.split('\n          script: |\n')[1];
  assert.ok(block, 'the gate step must carry an inline github-script block');
  const lines = [];
  for (const line of block.split('\n')) {
    if (/^ {6}- (?:name|uses|run|if|env|id|with)\b/.test(line)) break;
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(line)) break;
    lines.push(line);
  }
  const code = lines.join('\n');
  assert.ok(code.includes('core.setOutput'), 'the extracted gate script must be complete');
  return code;
}

function extractDeployCondition(text) {
  const block = text.split('\n  deploy:\n')[1];
  assert.ok(block, 'the deploy job must exist');
  const lines = block.split('\n');
  const start = lines.findIndex((line) => line === '    if: >-');
  assert.ok(start > -1, 'the deploy job must carry a folded job-level if condition');
  const parts = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '') continue;
    if (!/^ {6}\S/.test(line)) break;
    parts.push(line.trim());
  }
  return parts.join(' ');
}

const gateCode = extractGateScript(workflow);
const deployCondition = extractDeployCondition(workflow);
const gate = new (Object.getPrototypeOf(async () => {}).constructor)(
  'github',
  'context',
  'core',
  'process',
  gateCode,
);

const gateExpectedJobs = [
  ...(/const EXPECTED_JOBS = \[([\s\S]*?)\];/.exec(gateCode)?.[1] ?? '').matchAll(/'([^']+)'/g),
].map((match) => match[1]);
const gateSecuritySteps = [
  ...(/const REQUIRED_SECURITY_STEPS = \[([\s\S]*?)\];/.exec(gateCode)?.[1] ?? '').matchAll(
    /'([^']+)'/g,
  ),
].map((match) => match[1]);

// A model of the small GitHub expression subset the deploy condition uses, so
// a missing or prior-attempt output is proven to fail closed.
function resolveOperand(token, context) {
  const trimmed = token.trim();
  const format = /^format\('([^']*)',\s*(.+)\)$/.exec(trimmed);
  if (format) {
    const value = resolveOperand(format[2], context);
    return format[1].replace('{0}', value === null || value === undefined ? '' : String(value));
  }
  if (/^'.*'$/.test(trimmed)) return trimmed.slice(1, -1);
  let current = context;
  for (const part of trimmed.split('.')) {
    if (current === null || current === undefined) return null;
    current = current[part];
  }
  return current === undefined ? null : current;
}

function evaluateJobIf(condition, context) {
  return condition
    .split('&&')
    .map((clause) => clause.trim())
    .every((clause) => {
      const match = /^(\S+)\s*==\s*(.+)$/.exec(clause);
      assert.ok(match, `unsupported condition clause: ${clause}`);
      return resolveOperand(match[1], context) === resolveOperand(match[2], context);
    });
}

const step = (name, overrides = {}) => ({
  name,
  status: 'completed',
  conclusion: 'success',
  ...overrides,
});

function makeJob(name, overrides = {}) {
  return {
    name,
    status: 'completed',
    conclusion: 'success',
    run_id: RUN_ID,
    run_attempt: 1,
    head_sha: COMMIT,
    started_at: SECURITY_STARTED_AT,
    steps: [step('Set up job')],
    ...overrides,
  };
}

function makeSecurityJob(overrides = {}) {
  return makeJob(SECURITY_JOB, {
    steps: [
      step('Set up job'),
      ...gateSecuritySteps.map((name) => step(name)),
      // Real runs carry skipped post steps; only the required scan steps have
      // to succeed.
      step('Post Run actions/setup-node@v7', { conclusion: 'skipped' }),
    ],
    ...overrides,
  });
}

function makeJobs() {
  return ciJobNames.map((name) => (name === SECURITY_JOB ? makeSecurityJob() : makeJob(name)));
}

function makeRun(overrides = {}) {
  return {
    id: RUN_ID,
    workflow_id: WORKFLOW_ID,
    name: 'CI',
    path: '.github/workflows/ci.yml',
    event: 'push',
    // GitHub reports the short form for a real annotated tag push.
    head_branch: TAG,
    head_sha: COMMIT,
    run_attempt: 1,
    run_number: 299,
    status: 'completed',
    conclusion: 'success',
    repository: { id: REPO_ID },
    head_repository: { id: REPO_ID },
    created_at: RUN_CREATED_AT,
    run_started_at: RUN_STARTED_AT,
    ...overrides,
  };
}

function makeIssue(overrides = {}) {
  return {
    id: ISSUE_ID,
    number: 247,
    state: 'closed',
    state_reason: 'completed',
    closed_at: ISSUE_CLOSED_AT,
    created_at: ISSUE_CREATED_AT,
    html_url: `https://github.com/${FULL}/issues/247`,
    repository_url: `https://api.github.com/repos/${FULL}`,
    ...overrides,
  };
}

const blob = (path, sha) => ({ path, mode: '100644', type: 'blob', sha });
const tree = (path, sha) => ({ path, mode: '040000', type: 'tree', sha });
const BACKEND = '1'.repeat(40);
const FRONTEND = '2'.repeat(40);
const COMPOSE = '3'.repeat(40);
const privateNode = 'ghcr.io/lhsalas/pto-calendar-private-node:26-runtime@sha256:' + '4'.repeat(64);
const privateCaddy = 'ghcr.io/lhsalas/pto-calendar-private-caddy:2.11.9@sha256:' + '5'.repeat(64);

function makeTreeEntries(extra = []) {
  return [
    blob('.github/workflows/ci.yml', CI_BLOB),
    blob('backend/Dockerfile', BACKEND),
    blob('frontend/Dockerfile', FRONTEND),
    blob('docker-compose.prod.yml', COMPOSE),
    blob('.nvmrc', NVMRC_BLOB),
    blob('.trivyignore.yaml', TRIVY_BLOB),
    tree('infra/security', SECURITY_TREE),
    // A recursive listing also carries the subtree's own entries.
    blob('infra/security/audit.mjs', 'b'.repeat(40)),
    blob('infra/security/image-risk-acceptances.json', 'c'.repeat(40)),
    ...extra,
  ];
}

function makeState() {
  const run = makeRun();
  const masterRow = makeRun({
    id: MASTER_RUN_ID,
    run_number: 297,
    head_branch: 'master',
    created_at: MASTER_ROW_AT,
    run_started_at: MASTER_ROW_AT,
  });
  return {
    repository: { id: REPO_ID, full_name: FULL, default_branch: 'master' },
    workflow: { id: WORKFLOW_ID, name: 'CI', path: '.github/workflows/ci.yml', state: 'active' },
    tagRef: { ref: TAG_REF, object: { type: 'tag', sha: TAG_OBJECT } },
    tagObjects: {
      [TAG_OBJECT]: { sha: TAG_OBJECT, tag: TAG, object: { type: 'commit', sha: COMMIT } },
    },
    issue: makeIssue(),
    liveRuns: { [RUN_ID]: run, [MASTER_RUN_ID]: masterRow },
    history: null,
    jobs: makeJobs(),
    trustedTree: makeTreeEntries(),
    releaseTree: makeTreeEntries(),
    sources: {
      [BACKEND]: 'FROM node:26-alpine@sha256:' + '1'.repeat(64),
      [FRONTEND]: 'FROM ghcr.io/lhsalas/pto-calendar-nginx:1@sha256:' + '2'.repeat(64),
      [COMPOSE]: '    image: caddy:2-alpine@sha256:' + '3'.repeat(64),
    },
    failures: {},
    responders: {},
  };
}

function makeGithub(state, requests) {
  const call = (endpoint, params, responder) => {
    requests.push({ endpoint, params });
    if (state.failures[endpoint]) throw state.failures[endpoint];
    return { data: responder(params) };
  };
  const defaults = {
    'repos.get': () => state.repository,
    'git.getRef': () => state.tagRef,
    'git.getTag': ({ tag_sha }) => state.tagObjects[tag_sha] ?? null,
    'git.getBlob': ({ file_sha }) => {
      const bytes = Buffer.from(state.sources[file_sha]);
      return {
        sha: file_sha,
        size: bytes.length,
        encoding: 'base64',
        content: bytes.toString('base64') + '\n',
      };
    },
    'git.getCommit': ({ commit_sha }) => {
      if (commit_sha === TRUSTED_SHA) return { sha: TRUSTED_SHA, tree: { sha: TRUSTED_TREE } };
      if (commit_sha === COMMIT) return { sha: COMMIT, tree: { sha: RELEASE_TREE } };
      return null;
    },
    'git.getTree': ({ tree_sha }) => {
      if (tree_sha === TRUSTED_TREE) {
        return { sha: TRUSTED_TREE, truncated: false, tree: state.trustedTree };
      }
      if (tree_sha === RELEASE_TREE) {
        return { sha: RELEASE_TREE, truncated: false, tree: state.releaseTree };
      }
      return null;
    },
    'issues.get': () => state.issue,
    'actions.getWorkflow': () => state.workflow,
    'actions.getWorkflowRun': ({ run_id }) => state.liveRuns[run_id] ?? null,
    'actions.listWorkflowRuns': ({ page }) => {
      const all = state.history ?? Object.values(state.liveRuns);
      return { total_count: all.length, workflow_runs: page === 1 ? all : [] };
    },
    'actions.listJobsForWorkflowRunAttempt': ({ page }) => ({
      total_count: state.jobs.length,
      jobs: page === 1 ? state.jobs : [],
    }),
  };
  const respond = (endpoint) => state.responders[endpoint] ?? defaults[endpoint];
  return {
    rest: {
      repos: { get: (params) => call('repos.get', params, respond('repos.get')) },
      git: {
        getRef: (params) => call('git.getRef', params, respond('git.getRef')),
        getTag: (params) => call('git.getTag', params, respond('git.getTag')),
        getBlob: (params) => call('git.getBlob', params, respond('git.getBlob')),
        getCommit: (params) => call('git.getCommit', params, respond('git.getCommit')),
        getTree: (params) => call('git.getTree', params, respond('git.getTree')),
      },
      issues: { get: (params) => call('issues.get', params, respond('issues.get')) },
      actions: {
        getWorkflow: (params) =>
          call('actions.getWorkflow', params, respond('actions.getWorkflow')),
        getWorkflowRun: (params) =>
          call('actions.getWorkflowRun', params, respond('actions.getWorkflowRun')),
        listWorkflowRuns: (params) =>
          call('actions.listWorkflowRuns', params, respond('actions.listWorkflowRuns')),
        listJobsForWorkflowRunAttempt: (params) =>
          call(
            'actions.listJobsForWorkflowRunAttempt',
            params,
            respond('actions.listJobsForWorkflowRunAttempt'),
          ),
      },
    },
  };
}

function automaticPayload(overrides = {}) {
  return {
    workflow_run: {
      id: RUN_ID,
      run_attempt: 1,
      event: 'push',
      head_branch: TAG,
      head_sha: COMMIT,
      ...overrides,
    },
  };
}

async function runGate(state, options = {}) {
  const requests = [];
  const outputs = {};
  const failures = [];
  const notices = [];
  const core = {
    info: () => {},
    notice: (message) => notices.push(message),
    warning: () => {},
    setFailed: (message) => failures.push(message),
    setOutput: (key, value) => {
      outputs[key] = value;
    },
  };
  const context = {
    repo: options.repo ?? { owner: OWNER, repo: REPO },
    eventName: options.eventName ?? 'workflow_dispatch',
    payload: options.payload ?? {},
    ref: options.ref ?? 'refs/heads/master',
  };
  const env = {
    DISPATCH_REF: options.dispatchRef ?? TAG,
    DEPLOY_RUN_ATTEMPT: options.deployAttempt ?? '1',
    DEPLOY_WORKFLOW_SHA: options.workflowSha ?? TRUSTED_SHA,
  };
  await gate(makeGithub(state, requests), context, core, { env });
  return {
    requests,
    outputs,
    failures,
    notices,
    endpoints: requests.map((request) => request.endpoint),
  };
}

const automatic = (state, overrides = {}, options = {}) =>
  runGate(state, {
    eventName: 'workflow_run',
    payload: automaticPayload(overrides),
    ...options,
  });
const manual = (state, dispatchRef = TAG, options = {}) =>
  runGate(state, { eventName: 'workflow_dispatch', dispatchRef, ...options });

function assertAccepted(result, private_images = 'public') {
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.outputs, {
    accepted: 'true',
    tag_ref: TAG_REF,
    target_sha: COMMIT,
    private_images,
    gate_attempt: '1',
  });
}

function assertRejected(result, pattern) {
  assert.equal(result.failures.length, 1, JSON.stringify(result.failures));
  assert.equal(result.outputs.accepted, undefined, 'a rejected gate must not accept');
  assert.equal(result.outputs.tag_ref, undefined);
  assert.equal(result.outputs.target_sha, undefined);
  assert.equal(result.outputs.private_images, undefined);
  if (pattern) assert.match(result.failures[0], pattern);
}

function assertIgnored(result, pattern) {
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.outputs, { accepted: 'false', gate_attempt: '1' });
  if (pattern)
    assert.ok(
      result.notices.some((notice) => pattern.test(notice)),
      result.notices,
    );
}

const verifyBlock = workflow.split('\n  verify:\n')[1].split('\n  deploy:\n')[0];
const deployBlock = workflow.split('\n  deploy:\n')[1];

// ------------------------------------------------------- real CI contract ----

test('the gate contract is tied to the real committed CI workflow', () => {
  assert.equal(ciJobNames.length, 12, 'the real CI workflow must still define twelve jobs');
  assert.deepEqual([...gateExpectedJobs].sort(), [...ciJobNames].sort());
  assert.deepEqual(
    [...gateSecuritySteps].sort(),
    [
      'Audit the locked npm dependency graphs',
      'Require conclusive scan routing',
      'Scan the pinned production base images',
    ].sort(),
  );
  for (const name of gateSecuritySteps) {
    assert.ok(ciSecurityStepNames.includes(name), `the real security job must define '${name}'`);
  }
  // The trusted CI only pushes to master and the configured release tags, so a
  // release run can only come from that trigger.
  assert.match(ci, /^ {2}push:\n {4}branches: \[master\]\n {4}tags: \['v\*\.\*\.\*'\]$/m);
  assert.match(ci, /^on:\n {2}pull_request:$/m);
  assert.match(ci, /^ {2}schedule:$/m);
});

// ---------------------------------------------------------------- wiring ----

test('the gate is the single verifier and runs before the production environment', () => {
  assert.ok(verifyBlock, 'the verify job must exist');
  assert.match(deployBlock, /^ {4}needs: verify$/m);
  assert.match(deployBlock, /^ {4}environment: production$/m);
  assert.equal((workflow.match(/uses: actions\/github-script@/g) ?? []).length, 1);
  assert.equal((workflow.match(/listForRef|checks\.listFor/g) ?? []).length, 0);
});

test('the gate job receives no production secret, environment or candidate code', () => {
  assert.doesNotMatch(verifyBlock, /secrets\./);
  assert.doesNotMatch(verifyBlock, /environment:/);
  assert.doesNotMatch(verifyBlock, /actions\/checkout/);
  assert.doesNotMatch(verifyBlock, /^ {8}run:/m);
  assert.equal((verifyBlock.match(/^ {8}uses: /gm) ?? []).length, 1);
  assert.match(verifyBlock, /^ {8}uses: actions\/github-script@[0-9a-f]{40}(?: # .*)?$/m);
  assert.match(deployBlock, /OCI_SSH_HOST: \$\{\{ secrets\.OCI_SSH_HOST \}\}/);
  assert.match(deployBlock, /OCI_SSH_PRIVATE_KEY: \$\{\{ secrets\.OCI_SSH_PRIVATE_KEY \}\}/);
  assert.match(deployBlock, /OCI_KNOWN_HOSTS: \$\{\{ secrets\.OCI_KNOWN_HOSTS \}\}/);
});

test('the gate declares the deploy attempt and the trusted workflow snapshot', () => {
  assert.match(verifyBlock, /^ {10}DEPLOY_RUN_ATTEMPT: \$\{\{ github\.run_attempt \}\}$/m);
  assert.match(verifyBlock, /^ {10}DEPLOY_WORKFLOW_SHA: \$\{\{ github\.workflow_sha \}\}$/m);
  assert.match(verifyBlock, /^ {6}gate_attempt: \$\{\{ steps\.gate\.outputs\.gate_attempt \}\}$/m);
  // The deploy job condition must bind the outputs to this deploy attempt and
  // is evaluated at job level, before the production environment.
  assert.match(deployCondition, /needs\.verify\.outputs\.accepted == 'true'/);
  assert.match(
    deployCondition,
    /needs\.verify\.outputs\.gate_attempt == format\('\{0\}', github\.run_attempt\)/,
  );
  assert.match(deployCondition, /vars\.OCI_PRODUCTION_DEPLOY_ENABLED == 'true'/);
  const conditionIndex = deployBlock.indexOf('    if: >-');
  const environmentIndex = deployBlock.indexOf('    environment: production');
  assert.ok(conditionIndex > -1 && conditionIndex < environmentIndex);
});

test('the deploy job condition fails closed for missing or prior-attempt outputs', () => {
  const context = (outputs, runAttempt = 2, flag = 'true') => ({
    needs: { verify: { outputs } },
    github: { run_attempt: runAttempt },
    vars: { OCI_PRODUCTION_DEPLOY_ENABLED: flag },
  });
  assert.equal(
    evaluateJobIf(deployCondition, context({ accepted: 'true', gate_attempt: '2' })),
    true,
  );
  for (const [label, outputs] of [
    ['no outputs at all', {}],
    ['missing gate_attempt', { accepted: 'true' }],
    ['missing accepted', { gate_attempt: '2' }],
    ['prior attempt output', { accepted: 'true', gate_attempt: '1' }],
    ['future attempt output', { accepted: 'true', gate_attempt: '3' }],
    ['explicitly not accepted', { accepted: 'false', gate_attempt: '2' }],
    ['empty gate_attempt', { accepted: 'true', gate_attempt: '' }],
  ]) {
    assert.equal(evaluateJobIf(deployCondition, context(outputs)), false, label);
  }
  assert.equal(
    evaluateJobIf(deployCondition, context({ accepted: 'true', gate_attempt: '2' }, 2, 'false')),
    false,
    'the production-enabled guard must still apply',
  );
});

test('the gate grants no write permission and every action ref is immutable', () => {
  const permissionLines = workflow
    .split('\n')
    .filter((line) => /^ {4,6}[a-z-]+: (?:read|write|none)$/.test(line));
  assert.ok(permissionLines.length > 0);
  for (const line of permissionLines) {
    assert.doesNotMatch(line, /: write$/, `unexpected write permission: ${line}`);
  }
  assert.match(verifyBlock, /^ {6}issues: read$/m);
  assert.match(verifyBlock, /^ {6}contents: read$/m);
  assert.match(verifyBlock, /^ {6}id-token: none$/m);
  assert.match(deployBlock, /^ {4}permissions: \{\}$/m);
  for (const [, ref] of workflow.matchAll(/uses:\s+[^\s#]+@([^\s#]+)/g)) {
    assert.match(ref, /^[0-9a-f]{40}$/, `mutable action reference: ${ref}`);
  }
});

test('a non-push upstream event is ignored before the upstream conclusion is inspected', () => {
  const mainFlow = gateCode.slice(gateCode.indexOf('const eventName = context.eventName;'));
  const order = (needle) => mainFlow.indexOf(needle);
  const eventGuard = order("if (upstream.event !== 'push')");
  const tagGuard = order('if (!isReleaseTag(shortTag))');
  const tagResolve = order('await resolveTagCommit(tagRef, shortTag)');
  const finding = order('await verifyFindingClosed()');
  const select = order('await select(workflow, shortTag, targetSha)');
  for (const index of [eventGuard, tagGuard, tagResolve, finding, select]) {
    assert.ok(index > -1, 'the main flow must keep its ordering anchors');
  }
  assert.ok(eventGuard < tagResolve && tagGuard < tagResolve);
  assert.ok(eventGuard < finding && tagGuard < finding);
  assert.ok(eventGuard < select && tagGuard < select);
});

test('the gate never polls and never reads the aggregate check-run list', () => {
  assert.doesNotMatch(gateCode, /setTimeout|sleep\(|listForRef|check_runs/);
  assert.match(gateCode, /github\.rest\.actions\.listJobsForWorkflowRunAttempt/);
  assert.match(gateCode, /github\.rest\.actions\.listWorkflowRuns/);
  assert.match(gateCode, /github\.rest\.git\.getRef/);
  assert.match(gateCode, /github\.rest\.git\.getCommit/);
  assert.match(gateCode, /github\.rest\.git\.getTree/);
  assert.match(gateCode, /github\.rest\.issues\.get/);
});

test('the deploy workflow keeps its existing production guards', () => {
  for (const required of [
    'workflows: [CI]',
    'workflow_dispatch:',
    'OCI_PRODUCTION_DEPLOY_ENABLED',
    'OCI_KNOWN_HOSTS',
    'OCI_SSH_HOST',
    'OCI_SSH_PRIVATE_KEY',
    'Verify CI succeeded for this commit',
    'StrictHostKeyChecking=yes',
    'environment: production',
    'production-deploy-oci',
    'id-token: none',
    '/opt/pto-calendar/infra/deploy/deploy.sh',
    '@${OCI_SSH_HOST}',
  ]) {
    assert.ok(workflow.includes(required), `missing guard: ${required}`);
  }
  assert.doesNotMatch(workflow, /^ {2}push:/m);
  assert.doesNotMatch(workflow, /tags: \[/);
  assert.ok(!workflow.includes('@${OCI_HOST}"'));
  // The host script only accepts [A-Za-z0-9._/-] and rejects '..'.
  assert.ok(deployBlock.includes('=~ ^refs/tags/v[0-9]+'));
  assert.ok(deployBlock.includes('"${TARGET_REF}" == *..*'));
  assert.ok(!deployBlock.includes('(\\+[0-9A-Za-z.-]+)?'));
});

// ------------------------------------------------------------ acceptance ----

test('private pulls use the release blobs and only the two approved digest-pinned packages', async () => {
  const state = makeState();
  state.trustedTree = state.trustedTree.map((entry) =>
    entry.sha === BACKEND ? blob(entry.path, 'd'.repeat(40)) : entry,
  );
  state.sources[BACKEND] = `FROM ${privateNode} AS runtime\nFROM ${privateNode} AS other`;
  state.sources[COMPOSE] = `    image: '${privateCaddy}' # pinned`;
  const result = await automatic(state);
  assertAccepted(result, `${privateCaddy} ${privateNode}`);
  assert.deepEqual(
    result.requests
      .filter(({ endpoint }) => endpoint === 'git.getBlob')
      .map(({ params }) => params.file_sha),
    [BACKEND, FRONTEND, COMPOSE],
  );
  state.sources[COMPOSE] = `image: caddy:2-alpine@sha256:${'4'.repeat(64)} # ${privateCaddy}`;
  assertAccepted(await manual(state), privateNode);
  const frontend = makeState();
  frontend.sources[FRONTEND] = `FROM --platform=linux/arm64 ${privateNode} AS build`;
  assertAccepted(await manual(frontend), privateNode);
  for (const line of [`image: ${privateCaddy}`, `image: "${privateCaddy}"`]) {
    frontend.sources[COMPOSE] = line;
    assertAccepted(await manual(frontend), `${privateCaddy} ${privateNode}`);
  }
});

test('incomplete or untrusted image sources fail before any credential decision', async () => {
  const state = makeState();
  state.releaseTree = state.releaseTree.filter(({ sha }) => sha !== COMPOSE);
  assertRejected(await manual(state), /invalid image source/);
  const symlink = makeState();
  symlink.releaseTree.find(({ sha }) => sha === FRONTEND).mode = '120000';
  assertRejected(await manual(symlink), /invalid image source 'frontend\/Dockerfile'/);
  for (const bad of [
    { size: 0, content: '' },
    { sha: '9'.repeat(40) },
    { encoding: 'utf8' },
    { size: 19 },
    { content: 'aA==!' },
  ]) {
    const fixture = makeState();
    fixture.responders['git.getBlob'] = ({ file_sha }) => ({
      sha: file_sha,
      encoding: 'base64',
      size: 1,
      content: 'aA==',
      ...bad,
    });
    assertRejected(await manual(fixture), /[Ii]mage source/);
  }
  for (const ref of [
    privateNode.split('@')[0],
    privateNode.replace('-node:', '-other:'),
    privateNode + ' extra',
  ]) {
    const fixture = makeState();
    fixture.sources[BACKEND] = `FROM ${ref}`;
    assertRejected(await manual(fixture), /Unsupported private image/);
  }
  for (const line of [
    `image: "${privateCaddy}'`,
    `image: ${privateCaddy} extra`,
    `build: ${privateCaddy}`,
  ]) {
    const fixture = makeState();
    fixture.sources[COMPOSE] = line;
    assertRejected(await manual(fixture), /Unsupported private image/);
  }
});

test('automatic route accepts an annotated release-tag push run', async () => {
  const result = await automatic(makeState());
  assertAccepted(result);
  const jobCall = result.requests.find(
    (request) => request.endpoint === 'actions.listJobsForWorkflowRunAttempt',
  );
  assert.deepEqual(jobCall.params, {
    owner: OWNER,
    repo: REPO,
    run_id: RUN_ID,
    attempt_number: 1,
    per_page: 100,
    page: 1,
  });
  // The Git API takes the short 'tags/<tag>' form and must answer with the
  // canonical full ref.
  const refCall = result.requests.find((request) => request.endpoint === 'git.getRef');
  assert.equal(refCall.params.ref, `tags/${TAG}`);
  const issueCall = result.requests.find((request) => request.endpoint === 'issues.get');
  assert.equal(issueCall.params.issue_number, 247);
  const treeCall = result.requests.find((request) => request.endpoint === 'git.getTree');
  assert.equal(treeCall.params.recursive, '1');
});

test('automatic route accepts a qualified refs/tags head_branch', async () => {
  const state = makeState();
  state.liveRuns[RUN_ID].head_branch = TAG_REF;
  assertAccepted(await automatic(state, { head_branch: TAG_REF }));
});

test('manual route accepts the short tag form', async () => {
  const result = await manual(makeState(), TAG);
  assertAccepted(result);
  const listCall = result.requests.find(
    (request) => request.endpoint === 'actions.listWorkflowRuns',
  );
  assert.deepEqual(listCall.params, {
    owner: OWNER,
    repo: REPO,
    workflow_id: WORKFLOW_ID,
    event: 'push',
    head_sha: COMMIT,
    per_page: 100,
    page: 1,
  });
});

test('manual route accepts refs/tags/<tag> and canonicalizes it to the full ref', async () => {
  assertAccepted(await manual(makeState(), TAG_REF));
});

test('manual route accepts a lightweight tag', async () => {
  const state = makeState();
  state.tagRef = { ref: TAG_REF, object: { type: 'commit', sha: COMMIT } };
  const result = await manual(state);
  assertAccepted(result);
  assert.ok(!result.endpoints.includes('git.getTag'), 'a lightweight tag needs no peel');
});

test('the gate re-reads the tag, the run and the finding before accepting', async () => {
  const result = await automatic(makeState());
  assertAccepted(result);
  assert.equal(result.endpoints.filter((name) => name === 'git.getRef').length, 2);
  assert.equal(result.endpoints.filter((name) => name === 'issues.get').length, 2);
  assert.equal(result.endpoints.filter((name) => name === 'actions.listWorkflowRuns').length, 2);
});

test('a genuine unrelated master push row for the same commit is ignored', async () => {
  const state = makeState();
  state.history = [
    makeRun(),
    makeRun({
      id: MASTER_RUN_ID,
      run_number: 297,
      head_branch: 'master',
      created_at: MASTER_ROW_AT,
      run_started_at: MASTER_ROW_AT,
    }),
  ];
  assertAccepted(await manual(state));
});

test('a genuine unrelated other-tag row for the same commit is ignored', async () => {
  const state = makeState();
  state.history = [
    makeRun(),
    makeRun({
      id: MASTER_RUN_ID,
      run_number: 297,
      head_branch: 'v2.0.6',
      created_at: MASTER_ROW_AT,
      run_started_at: MASTER_ROW_AT,
    }),
  ];
  assertAccepted(await manual(state));
});

test('an extra well-formed optional job does not block acceptance', async () => {
  const state = makeState();
  state.jobs = [...state.jobs, makeJob('Optional extra')];
  assertAccepted(await manual(state));
});

// ---------------------------------------------------------------- ignore ----

for (const [label, upstream] of [
  ['pull_request', { event: 'pull_request', head_branch: 'feat/x' }],
  ['schedule', { event: 'schedule', head_branch: 'master' }],
  ['pull_request_target', { event: 'pull_request_target', head_branch: 'feat/x' }],
]) {
  test(`automatic route ignores a ${label} upstream run without reading any evidence`, async () => {
    const state = makeState();
    state.liveRuns[RUN_ID] = makeRun({ event: label, conclusion: 'failure' });
    const result = await automatic(state, upstream);
    assertIgnored(result, /ignoring it/);
    assert.deepEqual(result.endpoints, ['repos.get']);
  });
}

test('automatic route ignores a master push even when its conclusion is a failure', async () => {
  const state = makeState();
  state.liveRuns[RUN_ID] = makeRun({ head_branch: 'master', conclusion: 'failure' });
  const result = await automatic(state, { head_branch: 'master' });
  assertIgnored(result, /only v-prefixed semver release tag pushes are deployable/);
  assert.deepEqual(result.endpoints, ['repos.get']);
});

for (const [label, headBranch] of [
  ['a non-semver tag', 'v1.2'],
  ['a four-part tag', 'v1.2.3.4'],
  ['an unprefixed tag', '1.2.3'],
  ['a build-metadata tag the host script rejects', 'v2.0.7+build.5'],
  ['a doubled-dot tag the host script rejects', 'v2.0.7-rc..1'],
  ['a branch that looks like a tag but is qualified as a branch', 'refs/heads/v2.0.7'],
]) {
  test(`automatic route ignores ${label}`, async () => {
    const state = makeState();
    state.liveRuns[RUN_ID] = makeRun({ head_branch: headBranch });
    const result = await automatic(state, { head_branch: headBranch });
    assertIgnored(result, /ignoring it/);
    assert.deepEqual(result.endpoints, ['repos.get']);
  });
}

// ------------------------------------------------------- manual ref input ----

for (const dispatchRef of [
  'master',
  COMMIT,
  'refs/heads/v2.0.7',
  'refs/heads/master',
  'v1.2',
  '1.2.3',
  'V2.0.7',
  '',
  '   ',
  'v2.0 .7',
  'refs/tags/refs/tags/v2.0.7',
  'tags/v2.0.7',
  'v2.0.7+build.5',
  'v2.0.7-rc..1',
  '-v2.0.7',
  'v2.0.7;rm -rf /',
]) {
  test(`manual route rejects the dispatch ref ${JSON.stringify(dispatchRef)}`, async () => {
    const result = await manual(makeState(), dispatchRef);
    assertRejected(result, /dispatch ref/);
    assert.deepEqual(result.endpoints, ['repos.get']);
  });
}

// --------------------------------------------------------- tag resolution ----

test('the gate rejects a ref response that is not the canonical full tag ref', async () => {
  const state = makeState();
  state.tagRef = { ref: TAG, object: { type: 'tag', sha: TAG_OBJECT } };
  assertRejected(await manual(state), /instead of the canonical/);
});

test('the gate rejects an annotated tag object with another name', async () => {
  const state = makeState();
  state.tagObjects[TAG_OBJECT] = {
    sha: TAG_OBJECT,
    tag: 'v9.9.9',
    object: { type: 'commit', sha: COMMIT },
  };
  assertRejected(await manual(state), /instead of 'v2\.0\.7'/);
});

test('the gate rejects a tag that resolves to a non-commit object', async () => {
  const state = makeState();
  state.tagObjects[TAG_OBJECT] = {
    sha: TAG_OBJECT,
    tag: TAG,
    object: { type: 'tree', sha: COMMIT },
  };
  assertRejected(await manual(state), /unsupported 'tree' object/);
});

test('the gate rejects a non-canonical object id', async () => {
  const state = makeState();
  state.tagRef = { ref: TAG_REF, object: { type: 'commit', sha: COMMIT.toUpperCase() } };
  assertRejected(await manual(state), /canonical 40-character object id/);
});

test('the gate bounds the annotated-tag peel depth', async () => {
  const state = makeState();
  const chain = Array.from({ length: 8 }, (_, index) => `${index}`.repeat(40));
  state.tagRef = { ref: TAG_REF, object: { type: 'tag', sha: chain[0] } };
  for (let index = 0; index < chain.length - 1; index += 1) {
    state.tagObjects[chain[index]] = {
      sha: chain[index],
      tag: TAG,
      object: { type: 'tag', sha: chain[index + 1] },
    };
  }
  state.tagObjects[chain.at(-1)] = {
    sha: chain.at(-1),
    tag: TAG,
    object: { type: 'commit', sha: COMMIT },
  };
  assertRejected(await manual(state), /bounded annotated-tag peel depth/);
});

test('the gate rejects a tag that moved while the gate was running', async () => {
  const state = makeState();
  const moved = { ref: TAG_REF, object: { type: 'commit', sha: 'a'.repeat(40) } };
  let calls = 0;
  state.responders['git.getRef'] = () => {
    calls += 1;
    return calls === 1 ? state.tagRef : moved;
  };
  assertRejected(await manual(state), /moved while the release gate was running/);
});

// --------------------------------------------------- trusted snapshot bind ----

test('a release whose CI definition differs from the trusted snapshot cannot deploy', async () => {
  // A branch called vX.Y.Z with the same commit is indistinguishable from the
  // short head_branch form, so the CI definition itself must match.
  const state = makeState();
  state.releaseTree = makeTreeEntries().map((entry) =>
    entry.path === '.github/workflows/ci.yml' ? blob(entry.path, 'd'.repeat(40)) : entry,
  );
  assertRejected(
    await automatic(state),
    /'\.github\/workflows\/ci\.yml' object .* differs from the trusted default-branch snapshot/,
  );
});

for (const [label, path, replacement] of [
  ['scanner code and acceptance policy', 'infra/security', tree('infra/security', 'e'.repeat(40))],
  ['the Trivy exception scope', '.trivyignore.yaml', blob('.trivyignore.yaml', 'f'.repeat(40))],
  ['the Node.js runtime baseline', '.nvmrc', blob('.nvmrc', '0'.repeat(40))],
]) {
  test(`a release whose ${label} differs from the trusted snapshot cannot deploy`, async () => {
    const state = makeState();
    state.releaseTree = makeTreeEntries().map((entry) =>
      entry.path === path ? replacement : entry,
    );
    assertRejected(await manual(state), new RegExp(`'${RegExp.escape(path)}' object .* differs`));
  });
}

test('a release that adds a repository .npmrc the trusted snapshot lacks cannot deploy', async () => {
  const state = makeState();
  state.releaseTree = makeTreeEntries([blob('.npmrc', NPMRC_BLOB)]);
  assertRejected(
    await manual(state),
    /adds '\.npmrc', which is absent from the trusted default-branch snapshot/,
  );
});

// Trivy 0.76.2 defaults --secret-config to 'trivy-secret.yaml' in the scan
// working directory, and the scanner runs from the repository root, so the root
// file is bound by presence and regular blob identity exactly like .npmrc.
test('the committed tree carries no root trivy-secret.yaml', () => {
  assert.equal(existsSync(resolve(root, 'trivy-secret.yaml')), false);
});

test('a release and trusted snapshot that both lack trivy-secret.yaml deploy', async () => {
  const state = makeState();
  assert.ok(!state.trustedTree.some((entry) => entry.path === 'trivy-secret.yaml'));
  assert.ok(!state.releaseTree.some((entry) => entry.path === 'trivy-secret.yaml'));
  assertAccepted(await manual(state));
});

test('a known equal regular trivy-secret.yaml in both trees deploys', async () => {
  const state = makeState();
  const secret = blob('trivy-secret.yaml', SECRET_CONFIG_BLOB);
  state.trustedTree = makeTreeEntries([secret]);
  state.releaseTree = makeTreeEntries([secret]);
  assertAccepted(await manual(state));
});

test('a release that adds a root trivy-secret.yaml the trusted snapshot lacks cannot deploy', async () => {
  const state = makeState();
  state.releaseTree = makeTreeEntries([blob('trivy-secret.yaml', SECRET_CONFIG_BLOB)]);
  assertRejected(
    await manual(state),
    /adds 'trivy-secret\.yaml', which is absent from the trusted default-branch snapshot/,
  );
});

test('a release that drops a trusted root trivy-secret.yaml cannot deploy', async () => {
  const state = makeState();
  state.trustedTree = makeTreeEntries([blob('trivy-secret.yaml', SECRET_CONFIG_BLOB)]);
  assertRejected(
    await manual(state),
    /is missing 'trivy-secret\.yaml', which the trusted default-branch snapshot carries/,
  );
});

test('a release whose root trivy-secret.yaml differs from the trusted snapshot cannot deploy', async () => {
  const state = makeState();
  state.trustedTree = makeTreeEntries([blob('trivy-secret.yaml', SECRET_CONFIG_BLOB)]);
  state.releaseTree = makeTreeEntries([blob('trivy-secret.yaml', '9'.repeat(40))]);
  assertRejected(await manual(state), /'trivy-secret\.yaml' object .* differs/);
});

test('a root trivy-secret.yaml that is not a regular blob cannot deploy', async () => {
  for (const [label, entry] of [
    ['a tree', tree('trivy-secret.yaml', SECRET_CONFIG_BLOB)],
    [
      'an executable blob',
      { path: 'trivy-secret.yaml', mode: '100755', type: 'blob', sha: SECRET_CONFIG_BLOB },
    ],
    [
      'a symlink',
      { path: 'trivy-secret.yaml', mode: '120000', type: 'blob', sha: SECRET_CONFIG_BLOB },
    ],
  ]) {
    const state = makeState();
    const entries = makeTreeEntries();
    state.trustedTree = [...entries, entry];
    state.releaseTree = [...entries, entry];
    assertRejected(await manual(state), /reports 'trivy-secret\.yaml' as /, label);
  }
});

test('a release that drops a required snapshot object cannot deploy', async () => {
  const state = makeState();
  state.releaseTree = makeTreeEntries().filter((entry) => entry.path !== '.nvmrc');
  assertRejected(await manual(state), /is missing the required object '\.nvmrc'/);
});

test('a trusted snapshot that lacks a required object fails closed', async () => {
  const state = makeState();
  state.trustedTree = makeTreeEntries().filter((entry) => entry.path !== 'infra/security');
  assertRejected(
    await manual(state),
    /trusted default-branch workflow snapshot is missing the required object 'infra\/security'/,
  );
});

test('the gate rejects malformed or incomplete snapshot evidence', async () => {
  const cases = [
    [
      'a truncated trusted tree',
      (state) => {
        state.responders['git.getTree'] = ({ tree_sha }) => ({
          sha: tree_sha,
          truncated: true,
          tree: state.trustedTree,
        });
      },
      /is truncated/,
    ],
    [
      'a tree response for another object',
      (state) => {
        state.responders['git.getTree'] = () => ({
          sha: 'a'.repeat(40),
          truncated: false,
          tree: state.trustedTree,
        });
      },
      /does not report/,
    ],
    [
      'a malformed tree entry',
      (state) => {
        state.trustedTree = [...state.trustedTree, { path: 'x', mode: '100644', type: 'blob' }];
      },
      /malformed entry/,
    ],
    [
      'a duplicated tree entry',
      (state) => {
        state.trustedTree = [...state.trustedTree, blob('.nvmrc', NVMRC_BLOB)];
      },
      /lists '\.nvmrc' more than once/,
    ],
    [
      'a file reported as a tree',
      (state) => {
        state.releaseTree = makeTreeEntries().map((entry) =>
          entry.path === '.nvmrc' ? tree('.nvmrc', NVMRC_BLOB) : entry,
        );
      },
      /instead of blob\/100644/,
    ],
    [
      'a subtree reported as a blob',
      (state) => {
        state.releaseTree = makeTreeEntries().map((entry) =>
          entry.path === 'infra/security' ? blob('infra/security', SECURITY_TREE) : entry,
        );
      },
      /instead of tree\/040000/,
    ],
    [
      'a commit response for another commit',
      (state) => {
        state.responders['git.getCommit'] = () => ({
          sha: 'b'.repeat(40),
          tree: { sha: RELEASE_TREE },
        });
      },
      /does not report the commit/,
    ],
    [
      'a commit without a canonical tree',
      (state) => {
        state.responders['git.getCommit'] = ({ commit_sha }) => ({
          sha: commit_sha,
          tree: { sha: 'not-a-sha' },
        });
      },
      /canonical tree object/,
    ],
    [
      'a malformed tree listing',
      (state) => {
        state.responders['git.getTree'] = () => ({
          sha: TRUSTED_TREE,
          truncated: false,
          tree: 'nope',
        });
      },
      /malformed listing/,
    ],
  ];
  for (const [label, mutate, pattern] of cases) {
    const state = makeState();
    mutate(state);
    assertRejected(await manual(state), pattern);
  }
});

test('the gate rejects a malformed trusted workflow snapshot commit', async () => {
  for (const workflowSha of ['', 'master', 'ABCDEF', 'a'.repeat(39)]) {
    const result = await manual(makeState(), TAG, { workflowSha });
    assertRejected(
      result,
      /trusted default-branch workflow snapshot commit is missing or malformed/,
    );
    assert.deepEqual(result.endpoints, []);
  }
});

// ------------------------------------------------------------- issue #247 ----

for (const [label, overrides, pattern] of [
  ['an open issue', { state: 'open', state_reason: 'reopened', closed_at: null }, /is 'open'/],
  ['an issue closed as not planned', { state_reason: 'not_planned' }, /instead of 'completed'/],
  ['an issue without a state reason', { state_reason: null }, /instead of 'completed'/],
  ['an issue with a reopened reason', { state_reason: 'reopened' }, /instead of 'completed'/],
  ['another immutable issue id', { id: ISSUE_ID + 1 }, /not the tracked immutable issue/],
  ['another issue number', { number: 248 }, /not the tracked immutable issue/],
  [
    'an issue from another repository',
    { repository_url: 'https://api.github.com/repos/fork/pto-calendar' },
    /does not belong to/,
  ],
  [
    'an issue with another canonical url',
    { html_url: `https://github.com/${FULL}/issues/248` },
    /does not belong to/,
  ],
  ['a pull request', { pull_request: { url: 'x' } }, /resolved to a pull request/],
  ['a missing closure timestamp', { closed_at: null }, /no canonical closure/],
  ['a malformed closure timestamp', { closed_at: '2026-12-01 00:00:00' }, /no canonical closure/],
  [
    'a closure timestamp with milliseconds',
    { closed_at: `${ISSUE_CLOSED_AT.slice(0, -1)}.500Z` },
    /no canonical closure/,
  ],
  ['a future closure timestamp', { closed_at: iso(NOW + 3600 * 1000) }, /not in the past/],
  [
    'a closure that predates its own issuance',
    { created_at: iso(NOW - 60 * 1000), closed_at: iso(NOW - 3600 * 1000) },
    /predates its own issuance/,
  ],
]) {
  test(`the gate rejects ${label}`, async () => {
    const state = makeState();
    state.issue = makeIssue(overrides);
    assertRejected(await manual(state), pattern);
  });
}

test('the gate rejects a finding that changed while the gate was running', async () => {
  const state = makeState();
  let calls = 0;
  state.responders['issues.get'] = () => {
    calls += 1;
    return calls === 1
      ? makeIssue()
      : makeIssue({ state: 'open', state_reason: 'reopened', closed_at: null });
  };
  assertRejected(await manual(state), /is 'open'/);
});

test('the gate rejects a finding that was closed again while the gate was running', async () => {
  const state = makeState();
  let calls = 0;
  state.responders['issues.get'] = () => {
    calls += 1;
    return makeIssue({ closed_at: calls === 1 ? ISSUE_CLOSED_AT : iso(NOW - 600 * 1000) });
  };
  assertRejected(await manual(state), /changed while the release gate was running/);
});

// ------------------------------------------------------------- chronology ----

test('the finding must be closed strictly before the chosen attempt started', async () => {
  const state = makeState();
  // Same-second equality is not evidence.
  state.issue = makeIssue({ closed_at: RUN_STARTED_AT });
  assertRejected(await manual(state), /not closed strictly before CI run/);

  const after = makeState();
  after.issue = makeIssue({ closed_at: iso(NOW - 60 * 1000) });
  assertRejected(await manual(after), /not closed strictly before CI run/);
});

test('the chosen attempt must not report a creation time after its start', async () => {
  const state = makeState();
  const run = makeRun({ created_at: iso(NOW - 1700 * 1000) });
  state.liveRuns[RUN_ID] = run;
  state.history = [run];
  assertRejected(await manual(state), /creation time later than its own start time/);
});

test('the security job must not have started before its own attempt', async () => {
  const state = makeState();
  state.jobs = state.jobs.map((job) =>
    job.name === SECURITY_JOB ? { ...job, started_at: iso(NOW - 2400 * 1000) } : job,
  );
  assertRejected(await manual(state), /started before its own CI attempt started/);
});

// ----------------------------------------------------------- run identity ----

test('the gate rejects a triggering payload without a usable run id or attempt', async () => {
  for (const overrides of [
    { id: 'not-a-number' },
    { id: 0 },
    { run_attempt: 0 },
    { run_attempt: null },
  ]) {
    assertRejected(await automatic(makeState(), overrides), /workflow_run payload/);
  }
});

test('the gate rejects a triggering payload that built another commit', async () => {
  assertRejected(
    await automatic(makeState(), { head_sha: 'b'.repeat(40) }),
    /instead of 'f7b02d56344f55bb55f0c3f649ef8878b19be936'/,
  );
});

// A valid history candidate whose live run is no longer bound to the exact
// trusted workflow, repository, tag, commit, attempt and timestamps.
for (const [label, overrides, pattern] of [
  ['a run with another workflow name', { name: 'Release' }, /not the canonical CI workflow/],
  [
    'a run with another workflow path',
    { path: '.github/workflows/other.yml' },
    /not the canonical CI workflow/,
  ],
  ['a run from another head repository', { head_repository: { id: 1 } }, /head repository/],
  ['a run without a head repository', { head_repository: null }, /head repository/],
  ['a run that built another commit', { head_sha: 'c'.repeat(40) }, /instead of/],
  ['a run for another tag', { head_branch: 'v2.0.6' }, /instead of the release tag/],
  ['a run without a usable attempt', { run_attempt: 0 }, /usable attempt number/],
  ['a run without a usable run number', { run_number: 0 }, /usable run number/],
  [
    'a run without canonical timestamps',
    { run_started_at: 'soon' },
    /canonical creation and start/,
  ],
  ['a run that is still queued', { status: 'queued' }, /instead of 'completed'/],
  ['a run that is in progress', { status: 'in_progress' }, /instead of 'completed'/],
  ['a failed run', { conclusion: 'failure' }, /concluded 'failure'/],
  ['a cancelled run', { conclusion: 'cancelled' }, /concluded 'cancelled'/],
  ['a skipped run', { conclusion: 'skipped' }, /concluded 'skipped'/],
]) {
  test(`the gate rejects ${label}`, async () => {
    const state = makeState();
    state.history = [makeRun()];
    state.liveRuns = { [RUN_ID]: makeRun(overrides) };
    assertRejected(await manual(state), pattern);
  });
}

// A scoped history entry that cannot be validated must fail closed instead of
// being dropped.
for (const [label, overrides, pattern] of [
  ['a history entry triggered by another event', { event: 'pull_request' }, /cannot be validated/],
  ['a history entry of another workflow id', { workflow_id: 42 }, /cannot be validated/],
  ['a history entry from another repository', { repository: { id: 1 } }, /cannot be validated/],
  [
    'a history entry that built another commit',
    { head_sha: 'c'.repeat(40) },
    /cannot be validated/,
  ],
  ['a history entry without a head branch', { head_branch: null }, /cannot be validated/],
  ['a history entry without an attempt', { run_attempt: null }, /cannot be validated/],
  ['a history entry without a usable id', { id: 0 }, /entry without a usable id/],
]) {
  test(`the gate rejects ${label}`, async () => {
    const state = makeState();
    state.history = [makeRun(overrides)];
    assertRejected(await manual(state), pattern);
  });
}

test('a history entry for another tag is unrelated, not a candidate', async () => {
  const state = makeState();
  state.history = [makeRun({ head_branch: 'v2.0.6' })];
  assertRejected(await manual(state), /No eligible CI run/);
});

test('the gate rejects a malformed live run response', async () => {
  const state = makeState();
  state.liveRuns[RUN_ID] = null;
  state.history = [makeRun()];
  assertRejected(await manual(state), /could not be read/);
});

for (const [label, overrides] of [
  ['id', { id: NEWER_RUN_ID }],
  ['run number', { run_number: 300 }],
  ['creation time', { created_at: iso(NOW - 1500 * 1000) }],
]) {
  test(`the gate rejects a live run with a different ${label} than the history entry`, async () => {
    const state = makeState();
    state.history = [makeRun()];
    state.liveRuns[RUN_ID] = makeRun(overrides);
    const result = await manual(state);
    assertRejected(result, /no longer matches the validated history entry/);
    assert.ok(!result.endpoints.includes('actions.listJobsForWorkflowRunAttempt'));
  });
}

test('the gate rejects a live run that advanced to another attempt', async () => {
  const state = makeState();
  const historyRun = makeRun({ run_attempt: 1 });
  state.history = [historyRun];
  state.liveRuns[RUN_ID] = makeRun({ run_attempt: 2 });
  assertRejected(await manual(state), /advanced from attempt 1 to 2/);
});

// ------------------------------------------------- unified latest selector ----

test('manual route never falls back to an older successful run', async () => {
  const state = makeState();
  const older = makeRun({
    created_at: iso(NOW - 3600 * 1000),
    run_started_at: iso(NOW - 3600 * 1000),
  });
  const newer = makeRun({
    id: NEWER_RUN_ID,
    run_number: NEWER_RUN_NUMBER,
    created_at: iso(NOW - 60 * 1000),
    run_started_at: iso(NOW - 60 * 1000),
    conclusion: 'failure',
  });
  state.history = [newer, older];
  state.liveRuns = { [RUN_ID]: older, [NEWER_RUN_ID]: newer };
  const result = await manual(state);
  assertRejected(result, /concluded 'failure'/);
  assert.ok(result.failures[0].includes(String(NEWER_RUN_ID)));
});

test('manual route selects the latest eligible run', async () => {
  const state = makeState();
  const older = makeRun({
    created_at: iso(NOW - 3600 * 1000),
    run_started_at: iso(NOW - 3600 * 1000),
  });
  const newer = makeRun({
    id: NEWER_RUN_ID,
    run_number: NEWER_RUN_NUMBER,
    created_at: iso(NOW - 60 * 1000),
    run_started_at: iso(NOW - 60 * 1000),
  });
  state.history = [newer, older];
  state.liveRuns = { [RUN_ID]: older, [NEWER_RUN_ID]: newer };
  state.jobs = state.jobs.map((job) => ({
    ...job,
    run_id: NEWER_RUN_ID,
    started_at: iso(NOW - 30 * 1000),
  }));
  const result = await manual(state);
  assertAccepted(result);
  const jobCall = result.requests.find(
    (request) => request.endpoint === 'actions.listJobsForWorkflowRunAttempt',
  );
  assert.equal(jobCall.params.run_id, NEWER_RUN_ID);
});

test('automatic route rejects a stale trigger when a newer successful run exists', async () => {
  const state = makeState();
  const older = makeRun({
    created_at: iso(NOW - 3600 * 1000),
    run_started_at: iso(NOW - 3600 * 1000),
  });
  const newer = makeRun({
    id: NEWER_RUN_ID,
    run_number: NEWER_RUN_NUMBER,
    created_at: iso(NOW - 60 * 1000),
    run_started_at: iso(NOW - 60 * 1000),
  });
  state.history = [newer, older];
  state.liveRuns = { [RUN_ID]: older, [NEWER_RUN_ID]: newer };
  assertRejected(
    await automatic(state),
    /triggering CI run 39881940196 \(attempt 1\) is not the latest eligible run 39881940197/,
  );
});

test('automatic route never authorizes a stale run when a newer one failed', async () => {
  const state = makeState();
  const older = makeRun({
    created_at: iso(NOW - 3600 * 1000),
    run_started_at: iso(NOW - 3600 * 1000),
  });
  const newer = makeRun({
    id: NEWER_RUN_ID,
    run_number: NEWER_RUN_NUMBER,
    created_at: iso(NOW - 60 * 1000),
    run_started_at: iso(NOW - 60 * 1000),
    conclusion: 'failure',
  });
  state.history = [newer, older];
  state.liveRuns = { [RUN_ID]: older, [NEWER_RUN_ID]: newer };
  assertRejected(await automatic(state), /concluded 'failure'/);
});

test('automatic route rejects a trigger attempt that is not the latest attempt', async () => {
  const state = makeState();
  const run = makeRun({ run_attempt: 2 });
  state.history = [run];
  state.liveRuns = { [RUN_ID]: run };
  assertRejected(
    await automatic(state),
    /triggering CI run 39881940196 \(attempt 1\) is not the latest eligible run 39881940196 \(attempt 2\)/,
  );
});

for (const [label, overrides, pattern] of [
  ['a missing head repository', { head_repository: null }, /cannot be validated/],
  ['a missing attempt', { run_attempt: null }, /cannot be validated/],
  ['a missing run number', { run_number: null }, /does not report a usable run number/],
  ['a missing creation time', { created_at: null }, /does not report a canonical creation time/],
  ['a malformed start time', { run_started_at: '2026-12-05 00:00:00' }, /cannot be validated/],
  ['a missing status', { status: null }, /cannot be validated/],
  ['a missing conclusion', { conclusion: null }, /cannot be validated/],
  ['a missing head branch', { head_branch: null }, /cannot be validated/],
]) {
  test(`a newer ${label} entry is never dropped in favour of an older run`, async () => {
    const state = makeState();
    const older = makeRun({
      created_at: iso(NOW - 3600 * 1000),
      run_started_at: iso(NOW - 3600 * 1000),
    });
    const newer = makeRun({
      id: NEWER_RUN_ID,
      run_number: NEWER_RUN_NUMBER,
      created_at: iso(NOW - 60 * 1000),
      run_started_at: iso(NOW - 60 * 1000),
      ...overrides,
    });
    state.history = [newer, older];
    state.liveRuns = { [RUN_ID]: older, [NEWER_RUN_ID]: newer };
    assertRejected(await manual(state), pattern);
  });
}

// ------------------------------------------------ run-number ordered latest ----

test('a same-second tie is resolved by run_number, never by run_id', async () => {
  // The newer run has the higher run_number but the smaller id and the same
  // creation second, so ordering by id would wrongly pick the older passing run.
  const state = makeState();
  const tie = iso(NOW - 1800 * 1000);
  const newer = makeRun({
    id: RUN_ID - 1,
    run_number: NEWER_RUN_NUMBER,
    created_at: tie,
    run_started_at: tie,
    conclusion: 'failure',
  });
  const older = makeRun({ id: RUN_ID, run_number: 299, created_at: tie, run_started_at: tie });
  state.history = [older, newer];
  state.liveRuns = { [RUN_ID]: older, [RUN_ID - 1]: newer };
  for (const route of [manual, (candidate) => automatic(candidate)]) {
    const result = await route(state);
    assertRejected(result, /concluded 'failure'/);
    assert.ok(result.failures[0].includes(String(RUN_ID - 1)));
  }
});

test('a same-second tie selects the higher run_number when it succeeded', async () => {
  const state = makeState();
  const tie = iso(NOW - 1800 * 1000);
  const newer = makeRun({
    id: RUN_ID - 1,
    run_number: NEWER_RUN_NUMBER,
    created_at: tie,
    run_started_at: tie,
  });
  const older = makeRun({ id: RUN_ID, run_number: 299, created_at: tie, run_started_at: tie });
  state.history = [older, newer];
  state.liveRuns = { [RUN_ID]: older, [RUN_ID - 1]: newer };
  state.jobs = state.jobs.map((job) => ({ ...job, run_id: RUN_ID - 1 }));
  const result = await manual(state);
  assertAccepted(result);
  const jobCall = result.requests.find(
    (request) => request.endpoint === 'actions.listJobsForWorkflowRunAttempt',
  );
  assert.equal(jobCall.params.run_id, RUN_ID - 1);
});

test('the scoped history rejects a duplicated run number', async () => {
  const state = makeState();
  state.history = [makeRun(), makeRun({ id: NEWER_RUN_ID })];
  assertRejected(await manual(state), /lists the run number 299 more than once/);
});

test('the scoped history rejects creation times that contradict run-number order', async () => {
  const state = makeState();
  state.history = [
    makeRun({ created_at: iso(NOW - 60 * 1000), run_started_at: iso(NOW - 60 * 1000) }),
    makeRun({
      id: NEWER_RUN_ID,
      run_number: NEWER_RUN_NUMBER,
      created_at: iso(NOW - 3600 * 1000),
      run_started_at: iso(NOW - 3600 * 1000),
    }),
  ];
  assertRejected(await manual(state), /contradicts its own run-number order/);
});

test('the scoped history rejects an unusable or unsafe run number', async () => {
  for (const runNumber of [0, -1, '299', 1.5, Number.MAX_SAFE_INTEGER + 2]) {
    const state = makeState();
    state.history = [makeRun({ run_number: runNumber })];
    assertRejected(await manual(state), /does not report a usable run number/);
  }
});

test('unrelated rows keep their own consistent run numbers', async () => {
  const state = makeState();
  state.history = [
    makeRun(),
    makeRun({
      id: MASTER_RUN_ID,
      run_number: 297,
      head_branch: 'master',
      created_at: iso(NOW - 2400 * 1000),
      run_started_at: iso(NOW - 2400 * 1000),
    }),
  ];
  assertAccepted(await manual(state));
});

test('the scoped history rejects duplicated run ids', async () => {
  const state = makeState();
  state.history = [makeRun(), makeRun()];
  assertRejected(await manual(state), /lists the run 39881940196 more than once/);
});

test('the scoped history rejects an entry without a usable id', async () => {
  const state = makeState();
  state.history = [makeRun(), { head_branch: TAG }];
  assertRejected(await manual(state), /entry without a usable id/);
});

test('manual route rejects a run history without an eligible run', async () => {
  const state = makeState();
  state.history = [makeRun({ head_branch: 'master' })];
  assertRejected(await manual(state), /No eligible CI run/);
});

test('manual route rejects an incomplete run history', async () => {
  const state = makeState();
  state.responders['actions.listWorkflowRuns'] = ({ page }) => ({
    total_count: 3,
    workflow_runs: page === 1 ? [makeRun()] : [],
  });
  assertRejected(await manual(state), /reports 3 runs but only 1 were returned/);
});

test('manual route rejects a run count that changed while paging', async () => {
  const state = makeState();
  state.responders['actions.listWorkflowRuns'] = ({ page }) => ({
    total_count: page === 1 ? 2 : 3,
    workflow_runs: page === 1 ? [makeRun()] : [],
  });
  assertRejected(await manual(state), /count changed while the history was being read/);
});

test('manual route rejects a run history with an untrusted count', async () => {
  const state = makeState();
  state.responders['actions.listWorkflowRuns'] = () => ({
    total_count: '12',
    workflow_runs: [makeRun()],
  });
  assertRejected(await manual(state), /untrusted run count/);
});

test('manual route rejects a malformed run history collection', async () => {
  const state = makeState();
  state.responders['actions.listWorkflowRuns'] = () => ({
    total_count: 1,
    workflow_runs: 'nope',
  });
  assertRejected(await manual(state), /malformed listing/);
});

test('manual route rejects a newer run that appeared before the outputs were released', async () => {
  const state = makeState();
  const newer = makeRun({
    id: NEWER_RUN_ID,
    run_number: NEWER_RUN_NUMBER,
    created_at: iso(NOW - 30 * 1000),
    run_started_at: iso(NOW - 30 * 1000),
  });
  let calls = 0;
  state.responders['actions.listWorkflowRuns'] = ({ page }) => {
    calls += 1;
    const all = calls === 1 ? [makeRun()] : [makeRun(), newer];
    return { total_count: all.length, workflow_runs: page === 1 ? all : [] };
  };
  state.liveRuns[NEWER_RUN_ID] = newer;
  assertRejected(await manual(state), /changed from 39881940196/);
});

// ------------------------------------------------------------------ jobs ----

test('the gate accepts the complete twelve-job attempt including a skipped post step', async () => {
  assertAccepted(await automatic(makeState()));
});

test('the gate rejects a missing required job', async () => {
  const state = makeState();
  state.jobs = state.jobs.filter((job) => job.name !== 'Coverage gate');
  assertRejected(await manual(state), /missing the required job\(s\): Coverage gate/);
});

test('the gate rejects a duplicated job name', async () => {
  const state = makeState();
  state.jobs = [...state.jobs, makeJob('Lint')];
  assertRejected(await manual(state), /contains the job 'Lint' more than once/);
});

test('the gate rejects an extra job that did not succeed', async () => {
  const state = makeState();
  state.jobs = [...state.jobs, makeJob('Extra', { conclusion: 'failure' })];
  assertRejected(await manual(state), /concluded 'failure'/);
});

for (const [label, overrides, pattern] of [
  ['a skipped job', { conclusion: 'skipped' }, /concluded 'skipped'/],
  ['a cancelled job', { conclusion: 'cancelled' }, /concluded 'cancelled'/],
  ['a failed job', { conclusion: 'failure' }, /concluded 'failure'/],
  ['a pending job', { status: 'queued' }, /is 'queued'/],
  ['an in-progress job', { status: 'in_progress' }, /is 'in_progress'/],
  ['a job of another run', { run_id: 1 }, /belongs to the run 1/],
  ['a job of another attempt', { run_attempt: 2 }, /belongs to attempt 2/],
  ['a job that built another commit', { head_sha: 'd'.repeat(40) }, /instead of/],
  ['a job with a malformed status', { status: 1 }, /malformed status or conclusion/],
  ['a job with a malformed conclusion', { conclusion: null }, /malformed status or conclusion/],
  ['a job without a usable name', { name: '' }, /without a usable name/],
]) {
  test(`the gate rejects ${label}`, async () => {
    const state = makeState();
    state.jobs = state.jobs.map((job) => (job.name === 'Lint' ? { ...job, ...overrides } : job));
    assertRejected(await manual(state), pattern);
  });
}

test('the gate rejects a malformed job entry', async () => {
  const state = makeState();
  state.jobs = [...state.jobs, null];
  assertRejected(await manual(state), /malformed job entry/);
});

for (const [label, mutate, pattern] of [
  [
    'a missing audit step',
    (steps) => steps.filter((entry) => entry.name !== gateSecuritySteps[0]),
    /exactly one/,
  ],
  [
    'a missing image-scan step',
    (steps) => steps.filter((entry) => entry.name !== gateSecuritySteps[1]),
    /exactly one/,
  ],
  [
    'a missing routing step',
    (steps) => steps.filter((entry) => entry.name !== gateSecuritySteps[2]),
    /exactly one/,
  ],
  ['a duplicated audit step', (steps) => [...steps, step(gateSecuritySteps[0])], /exactly one/],
  [
    'a skipped audit step',
    (steps) =>
      steps.map((entry) =>
        entry.name === gateSecuritySteps[0] ? { ...entry, conclusion: 'skipped' } : entry,
      ),
    /concluded 'skipped'/,
  ],
  [
    'a skipped image-scan step',
    (steps) =>
      steps.map((entry) =>
        entry.name === gateSecuritySteps[1] ? { ...entry, conclusion: 'skipped' } : entry,
      ),
    /concluded 'skipped'/,
  ],
  [
    'a failed image-scan step',
    (steps) =>
      steps.map((entry) =>
        entry.name === gateSecuritySteps[1] ? { ...entry, conclusion: 'failure' } : entry,
      ),
    /concluded 'failure'/,
  ],
  [
    'a skipped conclusive-routing step',
    (steps) =>
      steps.map((entry) =>
        entry.name === gateSecuritySteps[2] ? { ...entry, conclusion: 'skipped' } : entry,
      ),
    /concluded 'skipped'/,
  ],
  [
    'a pending audit step',
    (steps) =>
      steps.map((entry) =>
        entry.name === gateSecuritySteps[0] ? { ...entry, status: 'queued' } : entry,
      ),
    /is 'queued'/,
  ],
]) {
  test(`the gate rejects ${label}`, async () => {
    const state = makeState();
    state.jobs = state.jobs.map((job) =>
      job.name === SECURITY_JOB ? { ...job, steps: mutate(job.steps) } : job,
    );
    assertRejected(await manual(state), pattern);
  });
}

test('the gate rejects a security job without a canonical start time', async () => {
  const state = makeState();
  state.jobs = state.jobs.map((job) =>
    job.name === SECURITY_JOB ? { ...job, started_at: 'yesterday' } : job,
  );
  assertRejected(await manual(state), /no canonical start time/);
});

test('the gate rejects a security job without steps', async () => {
  const state = makeState();
  state.jobs = state.jobs.map((job) =>
    job.name === SECURITY_JOB ? { ...job, steps: 'none' } : job,
  );
  assertRejected(await manual(state), /exactly one/);
});

test('the gate accepts a two-page job listing and rejects an incomplete one', async () => {
  const state = makeState();
  const all = state.jobs;
  state.responders['actions.listJobsForWorkflowRunAttempt'] = ({ page }) => ({
    total_count: all.length,
    jobs: page === 1 ? all.slice(0, 7) : all.slice(7),
  });
  assertAccepted(await manual(state));

  const truncated = makeState();
  truncated.responders['actions.listJobsForWorkflowRunAttempt'] = ({ page }) => ({
    total_count: all.length,
    jobs: page === 1 ? all.slice(0, 7) : [],
  });
  assertRejected(await manual(truncated), /only 7 were returned/);
});

test('the gate rejects a job count that changed while paging', async () => {
  const state = makeState();
  state.responders['actions.listJobsForWorkflowRunAttempt'] = ({ page }) => ({
    total_count: page === 1 ? 12 : 13,
    jobs: page === 1 ? state.jobs.slice(0, 7) : [],
  });
  assertRejected(await manual(state), /count changed while the listing was being read/);
});

test('the gate rejects an untrusted or empty job count', async () => {
  for (const total of ['12', 0, -1, null]) {
    const state = makeState();
    state.responders['actions.listJobsForWorkflowRunAttempt'] = () => ({
      total_count: total,
      jobs: state.jobs,
    });
    assertRejected(await manual(state), /untrusted job count/);
  }
});

test('the gate rejects a malformed job listing', async () => {
  const state = makeState();
  state.responders['actions.listJobsForWorkflowRunAttempt'] = () => ({
    total_count: 12,
    jobs: 'nope',
  });
  assertRejected(await manual(state), /malformed collection/);
});

// -------------------------------------------------- repository and context ----

test('the gate rejects a non-canonical repository context', async () => {
  const result = await runGate(makeState(), {
    repo: { owner: 'fork', repo: REPO },
    dispatchRef: TAG,
  });
  assertRejected(result, /only runs in lhsalas\/pto-calendar/);
  assert.deepEqual(result.requests, []);
});

test('the gate rejects a repository that is not the canonical id', async () => {
  const state = makeState();
  state.repository = { ...state.repository, id: 1 };
  assertRejected(await manual(state), /only trusts lhsalas\/pto-calendar/);
});

test('the gate rejects an unsupported event', async () => {
  const result = await runGate(makeState(), { eventName: 'push', dispatchRef: TAG });
  assertRejected(result, /does not support the 'push' event/);
  assert.deepEqual(result.requests, []);
});

test('the gate rejects a workflow revision that is not the default branch', async () => {
  for (const ref of ['refs/tags/v2.0.7', 'refs/heads/feature', 'refs/pull/1/merge']) {
    const result = await runGate(makeState(), { ref, dispatchRef: TAG });
    assertRejected(result, /trusted default-branch workflow revision/);
    assert.deepEqual(result.endpoints, ['repos.get']);
  }
});

test('the gate rejects a repository without a default branch', async () => {
  const state = makeState();
  state.repository = { ...state.repository, default_branch: '' };
  assertRejected(await manual(state), /does not report a default branch/);
});

test('the gate rejects an untrusted CI workflow', async () => {
  for (const overrides of [
    { id: 'x' },
    { path: '.github/workflows/other.yml' },
    { name: 'Release' },
    { state: 'disabled_manually' },
  ]) {
    const state = makeState();
    state.workflow = { ...state.workflow, ...overrides };
    assertRejected(await manual(state), /workflow/i);
  }
});

// ---------------------------------------------------- deploy attempt bind ----

test('the gate rejects a missing or malformed deploy workflow attempt', async () => {
  for (const deployAttempt of ['', '0', 'one', '-1', '1.5', ' 1 1']) {
    const result = await manual(makeState(), TAG, { deployAttempt });
    assertRejected(result, /deploy workflow run attempt is missing or malformed/);
    assert.deepEqual(result.requests, []);
  }
});

test('the gate emits the validated deploy attempt with every outcome', async () => {
  const accepted = await manual(makeState(), TAG, { deployAttempt: '3' });
  assert.deepEqual(accepted.outputs, {
    accepted: 'true',
    private_images: 'public',
    tag_ref: TAG_REF,
    target_sha: COMMIT,
    gate_attempt: '3',
  });
  const ignored = await automatic(
    makeState(),
    { event: 'schedule', head_branch: 'master' },
    {
      deployAttempt: '3',
    },
  );
  assert.deepEqual(ignored.outputs, { accepted: 'false', gate_attempt: '3' });
});

// ------------------------------------------------------------ API errors ----

for (const endpoint of [
  'repos.get',
  'git.getRef',
  'git.getTag',
  'git.getCommit',
  'git.getTree',
  'git.getBlob',
  'issues.get',
  'actions.getWorkflow',
  'actions.listWorkflowRuns',
  'actions.getWorkflowRun',
  'actions.listJobsForWorkflowRunAttempt',
]) {
  test(`a failing ${endpoint} request fails closed without emitting outputs`, async () => {
    const state = makeState();
    state.failures[endpoint] = new Error('synthetic API failure');
    const result = await manual(state);
    assert.equal(result.failures.length, 1);
    assert.equal(
      result.failures[0],
      'The release gate could not be evaluated because a GitHub API request failed.',
    );
    assert.deepEqual(result.outputs, {});
  });
}

test('a failing issue request during the final re-check fails closed', async () => {
  const state = makeState();
  let calls = 0;
  state.responders['issues.get'] = () => {
    calls += 1;
    if (calls === 2) throw new Error('synthetic API failure');
    return state.issue;
  };
  const result = await manual(state);
  assert.deepEqual(result.outputs, {});
  assert.equal(result.failures.length, 1);
});
