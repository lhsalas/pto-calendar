// Run the workflow's actual deploy step with local Git history and stand-ins
// for SSH, Compose, encryption and Object Storage. No services or credentials.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '../..');
const workflow = readFileSync(join(root, '.github/workflows/deploy-oci.yml'), 'utf8');
const step = workflow.split('      - name: Deploy exact ref on OCI\n')[1]
  .split('      - name: Smoke-test OCI deployment')[0].split('        run: |\n')[1]
  .replace(/^ {10}/gm, '');
assert.match(step, /^cd \/opt\/pto-calendar$/m);
const script = step.replace('cd /opt/pto-calendar', 'cd "$INSTALL_DIR"');

const docker = `
[[ ! /dev/fd/9 -ef .git ]]
if [[ "$*" == "image prune -f" ]]; then echo prune >> "$LOG"; exit 0; fi
[[ "$PWD" == "$INSTALL_DIR" && "$1 $2 $3" == "compose --env-file $INSTALL_DIR/.env" ]]
head=$(git rev-parse HEAD)
case "$*" in
  *"exec -T db psql "*)
    echo "snapshot $head" >> "$LOG"
    while read -r line; do
      if [[ "$line" == *pg_export_snapshot* ]]; then
        if [[ "$UPGRADED" == true ]]; then
          echo '00000001-00000002-1|t|t|applied'
        else
          echo '00000001-00000002-1|f|f|absent'
        fi
      fi
    done ;;
  *"exec -T db pg_dump "*)
    [[ "$FAULT" != dump ]] || exit 19
    [[ "$*" == *"--snapshot=00000001-00000002-1"* ]]
    if [[ "$UPGRADED" == true && "$*" == *--schema-only* ]]; then
      [[ "$*" == *--extension=btree_gist* ]]
      echo 'CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;'
      echo '    ADD CONSTRAINT pto_requests_no_owner_overlap EXCLUDE USING gist ('
    fi
    echo 'fixture sql' ;;
  *"up -d --build --remove-orphans")
    echo "up $head $PAT_AUTH_ENABLED $PAT_WRITES_ENABLED" >> "$LOG" ;;
  *) exit 22 ;;
esac`;

const oci = `
[[ "$1 $2" == "os object" && "$*" == *"--auth instance_principal"* ]]
operation=$3
shift 3
while (( $# )); do
  case "$1" in
    --name) name=$2; shift 2 ;;
    --file) file=$2; shift 2 ;;
    --force) shift ;;
    *) shift 2 ;;
  esac
done
[[ "$name" == pto/pto-*.tar.gz.gpg* ]]
kind=archive
if [[ "$name" == *.sha256 ]]; then kind=checksum; fi
echo "$operation-$kind $name" >> "$LOG"
[[ "$FAULT" != "$operation-$kind" ]] || exit 23
case "$operation" in
  put) cp -- "$file" "$STORE/$name" ;;
  get)
    [[ "$file" == - ]]
    if [[ "$FAULT" == "corrupt-$kind" ]]; then
      echo damaged
    elif [[ "$FAULT" == stale-pair ]]; then
      if [[ "$kind" == archive ]]; then
        printf stale
      else
        # Valid pair and correct basename, but not the pair just uploaded.
        printf stale | sha256sum | sed "s|  -$|  $(basename "$name" .sha256)|"
      fi
    else
      cat "$STORE/$name"
    fi
    if [[ "$FAULT" == moved-ref && "$kind" == archive ]]; then git update-ref "$TARGET_REF" HEAD; fi
    [[ "$FAULT" != "late-$kind" ]] || exit 25 ;;
  *) exit 24 ;;
esac`;

