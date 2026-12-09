import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import reactHooks from 'eslint-plugin-react-hooks';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const oxlintEntry = join(root, 'node_modules', 'oxlint', 'bin', 'oxlint');
const workspacePaths = [
  'backend',
  'frontend',
  'cli',
  'mcp',
  'packages/api-client',
  'packages/agent-auth',
];

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const rootPackage = readJson(join(root, 'package.json'));
const frontendConfig = readJson(join(root, 'frontend', '.oxlintrc.json'));
const frontendTsRules = frontendConfig.overrides.find((override) =>
  override.files?.includes('**/*.{ts,tsx}'),
)?.rules;
const frontendHookRules = frontendConfig.overrides.find((override) =>
  Object.keys(override.rules ?? {}).some((rule) => rule.startsWith('react-hooks-js/')),
)?.rules;

function fixtureWorkspace(t, workspace) {
  const directory = mkdtempSync(join(tmpdir(), `pto-oxlint-${workspace.replaceAll('/', '-')}-`));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const workspaceDirectory = join(directory, workspace);
  mkdirSync(workspaceDirectory, { recursive: true });
  copyFileSync(join(root, workspace, '.oxlintrc.json'), join(workspaceDirectory, '.oxlintrc.json'));
  symlinkSync(join(root, 'node_modules'), join(directory, 'node_modules'), 'dir');
  return workspaceDirectory;
}

