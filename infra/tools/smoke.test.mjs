// Exercise the shipped bytes in a fresh home, through the rendered installer.
// The only network peer is this process. Never pass a user credential to the tests.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { parse } from 'jsonc-parser';
import { REVIEWED_ARTIFACT_VERSION as version } from '../agent-artifacts/inventory.mjs';

const win = process.platform === 'win32';
const asset = `pto-${version}-${process.platform}-${process.arch}.tar.gz`;
const dist = resolve('dist/tools');
const token = 'pto_pat_' + randomUUID() + '.' + randomBytes(32).toString('hex');
const read = (path) => readFileSync(path, 'utf8');
const date = '2026-12-07';

test(
  'verified install, discovery, shared keyring, managed credentials, upgrade and uninstall',
  { timeout: 180000 },
  async (t) => {
    const home = mkdtempSync(join(realpathSync(tmpdir()), 'pto home '));
    t.after(() => rmSync(home, { force: true, recursive: true }));
    const root = join(home, '.pto-calendar', 'tools');
    const bin = join(root, 'bin');
    const skill = join(home, '.agents', 'skills', 'pto-calendar-cli', 'SKILL.md');
    const config = join(
      home,
      process.platform === 'darwin' ? 'Library/Application Support' : 'config',
      'Code',
      'User',
      'mcp.json',
    );
    mkdirSync(dirname(config), { recursive: true });
    writeFileSync(
      config,
      '{\n // unrelated\n "servers":{"other":{"command":"keep"}},\n "custom":true\n}',
    );
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, 'config'),
      XDG_CONFIG_HOME: join(home, 'config'),
      SHELL: '/bin/bash',
    };
    for (const key of Object.keys(env))
      if (/^(PTO_|NODE_OPTIONS|NODE_PATH)/i.test(key)) delete env[key];

    let corrupt = true;
    let calls = 0;
    const server = createServer((req, res) => {
      if (req.url === '/' + asset) {
        if (corrupt) return res.end('corrupt');
        return createReadStream(join(dist, asset)).pipe(res);
      }
      calls++;
      if (
        req.method !== 'GET' ||
        !req.url.startsWith('/pto?') ||
        req.headers.authorization !== 'Bearer ' + token
      ) {
        res.writeHead(401);
        return res.end();
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ items: [], nextCursor: null, hasMore: false }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const origin = 'http://127.0.0.1:' + server.address().port;
    const managed = { PTO_API_ORIGIN: origin, PTO_API_TOKEN: token };

    function start(command, args, extra = {}) {
      const child = spawn(command, args, { cwd: home, env: { ...env, ...extra }, timeout: 45000 });
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.stdin.on('error', () => {});
      const exit = once(child, 'close').then(([code]) => {
        assert.ok(!stderr.includes(token), 'Leaked secret on stderr');
        return { code, stderr };
      });
      return { child, exit };
    }

    async function run(command, args, { extra, input = '', fail = false } = {}) {
      const { child, exit } = start(command, args, extra);
      let stdout = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stdin.end(input);
      const { code, stderr } = await exit;
      assert.ok(!stdout.includes(token), 'Leaked secret on stdout');
      assert.equal(code === 0, !fail, 'Unexpected exit ' + code + ' ' + stderr.slice(-400));
      return stdout;
    }
    function cli(args, options) {
      // No shell interpolation of external data. These are fixture arguments.
      return win
        ? run('cmd.exe', ['/d', '/c', 'pto.cmd', ...args], options)
        : run('pto', args, options);
    }
    async function mcp(extra = {}, profile = [], discovery = false) {
      const settings = parse(read(config));
      assert.equal(settings.servers.other.command, 'keep');
      assert.ok(settings.custom && read(config).includes('// unrelated'));
      assert.ok(!read(config).includes(token));
      const { command, args } = settings.servers['pto-calendar'];
      const { child, exit } = start(command, [...args, '--allow-loopback-http', ...profile], extra);
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      async function rpc(id, method, params) {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        if (id === undefined) return;
        const { value } = await lines.next();
        assert.ok(value && !value.includes(token), 'Missing or unsafe MCP response to ' + method);
        const response = JSON.parse(value);
        assert.equal(response.id, id);
        return response.result;
      }
      try {
        await rpc(1, 'initialize', {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'test', version: '1' },
        });
        await rpc(undefined, 'notifications/initialized', {});
        const { tools } = await rpc(2, 'tools/list', {});
        assert.deepEqual(
          tools.map((t) => t.name),
          ['pto_list', 'pto_get'],
        );
        if (!discovery) {
          const result = await rpc(3, 'tools/call', {
            name: 'pto_list',
            arguments: { from: date, to: date },
          });
          return result.structuredContent?.ok === true;
        }
      } finally {
        child.stdin.end();
        assert.equal((await exit).code, 0);
      }
    }

    execFileSync(process.execPath, ['infra/tools/render.mjs', '--local']);
    const name = win ? 'install.ps1' : 'install.sh';
    const script = join(home, name);
    // Only the disposable copy uses loopback HTTP or a process-scoped test PATH.
    const rendered = read(join(dist, name))
      .replace(
        'https://github.com/lhsalas/pto-calendar/releases/download/tools-v' + version,
        origin,
      )
      .replace("--proto '=https'", "--proto '=http'")
      .replace("$Scope = 'User'", "$Scope = 'Process'");
    writeFileSync(script, rendered);
    const setup = (flags, fail = false) =>
      win
        ? run('pwsh', ['-NoProfile', '-File', script, ...flags.map((f) => f.slice(1))], { fail })
        : run('sh', [script, ...flags], { fail });
    await setup([], true);
    assert.equal(existsSync(root), false);
    corrupt = false;
    await setup(['--skill', '--mcp']);
    env.PATH = bin + (win ? ';' : ':') + process.env.PATH;
    if (win)
      for (const key in env) if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete env[key];
    assert.equal((await cli(['--version'])).trim(), version);
    assert.match(await cli(['--help']), /auth login/);
    assert.ok(read(skill).includes('pto-calendar-cli'));
    await mcp({}, [], true);
    assert.equal(calls, 0);
    const list = ['list', '--from', date, '--to', date, '--allow-loopback-http', '--json'];
    await cli(['auth', 'login'], { fail: true });
    await cli(['auth', 'set', '--origin', origin, '--allow-loopback-http', '--token-stdin'], {
      input: token + '\n',
    });
    try {
      for (const extra of [{}, managed]) {
        assert.ok(JSON.parse(await cli(list, { extra })).ok);
        assert.equal(await mcp(extra), true);
      }
      const before = calls;
      assert.equal(before, 4);
      for (const [extra, args] of [
        [{ PTO_API_ORIGIN: origin }, []],
        [{ PTO_API_TOKEN: token }, []],
        [managed, ['--profile', 'default']],
      ]) {
        await cli([...list, ...args], { extra, fail: true });
        assert.equal(await mcp(extra, args), false);
      }
      await cli([...list, '--origin', 'https://other.example.com'], { fail: true });
      assert.equal(calls, before);
      // Switch an occupied installation to a fresh verified archive.
      await setup([]);
      assert.equal(await mcp(), true);
      assert.ok(JSON.parse(await cli(list)).ok);
      writeFileSync(join(root, 'foreign'), 'keep');
      await setup(['--uninstall'], true);
      assert.equal(read(join(root, 'foreign')), 'keep');
      rmSync(join(root, 'foreign'));
    } finally {
      await cli(['auth', 'remove']);
    }
    await setup(['--uninstall']);
    assert.equal(existsSync(root), false);
    assert.equal(existsSync(skill), false);
    assert.deepEqual(parse(read(config)).servers, { other: { command: 'keep' } });
  },
);