function deploy(t, fault, rollback = false) {
  const temp = mkdtempSync(join(tmpdir(), 'pto-deploy-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const origin = join(temp, 'origin');
  const install = join(temp, 'vm');
  const bin = join(temp, 'bin');
  const log = join(temp, 'actions');
  const key = 'SyntheticBackupCredentialForLocalTesting0123456789';
  const env = {
    PATH: bin + ':/usr/bin:/bin',
    HOME: temp,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
    INSTALL_DIR: install,
    BACKUP_DIR: join(temp, 'backups'),
    TMPDIR: join(temp, 'scratch'),
    STORE: join(temp, 'objects'),
    FAULT: fault,
    UPGRADED: String(rollback),
    LOG: log,
    OCI_HOST: 'pto.example.org',
    OCI_SSH_HOST: '192.0.2.1',
    OCI_DEPLOY_USER: 'deploy',
    OCI_KNOWN_HOSTS: 'fixture',
    OCI_SSH_PRIVATE_KEY: 'fixture',
    RECEIPT: 'a'.repeat(64),
    PAT_AUTH_ENABLED: 'true',
    PAT_WRITES_ENABLED: 'false',
  };
  for (const dir of [bin, join(origin, 'infra/deploy'), env.TMPDIR, env.BACKUP_DIR, join(env.STORE, 'pto')]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(log, '');
  const stub = (name, body) => writeFileSync(join(bin, name),
    '#!/bin/bash\nset -euo pipefail\n' + body + '\n', { mode: 0o700 });
  stub('ssh-agent', ':');
  stub('ssh-add', 'cat >/dev/null');
  stub('ssh', 'exec bash -c "${!#}"');
  stub('docker', docker);
  stub('oci', oci);
  stub('curl', 'echo health >> "$LOG"');
  stub('gpg', `
    [[ "$FAULT" != encrypt ]] || exit 17
    while [[ "$1" != --output ]]; do shift; done
    if [[ "$FAULT" == empty ]]; then : > "$2"; exit 0; fi
    printf ciphertext > "$2"`);

  function git(cwd, ...args) {
    return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
      { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  }
  function commit(label) {
    git(origin, 'add', '.');
    git(origin, 'commit', '-qm', label);
    return git(origin, 'rev-parse', 'HEAD');
  }
  git(origin, 'init', '-q', '-b', 'master');
  writeFileSync(join(origin, '.gitignore'), '.env\n');
  // Old scripts silently succeed without a verified backup.
  for (const name of ['deploy.sh', 'backup.sh']) {
    writeFileSync(join(origin, 'infra/deploy', name), 'echo old-script >> "$LOG"\n');
  }
  const old = commit('old checkout');
  git(origin, 'tag', 'v2.0.7');
  // The v2 VM has never seen the new workflow commit or release tag.
  if (!rollback) git(temp, 'clone', '-q', origin, install);
  for (const name of ['deploy.sh', 'backup.sh']) {
    copyFileSync(join(root, 'infra/deploy', name), join(origin, 'infra/deploy', name));
  }
  if (fault === 'no-receipt' || fault === 'bad-receipt') {
    writeFileSync(join(origin, 'infra/deploy/backup.sh'), fault === 'no-receipt' ? 'exit 0\n' : 'echo uploaded\n');
  }
  const current = commit('trusted workflow');
  git(origin, 'tag', 'v3.0.0');
  if (rollback) git(temp, 'clone', '-q', origin, install);
  // A subsequent push must not change the tools selected by this run.
  writeFileSync(join(origin, 'infra/deploy/deploy.sh'), 'exit 71\n');
  commit('newer master');
  let workflowSha = current;
  if (fault === 'off-master') {
    git(install, 'commit', '-qm', 'untrusted workflow', '--allow-empty');
    workflowSha = git(install, 'rev-parse', 'HEAD');
  }
  const [source, target] = rollback ? [current, old] : [old, current];
  git(install, 'checkout', '-q', '--detach', source);
  writeFileSync(join(install, '.env'), [
    'HOST=pto.example.org', 'OCI_REGION=test', 'OCI_OBJECT_STORAGE_NAMESPACE=fixture',
    'OCI_BACKUP_BUCKET=fixture', 'BACKUP_ENCRYPTION_KEY=' + key, '',
  ].join('\n'));

  const command = ['bash', '-c', script];
  if (fault === 'locked') command.unshift('flock', '-n', '-o', join(install, '.git'));
  const result = spawnSync(command[0], command.slice(1), {
    cwd: temp, encoding: 'utf8', timeout: 15_000,
    env: {
      ...env, DEPLOY_WORKFLOW_SHA: workflowSha,
      BACKUP_DIR: rollback ? env.BACKUP_DIR : '../backups',
      TARGET_REF: rollback ? 'refs/tags/v2.0.7' : 'refs/tags/v3.0.0',
      TARGET_SHA: fault === 'wrong-ref' ? 'b'.repeat(40) : target,
    },
  });
  assert.ifError(result.error);
  if (fault === 'locked') {
    assert.match(result.stderr, /deployment lock/);
    assert.throws(() => git(install, 'cat-file', '-e', current));
  }
  if (fault === 'moved-ref') assert.match(result.stderr, /release ref changed during backup/);
  if (fault.endsWith('-receipt')) assert.match(result.stderr, /did not confirm a verified deployment archive/);
  assert.ok(!result.stderr.includes(key) && !result.stdout.includes(key));
  assert.deepEqual(readdirSync(env.BACKUP_DIR), []);
  assert.deepEqual(readdirSync(env.TMPDIR), []);
  const events = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
  return { result, events, source, target, head: git(install, 'rev-parse', 'HEAD') };
}

for (const rollback of [false, true]) {
  test(`verify the running database before ${rollback ? 'rollback' : 'first v2 upgrade'}`, (t) => {
    const { result, events, source, target, head } = deploy(t, '', rollback);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(head, target);
    const name = events[1].split(' ')[1];
    assert.match(name, /^pto\/pto-\d{8}T\d{6}Z-deploy-[a-zA-Z0-9]+\.tar\.gz\.gpg$/);
    assert.deepEqual(events, [
      'snapshot ' + source, 'put-archive ' + name, 'put-checksum ' + name + '.sha256',
      'get-checksum ' + name + '.sha256', 'get-archive ' + name,
      'up ' + target + ' true false', 'health', 'health', 'prune',
    ]);
  });
}

const failures = {
  locked: [], 'off-master': [], 'wrong-ref': [], 'no-receipt': [], 'bad-receipt': [],
  dump: ['snapshot'], encrypt: ['snapshot'], empty: ['snapshot'],
};
const sequence = ['snapshot', 'put-archive', 'put-checksum', 'get-checksum', 'get-archive'];
for (const operation of sequence.slice(1)) failures[operation] = sequence.slice(0, sequence.indexOf(operation) + 1);
for (const fault of ['corrupt-checksum', 'stale-pair', 'late-checksum']) failures[fault] = failures['get-checksum'];
for (const fault of ['corrupt-archive', 'late-archive', 'moved-ref']) failures[fault] = sequence;

for (const [fault, expected] of Object.entries(failures)) {
  test(`abort before checkout and Compose up on ${fault}`, (t) => {
    const { result, events, source, head } = deploy(t, fault, fault === 'corrupt-archive');
    assert.notEqual(result.status, 0);
    assert.equal(head, source);
    assert.deepEqual(events.map((event) => event.split(' ')[0]), expected, result.stderr);
    if (expected.length) assert.equal(events[0], 'snapshot ' + source);
  });
}
