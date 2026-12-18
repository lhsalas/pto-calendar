// Exercise the shipped bytes in a fresh home, through the rendered installer.
// The only network peer is this process. Never pass a user credential to the tests.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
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
import { join, dirname, resolve, matchesGlob } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { parse } from 'jsonc-parser';
import { parse as yaml } from 'yaml';
import { REVIEWED_ARTIFACT_VERSION as version } from '../agent-artifacts/inventory.mjs';

const win = process.platform === 'win32';
const asset = `pto-${version}-${process.platform}-${process.arch}.tar.gz`;
const dist = resolve('dist/tools');
const tokenId = randomUUID();
const token = 'pto_pat_' + tokenId + '.' + randomBytes(32).toString('hex');
const read = (path) => readFileSync(path, 'utf8');
const date = '2026-12-07';

test('a client tag cannot trigger app CI or production deployment', () => {
  const workflow = (name) => yaml(read('.github/workflows/' + name + '.yml'));
  const tools = workflow('tools');
  const ci = workflow('ci');
  const deploy = workflow('deploy-oci');
  const tag = 'tools-v' + version;
  assert.ok(tools.on.push.tags.some((pattern) => matchesGlob(tag, pattern)));
  assert.ok(!tools.on.push.tags.some((pattern) => matchesGlob('v' + version, pattern)));
  assert.ok(!ci.on.push.tags.some((pattern) => matchesGlob(tag, pattern)));
  assert.equal(deploy.on.push, undefined);
  assert.deepEqual(deploy.on.workflow_run.workflows, [ci.name]);
  assert.notEqual(tools.name, ci.name);
});

test('only a verified tools tag can publish MCP, and release notes wait for both public pulls', () => {
  const { jobs, permissions } = yaml(read('.github/workflows/tools.yml'));
  assert.deepEqual(permissions, { contents: 'read' });
  assert.deepEqual(
    Object.keys(jobs).filter((name) => jobs[name].permissions?.packages === 'write'),
    ['publish-image'],
  );
  assert.equal(jobs.native.needs, 'verify');
  assert.equal(jobs['image-index'].needs, 'native');
  const push = jobs['publish-image'];
  assert.deepEqual(push.needs, ['verify', 'native', 'image-index']);
  assert.ok(push.if.includes("github.event_name == 'push'"));
  assert.ok(push.if.includes("startsWith(github.ref, 'refs/tags/tools-v')"));
  assert.deepEqual(jobs.anonymous.needs, ['image-index', 'publish-image']);
  assert.deepEqual(jobs.anonymous.strategy.matrix.runner, ['ubuntu-24.04', 'ubuntu-24.04-arm']);
  assert.ok(jobs.publish.needs.includes('anonymous'));
});

