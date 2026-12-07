#!/usr/bin/env node
// Native Node tests: no npm install beyond the repo lockfile, no container
// daemon, Trivy, Umoci, DB or network required.
//
// Regression cover for the publisher hand-off destination contract and the
// commit point of infra/runtime-base-images/verify-busybox.sh.
//
// The contract is validated before any tool, engine or scanner precondition
// and before any cleanup trap exists, so every rejected-destination case below
// runs without a container runtime and must leave every pre-existing file
// byte-for-byte intact. In particular a previously committed hand-off, a
// hand-off produced concurrently by another invocation, and unrelated user data
// must never be deleted, overwritten or descended into.
//
// Fixtures are private (mkdtemp) and use synthetic file contents only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const script = join(repoRoot, 'infra', 'runtime-base-images', 'verify-busybox.sh');

const ARTIFACTS = ['image.tar', 'SHA256SUMS', 'verification.json'];

function runScript(destination) {
  const env = { ...process.env, PTO_BUSYBOX_EXPORT_DIR: destination };
  delete env.TRIVY_BIN;
  delete env.UMOCI_BIN;
  delete env.CONTAINER_ENGINE;
  const result = spawnSync('bash', [script, 'nginx', 'amd64'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function writeArtifacts(directory, tag) {
  mkdirSync(directory, { recursive: true });
  for (const name of ARTIFACTS) writeFileSync(join(directory, name), `synthetic ${tag} ${name}\n`);
  return Object.fromEntries(
    ARTIFACTS.map((name) => [name, readFileSync(join(directory, name), 'utf8')]),
  );
}

function assertArtifactsIntact(directory, expected) {
  for (const name of ARTIFACTS) {
    assert.equal(
      readFileSync(join(directory, name), 'utf8'),
      expected[name],
      `${name} must survive untouched`,
    );
  }
  assert.equal(
    readFileSync(join(directory, 'SHA256SUMS'), 'utf8'),
    expected.SHA256SUMS,
    'a committed SHA256SUMS must never be rewritten',
  );
}

function withFixture(body) {
  const root = mkdtempSync(join(tmpdir(), 'pto-export-dest-'));
  try {
    body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('an existing destination holding a complete committed hand-off is rejected and preserved', () => {
  withFixture((root) => {
    const destination = join(root, 'committed');
    const expected = writeArtifacts(destination, 'winner');
    const { status, output } = runScript(destination);
    assert.notEqual(status, 0);
    assert.match(output, /must not already exist/);
    assertArtifactsIntact(destination, expected);
  });
});

test('a symlinked destination is rejected without dereferencing it', () => {
  withFixture((root) => {
    const target = join(root, 'real');
    const expected = writeArtifacts(target, 'winner');
    const link = join(root, 'link');
    symlinkSync(target, link);
    const { status, output } = runScript(link);
    assert.notEqual(status, 0);
    assert.match(output, /must not already exist/);
    assertArtifactsIntact(target, expected);
    assert.ok(lstatSync(link).isSymbolicLink(), 'the rejected symlink must stay a symlink');
  });
});

test('a broken symlink destination is rejected and left in place', () => {
  withFixture((root) => {
    const link = join(root, 'broken');
    symlinkSync(join(root, 'missing'), link);
    const { status, output } = runScript(link);
    assert.notEqual(status, 0);
    assert.match(output, /must not already exist/);
    assert.ok(lstatSync(link).isSymbolicLink(), 'the broken symlink must stay in place');
    assert.ok(
      !existsSync(join(root, 'missing')),
      'nothing may be created through the broken symlink',
    );
  });
});

test('a destination that is a regular file is rejected and the file is preserved', () => {
  withFixture((root) => {
    const file = join(root, 'afile');
    writeFileSync(file, 'user data\n');
    const { status, output } = runScript(file);
    assert.notEqual(status, 0);
    assert.match(output, /must not already exist/);
    assert.equal(readFileSync(file, 'utf8'), 'user data\n');
  });
});

test('a symlinked immediate parent is rejected and nothing is created in the real parent', () => {
  withFixture((root) => {
    const realParent = join(root, 'real');
    mkdirSync(realParent, { recursive: true });
    const link = join(root, 'plink');
    symlinkSync(realParent, link);
    const { status, output } = runScript(join(link, 'out'));
    assert.notEqual(status, 0);
    assert.match(output, /parent directory must not be a symlink/);
    assert.ok(!existsSync(join(realParent, 'out')), 'nothing may be created in the real parent');
  });
});

test('a symlinked ancestor is rejected by the canonical-parent rule', () => {
  withFixture((root) => {
    const real = join(root, 'real');
    mkdirSync(join(real, 'sub'), { recursive: true });
    const link = join(root, 'gp');
    symlinkSync(real, link);
    const { status, output } = runScript(join(link, 'sub', 'out'));
    assert.notEqual(status, 0);
    assert.match(output, /parent directory must be canonical/);
    assert.ok(
      !existsSync(join(real, 'sub', 'out')),
      'nothing may be created through the symlinked ancestor',
    );
  });
});

test('non-canonical and traversal paths are rejected', () => {
  withFixture((root) => {
    for (const [destination, pattern] of [
      [`${root}//out`, /empty path components/],
      [`${root}/../pto-export-dest-escape`, /\. or \.\. components/],
      ['relative/out', /absolute path/],
      [join(root, 'no', 'such', 'parent', 'out'), /parent directory does not exist/],
    ]) {
      const { status, output } = runScript(destination);
      assert.notEqual(status, 0, `${destination} must be rejected`);
      assert.match(output, pattern, `${destination} must fail with the expected reason`);
    }
  });
});

test('a destination inside the repository working tree is rejected', () => {
  const destination = join(repoRoot, 'infra', 'pto-export-destination-test');
  try {
    const { status, output } = runScript(destination);
    assert.notEqual(status, 0);
    assert.match(output, /inside the repository working tree/);
    assert.ok(!existsSync(destination), 'nothing may be created inside the repository');
  } finally {
    rmSync(destination, { recursive: true, force: true });
  }
});

test('a fresh absent destination under a canonical owned parent passes the contract', () => {
  withFixture((root) => {
    const destination = join(root, 'fresh');
    const { status, output } = runScript(destination);
    // The contract must accept it; the run then fails on a later precondition
    // (no container engine in this test), never on the destination contract.
    assert.notEqual(status, 0);
    assert.doesNotMatch(output, /PTO_BUSYBOX_EXPORT_DIR/);
    assert.ok(
      !existsSync(destination),
      'a rejected-at-a-later-stage run must not create the destination',
    );
  });
});

test('concurrent commits leave one complete winner set and never overwrite', () => {
  withFixture((root) => {
    const destination = join(root, 'dest');
    // Two invocations racing for the same destination, using the same commit
    // primitive as the script: a private mktemp sibling staging directory and a
    // single same-filesystem no-clobber directory rename.
    const racer = (tag) =>
      `set -eu
stage="$(mktemp -d "${root}/.dest.pto-export-staging.XXXXXX")"
for f in ${ARTIFACTS.join(' ')}; do printf 'synthetic ${tag} %s\\n' "$f" > "$stage/$f"; done
if [ -e "${destination}" ] || [ -L "${destination}" ]; then
  rm -rf -- "$stage"
  echo "LOST: destination appeared before the commit"
  exit 1
fi
id="$(stat -c '%d:%i' -- "$stage")"
mv --no-clobber -T -- "$stage" "${destination}" || { rm -rf -- "$stage"; echo "LOST: rename refused"; exit 1; }
if [ -e "$stage" ] || [ -L "$stage" ]; then
  rm -rf -- "$stage"
  echo "LOST: no-clobber move was skipped"
  exit 1
fi
if [ "$(stat -c '%d:%i' -- "${destination}")" != "$id" ]; then
  echo "LOST: committed directory is not the staged directory"
  exit 1
fi
echo "WON"
`;
    const result = spawnSync('bash', ['-c', `${racer('a')} & ${racer('b')} & wait`], {
      encoding: 'utf8',
      timeout: 120_000,
    });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    const wins = output.split('\n').filter((line) => line.trim() === 'WON').length;
    assert.equal(wins, 1, `exactly one invocation must commit, got ${wins}\n${output}`);

    // The winner's set must be complete and internally consistent: all three
    // artifacts must carry the same tag, so nothing was mixed or overwritten.
    const contents = ARTIFACTS.map((name) => readFileSync(join(destination, name), 'utf8'));
    const tags = new Set(contents.map((value) => value.trim().split(' ')[1]));
    assert.equal(
      tags.size,
      1,
      `the committed set must come from a single winner, got ${[...tags]}`,
    );
    assert.equal(
      readFileSync(join(destination, 'SHA256SUMS'), 'utf8').trim().split(' ')[1],
      tags.values().next().value,
    );

    // No staging directory from either invocation may survive.
    const leftovers = spawnSync(
      'bash',
      ['-c', `ls -d "${root}"/.dest.pto-export-staging.* 2>/dev/null || true`],
      {
        encoding: 'utf8',
      },
    );
    assert.equal((leftovers.stdout ?? '').trim(), '', 'no staging directory may survive');
  });
});
