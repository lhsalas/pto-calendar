import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEWED_ARTIFACT_VERSION as version } from '../agent-artifacts/inventory.mjs';

const out = 'dist/tools';
const checksums = [];
const local = process.argv[2] === '--local';
for (const name of ['install.sh', 'install.ps1']) {
  const source = readFileSync(join(import.meta.dirname, name), 'utf8');
  const rendered = source
    .replaceAll('@version@', version)
    .replace(/@([a-z0-9]+-(?:x64|arm64))@/g, (_, platform) => {
      const asset = `pto-${version}-${platform}.tar.gz`;
      const path = join(out, asset);
      if (local && !existsSync(path)) return 'unavailable';
      const digest = createHash('sha256').update(readFileSync(path)).digest('hex');
      checksums.push(digest + '  ' + asset);
      return digest;
    });
  writeFileSync(join(out, name), rendered);
}
if (!local && checksums.length !== 6) throw new Error('Incomplete release');
writeFileSync(join(out, 'SHA256SUMS'), checksums.join('\n') + '\n');
