import { randomBytes, randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createAgentAuth } from '@pto-calendar/agent-auth';

import { resolveInputFor } from '../src/tools.js';

const file = vi.hoisted(() => ({
  openSync: vi.fn(),
  fstatSync: vi.fn(),
  readFileSync: vi.fn(),
  readSync: vi.fn(),
  closeSync: vi.fn(),
}));
vi.mock('node:fs', async (load) => ({ ...(await load<Record<string, unknown>>()), ...file }));

const path = '/etc/pto/api-token';
const token = 'pto_pat_' + randomUUID() + '.' + randomBytes(32).toString('hex');
const origin = 'https://pto.example.com';
const env = { PTO_API_ORIGIN: origin, PTO_API_TOKEN_FILE: path };
const launch = { allowLoopbackHttp: false };
const signal = new AbortController().signal;
const mount = '33 5 0:10 /secret ' + path + ' ro,relatime - tmpfs tmpfs rw';
const input = () => resolveInputFor(launch, env, signal);
function content(value: string) {
  file.fstatSync.mockReturnValue({ isFile: () => true, size: value.length });
  file.readSync.mockImplementation((_fd: number, buffer: Buffer) => buffer.write(value));
}

describe('read-only secret projection shared by MCP reads and writes', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    file.openSync.mockReturnValue(7);
    file.readFileSync.mockImplementation((name: string) =>
      name === '/proc/self/fdinfo/7' ? 'pos:\t0\nmnt_id:\t33\n' : mount,
    );
    content(token);
  });

  it.each(['', '\n', '\r\n'])('uses the existing resolver and supports ending %j', async (end) => {
    content(token + end);
    const auth = createAgentAuth();
    const { credential } = await auth.resolve(input());
    expect(credential.origin).toBe(origin);
    expect(credential.token === token).toBe(true);
    expect(file.closeSync).toHaveBeenCalledWith(7);
    expect(file.openSync).toHaveBeenCalledWith(path, expect.any(Number));
    expect(env).not.toHaveProperty('PTO_API_TOKEN');
    content(token + '\nextra');
    await expect(auth.resolve(input())).rejects.toMatchObject({ code: 'INVALID_TOKEN' });
    expect(file.openSync).toHaveBeenCalledTimes(2);
  });

  it('refuses conflicts, incomplete or inherited settings and cancellation before opening', () => {
    for (const settings of [
      { ...env, PTO_API_TOKEN: '' },
      { ...env, PTO_API_TOKEN: token },
      { ...env, PTO_API_ORIGIN: '' },
      { PTO_API_TOKEN_FILE: path },
      { ...env, PTO_API_TOKEN_FILE: '/other' },
      Object.assign(Object.create({ PTO_API_ORIGIN: origin }), { PTO_API_TOKEN_FILE: path }),
    ])
      expect(() => resolveInputFor(launch, settings, signal)).toThrow();
    expect(() => resolveInputFor({ ...launch, profile: 'default' }, env, signal)).toThrow();
    expect(() => resolveInputFor(launch, env, AbortSignal.abort())).toThrow();
    expect(file.openSync).not.toHaveBeenCalled();
  });

  it('requires the exact descriptor mount and its read-only flag', () => {
    for (const record of [
      mount.replace('ro,', 'rw,'),
      mount.replace(path, '/'),
      mount.replace('33 ', '32 '),
      mount.replace('ro,relatime', 'rw,relatime') + '\n' + mount.replace('33 ', '23 '),
    ]) {
      file.readFileSync.mockReturnValueOnce('mnt_id:\t33').mockReturnValueOnce(record);
      expect(input).toThrow(expect.objectContaining({ code: 'CREDENTIAL_MISSING' }));
    }
    file.readFileSync.mockReturnValueOnce('no mount id');
    expect(input).toThrow();
    expect(file.readSync).not.toHaveBeenCalled();
    expect(file.closeSync).toHaveBeenCalledTimes(5);
  });

  it('rejects non-files, size changes, large or empty files and hides OS errors', () => {
    for (const stat of [
      { isFile: () => false },
      { isFile: () => true, size: 256 },
      { isFile: () => true, size: 0 },
      { isFile: () => true, size: token.length - 1 },
    ]) {
      file.fstatSync.mockReturnValueOnce(stat);
      expect(input).toThrow(expect.objectContaining({ code: 'CREDENTIAL_MISSING' }));
    }
    file.openSync.mockImplementationOnce(() => {
      throw new Error('private OS details');
    });
    expect(input).toThrow(expect.objectContaining({ code: 'CREDENTIAL_MISSING' }));
    expect(file.readSync).toHaveBeenCalledTimes(1);
    expect(file.closeSync).toHaveBeenCalledTimes(4);
  });
});
