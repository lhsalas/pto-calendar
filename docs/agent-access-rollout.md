# CLI and MCP production acceptance

The maintainer confirmed that both the CLI and MCP worked against production
on **18 December 2026** (Bogotá time).
[Story #269](https://github.com/lhsalas/pto-calendar/issues/269) covers the
rollout of personal-token authentication and scoped writes in **v3.0.1**.

## Release evidence

| Check | Result |
| --- | --- |
| Rehearsal, 17 December | Disposable HTTPS tests covered scope enforcement, quotas, write denial, retries, conflicts, revocation and rollback. A restored backup and a separate ARM64 rehearsal verified migration and recovery. [Prerelease checks](https://github.com/lhsalas/pto-calendar/issues/269) |
| Application | The maintainer authorized the tag before publication. All 11 [tag CI checks](https://github.com/lhsalas/pto-calendar/actions/runs/50415666897) passed for [`v3.0.1` at `e9d5926`](https://github.com/lhsalas/pto-calendar/commit/e9d5926be0df84b9d9c9ceebf7751652da10e4e0). The earlier `v3.0.0` build stopped before migration. [PR #423](https://github.com/lhsalas/pto-calendar/pull/423) removed its BuildKit dependency. |
| Recovery and migration | The [OCI job](https://github.com/lhsalas/pto-calendar/actions/runs/50416428526/job/155555633620) recorded the verified encrypted recovery point before checkout. The migration container applied all five pending migrations through `20261119130000_add_pto_create_replays` and exited with code 0. The backup timer was active. |
| Production | The [deployment and smoke tests](https://github.com/lhsalas/pto-calendar/actions/runs/50416428526) passed at 19:18 Bogotá time (00:18 UTC on 19 December). The running backend had `PAT_AUTH_ENABLED=true` and `PAT_WRITES_ENABLED=true`. Public health and readiness checks passed, including database readiness. |
| Session and quotas | From backend startup at 19:18 to 20:05 Bogotá time, aggregate logs showed successful browser sign-in and session-only token management requests, with zero HTTP 429 or 5xx responses. This observation covers that window only. |

The production sign-off covers CLI and MCP functionality. It did not specify
agent versions or whether any writes were tested. Independent production
checks were read-only. The rehearsal used disposable data for writes, expiry
and revocation tests.

## Clients and runtimes

The [tools release](https://github.com/lhsalas/pto-calendar/releases/tag/tools-v0.1.0)
uses its own version. Deploying the web app leaves the published downloads and
MCP image unchanged.

| Client | Verified distribution |
| --- | --- |
| [Native CLI and MCP](tools.md) | `tools-v0.1.0` bundles Node.js 26.15.0 for Windows, macOS and glibc Linux on x64 and ARM64. |
| [Docker MCP](mcp-docker.md) | `ghcr.io/lhsalas/pto-calendar-mcp:0.1.0` runs locally over stdio on Linux AMD64 and ARM64. Use the digest in the [release notes](https://github.com/lhsalas/pto-calendar/releases/tag/tools-v0.1.0). |

The [release workflow](https://github.com/lhsalas/pto-calendar/actions/runs/50365832566)
tested the packages. The maintainer separately confirmed functionality in
[OpenCode](https://github.com/lhsalas/pto-calendar/issues/266),
[Claude Code](https://github.com/lhsalas/pto-calendar/issues/267) and
[VS Code with Copilot](https://github.com/lhsalas/pto-calendar/issues/268).
The [OpenCode](agent-opencode-v2.md) and [Claude Code](agent-claude-code.md)
lab records describe the versions tested and the limits of their permission
dialogs. Those trials did not establish approval for every write operation.

## Safe operation

- Start with `pto:read`. Add only the [scopes](../cli/README.md#enabling-writes)
  required for the user's role and task. Team edits and deletions require
  explicit team scopes.
- Keep the agent read-only unless it shows the owner, record, dates and
  proposed changes and asks for approval each time. For MCP, preview before
  applying. If the user rejects a proposal, never send the write.
- Calendar results can reach the configured AI provider. Omit notes unless the
  user authorizes sharing them with that provider. Reading a note requires
  `pto:notes:read` and permission to see it. Never paste tokens into chat.
- See [token replacement, revocation and disabling access](deploy.md#personal-access-tokens-for-cli-and-mcp),
  [quota monitoring](deploy.md#81-rate-limit-tuning-and-alerts-253) and
  [application rollback](deploy.md#application-rollback).
