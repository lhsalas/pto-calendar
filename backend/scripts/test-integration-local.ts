import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';
import { getContainerRuntimeClient } from 'testcontainers';
import {
  fixtureEnvironment,
  runtimeSocket,
  verifyLoopbackBinding,
} from './integration-fixtures.js';

const backend = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const label = 'io.pto-calendar.integration-run';
const runId = randomUUID();
const controller = new AbortController();
let interrupted: number | undefined;

type Cli = {
  cli: string;
  hostFlag: string;
  host: string;
  run(args: string[]): string;
};

function socketVersion(host: string): Promise<{ Components?: { Name: string }[] }> {
  return new Promise((resolve, reject) => {
    const request = get(
      { socketPath: host.slice('unix://'.length), path: '/version' },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`Runtime /version returned HTTP ${response.statusCode}.`));
          return;
        }
        response.setEncoding('utf8');
        let body = '';
        response.on('data', (data: string) => (body += data));
        response.on('error', reject);
        response.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.setTimeout(5_000, () => request.destroy(new Error('Runtime socket timed out.')));
    request.on('error', reject);
  });
}

function findCli(name: string, path: string): string {
  for (const directory of path.split(delimiter).filter(Boolean)) {
    const file = resolve(directory, name);
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // Continue looking on PATH.
    }
  }
  throw new Error(`Install the ${name} CLI and make it available on PATH.`);
}

async function connect(host: string, home: string): Promise<Cli> {
  const version = await socketVersion(host);
  const podman = version.Components?.some(({ Name }) => Name === 'Podman Engine');
  const cli = findCli(podman ? 'podman' : 'docker', process.env.PATH ?? '');
  const hostFlag = podman ? '--url' : '--host';
  const run = (args: string[]) =>
    execFileSync(cli, [hostFlag, host, ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15_000,
    }).trim();
  run(['version']);

  // Testcontainers checks this directory for a higher-priority tc.host setting.
  process.env.HOME = home;
  for (const key of Object.keys(process.env)) {
    if (
      key.startsWith('TESTCONTAINERS_') ||
      key.startsWith('DOCKER_') ||
      key === 'RYUK_CONTAINER_IMAGE'
    ) {
      delete process.env[key];
    }
  }
  process.env.DOCKER_HOST = host;
  process.env.TESTCONTAINERS_HOST_OVERRIDE = '127.0.0.1';
  if (podman) process.env.TESTCONTAINERS_RYUK_DISABLED = 'true';
  return { cli, host, hostFlag, run };
}

async function verifyOwner(runtime: Cli, id: string): Promise<void> {
  // Confirm the CLI can see this exact container before its ports are published.
  try {
    const owner = runtime.run(['inspect', '--format', `{{index .Config.Labels "${label}"}}`, id]);
    if (owner !== runId) throw new Error('Unexpected test container ownership label.');
  } catch {
    // Testcontainers can try another socket if its configured one becomes unusable.
    // This handle is for the container just created by the library.
    const { container } = await getContainerRuntimeClient();
    await container.getById(id).remove({ force: true, v: true });
    throw new Error('Testcontainers and the runtime CLI did not use the same local socket.');
  }
  controller.signal.throwIfAborted();
}

// v12.2.2 does not expose a host IP option on withExposedPorts. Keep the
// modules' built-in port tracking and set Docker's HostIp before creation.
const loopback = { HostIp: '127.0.0.1', HostPort: '0' };

class LocalPostgres extends PostgreSqlContainer {
  constructor(private readonly runtime: Cli) {
    super('postgres:16-alpine');
    this.hostConfig.PortBindings = { '5432/tcp': [loopback] };
  }

  protected override containerCreated(id: string): Promise<void> {
    return verifyOwner(this.runtime, id);
  }
}

class LocalRedis extends RedisContainer {
  constructor(private readonly runtime: Cli) {
    super('redis:7-alpine');
    this.hostConfig.PortBindings = { '6379/tcp': [loopback] };
  }

  protected override containerCreated(id: string): Promise<void> {
    return verifyOwner(this.runtime, id);
  }
}

