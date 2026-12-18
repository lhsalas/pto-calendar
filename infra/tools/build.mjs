// Build only from reviewed entry points and the pinned runtime on a native runner.
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { REVIEWED_ARTIFACT_VERSION as version } from '../agent-artifacts/inventory.mjs';

const read = (path) => readFileSync(path, 'utf8');
const win = process.platform === 'win32';
const target = process.platform + '-' + process.arch;
const out = resolve('dist/tools');
const runtime = win ? 'node.exe' : 'node';
const require = createRequire(import.meta.url);

if (process.versions.node !== read('.nvmrc').trim())
  throw new Error('Build with the pinned Node version');
for (const dir of ['cli', 'mcp', 'packages/api-client', 'packages/agent-auth']) {
  if (JSON.parse(read(dir + '/package.json')).version !== version)
    throw new Error('Inconsistent client version');
}
if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== 'tools-v' + version) {
  throw new Error('Tag must match the reviewed tools version');
}

const stage = mkdtempSync(join(tmpdir(), 'pto-release-'));
try {
  mkdirSync(out, { recursive: true });
  for (const dir of ['app', 'libexec', 'bin']) mkdirSync(join(stage, dir));
  const copy = (file, name) => copyFileSync(file, join(stage, name));
  copy(process.execPath, runtime);
  chmodSync(join(stage, runtime), 0o755);
  copy('cli/skills/pto-calendar-cli/SKILL.md', 'SKILL.md');
  writeFileSync(join(stage, 'version'), version + '\n');
  const nodeDir = dirname(process.execPath);
  const license = [
    join(nodeDir, '../LICENSE'),
    join(nodeDir, 'LICENSE'),
    join(nodeDir, 'LICENSE.txt'),
  ].find(existsSync);
  if (!license) throw new Error('Node license missing');
  copy(license, 'NODE-LICENSE.txt');

  const packages = new Set();
  if (process.platform === 'linux') {
    copy('packages/agent-auth/libexec/secret-service.py', 'libexec/secret-service.py');
  } else {
    const binding = require.resolve('@napi-rs/keyring-' + target + (win ? '-msvc' : ''));
    copy(binding, 'libexec/keyring.node');
    packages.add('node_modules/@napi-rs/keyring');
    packages.add(dirname(binding));
  }

  const result = await build({
    entryPoints: {
      pto: 'cli/bin/pto.mjs',
      'pto-mcp': 'mcp/bin/pto-mcp.mjs',
      setup: 'infra/tools/setup.mjs',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node26',
    banner: {
      js: "import {createRequire as makeRequire} from 'node:module'; const require = makeRequire(import.meta.url);",
    },
    define: { PTO_BUNDLED: 'true' },
    outdir: join(stage, 'app'),
    outExtension: { '.js': '.mjs' },
    metafile: true,
  });

  for (const input of Object.keys(result.metafile.inputs)) {
    const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
    if (match) packages.add(match[1]);
  }
  const notices = [];
  for (const dir of packages) {
    const pkg = JSON.parse(read(join(dir, 'package.json')));
    const files = readdirSync(dir).filter((file) => /^(licen[cs]e|notice)([.-]|$)/i.test(file));
    if (!files.length) throw new Error('Missing notice for ' + pkg.name);
    notices.push(pkg.name + ' ' + pkg.version, ...files.map((file) => read(join(dir, file))));
  }
  writeFileSync(join(stage, 'THIRD-PARTY.txt'), notices.join('\n\n'));

  for (const name of ['pto', 'pto-mcp']) {
    const launcher = win
      ? '@echo off\r\n"%~dp0..\\node.exe" "%~dp0..\\app\\' + name + '.mjs" %*\r\n'
      : '#!/bin/sh\nroot=$(CDPATH= cd -P "$(dirname "$0")/.." && pwd) || exit 1\nexec "$root/node" "$root/app/' +
        name +
        '.mjs" "$@"\n';
    writeFileSync(join(stage, 'bin', name + (win ? '.cmd' : '')), launcher, { mode: 0o755 });
  }
  const archive = join(out, `pto-${version}-${target}.tar.gz`);
  execFileSync('tar', ['-czf', archive, '-C', stage, ...readdirSync(stage).sort()]);
  console.log(archive);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
