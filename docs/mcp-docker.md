# Run the PTO Calendar MCP server with Docker

Use this option for local MCP without installing Node or the CLI. Docker must
be running Linux containers on AMD64 or ARM64. The server uses stdio, opens
no listener and needs no published ports. Use [native setup](tools.md) for
the shared desktop login or CLI skill.

Use these commands once the [tools-v0.1.0 release](https://github.com/lhsalas/pto-calendar/releases/tag/tools-v0.1.0)
is public. Stop if the release is missing or the digest differs. The release
notes give the full image reference with its SHA-256 digest. Prefer that
reference in your client. The examples show the shorter version tag.

## Agent setup prompt

```text
Set up the PTO Calendar Docker MCP server for my user. Follow
https://github.com/lhsalas/pto-calendar/blob/tools-v0.1.0/docs/mcp-docker.md
Use only the exact public ghcr.io/lhsalas/pto-calendar-mcp image pinned in
the tools-v0.1.0 GitHub Release. Stop if the release or image is missing or
verification fails. Never ask for, read, print or store my token. Leave
credentials, environment values, secret files and .env files alone.
Preserve other servers and settings. Register a local stdio server with
docker run --rm -i --read-only and the pinned image. Do not forward
credentials during setup, publish ports, enable writes or call PTO tools.
Verify initialize and tools/list expose only pto_list and pto_get.
Report the settings path and reload steps. Leave authentication to me.
```

## Start and connect

```sh
docker pull ghcr.io/lhsalas/pto-calendar-mcp:0.1.0
docker run --rm -i --read-only ghcr.io/lhsalas/pto-calendar-mcp:0.1.0
```

Compare the pull digest with the release notes. The second command waits
for MCP messages. Normally your client starts it for you. Leave off `-t`
so the client can exchange JSON messages on stdin and stdout.

For authenticated reads, create a personal access token with `pto:read`
under **API access**. Keep the token out of chat, arguments, logs, images
and configuration files. Omit `--profile`. Choose one method below.

### Environment variables

Have your trusted launcher supply `PTO_API_ORIGIN` (the HTTPS origin of your
PTO site) and `PTO_API_TOKEN` to Docker. Forward the names only.

```sh
docker run --rm -i --read-only -e PTO_API_ORIGIN -e PTO_API_TOKEN ghcr.io/lhsalas/pto-calendar-mcp:0.1.0
```

**Users with Docker inspection access can see container environment values.**
The same applies to the masked input below. Use the file option to keep
the token out of container environment metadata.

### Masked MCP input

If your client supports masked inputs, it can ask you privately at launch.
For VS Code, merge the following entries into your user MCP configuration,
replace the example site, and use the image pin from the release. Keep the
placeholder literal. For a host that already provides both variables, omit
the `inputs` and `env` sections. Other stdio clients can reuse the command
and argument array.

```json
{
  "inputs": [
    { "type": "promptString", "id": "pto-pat", "description": "PTO Calendar PAT", "password": true }
  ],
  "servers": {
    "pto-calendar": {
      "type": "stdio",
      "command": "docker",
      "args": [
        "run", "--rm", "-i", "--read-only",
        "-e", "PTO_API_ORIGIN", "-e", "PTO_API_TOKEN",
        "ghcr.io/lhsalas/pto-calendar-mcp:0.1.0"
      ],
      "env": {
        "PTO_API_ORIGIN": "https://pto.example.com",
        "PTO_API_TOKEN": "${input:pto-pat}"
      }
    }
  }
}
```

### Read-only token file

Prepare a private file outside the repository with the PAT on one line.
Forward the origin and mount that regular file directly at
`/etc/pto/api-token`. Set `PTO_API_TOKEN_FILE` to that exact path. Keep
`PTO_API_TOKEN` out of this container. The server checks the read-only mount
on each authenticated call and refuses missing, writable or conflicting inputs.

The command below is for a non-root Linux user with a rootful Docker daemon
and no user namespace remapping. It uses your UID and GID so the container
can read your owner-only file. The default image runs as the unprivileged
`node` user. With [rootless Docker](https://docs.docker.com/engine/security/rootless/uid-gid-mapping/)
the numeric IDs map differently. Use the environment method or arrange
read access for the mapped non-root account. Keep the host file private.

For an MCP client, put each argument in the array separately and use the
actual absolute host path and numeric IDs. Clients do not expand shell syntax.

```sh
docker run --rm -i --read-only --user "$(id -u):$(id -g)" \
  --mount "type=bind,src=$HOME/.config/pto-calendar/pat,dst=/etc/pto/api-token,readonly" \
  -e PTO_API_ORIGIN -e PTO_API_TOKEN_FILE=/etc/pto/api-token \
  ghcr.io/lhsalas/pto-calendar-mcp:0.1.0
```

Restart after replacing the file or rotating a token. Revoke the old token
on your PTO site. Restrict access to the host and Docker daemon.

## Use and upgrade

Discovery works without a token. Calendar reads can send returned data to
your AI provider. Writes stay off by default. Only enable `PTO_MCP_WRITES=1`
intentionally. Require a separate human approval for every operation and
follow the [preview and retry rules](../mcp/README.md#writable-tools-off-by-default).

For upgrades, finish or reconcile pending writes, stop the server, pull the
new release by digest and replace the image reference in your client. Restart
and check tool discovery. Removing the server entry stops future launches.
`--rm` removes the container on exit. Revoke access separately.

## Release checks

On Linux run `npm ci`, `npm run tools:build`, `npm run tools:check` and
`bash infra/tools/mcp-image/build.sh` with Docker installed. The test uses
host networking only to reach a disposable loopback API with synthetic data.
The [tools workflow](../.github/workflows/tools.yml) tests both architectures
natively. It compares the combined image with the tested layers and settings.

Only a verified `tools-vMAJOR.MINOR.PATCH` tag on master can publish. The
workflow pushes the checked index to GHCR and records its digest. For the
first push, a package administrator must set **pto-calendar-mcp** to public
in [GitHub package settings](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility).
If anonymous pulls fail while the package is private, change visibility and
rerun the failed jobs on that same workflow run. Both architectures must
pull the pinned release anonymously and pass the stdio checks before the
GitHub Release appears. No app deployment is triggered.
