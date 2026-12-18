// Per-user setup, executed only from a verified archive with its bundled runtime.
import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { applyEdits, modify, parse } from 'jsonc-parser/lib/esm/main.js';

const home = homedir();
const win = process.platform === 'win32';
const source = resolve(import.meta.dirname, '..');
const parent = join(home, '.pto-calendar');
const tools = join(parent, 'tools');
const bin = join(tools, 'bin');
const manifest = 'installed.json';
const skill = join(home, '.agents', 'skills', 'pto-calendar-cli', 'SKILL.md');
const read = (path) => readFileSync(path, 'utf8');
const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
const flags = new Set(process.argv.slice(2));
const remove = flags.has('--uninstall');
const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function inventory(root, directory = '', files = {}) {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (path === manifest) continue;
    if (entry.isDirectory()) {
      files[path] = 'directory';
      inventory(root, path, files);
    } else {
      check(entry.isFile(), 'Unexpected link or special file');
      files[path] = hash(join(root, path));
    }
  }
  return files;
}

// Keep existing JSONC comments, unrelated servers and host preferences intact.
function registration(previous) {
  if (!previous && (remove || !flags.has('--mcp'))) return false;
  const base = win
    ? process.env.APPDATA
    : process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : process.env.XDG_CONFIG_HOME || join(home, '.config');
  const path = join(base, 'Code', 'User', 'mcp.json');
  const value = {
    type: 'stdio',
    command: join(tools, win ? 'node.exe' : 'node'),
    args: [join(tools, 'app', 'pto-mcp.mjs')],
  };
  const before = stat(path);
  check(!before || before.isFile(), 'Unsafe MCP settings path');
  const text = before ? read(path) : '{}';
  const errors = [];
  const settings = parse(text, errors, { allowTrailingComma: true });
  const object = (v) => v && typeof v === 'object' && !Array.isArray(v);
  check(
    !errors.length &&
      object(settings) &&
      (!Object.hasOwn(settings, 'servers') || object(settings.servers)),
    'Check your VS Code MCP settings',
  );
  const name = 'pto-calendar';
  const existing = settings.servers?.[name];
  if (existing !== undefined && (!previous || !isDeepStrictEqual(existing, value))) {
    console.warn('Kept the existing VS Code pto-calendar server.');
    return false;
  }
  if (remove ? existing === undefined : existing !== undefined) return !remove;
  if (existing === undefined && !flags.has('--mcp')) return false;
  const next = applyEdits(
    text,
    modify(text, ['servers', name], remove ? undefined : value, {
      formattingOptions: { insertSpaces: true, tabSize: 2 },
    }),
  );
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + '.' + randomUUID();
  writeFileSync(temp, next, { flag: 'wx', mode: 0o600 });
  try {
    check(before ? read(path) === text : !stat(path), 'MCP configuration changed during setup');
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
  console.log(
    remove
      ? 'Removed VS Code registration.'
      : 'Registered stdio MCP for VS Code. Reload the editor.',
  );
  return !remove;
}

function installSkill(previous) {
  if (!previous && (remove || !flags.has('--skill'))) return null;
  const existing = stat(skill);
  if (existing && (!existing.isFile() || !previous || hash(skill) !== previous)) {
    console.warn('Kept the existing CLI skill.');
    return null;
  }
  if (remove) {
    if (existing) unlinkSync(skill);
    return null;
  }
  if (!existing && !flags.has('--skill')) return null;
  mkdirSync(dirname(skill), { recursive: true, mode: 0o700 });
  const temp = skill + '.' + randomUUID();
  writeFileSync(temp, read(join(source, 'SKILL.md')), { flag: 'wx', mode: 0o600 });
  renameSync(temp, skill);
  console.log('Global CLI skill installed in ' + dirname(skill));
  return hash(skill);
}

function shellPath() {
  if (win) return; // PowerShell owns the user PATH.
  const shell = process.env.SHELL ?? '';
  const file = join(
    home,
    shell.endsWith('/zsh') ? '.zshrc' : shell.endsWith('/bash') ? '.bashrc' : '.profile',
  );
  const line = '\n# PTO Calendar tools\nexport PATH="$HOME/.pto-calendar/tools/bin:$PATH"\n';
  const info = stat(file);
  if (info && !info.isFile()) {
    console.warn('Set PATH manually for ' + bin);
    return;
  }
  const text = info ? read(file) : '';
  if (remove && text.includes(line)) writeFileSync(file, text.replace(line, ''));
  if (!remove && !text.includes(line)) writeFileSync(file, line, { flag: 'a', mode: 0o600 });
}

function install() {
  check(
    [...flags].every((flag) => ['--mcp', '--skill', '--uninstall'].includes(flag)),
    'Unknown setup option',
  );
  check(!stat(parent) || stat(parent).isDirectory(), 'Unsafe install directory');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const lock = join(parent, '.install-lock');
  mkdirSync(lock);
  const stage = join(parent, randomUUID());
  const old = join(parent, randomUUID());
  try {
    const exists = stat(tools);
    let previous = {};
    if (exists) {
      check(
        exists.isDirectory() && stat(join(tools, manifest))?.isFile(),
        'Unmanaged installation',
      );
      previous = JSON.parse(read(join(tools, manifest)));
      check(
        isDeepStrictEqual(previous.files, inventory(tools)),
        'Installation contains modified or unrelated files',
      );
    } else if (remove) {
      return;
    }
    if (!remove) cpSync(source, stage, { recursive: true });
    const mcp = registration(previous.mcp);
    const skillHash = installSkill(previous.skillHash);
    shellPath();
    if (!remove)
      writeFileSync(
        join(stage, manifest),
        JSON.stringify({ files: inventory(stage), mcp, skillHash }),
        { flag: 'wx' },
      );
    if (exists) renameSync(tools, old);
    try {
      if (!remove) renameSync(stage, tools);
    } catch (error) {
      if (exists) renameSync(old, tools);
      throw error;
    }
    if (exists) rmSync(old, { recursive: true });
    console.log(
      remove
        ? 'Removed tools. Profiles and pending operations were preserved.'
        : 'Installed PTO ' +
            read(join(tools, 'version')).trim() +
            ' in ' +
            bin +
            '. Open a new terminal to use pto. Run pto auth login privately.',
    );
  } finally {
    rmSync(stage, { force: true, recursive: true });
    rmdirSync(lock);
  }
}

try {
  install();
} catch {
  console.error(
    'PTO setup failed. Close running clients and check for conflicting files or invalid settings.',
  );
  process.exitCode = 1;
}