function writeFixture(workspace, relativePath, content) {
  const path = join(workspace, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

function lint(workspace, files = ['.'], options = []) {
  const result = spawnSync(process.execPath, [oxlintEntry, ...options, '--format=unix', ...files], {
    cwd: workspace,
    encoding: 'utf8',
  });
  assert.ok(
    result.status === 0 || result.status === 1,
    `Oxlint failed to run (${result.status}):\n${result.stderr}\n${result.stdout}`,
  );
  const diagnostics = result.stdout
    .split('\n')
    .map((line) => {
      const match = /^(.+?):(\d+):(\d+): (.*) \[(Error|Warning)\/(.+)\]$/.exec(line);
      if (!match) return null;
      return {
        file: match[1],
        line: Number(match[2]),
        column: Number(match[3]),
        message: match[4],
        severity: match[5].toLowerCase(),
        code: match[6],
      };
    })
    .filter(Boolean);
  return { ...result, diagnostics };
}

function diagnosticCodes(result) {
  return result.diagnostics.map((diagnostic) => diagnostic.code).sort();
}

test('all six workspace configs resolve the root-hoisted Oxlint schema', () => {
  assert.equal(rootPackage.devDependencies.oxlint, '1.97.0');
  for (const workspace of workspacePaths) {
    const configPath = join(root, workspace, '.oxlintrc.json');
    const config = readJson(configPath);
    const schemaPath = resolve(dirname(configPath), config.$schema);
    const expectedDepth = workspace.startsWith('packages/') ? '../../' : '../';
    assert.equal(config.$schema, `${expectedDepth}node_modules/oxlint/configuration_schema.json`);
    assert.ok(existsSync(schemaPath), `${workspace} schema does not exist: ${schemaPath}`);
    assert.equal(
      readJson(join(root, workspace, 'package.json')).scripts.lint.startsWith('oxlint .'),
      true,
    );
  }
  assert.equal(
    readJson(join(root, 'cli', 'package.json')).scripts.lint,
    'oxlint . && npm run format:check',
  );
  assert.equal(
    readJson(join(root, 'mcp', 'package.json')).scripts.lint,
    'oxlint . && npm run format:check',
  );
  assert.equal(rootPackage.devDependencies.eslint, undefined);
  assert.equal(rootPackage.devDependencies['eslint-plugin-react-hooks'], undefined);
  assert.equal(
    readJson(join(root, 'frontend', 'package.json')).devDependencies['eslint-plugin-react-hooks'],
    '7.1.1',
  );
});

test('native workspace configs retain rule options, console scopes, and ignore patterns', () => {
  const expectedIgnores = {
    backend: ['dist/', 'coverage/', 'coverage-unit/', 'node_modules/', 'prisma/migrations/'],
    cli: ['dist/', 'coverage/', 'node_modules/'],
    mcp: ['dist/', 'coverage/', 'node_modules/'],
    'packages/api-client': ['dist/', 'coverage/', 'node_modules/'],
    'packages/agent-auth': ['dist/', 'coverage/', 'node_modules/'],
  };
  const expectedTypeImportOptions = {
    prefer: 'type-imports',
    fixStyle: 'inline-type-imports',
  };
  for (const workspace of Object.keys(expectedIgnores)) {
    const config = readJson(join(root, workspace, '.oxlintrc.json'));
    assert.deepEqual(config.ignorePatterns, expectedIgnores[workspace]);
    assert.deepEqual(config.rules['no-unused-vars'], [
      'error',
      { argsIgnorePattern: '^$', varsIgnorePattern: '^$' },
    ]);
    const tsOverride = config.overrides.find(
      (override) => override.files?.length === 1 && override.files[0] === '**/*.ts',
    );
    assert.deepEqual(tsOverride.rules['no-unused-vars'], [
      'error',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
    ]);
    assert.deepEqual(tsOverride.rules['typescript/consistent-type-imports'], [
      'error',
      expectedTypeImportOptions,
    ]);
  }

  const backend = readJson(join(root, 'backend', '.oxlintrc.json'));
  const backendTs = backend.overrides.find(
    (override) => override.files?.length === 1 && override.files[0] === '**/*.ts',
  );
  const backendTests = backend.overrides.find((override) =>
    override.files?.includes('prisma/seed.ts'),
  );
  assert.deepEqual(backendTs.rules['no-console'], ['warn', { allow: ['warn', 'error'] }]);
  assert.equal(backendTests.rules['no-console'], 'off');

  for (const workspace of ['cli', 'mcp']) {
    const config = readJson(join(root, workspace, '.oxlintrc.json'));
    const consoleOverride = config.overrides.find((override) =>
      override.files?.includes('bin/**/*.mjs'),
    );
    assert.deepEqual(consoleOverride.files, ['src/**/*.ts', 'bin/**/*.mjs']);
    assert.equal(consoleOverride.rules['no-console'], 'error');
  }

  const agentAuth = readJson(join(root, 'packages/agent-auth', '.oxlintrc.json'));
  const agentAuthConsole = agentAuth.overrides.find((override) =>
    override.files?.includes('src/**/*.ts'),
  );
  assert.equal(agentAuthConsole.rules['no-console'], 'error');

  const apiClient = readJson(join(root, 'packages/api-client', '.oxlintrc.json'));
  const apiClientTs = apiClient.overrides.find(
    (override) => override.files?.length === 1 && override.files[0] === '**/*.ts',
  );
  const apiClientTests = apiClient.overrides.find((override) =>
    override.files?.includes('tests/**/*.ts'),
  );
  assert.equal(apiClientTs.rules['no-console'], 'error');
  assert.equal(apiClientTests.rules['no-console'], 'off');
  assert.equal(frontendTsRules['no-console'], undefined);
});

test('base MJS unused variables stay strict while TypeScript keeps underscore exemptions', (t) => {
  const workspace = fixtureWorkspace(t, 'backend');
  writeFixture(workspace, 'scripts/unused.mjs', 'const _ignored = 1;\nexport const used = 1;\n');
  const mjsResult = lint(workspace, ['scripts/unused.mjs']);
  assert.deepEqual(diagnosticCodes(mjsResult), ['eslint(no-unused-vars)'], mjsResult.stdout);
  assert.equal(mjsResult.diagnostics[0].severity, 'error');

  writeFixture(
    workspace,
    'src/unused.ts',
    'export function demo(_arg: number, value: number) {\n  const _ignored = value;\n  return value;\n}\n',
  );
  assert.deepEqual(lint(workspace, ['src/unused.ts']).diagnostics, []);

  writeFixture(workspace, 'src/unused.ts', 'const unused = 1;\nexport const used = 1;\n');
  assert.deepEqual(diagnosticCodes(lint(workspace, ['src/unused.ts'])), ['eslint(no-unused-vars)']);
});

test('backend console allow-list, exclusions, suppressions, and inline type imports are preserved', (t) => {
  const workspace = fixtureWorkspace(t, 'backend');
  writeFixture(
    workspace,
    'src/console.ts',
    "console.log('reported');\nconsole.warn('allowed');\nconsole.error('allowed');\n// eslint-disable-next-line no-console\nconsole.log('suppressed');\n// eslint-disable-next-line @typescript-eslint/no-unused-vars\nconst suppressed = 1;\nexport const value = 1;\n",
  );
  const consoleResult = lint(workspace, ['src/console.ts']);
  assert.deepEqual(diagnosticCodes(consoleResult), ['eslint(no-console)']);
  assert.equal(consoleResult.diagnostics[0].severity, 'warning');

  writeFixture(workspace, 'src/console.test.ts', "console.log('allowed in tests');\n");
  writeFixture(workspace, 'prisma/seed.ts', "console.log('allowed in seed');\n");
  assert.deepEqual(lint(workspace, ['src/console.test.ts', 'prisma/seed.ts']).diagnostics, []);

  writeFixture(
    workspace,
    'src/type-imports.ts',
    "import type { Thing } from './thing.js';\nexport type Used = Thing;\n",
  );
  assert.deepEqual(lint(workspace, ['src/type-imports.ts']).diagnostics, []);

  writeFixture(
    workspace,
    'src/type-imports.ts',
    "import { Thing } from './thing.js';\nexport type Used = Thing;\n",
  );
  assert.deepEqual(diagnosticCodes(lint(workspace, ['src/type-imports.ts'])), [
    'typescript(consistent-type-imports)',
  ]);
  assert.deepEqual(lint(workspace, ['src/type-imports.ts'], ['--fix']).diagnostics, []);
  assert.match(
    readFileSync(join(workspace, 'src/type-imports.ts'), 'utf8'),
    /^import \{ type Thing \} from '\.\/thing\.js';/,
  );
});

test('frontend fetch guard rejects only bare fetch and keeps all three exemptions', (t) => {
  const workspace = fixtureWorkspace(t, 'frontend');
  copyFileSync(
    join(root, 'frontend', 'oxlint-plugin-pto.mjs'),
    join(workspace, 'oxlint-plugin-pto.mjs'),
  );
  writeFixture(
    workspace,
    'src/raw-fetch.ts',
    "fetch('/api');\nglobalThis.fetch('/api');\nwindow.fetch('/api');\n",
  );
  const rawResult = lint(workspace, ['src/raw-fetch.ts']);
  assert.deepEqual(diagnosticCodes(rawResult), ['pto(no-restricted-fetch)']);
  assert.equal(
    rawResult.diagnostics[0].message,
    "Use apiRequest from '../../api/client' (or a relative path) instead of raw fetch(). See issue #77.",
  );

  const exemptions = [
    'src/api/client.ts',
    'src/api/client.test.ts',
    'tests/unit/apiClient.test.ts',
  ];
  for (const path of exemptions) writeFixture(workspace, path, "fetch('/api');\n");
  assert.deepEqual(lint(workspace, exemptions).diagnostics, []);

  writeFixture(workspace, 'scripts/raw-fetch.js', "fetch('/api');\n");
  assert.deepEqual(lint(workspace, ['scripts/raw-fetch.js']).diagnostics, []);
});

test('all 16 recommended React Hooks rules use the pinned JS plugin, not overlapping native rules', () => {
  const expectedRules = Object.entries(reactHooks.configs.recommended.rules);
  assert.equal(expectedRules.length, 16);
  assert.deepEqual(
    Object.keys(frontendHookRules ?? {}).sort(),
    expectedRules.map(([rule]) => rule.replace('react-hooks/', 'react-hooks-js/')).sort(),
  );
  for (const [rule, severity] of expectedRules) {
    assert.equal(frontendHookRules[rule.replace('react-hooks/', 'react-hooks-js/')], severity);
  }

  const overlappingNativeRules = [
    'react/rules-of-hooks',
    'react/exhaustive-deps',
    'react/static-components',
    'react/use-memo',
    'react/preserve-manual-memoization',
    'react/incompatible-library',
    'react/immutability',
    'react/globals',
    'react/refs',
    'react/set-state-in-effect',
    'react/error-boundaries',
    'react/purity',
    'react/set-state-in-render',
    'react/unsupported-syntax',
  ];
  for (const rule of overlappingNativeRules) assert.equal(frontendTsRules[rule], 'off');
  assert.deepEqual(frontendConfig.jsPlugins, [
    { name: 'react-hooks-js', specifier: 'eslint-plugin-react-hooks' },
    './oxlint-plugin-pto.mjs',
  ]);
});

test('representative React Hooks diagnostics still come from the JS plugin', (t) => {
  const workspace = fixtureWorkspace(t, 'frontend');
  copyFileSync(
    join(root, 'frontend', 'oxlint-plugin-pto.mjs'),
    join(workspace, 'oxlint-plugin-pto.mjs'),
  );
  writeFixture(
    workspace,
    'src/hooks.tsx',
    "import { useEffect, useMemo, useRef, useState } from 'react';\n" +
      'export function HookProbe({ value }: { value: number }) {\n' +
      '  if (value > 0) useState(0);\n' +
      '  const ref = useRef(value);\n' +
      '  const rendered = ref.current;\n' +
      '  useEffect(() => {\n' +
      '    console.log(value);\n' +
      '  }, []);\n' +
      '  const memo = useMemo(() => value, []);\n' +
      '  return <p>{rendered}{memo}</p>;\n' +
      '}\n',
  );
  const codes = diagnosticCodes(lint(workspace, ['src/hooks.tsx']));
  assert.ok(codes.includes('react-hooks-js(rules-of-hooks)'), codes.join(', '));
  assert.ok(codes.includes('react-hooks-js(exhaustive-deps)'), codes.join(', '));
  assert.ok(
    codes.every((code) => code.startsWith('react-hooks-js(')),
    codes.join(', '),
  );
});

test('React Refresh keeps warnings and allowConstantExport, and declaration files keep their override', (t) => {
  const workspace = fixtureWorkspace(t, 'frontend');
  copyFileSync(
    join(root, 'frontend', 'oxlint-plugin-pto.mjs'),
    join(workspace, 'oxlint-plugin-pto.mjs'),
  );
  assert.deepEqual(frontendTsRules['react/only-export-components'], [
    'warn',
    { allowConstantExport: true },
  ]);

  writeFixture(
    workspace,
    'src/refresh-constant.tsx',
    'export const answer = 42;\nexport function Component() { return <div />; }\n',
  );
  assert.deepEqual(lint(workspace, ['src/refresh-constant.tsx']).diagnostics, []);

  writeFixture(
    workspace,
    'src/refresh-object.tsx',
    'export const answer = { value: 42 };\nexport function Component() { return <div />; }\n',
  );
  const refreshResult = lint(workspace, ['src/refresh-object.tsx']);
  assert.deepEqual(diagnosticCodes(refreshResult), ['react(only-export-components)']);
  assert.equal(refreshResult.diagnostics[0].severity, 'warning');

  writeFixture(workspace, 'src/empty.d.ts', 'export interface Empty {}\n');
  assert.deepEqual(lint(workspace, ['src/empty.d.ts']).diagnostics, []);
  writeFixture(workspace, 'src/empty.ts', 'export interface Empty {}\n');
  assert.deepEqual(diagnosticCodes(lint(workspace, ['src/empty.ts'])), [
    'typescript(no-empty-object-type)',
  ]);
});

test('frontend browser, ES2022, and test Node globals remain scoped to the original files', () => {
  const tsOverride = frontendConfig.overrides.find((override) =>
    override.files?.includes('**/*.{ts,tsx}'),
  );
  const testOverride = frontendConfig.overrides.find((override) =>
    override.files?.includes('**/*.test.ts'),
  );
  assert.deepEqual(tsOverride.env, { browser: true, es2022: true });
  assert.deepEqual(testOverride.env, { browser: true, node: true });
  assert.deepEqual(frontendConfig.rules, {});
});
