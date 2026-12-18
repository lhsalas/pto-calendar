// Only public release instructions belong here. Never interpolate account or site data.
const repository = 'https://github.com/lhsalas/pto-calendar';
const tag = 'tools-v0.1.0';
export const releaseUrl = `${repository}/releases/tag/${tag}`;
export const nativeGuide = `${repository}/blob/${tag}/docs/tools.md`;
export const dockerGuide = `${repository}/blob/${tag}/docs/mcp-docker.md`;
export const imageName = 'ghcr.io/lhsalas/pto-calendar-mcp';

const nativeInstructions = `Use the official ${tag} release and its instructions at
${nativeGuide}
Stop if unavailable or verification fails. Never request, look up, store
or display a token. Leave .env files, environment values and credentials
alone. Do not sign in, enable writes, run auth commands or access PTO data.`;

const verify = 'Preserve other settings and custom files. Check pto --version and --help';
const discover = 'and verify token-free MCP discovery of pto_list and pto_get.';
const finish = 'Report the installed paths and reload steps. Leave private login to me.';

export const setupPrompts = {
  CLI: `Install the PTO Calendar CLI for my user.
${nativeInstructions}
Offer the global CLI skill. Leave MCP registration alone.
${verify}.
${finish}`,
  MCP: `Install the PTO Calendar local stdio MCP server for my user.
${nativeInstructions}
Offer user-level MCP registration. Use tools/list for tool context.
${verify},
${discover}
${finish}`,
  Both: `Install the PTO Calendar CLI and local MCP server for my user.
${nativeInstructions}
Offer the global CLI skill and user-level MCP registration.
${verify},
${discover}
${finish}`,
  'Docker MCP': `Set up the PTO Calendar Docker MCP server for my user. Follow
${dockerGuide}
Use only the exact public ${imageName} image pinned in
the ${tag} GitHub Release. Stop if the release or image is missing or
verification fails. Never ask for, read, print or store my token. Leave
credentials, environment values, secret files and .env files alone.
Preserve other servers and settings. Register a local stdio server with
docker run --rm -i --read-only and the pinned image. Do not forward
credentials during setup, publish ports, enable writes or call PTO tools.
Verify initialize and tools/list expose only pto_list and pto_get.
Report the settings path and reload steps. Leave authentication to me.`,
};
