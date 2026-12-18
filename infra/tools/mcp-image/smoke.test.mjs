// Linux native runners only. No external service, host keyring or real PAT.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';

import { REVIEWED_ARTIFACT_VERSION as version } from '../../agent-artifacts/inventory.mjs';

const engine = process.env.CONTAINER_ENGINE || 'docker';
const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
const image = process.env.MCP_TEST_IMAGE || 'localhost/pto-calendar-mcp:' + version + '-' + arch;
const secret = '/etc/pto/api-token';
const token = 'pto_pat_' + randomUUID() + '.' + randomBytes(32).toString('hex');
const day = '2026-12-07';

test('image runs the packaged MCP server as a non-root stdio process', () => {
  assert.ok(arch);
  const [info] = JSON.parse(
    execFileSync(engine, ['image', 'inspect', image], { encoding: 'utf8' }),
  );
  assert.equal(info.Os + '/' + info.Architecture, 'linux/' + arch);
  assert.equal(info.Config.User, 'node');
  assert.equal(info.Config.Labels['org.opencontainers.image.version'], version);
  assert.deepEqual(info.Config.Entrypoint, ['node', '/app/pto-mcp.mjs']);
  assert.deepEqual(Object.keys(info.Config.ExposedPorts ?? {}), []);
  assert.ok(!info.Config.Env.some((value) => value.startsWith('PTO_API_TOKEN=')));
});

test(
  'container discovery, credentials and per-call write gates',
  { timeout: 120000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'pto-mcp-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    // The test file lives in a private directory. UID 1000 can differ from the CI user.
    const file = join(dir, 'synthetic');
    writeFileSync(file, token + '\n', { mode: 0o600 });
    chmodSync(file, 0o444); // Do not let a restrictive CI umask affect this synthetic fixture.
    const calls = [];
    const server = createServer((req, res) => {
      const valid =
        req.method === 'GET' &&
        req.url.startsWith('/pto?') &&
        req.headers.authorization === 'Bearer ' + token;
      calls.push(valid);
      res.writeHead(valid ? 200 : 403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items: [], nextCursor: null, hasMore: false }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const origin = { PTO_API_ORIGIN: 'http://127.0.0.1:' + server.address().port };
    const environment = { ...origin, PTO_API_TOKEN: token };
    const mounted = { ...origin, PTO_API_TOKEN_FILE: secret };

    async function check(settings, { mount, ok = false, profile = false, owner = false } = {}) {
      const before = calls.length;
      const writes = settings.PTO_MCP_WRITES === '1';
      const args = [
        'run',
        '--rm',
        '-i',
        '--read-only',
        '--network=host',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        ...(owner && engine === 'podman' ? ['--userns=keep-id'] : []),
        ...(owner ? ['--user', process.getuid() + ':' + process.getgid()] : []),
        ...Object.keys(settings).flatMap((name) => ['-e', name]),
        ...(mount
          ? ['-v', file + ':' + secret + ':' + mount + (engine === 'podman' ? ',Z' : '')]
          : []),
        image,
        '--allow-loopback-http',
        ...(profile ? ['--profile', 'default'] : []),
      ];
      // Forward only the names in this scenario. Never interpolate a value into argv.
      assert.ok(!args.join(' ').includes(token));
      const child = spawn(engine, args, { env: { ...process.env, ...settings }, timeout: 20000 });
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.stdin.on('error', () => {});
      const exit = once(child, 'close');
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      async function rpc(id, method, params) {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        if (id === undefined) return;
        const { value } = await lines.next();
        assert.ok(value && !value.includes(token), 'Missing or unsafe MCP output');
        const reply = JSON.parse(value);
        assert.equal(reply.id, id);
        return reply;
      }
      try {
        const init = await rpc(1, 'initialize', {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'fixture', version: '1' },
        });
        assert.equal(init.result.serverInfo.version, version);
        await rpc(undefined, 'notifications/initialized', {});
        const discovery = await rpc(2, 'tools/list', {});
        assert.deepEqual(
          discovery.result.tools.map((tool) => tool.name),
          ['pto_list', 'pto_get', ...(writes ? ['pto_create', 'pto_update', 'pto_delete'] : [])],
        );
        const rejected = await rpc(3, 'tools/call', {
          name: 'pto_create',
          arguments: {
            mode: 'apply',
            startDate: day,
            endDate: day,
            dayPart: 'all_day',
            idempotencyKey: 'v1.' + Date.now() + '.' + randomUUID(),
          },
        });
        if (writes) assert.equal(rejected.result.structuredContent.ok, false);
        else assert.equal(rejected.error.code, -32602);
        assert.equal(calls.length, before);
        const read = await rpc(4, 'tools/call', {
          name: 'pto_list',
          arguments: { from: day, to: day },
        });
        const result = read.result.structuredContent;
        assert.equal(result.ok, ok, 'Unexpected credential result');
        if (!ok) assert.ok(['LOCAL', 'AUTH'].includes(result.error.code));
        assert.deepEqual(calls.slice(before), ok ? [true] : []);
      } finally {
        child.stdin.end();
        const [code] = await exit;
        assert.ok(!stderr.includes(token), 'Unsafe stderr');
        assert.equal(code, 0, 'Container did not stop cleanly');
      }
    }

    await check({});
    await check(environment, { ok: true });
    await check(mounted, { mount: 'ro', ok: true });
    await check(origin);
    await check({ PTO_API_TOKEN: token });
    await check(mounted);
    await check(mounted, { mount: 'rw' });
    await check({ ...environment, ...mounted }, { mount: 'ro' });
    await check(mounted, { mount: 'ro', profile: true });
    await check({ ...mounted, PTO_MCP_WRITES: '1' }, { mount: 'ro', ok: true });

    // The owner's numeric IDs work with a conventional Docker daemon. Rootless
    // Podman can preserve them explicitly. Docker remapped users need other IDs.
    const remapped =
      engine === 'docker' &&
      /rootless|userns/.test(
        execFileSync(engine, ['info', '--format', '{{json .SecurityOptions}}'], {
          encoding: 'utf8',
        }),
      );
    if (!remapped && process.getuid() !== 0) {
      chmodSync(file, 0o600);
      await check(mounted, { mount: 'ro', ok: true, owner: true });
    }
  },
);
