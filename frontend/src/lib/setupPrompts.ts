// Only public release instructions belong here. Never interpolate account or site data.
const repository = 'https://github.com/lhsalas/pto-calendar';
const tag = 'tools-v0.1.0';
export const releaseUrl = `${repository}/releases/tag/${tag}`;
export const nativeGuide = `${repository}/blob/${tag}/docs/tools.md`;
export const dockerGuide = `${repository}/blob/${tag}/docs/mcp-docker.md`;
export const imageName = 'ghcr.io/lhsalas/pto-calendar-mcp';

const accessChoice = `First ask me "Do you want read-only access (recommended) or read/write
access to create, edit or delete PTO?" Wait for my answer.
Keep writes off unless I explicitly choose read/write. My choice here
takes precedence over the release guide's read-only examples.`;

const safeguards = `Never ask for, read, print or store my token. Leave credentials, secret
files and .env files alone. Do not inspect my environment, sign in, run
auth commands or access PTO data. Preserve other settings and custom files.`;

const nativeInstructions = `${accessChoice}
Use the official ${tag} release and its installation instructions at
${nativeGuide}
Stop if unavailable or verification fails.
${safeguards}`;

const cliMode = `For read-only, leave PTO_CLI_WRITES unset or use 0 per command.
For read/write, show me how to set PTO_CLI_WRITES=1 for a single approved
CLI command on my OS. Never put it in installed files, shell profiles
or global settings.`;
const mcpMode = `The installer does not set the access mode. In the environment for
this MCP server only, set PTO_MCP_WRITES=0 for read-only or
PTO_MCP_WRITES=1 for read/write.`;
const verify = 'Check pto --version and pto --help.';
const discover = `Verify with initialize and tools/list without credentials or tool calls.
Expect only pto_list and pto_get for read-only. For read/write, also
expect pto_create, pto_update and pto_delete.
For later MCP changes, use preview first and apply only after approval.`;
const finish = `Report the selected mode, paths and reload steps. Leave authentication to me.
Explain which scopes to select in API access. Start with pto:read and
add only the write scopes I need for read/write. Show me the exact
change and get my approval before each write.`;

export const setupPrompts = {
  CLI: `Install the PTO Calendar CLI for my user.
${nativeInstructions}
Offer the global CLI skill. Leave MCP registration alone.
${cliMode}
${verify}
${finish}`,
  MCP: `Install the PTO Calendar local stdio MCP server for my user.
${nativeInstructions}
Offer user-level MCP registration. Use tools/list for tool context.
${mcpMode}
${verify}
${discover}
${finish}`,
  Both: `Install the PTO Calendar CLI and local MCP server for my user.
${nativeInstructions}
Offer the global CLI skill and user-level MCP registration.
${cliMode}
${mcpMode}
${verify}
${discover}
${finish}`,
  'Docker MCP': `Set up the PTO Calendar Docker MCP server for my user.
${accessChoice}
Use the Docker installation steps at
${dockerGuide}#start-and-connect
Use only the exact public ${imageName} image pinned in
the ${tag} GitHub Release. Stop if the release or image is missing or
verification fails.
${safeguards}
Register a local stdio server with docker run --rm -i --read-only.
Keep --read-only in both modes and publish no ports. Before the image
name, pass -e PTO_MCP_WRITES=0 for read-only or -e PTO_MCP_WRITES=1 for
read/write. Include the switch only once.
For later use, show how to pass -e PTO_API_ORIGIN -e PTO_API_TOKEN by
name only. Do not forward credentials during setup.
${discover}
${finish}`,
};
