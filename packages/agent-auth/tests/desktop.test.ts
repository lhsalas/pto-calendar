import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import { desktopFiles, desktopKeyring } from '../src/desktop.js';
import { createProfileFacade } from '../src/profiles.js';

const origin = 'https://pto.example.com';
const token = 'pto_pat_11111111-1111-4111-8111-111111111111.' + 'a'.repeat(64);
const profile = 'default';
const input = { profile, baseUrl: origin, token };
const dirs: string[] = [];
function fixture() {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'desktop-'));
  dirs.push(dir);
  const directory = join(dir, 'auth');
  const store = new Map<string, string>();
  const keyring = desktopKeyring((account) => ({
    getPassword: async () => store.get(account) ?? null,
    setPassword: async (value) => {
      store.set(account, value);
    },
    deleteCredential: async () => store.delete(account),
  }));
  const start = () =>
    createProfileFacade({ createFiles: desktopFiles, createKeyring: () => keyring }, { directory });
  return { directory, store, keyring, start, file: join(directory, 'profile-default.json') };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true });
});

it('shares the profile through the OS store and pins its origin through rotation', async () => {
  const { start, store, keyring, file } = fixture();
  await expect(start().resolve()).rejects.toMatchObject({ code: 'PROFILE_NOT_CONFIGURED' });
  await start().setProfile(input);
  expect(store.size).toBe(1);
  expect(readFileSync(file, 'utf8')).not.toContain(token);
  expect((await start().resolve()).credential.token).toBe(token);
  const other = 'https://other.example.com';
  await expect(keyring.get(profile, other)).resolves.toBeNull();
  await expect(start().resolve({ baseUrl: other })).rejects.toMatchObject({
    code: 'ORIGIN_MISMATCH',
  });
  await expect(start().setProfile({ ...input, baseUrl: other })).rejects.toMatchObject({
    code: 'PROFILE_CONFLICT',
  });
  await start().setProfile({ ...input, token: token.slice(0, -1) + 'b' });
  expect((await start().resolve()).credential.token).not.toBe(token);
  await expect(start().removeProfile(profile)).resolves.toMatchObject({ removed: true });
  expect(store.size).toBe(0);
  await expect(start().resolve()).rejects.toMatchObject({ code: 'PROFILE_NOT_CONFIGURED' });
});

it('refuses concurrent access, forged metadata and plaintext', async () => {
  const { start, directory, file } = fixture();
  await expect(start().setProfile({ ...input, storage: 'file' })).rejects.toMatchObject({
    code: 'FILE_UNSAFE',
  });
  await desktopFiles(directory).withProfile(profile, true, async (port) => {
    await expect(start().resolve()).rejects.toMatchObject({ code: 'FILE_BUSY' });
    expect(await port.remove()).toBe(false);
  });
  for (const text of [
    '{',
    JSON.stringify({
      profile,
      origin,
      storage: 'file',
      token,
      version: 1,
      allowLoopbackHttp: false,
    }),
  ]) {
    writeFileSync(file, text);
    await expect(start().resolve()).rejects.toMatchObject({ code: 'PROFILE_CORRUPT' });
  }
  rmSync(file);
  symlinkSync(directory, file);
  await expect(start().resolve()).rejects.toMatchObject({ code: 'FILE_UNSAFE' });
  rmSync(directory, { recursive: true });
  writeFileSync(directory, '');
  await expect(start().resolve()).rejects.toMatchObject({ code: 'FILE_UNSAFE' });
});

it.each([
  ['NoStorageAccess', 'KEYRING_LOCKED'],
  ['Ambiguous', 'KEYRING_AMBIGUOUS'],
  ['PlatformFailure', 'KEYRING_UNAVAILABLE'],
  ['ERR_DLOPEN_FAILED', 'KEYRING_UNAVAILABLE'],
  ['MODULE_NOT_FOUND', 'KEYRING_UNAVAILABLE'],
])('maps native error %s to safe guidance', async (code, expected) => {
  const keyring = desktopKeyring(() => {
    throw Object.assign(new Error(token), { code });
  });
  await expect(keyring.get(profile, origin)).rejects.toMatchObject({ code: expected });
});

it('rejects a redirected parent before creating a profile', async () => {
  const { directory } = fixture();
  symlinkSync(tmpdir(), directory);
  const files = desktopFiles(join(directory, 'nested'));
  await expect(files.withProfile('work', true, async () => {})).rejects.toMatchObject({
    code: 'FILE_UNSAFE',
  });
});

it('contains keyring failures and cancellations', async () => {
  const unavailable = desktopKeyring(() => {
    throw new Error(token);
  });
  await expect(unavailable.set(profile, origin, token)).rejects.toMatchObject({
    code: 'KEYRING_FAILED',
  });
  await expect(unavailable.get(profile, origin, AbortSignal.abort())).rejects.toMatchObject({
    code: 'INPUT_CANCELLED',
  });
});
