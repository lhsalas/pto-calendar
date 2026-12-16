import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { archiveFindings, validateCandidateFilesystem } from '../../security/image-risk-policy.mjs';

const alpine = {
  libssl3: '3.5.10-r0',
  libcrypto3: '3.5.10-r0',
};
const required = {
  runtime: { libatomic: '15.2.0-r5', libgcc: '15.2.0-r5', 'libstdc++': '15.2.0-r5' },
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
    'golang.org/x/net': 'v0.64.0',
    'golang.org/x/crypto': 'v0.60.0',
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

function checkInventory(report, kind, target, arch) {
  const { Metadata: metadata, Results: results } = report;
  assert.equal(metadata.OS.Family, 'alpine');
  assert.equal(metadata.OS.Name, '3.24.4');
  // The helper writes regular files without execute bits. Trivy therefore
  // identifies the Go executable only in the archive, whose bytes we compare.
  const osOnly = kind === 'runtime' || (kind === 'caddy' && report.ArtifactType === 'filesystem');
  assert.equal(results.length, osOnly ? 1 : 2, 'incomplete or unexpected candidate inventory');
  const os = results.find((r) => r.Type === 'alpine');
  assert.equal(os?.Target, `${target} (alpine 3.24.4)`, 'unexpected OS target');
  assert.equal(os.Packages?.length, kind === 'caddy' ? 32 : 19, 'unexpected OS package count');
  const busybox = arch === 'amd64' ? '1.37.0-r34' : '1.37.0-r32';
  inventory(os, { ...alpine, busybox, 'busybox-binsh': busybox, ssl_client: busybox });
  const node = kind === 'node';
  if (kind === 'caddy') inventory(os, { 'brotli-libs': '1.2.1-r0' });
  if (kind === 'runtime') inventory(os, required.runtime);
  if (osOnly) return;
  const app = results.find((r) => r.Type === (node ? 'node-pkg' : 'gobinary'));
  assert.equal(app.Target, node ? 'Node.js' : 'usr/bin/caddy');
  inventory(app, required[kind]);
  if (node) {
    const root = 'usr/local/lib/node_modules/npm';
    for (const name of Object.keys(required.node)) {
      const path = name === 'npm' ? root : `${root}/node_modules/${name}`;
      assert.equal(
        app.Packages.find((pkg) => pkg.Name === name).FilePath,
        `${path}/package.json`,
        'unexpected npm package location',
      );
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
      'unexpected undici inventory',
    );
  }
}

export function checkCandidate({ image, filesystem, merge }, kind, arch, config) {
  assert.ok(Object.hasOwn(required, kind));
  assert.ok(['amd64', 'arm64'].includes(arch));
  assert.match(config, /^sha256:[a-f0-9]{64}$/);
  const warnings = archiveFindings(image);
  assert.equal(image.Metadata.ImageID, config, 'wrong archive identity');
  assert.equal(image.Metadata.ImageConfig.architecture, arch, 'wrong native architecture');
  assert.equal(image.Metadata.ImageConfig.os, 'linux');
  checkInventory(image, kind, `${kind}.tar`, arch);

  assert.equal(merge.configShaVerified, true, 'unverified config hash');
  assert.equal(merge.diffIdsVerified, true, 'unverified layer hashes');
  assert.ok(Number.isSafeInteger(merge.layers) && merge.layers > 0, 'missing layers');
  assert.equal(merge.layers, image.Metadata.DiffIDs.length, 'layer count mismatch');
  assert.ok(Number.isSafeInteger(merge.regularFiles) && merge.regularFiles > 0, 'empty scan tree');
  assert.deepEqual(merge.anchors, { etcHosts: true, etcHostname: true }, 'missing inherited files');
  validateCandidateFilesystem(filesystem, 'localhost');
  checkInventory(filesystem, kind, 'localhost', arch);
  return warnings;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [image, filesystem, merge, kind, arch, config] = process.argv.slice(2);
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  try {
    const warnings = checkCandidate(
      { image: read(image), filesystem: read(filesystem), merge: read(merge) },
      kind,
      arch,
      config,
    );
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
