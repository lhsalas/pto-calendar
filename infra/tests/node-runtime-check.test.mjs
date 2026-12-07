import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MINIMUM_SUPPORTED_VERSION, compareVersions, parseVersion } from './node-version.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pinned = readFileSync(resolve(root, '.nvmrc'), 'utf8').trim();
const { major, minor, patch } = parseVersion(pinned);
const newerPatch = `${major}.${minor}.${patch + 1}`;
const priorLts = '24.23.0';
const priorRelease = '26.13.1';
const otherMajor = `${major + 1}.0.0`;
const checker = resolve(root, 'infra/tests/node-runtime-check.mjs');
const run = (...args) => spawnSync(process.execPath, [checker, ...args], { encoding: 'utf8' });

test('the supported minimum rejects older LTS releases', () => {
  assert.equal(compareVersions(pinned, MINIMUM_SUPPORTED_VERSION) >= 0, true);
  for (const older of [priorLts, priorRelease]) {
    assert.equal(compareVersions(older, MINIMUM_SUPPORTED_VERSION) < 0, true);
  }
});

test('version parsing accepts a runtime prefix and compares versions numerically', () => {
  assert.deepEqual(parseVersion(' v26.14.0\n'), { major: 26, minor: 14, patch: 0 });
  assert.equal(compareVersions('26.14.10', '26.14.3') > 0, true);
  for (const invalid of ['', '26', '26.14', '26.14.0-alpine', 'not-a-version']) {
    assert.throws(() => parseVersion(invalid), /Unparseable/);
  }
});

for (const actual of [pinned, `v${pinned}`]) {
  test(`runtime checker accepts the exact pin ${actual}`, () => {
    const result = run('--actual', actual);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /exact match/);
  });
}

test('runtime checker accepts an explicit floor only when it matches the pin', () => {
  const result = run('--actual', `v${pinned}`, '--floor', pinned);
  assert.equal(result.status, 0, result.stderr);
});

for (const actual of [priorLts, priorRelease, newerPatch, otherMajor]) {
  test(`runtime checker rejects a stale, divergent, or other-major runtime: ${actual}`, () => {
    const result = run('--actual', actual);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /must exactly match/);
  });
}

for (const floor of [priorLts, newerPatch, otherMajor]) {
  test(`runtime checker cannot override the pin with --floor ${floor}`, () => {
    const result = run('--actual', `v${pinned}`, '--floor', floor);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /must equal the .nvmrc baseline/);
  });
}

for (const args of [
  [],
  ['--actual'],
  ['--actual', 'not-a-version'],
  ['--actual', `v${pinned}`, '--floor'],
  ['--actual', `v${pinned}`, '--floor', 'not-a-version'],
  ['--unexpected'],
]) {
  test(`runtime checker fails closed on invalid arguments ${JSON.stringify(args)}`, () => {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /error:/);
  });
}

test('runtime checker documents its arguments', () => {
  const result = run('--help');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage:/);
});
