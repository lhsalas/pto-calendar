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
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

// Plan changes before publishing. Replace files atomically and undo only our
// own writes if a later integration fails (never overwrite concurrent edits).
const changes = [];
function plan(path, before, after) {
  if (before !== after) changes.push({ path, before, after });
}

function replace(path, before, after) {
  const current = stat(path);
  check(current ? current.isFile() && read(path) === before : before === null, 'Settings changed');
  if (after === null) return unlinkSync(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + '.' + randomUUID();
  writeFileSync(temp, after, { flag: 'wx', mode: current ? current.mode & 0o777 : 0o600 });
  try {
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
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
  plan(path, before ? text : null, next);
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
    if (existing) plan(skill, read(skill), null);
    return null;
  }
  if (!existing && !flags.has('--skill')) return null;
  const next = join(source, 'SKILL.md');
  plan(skill, existing ? read(skill) : null, read(next));
  return hash(next);
}

function shellPath(previous) {
  if (win) return; // PowerShell owns the user PATH.
  const shell = process.env.SHELL ?? '';
  const name = ['.zshrc', '.bashrc', '.profile'].includes(previous)
    ? previous
    : shell.endsWith('/zsh')
      ? '.zshrc'
      : shell.endsWith('/bash')
        ? '.bashrc'
        : '.profile';
  const file = join(home, name);
  const line = '\n# PTO Calendar tools\nexport PATH="$HOME/.pto-calendar/tools/bin:$PATH"\n';
  const info = stat(file);
  if (info && !info.isFile()) {
    console.warn('Set PATH manually for ' + bin);
    return;
  }
  const text = info ? read(file) : '';
  if (remove && previous && text.includes(line)) plan(file, text, text.replace(line, ''));
  if (!remove && !text.includes(line)) {
    plan(file, info ? text : null, text + line);
    return name;
  }
  return previous;
}

function install() {
  check(
    [...flags].every((flag) => ['--mcp', '--skill', '--uninstall'].includes(flag)),
    'Unknown setup option',
  );
  check(!stat(parent) || stat(parent).isDirectory(), 'Unsafe install directory');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const path = join(parent, '.install-lock.sqlite');
  const existing = stat(path);
  check(!existing || (existing.isFile() && existing.nlink === 1), 'Unsafe installer lock');
  const lock = new DatabaseSync(path, { timeout: 1000 });
  const stage = join(parent, randomUUID());
  const old = join(parent, randomUUID());
  try {
    lock.exec('BEGIN IMMEDIATE');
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
    const shell = shellPath(previous.shell);
    if (!remove)
      writeFileSync(
        join(stage, manifest),
        JSON.stringify({ files: inventory(stage), mcp, skillHash, shell }),
        { flag: 'wx' },
      );
    if (exists) renameSync(tools, old);
    const applied = [];
    let installed = false;
    try {
      if (!remove) {
        renameSync(stage, tools);
        installed = true;
      }
      for (const change of changes) {
        replace(change.path, change.before, change.after);
        applied.push(change);
      }
    } catch (error) {
      for (const change of applied.reverse()) {
        try {
          replace(change.path, change.after, change.before);
        } catch {
          console.warn('Check your settings. A change could not be rolled back.');
        }
      }
      if (installed) renameSync(tools, stage);
      if (exists) renameSync(old, tools);
      throw error;
    }
    if (exists) rmSync(old, { recursive: true });
    if (mcp) console.log('Registered stdio MCP for VS Code. Reload the editor.');
    if (skillHash) console.log('Global CLI skill installed in ' + dirname(skill));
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
    try {
      lock.close();
    } catch {
      /* The process also releases the lock at exit. */
    }
    try {
      rmSync(stage, { force: true, recursive: true });
    } catch {
      console.warn('Could not clean up the temporary tools directory.');
    }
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