test('release assembly requires all six target archives and embeds their checksums', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'assembly-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const out = join(cwd, 'dist', 'tools');
  mkdirSync(out, { recursive: true });
  const render = () =>
    execFileSync(process.execPath, [resolve('infra/tools/render.mjs')], { cwd, stdio: 'pipe' });
  for (const os of ['linux', 'darwin', 'win32']) {
    for (const arch of ['x64', 'arm64']) {
      const platform = os + '-' + arch;
      if (platform === 'win32-arm64') assert.throws(render);
      writeFileSync(join(out, 'pto-' + version + '-' + platform + '.tar.gz'), platform);
    }
  }
  render();
  const manifest = read(join(out, 'SHA256SUMS')).trim().split('\n');
  assert.equal(manifest.length, 6);
  for (const entry of manifest) {
    const [hash, archive] = entry.split('  ');
    const script = read(join(out, archive.includes('win32') ? 'install.ps1' : 'install.sh'));
    assert.ok(script.includes(hash));
    assert.match(hash, /^[a-f0-9]{64}$/);
  }
});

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
    const actor = randomUUID();
    const keys = [];
    const server = createServer((req, res) => {
      if (req.url === '/' + asset) {
        if (corrupt) return res.end('corrupt');
        return createReadStream(join(dist, asset)).pipe(res);
      }
      calls++;
      if (req.headers.authorization !== 'Bearer ' + token) {
        res.writeHead(401);
        return res.end();
      }
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET' && req.url === '/auth/me') {
        return res.end(
          JSON.stringify({
            id: actor,
            role: 'member',
            auth: {
              method: 'pat',
              tokenId,
              scopes: ['pto:read', 'pto:create'],
              expiresAt: '2099-01-01T00:00:00.000Z',
            },
          }),
        );
      }
      if (req.method === 'POST' && req.url === '/pto') {
        const key = req.headers['idempotency-key'];
        keys.push(key);
        // Lose the first response after receiving the create. Only the same key may replay.
        if (keys.length === 1 || !key || keys[0] !== key) return res.destroy();
        const issued = Number(key.split('.')[1]);
        const now = new Date(issued).toISOString();
        res.writeHead(201, {
          'idempotency-replayed': 'true',
          'idempotency-key-expires-at': new Date(issued + 86400000).toISOString(),
        });
        return res.end(
          JSON.stringify({
            id: randomUUID(),
            userId: actor,
            startDate: date,
            endDate: date,
            dayPart: 'all_day',
            note: null,
            version: 1,
            createdAt: now,
            updatedAt: now,
          }),
        );
      }
      assert.equal(req.method, 'GET');
      assert.ok(req.url.startsWith('/pto?'));
      res.end(JSON.stringify({ items: [], nextCursor: null, hasMore: false }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const origin = 'http://127.0.0.1:' + server.address().port;
    const managed = { PTO_API_ORIGIN: origin, PTO_API_TOKEN: token };

    // The macOS User Keychain selection belongs to the runner's login home.
    // Keep the installer and agent config in the synthetic home. Only a fresh
    // hosted Mac can use its disposable login home for CLI/MCP processes.
    const clientEnv = {};
    if (process.platform === 'darwin' && process.env.RUNNER_ENVIRONMENT === 'github-hosted') {
      const login = process.env.HOME;
      const keychain = execFileSync('/usr/bin/security', ['default-keychain', '-d', 'user'], {
        encoding: 'utf8',
      });
      assert.ok(
        keychain.includes(join(process.env.RUNNER_TEMP, 'pto-test.keychain-db')),
        'Missing isolated default Keychain',
      );
      assert.ok(!existsSync(join(login, '.config', 'pto-calendar', 'agent-auth')));
      assert.ok(!existsSync(join(login, '.local', 'state', 'pto-calendar', 'create-intents')));
      clientEnv.HOME = login;
    }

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
        : run('pto', args, { ...options, extra: { ...clientEnv, ...options?.extra } });
    }
    async function mcp(extra = {}, profile = [], discovery = false) {
      const settings = parse(read(config));
      assert.equal(settings.servers.other.command, 'keep');
      assert.ok(settings.custom && read(config).includes('// unrelated'));
      assert.ok(!read(config).includes(token));
      const { command, args } = settings.servers['pto-calendar'];
      const { child, exit } = start(command, [...args, '--allow-loopback-http', ...profile], {
        ...clientEnv,
        ...extra,
      });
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
    // Only the disposable copy uses loopback HTTP. On Windows use a fresh
    // test registry subkey so the user's real PATH is never changed.
    const registry = 'Software\\PtoCalendarTest-' + randomUUID();
    if (win) {
      const registryCommand = (script) =>
        execFileSync('pwsh', ['-NoProfile', '-Command', script], { encoding: 'utf8' });
      const key = '[Microsoft.Win32.Registry]::CurrentUser';
      registryCommand(
        `$k=${key}.CreateSubKey('${registry}'); $k.SetValue('Path','%USERPROFILE%\\Keep',[Microsoft.Win32.RegistryValueKind]::ExpandString); $k.Dispose()`,
      );
      t.after(() => registryCommand(`${key}.DeleteSubKey('${registry}', $false)`));
    }
    const rendered = read(join(dist, name))
      .replace(
        'https://github.com/lhsalas/pto-calendar/releases/download/tools-v' + version,
        origin,
      )
      .replace("--proto '=https'", "--proto '=http'")
      .replace("CreateSubKey('Environment')", "CreateSubKey('" + registry + "')");
    if (win)
      assert.ok(rendered.includes(registry) && !rendered.includes("CreateSubKey('Environment')"));
    writeFileSync(script, rendered);
    const setup = (flags, fail = false) =>
      win
        ? run('pwsh', ['-NoProfile', '-File', script, ...flags.map((f) => f.slice(1))], { fail })
        : run('sh', [script, ...flags], { fail });
    await setup([], true);
    assert.equal(existsSync(root), false);
    corrupt = false;
    if (!win && process.getuid() !== 0) {
      // Fail the second planned integration after the VS Code edit. Roll back
      // both the first edit and the published runtime.
      const before = read(config);
      mkdirSync(dirname(skill), { recursive: true, mode: 0o700 });
      chmodSync(dirname(skill), 0o500);
      try {
        await setup(['--skill', '--mcp'], true);
        assert.equal(read(config), before);
        assert.equal(existsSync(root), false);
      } finally {
        chmodSync(dirname(skill), 0o700);
      }
    }
    await setup(['--skill', '--mcp']);
    env.PATH = bin + (win ? ';' : ':') + process.env.PATH;
    if (win)
      for (const key in env) if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete env[key];
    if (process.platform !== 'linux') {
      // Distinguish a missing/incompatible binding from a credential-store failure.
      const binding = join(root, 'libexec', 'keyring.node');
      await run(
        join(root, win ? 'node.exe' : 'node'),
        ['-e', 'require(process.argv[1])', binding],
        { extra: clientEnv },
      );
    }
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
      const create = [
        'create',
        '--from',
        date,
        '--to',
        date,
        '--day-part',
        'all_day',
        '--allow-loopback-http',
        '--json',
      ];
      const write = { PTO_CLI_WRITES: '1' };
      await cli([...create, '--yes'], { fail: true });
      await cli(create, { extra: write, fail: true });
      assert.equal(keys.length, 0);
      const approved = [...create, '--yes'];
      const pending = JSON.parse(await cli(approved, { extra: write, fail: true }));
      assert.ok(pending.recovery?.operationId, 'Missing interrupted-create recovery');
      assert.equal(keys.length, 1);
      // Upgrade between an interrupted create and its explicitly approved retry.
      await setup([]);
      await cli(approved, { extra: write, fail: true });
      assert.equal(keys.length, 1);
      const resumed = JSON.parse(
        await cli([...approved, '--operation', pending.recovery.operationId], { extra: write }),
      );
      assert.equal(resumed.data.replayed, true);
      assert.equal(keys.length, 2);
      assert.ok(keys[0] && keys[0] === keys[1]);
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
    if (win) {
      const result = await run('pwsh', [
        '-NoProfile',
        '-Command',
        `$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('${registry}'); $k.GetValueKind('Path').ToString(); $k.GetValue('Path',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); $k.Dispose()`,
      ]);
      assert.deepEqual(result.trim().split(/\r?\n/), ['ExpandString', '%USERPROFILE%\\Keep']);
    }
    assert.equal(existsSync(root), false);
    assert.equal(existsSync(skill), false);
    assert.deepEqual(parse(read(config)).servers, { other: { command: 'keep' } });
  },
);
