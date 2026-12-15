// Run in the disposable candidate with --network none. All requests stay on loopback.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { promisify } from 'node:util';

process.chdir(mkdtempSync('/tmp/npm-downloads-'));
const exec = promisify(execFile);
const run = (program, args) => exec(program, args, { timeout: 30_000 });
const pack = async (dir, name) => {
  await run('tar', ['czf', name, dir]);
  return readFileSync(name);
};

// Serve an npm stage download from the same archive that the test compares.
const stage = '00000000-0000-4000-8000-000000000001';
mkdirSync('package');
writeFileSync('package/package.json', JSON.stringify({ name: 'probe', version: '1.0.0' }));
const staged = await pack('package', 'staged.tgz');

// node-gyp fetches a versioned headers archive and checks its SHA-256 manifest.
const release = 'node-' + process.version;
const archive = release + '-headers.tar.gz';
mkdirSync(release + '/include/node', { recursive: true });
writeFileSync(release + '/include/node/probe.h', '#define PROBE 1\n');
const headers = await pack(release, archive);
const digest = createHash('sha256').update(headers).digest('hex');
const sums = '/' + process.version + '/SHASUMS256.txt';
const routes = new Map([
  ['/-/stage/' + stage + '/tarball', staged],
  ['/' + process.version + '/' + archive, headers],
  [sums, digest + '  ' + archive + '\n'],
]);
const server = createServer((req, res) => {
  if (req.method !== 'GET' || !routes.has(req.url)) {
    res.writeHead(404).end();
    return;
  }
  res.end(routes.get(req.url));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const origin = 'http://127.0.0.1:' + server.address().port;
  await run('npm', ['stage', 'download', stage, '--registry=' + origin, '--fetch-retries=0']);
  assert.deepEqual(readFileSync('probe-1.0.0-' + stage + '.tgz'), staged);

  // A staged response without package/package.json must never become a package.
  const missing = '00000000-0000-4000-8000-000000000002';
  routes.set('/-/stage/' + missing + '/tarball', headers);
  await assert.rejects(
    run('npm', ['stage', 'download', missing, '--registry=' + origin, '--fetch-retries=0']),
    (err) => err.stderr.includes('Could not read package.json from tarball'),
  );
  assert.ok(!readdirSync('.').some((name) => name.endsWith(missing + '.tgz')));

  const install = (dir) =>
    run(process.execPath, [
      '/usr/local/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js',
      'install',
      '--dist-url=' + origin,
      '--devdir=' + process.cwd() + '/' + dir,
    ]);
  const header = '/' + process.versions.node + '/include/node/probe.h';
  await install('good');
  assert.equal(readFileSync('good' + header, 'utf8'), '#define PROBE 1\n');
  routes.set(sums, '0'.repeat(64) + '  ' + archive + '\n');
  await assert.rejects(install('bad'), (err) =>
    /local checksum .* not match remote/.test(err.stderr),
  );
  assert.ok(!existsSync('bad' + header));
  console.log('Staged package download, node-gyp header install and checksum rejection passed');
} finally {
  server.close();
}
