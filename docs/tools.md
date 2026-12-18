# Install PTO Calendar CLI and local MCP

Use the official [tools-v0.1.0 release](https://github.com/lhsalas/pto-calendar/releases/tag/tools-v0.1.0). If the tag or your platform download is missing, stop. One archive includes both clients, Node, the optional skill and third-party notices. You can use either client independently. Installation, help and tool discovery need no account or token.

For a local MCP server with Docker, see the [Docker MCP guide](mcp-docker.md).
It needs no host installation of Node or the CLI.

## Install for your user

Use a normal user terminal. The commands below trust the installer served over HTTPS by the named GitHub Release. It selects the native archive and verifies its SHA-256 against the digest embedded at release time before extraction. The release also provides `SHA256SUMS` for inspection. Anyone can download the release without logging in to GitHub or npm.

**macOS or Linux** on x64 or ARM64 requires a shell, curl, tar and either sha256sum or shasum. Use a glibc Linux system with libatomic. Run this in Bash or Zsh.

```sh
curl -q -fsSL --proto '=https' https://github.com/lhsalas/pto-calendar/releases/download/tools-v0.1.0/install.sh | sh -s -- --mcp --skill
```

**Windows** on x64 or ARM64 requires PowerShell and the built-in tar. Run this in PowerShell.

```powershell
& ([scriptblock]::Create((Invoke-RestMethod 'https://github.com/lhsalas/pto-calendar/releases/download/tools-v0.1.0/install.ps1'))) -Mcp -Skill
```

- Omit `--mcp` or `-Mcp` to skip registration in the default VS Code user profile. The installer preserves other server entries and leaves a conflicting PTO server alone.
- Omit `--skill` or `-Skill` to skip the global CLI skill at `~/.agents/skills/pto-calendar-cli/SKILL.md`. For a different agent, copy the included `~/.pto-calendar/tools/SKILL.md` to its [personal skills directory](../cli/README.md#global-cli-skill). MCP provides its own tool descriptions.
- Open a new terminal and restart your agent. Verify `pto --version` and `pto --help`. The installer adds `~/.pto-calendar/tools/bin` to your user PATH through the shell startup file or Windows user settings. If your shell uses another startup file, add this directory there. An existing executable with the same name may take precedence.

## Choose access

The setup agent asks whether you want read-only or read/write access. Read-only is the default. The installer does not set write permissions.

- **CLI** — Leave `PTO_CLI_WRITES` unset or set it to `0` for read-only access. For read/write, pass `PTO_CLI_WRITES=1` to each approved CLI command. Keep the switch out of shell profiles, installed files and global settings.
- **MCP** — Set `PTO_MCP_WRITES` in the registered server's environment to `0` for read-only or `1` for read/write. Reconnect the server after a change. Preview each write and approve it separately before applying it.

## Connect privately

1. Create a personal access token under **API access** on your PTO site. Select `pto:read`. For read/write, add only the [scopes for the actions you need](../cli/README.md#enabling-writes), such as `pto:update:self` to edit your own bookings. Keep the token out of chat, screenshots, command lines, logs and configuration files.
2. Run **`pto auth login` yourself** in a private terminal. Enter the HTTPS site, check the normalized site, type `yes`, then enter the token once at the hidden prompt. Never ask an agent to do this.
3. Run `pto auth status` to check access online. Both clients reuse the same origin-bound default profile after restart. Use `pto auth login` again to replace the token for that site. Use `pto auth remove` before changing sites. Revoke old tokens in the browser separately.

Windows uses Credential Manager and macOS uses Keychain. Linux uses an initialized, unlocked Secret Service collection on your user D-Bus, system Python 3, PyGObject and the libsecret typelib. On Ubuntu these bindings are `python3-gi` and `gir1.2-secret-1`. A locked or missing store never causes automatic plaintext storage.

For a session without login, have a trusted launcher inject **both** `PTO_API_ORIGIN` (your HTTPS origin) and `PTO_API_TOKEN` into just the client process. Omit `--profile`. Neither value is persisted by the clients. A partial pair or an explicit profile combined with either variable fails. Clear both variables before signing in privately. Keep these values out of shell history, project files and agent prompts.

## Other MCP hosts and masked input

For any local stdio host, use the absolute path to `~/.pto-calendar/tools/node` (Windows `node.exe`) as the command and the absolute path to `~/.pto-calendar/tools/app/pto-mcp.mjs` as its only argument. Expand the home directory yourself. No ports or credentials are required to initialize and list `pto_list` and `pto_get`. A calendar read can send personal data to your AI provider.

When the host supports a [masked prompt](https://code.visualstudio.com/docs/agents/reference/mcp-configuration), it can collect the PAT directly. For example, in VS Code user MCP settings, merge this input and server with existing entries, replacing the example site and paths. Use this in place of the default registration. The launcher resolves the placeholder when it starts the server.

```json
{
  "inputs": [
    { "id": "pto-pat", "type": "promptString", "description": "PTO Calendar PAT", "password": true }
  ],
  "servers": {
    "pto-calendar": {
      "type": "stdio",
      "command": "/absolute/path/to/.pto-calendar/tools/node",
      "args": ["/absolute/path/to/.pto-calendar/tools/app/pto-mcp.mjs"],
      "env": {
        "PTO_API_ORIGIN": "https://pto.example.com",
        "PTO_API_TOKEN": "${input:pto-pat}"
      }
    }
  }
}
```

Local writes remain off by default. Only enable the appropriate client switch intentionally. Confirm each operation separately. After an interrupted create, reconcile first and use the original operation ID with identical fields if retrying. See [CLI recovery](../cli/README.md) and [MCP approvals](../mcp/README.md#writable-tools-off-by-default).

## Upgrade or uninstall

Close running clients and use the installer from the desired verified release to upgrade. The install location stays stable. Unrelated files or edits to the installed runtime stop replacement. Customized skill and MCP entries are preserved. The first release supports testing replacement by reinstalling the same version.

To uninstall, rerun the command above with `--uninstall` or `-Uninstall` in place of both optional switches. This removes the managed tools and unchanged managed integrations. Profiles and pending operations survive. To forget the local credential, use `pto auth remove` before uninstalling.

## For maintainers

The [Client tools workflow](../.github/workflows/tools.yml) checks the four client workspaces and the [internal pack contract](agent-artifacts.md). Native runners build and test both architectures per OS against a loopback API with synthetic credentials. Use `npm ci`, `npm run tools:build` and `npm run tools:check` on a disposable host. Linux checks start an isolated GNOME Keyring with `dbus-run-session`. Windows checks use a temporary PATH registry subkey. Hosted Macs use a disposable default Keychain and the fresh runner login home for client processes. Setup files stay in a temporary home. Tests reject corrupt downloads, check token-free discovery, both auth modes across new processes, mismatches, upgrades, settings preservation and uninstall. A dropped create response followed by an upgrade must still require explicit approval and reuse the original key.

Only a reviewed `tools-vMAJOR.MINOR.PATCH` tag on master matching the four package versions and reviewed artifact inventory can publish. The workflow assembles checksums and installers after all six native archives pass. It leaves the application's latest release and OCI deployment workflow alone. The same tag publishes the [MCP image](mcp-docker.md#release-checks) and verifies anonymous pulls before the native release goes live. After publication, check both installer commands anonymously on fresh machines before [#413](https://github.com/lhsalas/pto-calendar/issues/413) advertises them.
