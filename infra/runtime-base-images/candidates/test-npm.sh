# Runs inside the candidate with external networking disabled.
set -eu
cd "$(mktemp -d)"
# Keep the notices from the pinned npm distribution and the replacement modules.
root=/usr/local/lib/node_modules/npm
test -s "$root/LICENSE"
for pkg in pacote libnpmdiff minizlib node-gyp node-gyp/node_modules/undici; do
  test -s "$root/node_modules/$pkg/LICENSE"
done
test -s "$root/node_modules/tar/LICENSE.md"

mkdir pkg app
printf '%s\n' '{"name":"probe","version":"1.0.0","bin":"bin.js","patchedDependencies":{}}' >pkg/package.json
printf '%s\n' '#!/usr/bin/env node' 'console.log("verified")' >pkg/bin.js
(cd pkg && npm pack --ignore-scripts --silent)
cd app
printf '%s\n' '{"name":"consumer","version":"1.0.0","dependencies":{"probe":"file:../pkg/probe-1.0.0.tgz"}}' >package.json
npm install --offline --ignore-scripts --package-lock-only --no-audit
npm ci --offline --ignore-scripts --cache ../cold --no-audit
test "$(npx --offline probe)" = verified
# pacote should remove local patch metadata only from the packed copy.
node -e 'const has = path => Object.hasOwn(require(path), "patchedDependencies");
  if (!has("../pkg/package.json") || has("./node_modules/probe/package.json")) process.exit(1)'
# Exercise libnpmdiff on both an installed package and a local directory.
echo '// changed' >> ../pkg/bin.js
npm diff --offline --ignore-scripts --no-color --diff=./node_modules/probe --diff=../pkg -- bin.js > diff.txt
grep -Fxq '+// changed' diff.txt
# A valid but different archive must fail lockfile integrity, even on retry.
(cd ../pkg && npm pack --ignore-scripts --silent)
if npm ci --offline --ignore-scripts --cache ../bad --no-audit >../error 2>&1; then
  echo 'accepted an archive with mismatched integrity' >&2
  exit 1
fi
grep -q EINTEGRITY ../error
echo 'npm pack, clean install, npx, diff and integrity rejection passed'
