import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  fixtureEnvironment,
  runtimeSocket,
  verifyLoopbackBinding,
} from '../../scripts/integration-fixtures.js';

describe('managed local integration fixtures', () => {
  it('rejects remote container runtimes', () => {
    expect(runtimeSocket()).toBe('unix:///var/run/docker.sock');
    expect(runtimeSocket('unix:///run/user/1000/podman/podman.sock')).toContain('/podman.sock');
    for (const host of ['ssh://other', 'tcp://127.0.0.1:2375', 'unix://other/socket']) {
      expect(() => runtimeSocket(host)).toThrow('local Unix socket');
    }
  });

  it('requires inspection to show a single, matching loopback binding', () => {
    const loopback = { HostIp: '127.0.0.1', HostPort: '43001' };
    expect(() => verifyLoopbackBinding([loopback], 43001)).not.toThrow();
    for (const bindings of [
      null,
      [{ ...loopback, HostIp: '0.0.0.0' }],
      [loopback, { ...loopback, HostIp: '::' }],
      [{ ...loopback, HostPort: '5432' }],
    ]) {
      expect(() => verifyLoopbackBinding(bindings, 43001)).toThrow(
        'exactly one IPv4 loopback port',
      );
    }
  });

  it('isolates worker env and the actual dotenv import from parent and working-directory settings', () => {
    const root = mkdtempSync(join(tmpdir(), 'pto-integration-env-test-'));
    try {
      const dotenv = createRequire(import.meta.url).resolve('dotenv/config');
      writeFileSync(
        join(root, '.env'),
        'DATABASE_URL=dotenv-db\nRATE_LIMIT_REDIS_URL=dotenv-redis\n',
      );
      writeFileSync(join(root, 'empty.env'), '');
      const env = fixtureEnvironment(
        {
          CI: 'true',
          DATABASE_URL: 'parent-db',
          BACKUP_TEST_SOURCE_URL: 'parent-source',
          BACKUP_TEST_TARGET_URL: 'parent-target',
          RATE_LIMIT_TEST_REDIS_URL: 'parent-redis',
          RATE_LIMIT_REDIS_URL: 'parent-service-redis',
          SESSION_SECRET: 'parent-secret',
          DOTENV_PATH: '.env',
          DOTENV_OVERRIDE: 'true',
        },
        root,
        { port: 43001, id: 'owned' },
        43002,
        { cli: '/usr/bin/podman', hostFlag: '--url', host: 'unix:///tmp/runtime.sock' },
      );
      const actual = execFileSync(
        process.execPath,
        [
          '--require',
          dotenv,
          '-e',
          `process.stdout.write(JSON.stringify([
          process.env.DATABASE_URL, process.env.RATE_LIMIT_REDIS_URL, process.env.RATE_LIMIT_TEST_REDIS_URL,
          process.env.BACKUP_TEST_SOURCE_URL, process.env.BACKUP_TEST_TARGET_URL, process.env.PTO_TEST_POSTGRES_ID
        ]))`,
        ],
        { cwd: root, env, encoding: 'utf8' },
      );
      expect(JSON.parse(actual)).toEqual([
        'postgresql://pto:pto@127.0.0.1:43001/pto_test?schema=public',
        null,
        'redis://127.0.0.1:43002/15',
        'postgresql://pto:pto@127.0.0.1:43001/pto_test?schema=public',
        'postgresql://pto:pto@127.0.0.1:43001/pto_restore_test?schema=public',
        'owned',
      ]);
      expect(env.SESSION_SECRET).toHaveLength(44);
      expect(env.CI).toBe('true');
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});
