import { randomBytes } from 'node:crypto';

export function runtimeSocket(value = 'unix:///var/run/docker.sock'): string {
  if (!/^unix:\/\/\/[\w./-]+$/.test(value)) {
    throw new Error('DOCKER_HOST must name a local Unix socket (unix:///absolute/path).');
  }
  return value;
}

export function verifyLoopbackBinding(bindings: unknown, port: number): void {
  if (
    !Array.isArray(bindings) ||
    bindings.length !== 1 ||
    bindings[0]?.HostIp !== '127.0.0.1' ||
    bindings[0]?.HostPort !== String(port) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error('The fixture runtime did not publish exactly one IPv4 loopback port.');
  }
}

export function fixtureEnvironment(
  parent: NodeJS.ProcessEnv,
  home: string,
  postgres: { port: number; id: string },
  redisPort: number,
  runtime: { cli: string; hostFlag: string; host: string },
): NodeJS.ProcessEnv {
  const db = `postgresql://pto:pto@127.0.0.1:${postgres.port}`;
  return {
    PATH: parent.PATH,
    CI: parent.CI,
    HOME: home,
    XDG_RUNTIME_DIR: parent.XDG_RUNTIME_DIR,
    DOTENV_PATH: `${home}/empty.env`,
    NODE_ENV: 'test',
    SESSION_SECRET: randomBytes(32).toString('base64'),
    DATABASE_URL: `${db}/pto_test?schema=public`,
    BACKUP_TEST_SOURCE_URL: `${db}/pto_test?schema=public`,
    BACKUP_TEST_TARGET_URL: `${db}/pto_restore_test?schema=public`,
    RATE_LIMIT_TEST_REDIS_URL: `redis://127.0.0.1:${redisPort}/15`,
    PTO_TEST_POSTGRES_ID: postgres.id,
    PTO_TEST_RUNTIME_CLI: runtime.cli,
    PTO_TEST_RUNTIME_HOST_FLAG: runtime.hostFlag,
    PTO_TEST_RUNTIME_HOST: runtime.host,
  };
}
