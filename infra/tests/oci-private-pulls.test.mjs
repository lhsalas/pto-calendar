// Exercise the real Actions step, a local Git origin, an older VM checkout and
// the reviewed host script. No registry, network, daemon or real credentials.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const workflow = readFileSync(
  new URL('../../.github/workflows/deploy-oci.yml', import.meta.url),
  'utf8',
);
const deploy = readFileSync(new URL('../deploy/deploy.sh', import.meta.url), 'utf8');
const step = workflow
  .split('      - name: Deploy exact ref on OCI\n')[1]
  .split('\n      - name:')[0];
const shell = step.split('        run: |\n')[1].replace(/^ {10}/gm, '');
const token = 'synthetic_pull_credential';
const caddy = 'ghcr.io/lhsalas/pto-calendar-private-caddy:2.11.9@sha256:' + '1'.repeat(64);
const node = 'ghcr.io/lhsalas/pto-calendar-private-node:26-runtime@sha256:' + '2'.repeat(64);

test('only the approved production step receives the token for private pins', () => {
  assert.match(step, /PRIVATE_IMAGES: \$\{\{ needs\.verify\.outputs\.private_images \}\}/);
  assert.match(step, /WORKFLOW_SHA: \$\{\{ github\.workflow_sha \}\}/);
  assert.match(
    step,
    /GHCR_PULL_TOKEN: \$\{\{ startsWith\(needs\.verify\.outputs\.private_images, 'ghcr\.io\/'\) && secrets\.GHCR_PULL_TOKEN \|\| '' \}\}/,
  );
  assert.equal(workflow.match(/secrets\.GHCR_PULL_TOKEN/g)?.length, 1);
  assert.doesNotMatch(shell, /\$\{\{/);
});

function exercise(t, overrides = {}, manual = false) {
  const root = mkdtempSync(join(tmpdir(), 'pto-private-pulls-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, 'origin');
  const vm = join(root, 'vm');
  const bin = join(root, 'bin');
  const trace = join(root, 'trace');
  mkdirSync(bin);
  mkdirSync(join(origin, 'infra/deploy'), { recursive: true });
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: root,
    TRACE: trace,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (cwd, ...args) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  git(origin, 'init', '-b', 'master');
  writeFileSync(join(origin, '.gitignore'), '.env\n');
  const script = join(origin, 'infra/deploy/deploy.sh');
  writeFileSync(script, 'echo "stale script ran" >&2\nexit 99\n', { mode: 0o755 });
  git(origin, 'add', '.');
  git(origin, 'commit', '-m', 'old host');
  const old = git(origin, 'rev-parse', 'HEAD');
  git(root, 'clone', origin, vm);
  writeFileSync(join(vm, '.env'), 'HOST=app.example.test\n');
  writeFileSync(script, deploy);
  git(origin, 'commit', '-am', 'trusted deployment');
  const current = git(origin, 'rev-parse', 'HEAD');
  git(origin, 'tag', 'v2.0.0');
  git(origin, 'tag', 'v1.0.0', old);
  const rollback = overrides.TARGET_REF === 'refs/tags/v1.0.0';
  if (rollback) {
    git(vm, 'fetch', 'origin', 'master');
    git(vm, 'checkout', '--detach', current);
    assert.equal(git(vm, 'rev-parse', 'HEAD'), current);
    assert.notEqual(current, old);
  }

  function stub(name, body) {
    writeFileSync(
      join(bin, name),
      `#!/bin/bash
set -eu
[[ "$*" != *${token}* && -z "\${GHCR_PULL_TOKEN-}" && -z "\${pull_token-}" ]] || exit 90
echo "${name} $*" >> "$TRACE"
${body}
`,
      { mode: 0o755 },
    );
  }
  stub('ssh-agent', 'exit 0');
  stub('ssh-add', 'cat >/dev/null');
  stub(
    'ssh',
    `
[[ "$1" == -T && "$*" == *"StrictHostKeyChecking=yes"* && "$*" == *"deploy@192.0.2.1"* ]]
if [[ "$PRIVATE_IMAGES" == public ]]; then [[ -z "$(cat)" ]]; fi
exec bash -c "\${!#}"`,
  );
  stub(
    'docker',
    `
case "$1" in
  login)
    [[ "$*" == 'login ghcr.io --username lhsalas --password-stdin' ]]
    [[ "$DOCKER_CONFIG" == /dev/shm/pto-ghcr.* && $(stat -c %a "$DOCKER_CONFIG") == 700 ]]
    echo "$DOCKER_CONFIG" > "$HOME/auth-path"
    [[ $(cat "$DOCKER_CONFIG/config.json") == '{"auths":{"ghcr.io":{}}}' ]]
    [[ $(cat) == '${token}' ]]
    echo 'synthetic auth' > "$DOCKER_CONFIG/config.json"
    ;;
  pull|compose)
    [[ -z "$(cat)" ]]
    if [[ "$1" == compose && "$6" == up ]]; then
      [[ "$*" == *' up -d --no-build --pull never --remove-orphans' ]]
      [[ -z "\${DOCKER_CONFIG-}" ]]
      [[ ! -f "$HOME/auth-path" || ! -e "$(cat "$HOME/auth-path")" ]]
    elif [[ -f "$HOME/auth-path" ]]; then
      [[ $(cat "$DOCKER_CONFIG/config.json") == 'synthetic auth' ]]
    else
      [[ "$1" == compose && -z "\${DOCKER_CONFIG-}" ]]
    fi
    ;;
  image) [[ -z "\${DOCKER_CONFIG-}" ]] ;;
  *) exit 91 ;;
esac
if [[ "$1" == compose && "$6" == build && "\${FAIL_AT-}" == pipe ]]; then
  kill -PIPE "$PPID"
fi
if [[ "$1" == compose && "compose-$6" == "\${FAIL_AT-}" ]]; then exit 42; fi
if [[ "$1" == "\${FAIL_AT-}" || "$*" == "\${FAIL_AT-}" ]]; then exit 42; fi`,
  );
  stub('curl', '[[ ! -f "$HOME/auth-path" || ! -e "$(cat "$HOME/auth-path")" ]] || exit 92');
  // Keep the tests fast if a readiness assertion fails.
  stub('sleep', 'exit 93');
  const args = manual
    ? [script, 'refs/tags/v2.0.0', current]
    : ['-c', shell.replaceAll('/opt/pto-calendar', vm)];
  const result = spawnSync('bash', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
    env: manual
      ? { ...env, INSTALL_DIR: vm }
      : {
          ...env,
          OCI_SSH_HOST: '192.0.2.1',
          OCI_DEPLOY_USER: 'deploy',
          OCI_KNOWN_HOSTS: 'pinned',
          OCI_HOST: 'app.example.test',
          OCI_SSH_PRIVATE_KEY: 'test-key',
          GHCR_PULL_TOKEN: token,
          TARGET_REF: 'refs/tags/v2.0.0',
          TARGET_SHA: rollback ? old : current,
          WORKFLOW_SHA: current,
          PRIVATE_IMAGES: `${caddy} ${node}`,
          ...overrides,
        },
  });
  const log = existsSync(trace) ? readFileSync(trace, 'utf8') : '';
  const output = result.stdout + result.stderr;
  assert.ok(!result.error, result.error?.message);
  assert.ok(!(output + log).includes(token), 'token leaked into logs or arguments');
  assert.ok(!existsSync(join(root, '.docker')), 'credentials persisted in the default home');
  const receipt = join(root, 'auth-path');
  if (existsSync(receipt)) assert.ok(!existsSync(readFileSync(receipt, 'utf8').trim()));
  assert.equal(readFileSync(join(vm, '.env'), 'utf8'), 'HOST=app.example.test\n');
  return { log, output, status: result.status, old, current, head: git(vm, 'rev-parse', 'HEAD') };
}

test('first deployment uses trusted script and clears auth before migrations and startup', (t) => {
  const run = exercise(t);
  assert.equal(run.status, 0, run.output);
  assert.equal(run.head, run.current);
  assert.ok(
    run.log.includes(
      `docker pull --platform linux/arm64 ${caddy}\ndocker pull --platform linux/arm64 ${node}\ndocker compose `,
    ),
  );
  assert.match(
    run.log,
    /docker compose .* pull --ignore-buildable --policy missing\ndocker compose .* build\ndocker compose .* up -d --no-build --pull never/,
  );
  assert.match(run.log, /curl .*\/ready/);
});

test('public mode clears any unexpected token before opening SSH', (t) => {
  const run = exercise(t, { PRIVATE_IMAGES: 'public' });
  assert.equal(run.status, 0, run.output);
  assert.doesNotMatch(run.log, /docker (login|pull)/);
});

test('manual recovery with a public ref and expected SHA needs no registry token', (t) => {
  const run = exercise(t, {}, true);
  assert.equal(run.status, 0, run.output);
  assert.equal(run.head, run.current);
  assert.doesNotMatch(run.log, /ssh|docker (login|pull)/);
  assert.match(run.log, /docker compose .* up /);
});

test('rollback checks out the old public release without registry credentials', (t) => {
  const run = exercise(t, {
    PRIVATE_IMAGES: 'public',
    GHCR_PULL_TOKEN: '',
    TARGET_REF: 'refs/tags/v1.0.0',
  });
  assert.equal(run.status, 0, run.output);
  assert.equal(run.head, run.old);
  assert.doesNotMatch(run.log, /docker (login|pull)/);
  assert.match(run.log, /docker compose /);
});

for (const [label, env, reason] of [
  ['empty decision', { PRIVATE_IMAGES: '' }, /Missing image decision/],
  ['missing secret', { GHCR_PULL_TOKEN: '' }, /pull token is required/],
  ['stale workflow', { WORKFLOW_SHA: '1'.repeat(40) }, /no longer current/],
  ['moved release', { TARGET_SHA: '2'.repeat(40) }, /resolves to/],
  [
    'unapproved registry',
    { PRIVATE_IMAGES: `${caddy} example.test/other:v1` },
    /Invalid private image/,
  ],
  ['invalid credentials', { FAIL_AT: 'login' }, /registry login failed/],
  ['second pull failed', { FAIL_AT: `pull --platform linux/arm64 ${node}` }, /image pull failed/],
  ['compose pull failed', { FAIL_AT: 'compose-pull' }, /compose pull failed/],
  ['build failed', { FAIL_AT: 'compose-build' }, /compose build failed/],
  ['broken pipe', { FAIL_AT: 'pipe' }, /preparing images/],
  ['startup failed', { FAIL_AT: 'compose-up' }, /compose up failed/],
]) {
  test(`${label} stops deployment and removes transient credentials`, (t) => {
    const run = exercise(t, env);
    assert.notEqual(run.status, 0);
    assert.match(run.output, reason);
    if (env.FAIL_AT !== 'compose-up') {
      assert.doesNotMatch(run.log, /docker compose .* up /);
      assert.equal(run.head, run.old);
    } else {
      assert.equal(run.head, run.current, 'migrations may have started');
    }
    if (env.FAIL_AT === 'pipe') assert.match(run.log, /docker compose .* build\n/);
    if (!env.FAIL_AT) assert.doesNotMatch(run.log, /docker login/);
    if ('PRIVATE_IMAGES' in env || 'GHCR_PULL_TOKEN' in env) {
      assert.doesNotMatch(run.log, /ssh -T/);
    }
  });
}
