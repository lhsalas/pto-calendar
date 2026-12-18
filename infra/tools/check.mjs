import { execFileSync } from 'node:child_process';

if (process.platform === 'linux') {
  execFileSync('sh', ['infra/tools/check-linux.sh'], { stdio: 'inherit' });
} else {
  execFileSync(process.execPath, ['--test', 'infra/tools/smoke.test.mjs'], { stdio: 'inherit' });
}
