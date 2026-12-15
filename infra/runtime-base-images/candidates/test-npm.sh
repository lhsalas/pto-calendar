# Runs inside the candidate with networking disabled.
set -eu
cd "$(mktemp -d)"
mkdir pkg app
printf '%s\n' '{"name":"probe","version":"1.0.0","bin":"bin.js"}' >pkg/package.json
printf '%s\n' '#!/usr/bin/env node' 'console.log("verified")' >pkg/bin.js
(cd pkg && npm pack --ignore-scripts --silent)
cd app
printf '%s\n' '{"name":"consumer","version":"1.0.0","dependencies":{"probe":"file:../pkg/probe-1.0.0.tgz"}}' >package.json
npm install --offline --ignore-scripts --package-lock-only --no-audit
npm ci --offline --ignore-scripts --cache ../cold --no-audit
test "$(npx --offline probe)" = verified
# A valid but different archive must fail lockfile integrity, even on retry.
echo '// changed' >> ../pkg/bin.js
(cd ../pkg && npm pack --ignore-scripts --silent)
if npm ci --offline --ignore-scripts --cache ../bad --no-audit >../error 2>&1; then
  echo 'accepted an archive with mismatched integrity' >&2
  exit 1
fi
grep -q EINTEGRITY ../error
