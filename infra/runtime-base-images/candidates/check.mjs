import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { archiveFindings } from '../../security/image-risk-policy.mjs';

const alpine = {
  libssl3: '3.5.10-r0',
  libcrypto3: '3.5.10-r0',
  busybox: '1.37.0-r32',
  'busybox-binsh': '1.37.0-r32',
  ssl_client: '1.37.0-r32',
};
const required = {
  node: {
    npm: '12.2.3',
    tar: '8.1.8',
    'node-gyp': '13.2.0',
    pacote: '22.0.1',
    libnpmdiff: '9.0.5',
    minizlib: '3.1.0',
  },
  caddy: {
    stdlib: 'v1.27.5',
    'github.com/caddyserver/caddy/v2': 'v2.11.9',
    'github.com/klauspost/compress': 'v1.20.2',
    'golang.org/x/net': 'v0.62.0',
  },
};

function inventory(result, packages) {
  for (const [name, version] of Object.entries(packages)) {
    const matches = result.Packages.filter((pkg) => pkg.Name === name);
    assert.deepEqual(
      matches.map((pkg) => pkg.Version),
      [version],
      `unexpected ${name} inventory`,
    );
  }
}

export function checkCandidate(report, kind, arch, config) {
  assert.ok(Object.hasOwn(required, kind));
  assert.ok(['amd64', 'arm64'].includes(arch));
  assert.match(config, /^sha256:[a-f0-9]{64}$/);
  const warnings = archiveFindings(report);
  const { Metadata: metadata, Results: results } = report;
  assert.equal(metadata.ImageID, config);
  assert.equal(metadata.ImageConfig.architecture, arch);
  assert.equal(metadata.ImageConfig.os, 'linux');
  assert.equal(metadata.OS.Family, 'alpine');
  assert.equal(metadata.OS.Name, '3.24.4');
  assert.equal(results.length, 2);
  const os = results.find((r) => r.Type === 'alpine');
  assert.ok(os.Target?.endsWith('(alpine 3.24.4)'));
  assert.equal(os.Packages.length, kind === 'node' ? 19 : 32);
  inventory(os, alpine);
  const node = kind === 'node';
  const app = results.find((r) => r.Type === (node ? 'node-pkg' : 'gobinary'));
  assert.equal(app.Target, node ? 'Node.js' : 'usr/bin/caddy');
  inventory(app, required[kind]);
  if (node) {
    const root = 'usr/local/lib/node_modules/npm';
    for (const name of Object.keys(required.node)) {
      const path = name === 'npm' ? root : `${root}/node_modules/${name}`;
      assert.equal(app.Packages.find((pkg) => pkg.Name === name).FilePath, `${path}/package.json`);
    }
    // npm keeps its own undici. Only node-gyp should resolve the newer major.
    assert.deepEqual(
      app.Packages.filter((pkg) => pkg.Name === 'undici')
        .map((pkg) => [pkg.FilePath, pkg.Version])
        .sort(),
      [
        [`${root}/node_modules/node-gyp/node_modules/undici/package.json`, '8.14.1'],
        [`${root}/node_modules/undici/package.json`, '6.29.1'],
      ],
    );
  } else {
    inventory(os, { 'brotli-libs': '1.2.1-r0' });
  }
  return warnings;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [path, kind, arch, config] = process.argv.slice(2);
  try {
    const warnings = checkCandidate(JSON.parse(readFileSync(path, 'utf8')), kind, arch, config);
    console.log(`${kind} linux/${arch} ${config} • zero fixable HIGH/CRITICAL and zero secrets`);
    for (const { id, severity } of warnings) {
      assert.match(id, /^[A-Za-z0-9.-]+$/);
      console.log(`Unfixed ${severity} warning: ${id}`);
    }
  } catch {
    // Never print scanner-controlled content or secret matches.
    console.error('Candidate failed identity, coverage, vulnerability or secret checks');
    process.exitCode = 1;
  }
}