function runChild(
  name: 'prisma' | 'vitest',
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  controller.signal.throwIfAborted();
  const manifest = require.resolve(`${name}/package.json`);
  const executable = resolve(dirname(manifest), require(manifest).bin[name]);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [executable, ...args], {
      cwd: backend,
      env,
      stdio: 'inherit',
      detached: true,
    });
    let killTimer: NodeJS.Timeout | undefined;
    let spawnError: Error | undefined;
    const kill = (signal: NodeJS.Signals) => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    };
    const stop = () => {
      kill('SIGTERM');
      killTimer = setTimeout(() => kill('SIGKILL'), 5_000);
    };
    controller.signal.addEventListener('abort', stop, { once: true });
    child.once('error', (error) => (spawnError = error));
    child.once('close', (code, signal) => {
      controller.signal.removeEventListener('abort', stop);
      clearTimeout(killTimer);
      if (controller.signal.aborted) kill('SIGKILL');
      if (spawnError) reject(spawnError);
      else if (code === 0) resolve();
      else reject(new Error(`${name} exited with ${signal ?? code}.`));
    });
  });
}

function ownedContainers(runtime: Cli): string[] {
  const ids = runtime.run(['ps', '-aq', '--no-trunc', '--filter', `label=${label}=${runId}`]);
  return ids ? ids.split(/\s+/) : [];
}

async function main(): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'pto-integration-'));
  let runtime: Cli | undefined;
  for (const [signal, status] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    process.on(signal, () => {
      interrupted ??= status;
      controller.abort(new Error(`Received ${signal}.`));
    });
  }
  try {
    writeFileSync(join(home, 'empty.env'), '');
    try {
      runtime = await connect(runtimeSocket(process.env.DOCKER_HOST), home);
    } catch (error) {
      throw new Error(
        `${(error as Error).message} Start Docker or expose the rootless Podman socket; see docs/podman.md.`,
      );
    }
    process.stdout.write(`Managed integration fixtures (${label}=${runId})\n`);
    controller.signal.throwIfAborted();
    const postgres = await new LocalPostgres(runtime)
      .withLabels({ [label]: runId })
      .withStartupTimeout(30_000)
      .withDatabase('pto_test')
      .withUsername('pto')
      .withPassword('pto')
      .start();
    controller.signal.throwIfAborted();
    const redis = await new LocalRedis(runtime)
      .withLabels({ [label]: runId })
      .withStartupTimeout(30_000)
      .start();
    controller.signal.throwIfAborted();
    const postgresPort = postgres.getMappedPort(5432);
    const redisPort = redis.getMappedPort(6379);
    for (const [id, port, mapped] of [
      [postgres.getId(), 5432, postgresPort],
      [redis.getId(), 6379, redisPort],
    ] as const) {
      const ports = JSON.parse(
        runtime.run(['inspect', '--format', '{{json .NetworkSettings.Ports}}', id]),
      );
      verifyLoopbackBinding(ports[`${port}/tcp`], mapped);
    }
    if (postgresPort === redisPort) throw new Error('Fixtures must have distinct host ports.');
    process.stdout.write(`PostgreSQL 127.0.0.1:${postgresPort}, Redis 127.0.0.1:${redisPort}\n`);
    const env = fixtureEnvironment(
      process.env,
      home,
      { port: postgresPort, id: postgres.getId() },
      redisPort,
      runtime,
    );
    await runChild('prisma', ['migrate', 'deploy'], env);
    await runChild(
      'vitest',
      ['run', '--config', 'vitest.integration.config.ts', ...process.argv.slice(2)],
      env,
    );
  } catch (error) {
    console.error(`Managed integration: ${(error as Error).message}`);
    process.exitCode = 1;
  } finally {
    try {
      const ids = runtime ? ownedContainers(runtime) : [];
      if (runtime && ids.length) runtime.run(['rm', '-f', '-v', ...ids]);
    } catch (error) {
      console.error(
        `Could not clean up fixtures labelled ${label}=${runId}: ${(error as Error).message}`,
      );
      process.exitCode = 1;
    } finally {
      rmSync(home, { recursive: true, force: true });
      process.exitCode = interrupted ?? process.exitCode;
    }
  }
}

await main();
