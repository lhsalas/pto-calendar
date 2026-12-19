# Production Deployment and Operations

This is the primary production runbook for the OCI Always Free VM. The
production topology is a single public HTTPS hostname backed by Caddy, nginx,
the Node/Express API, and PostgreSQL. The API uses the existing Upstash TLS
Redis store for distributed login and global rate-limit counters.

```text
Browser -> Caddy (TLS + HSTS) -> nginx (SPA + API proxy)
                              -> Node/Express + Prisma
                              -> PostgreSQL 16
                              -> Upstash Redis/Valkey (TLS)
```

OCI is the only supported production deployment. The former GCP/Firebase/
Supabase workflows and runbooks are retired; historical instructions remain in
Git history. This repository cleanup does not delete cloud resources or change
the existing Firebase-to-OCI redirect.

## 1. Provision the OCI VM

### Node.js runtime baseline

The supported Node.js version is **26.15.0**. `.nvmrc` determines the Node
version in the container base image tag, CI runtime, and `engines.node`
floor. The app and MCP Dockerfiles pin the same Docker Official Node 26
Alpine index by digest and use its packages unchanged. The app builds
without BuildKit bind mounts. Native ARM64 smoke tests compare the installed
packages with the official image. CI audits the application's npm dependencies.
[Image review](image-risk-acceptance.md) runs separately from release verification.

Update these pins together for a new Node.js LTS release.

1. `.nvmrc`.
2. `MINIMUM_SUPPORTED_VERSION` in `infra/tests/node-version.mjs`.
3. The Node `FROM` digest in `backend/Dockerfile`, `frontend/Dockerfile` and
   `infra/tools/mcp-image/Dockerfile`.
4. The `engines.node` floor in the root and agent workspace manifests and lockfile.
5. For an LTS major upgrade, `SUPPORTED_MAJOR`, the `@types/node` versions, and
   the Dependabot rule for the Node types.

`npm run node:baseline:check` fails when these drift, and the Docker smoke
job exports and executes both Node builder stages and the backend runtime,
requiring an exact version match. The backend build stage also supplies
all-in-one migrations and production bootstrap; production migrations use the
runtime stage. The final frontend image is nginx and contains no Node runtime.

The application uses public Docker Official Images for Node 26.15.0, Caddy
2.11.9, nginx 1.30.9 and PostgreSQL 16.16. No private registry login is
needed. The digests in Compose and the Dockerfiles determine the exact builds.
The fallback image recipes require separate review before use.

### Compute and storage

- Shape: `VM.Standard.A1.Flex`, preferably 2 OCPUs and 12 GB RAM.
- Image: Ubuntu 22.04 LTS or 24.04 LTS, ARM64/aarch64.
- Boot volume: 50 GB or larger according to the expected database and image
  cache size.
- Reserve the public IP. Do not use an ephemeral IP for a TLS production host.
- Add the freeform tag `ptorole = production` to the instance (the key
  cannot contain dots — OCI rejects them). The dynamic group policy granted
  to this tag is what allows the VM to call Object Storage via the
  instance principal.
- Keep the PostgreSQL Docker volume persistent. Never use `docker compose down
  -v` on the production stack.

### Network and DNS

Create a DNS `A` record for the selected custom hostname pointing to the
reserved OCI public IP. The hostname must be the same value used by `HOST` and
`CORS_ORIGIN=https://<host>`.

At the OCI VCN/security-list or NSG layer allow:

- TCP 22 from the administrator IP range only.
- TCP 80 from the Internet for ACME HTTP-01 and HTTP to HTTPS redirects.
- TCP 443 from the Internet.

Do not allow public access to ports 3000, 5432, or 6379. Docker publishes only
Caddy's ports; PostgreSQL and the application network remain internal.

Configure a host firewall as a second layer. Apply SSH hardening, disable root
password login, disable SSH password authentication, and enable unattended
security updates without locking out the administrator's key.

### OCI Object Storage

Create a private Object Storage bucket for encrypted application backups. Add
an OCI dynamic group for the VM and a policy that permits the instance
principal to create and read objects only in that bucket. Enable object version
retention or a lifecycle policy of at least 30 days.

The VM needs the OCI CLI installed, but does not need a long-lived OCI API key.
The backup script uses `--auth instance_principal`.

## 2. First-time setup

Install the OCI CLI and copy `infra/deploy/setup.sh` to the VM through a
trusted channel. Setup requires the following values. Never put them in a
commit, issue, tag, or workflow log:

| Variable | Production value |
|---|---|
| `HOST` | The OCI custom hostname without a scheme |
| `CORS_ORIGIN` | Exactly `https://$HOST` |
| `ACME_EMAIL` | Certificate notification address |
| `RELEASE_REF` | An exact release tag, for example `v1.1.0` |
| `OCI_DB_PASSWORD` | URL-safe password for the local PostgreSQL role (16-128 chars) |
| `OCI_SESSION_SECRET` | Existing session signing key from the protected recovery vault |
| `OCI_RATE_LIMIT_REDIS_URL` | GitHub repository secret; Upstash `rediss://` connection URL |
| `OCI_BACKUP_ENCRYPTION_KEY` | GitHub repository secret; strong key for `gpg --symmetric` on daily archives |
| `OCI_BACKUP_BUCKET` | Private OCI Object Storage bucket name |
| `OCI_OBJECT_STORAGE_NAMESPACE` | OCI tenancy Object Storage namespace |
| `OCI_REGION` | Region containing the bucket and VM |

`OCI_DB_PASSWORD`, `OCI_SESSION_SECRET`, `OCI_RATE_LIMIT_REDIS_URL`, and
`OCI_BACKUP_ENCRYPTION_KEY` are GitHub Actions repository secrets (Settings
→ Secrets and variables → Actions → Repository secrets). They are retained
**recovery copies**, not inputs to the deployment workflow. The live application
and backup service read `/opt/pto-calendar/.env`. Keep matching recoverable
copies in a separate password vault: GitHub does not reveal stored secret
values through its UI or API. Do not rotate or delete these values as part of
the deployment sunset.

### Personal access tokens for CLI and MCP

Use **Settings → Secrets and variables → Actions → Variables** in the repository.
Production enabled both flags in [v3.0.1](agent-access-rollout.md) (#403, #269).
These are nonsecret switches. Never put a user's access token in either value.

| Desired access | `PAT_AUTH_ENABLED` | `PAT_WRITES_ENABLED` |
|---|---|---|
| Scoped reads and writes | `true` | `true` |
| Read-only access | `true` | `false` |
| Disable all token access | `false` | `false` |

Only the OCI deployment step reads these variables. Unset or empty values
default independently to `false`. Any other value besides lowercase `true` or
`false` stops the job before SSH setup. Disabling authentication blocks all
token requests regardless of the write setting. Browser sessions still work.
Writes also require the matching token scope, current role and record permissions.
Keep the local CLI and MCP write switches and per-operation approvals in place.

**To change access or roll back**, set the desired pair, then start a fresh
verified deployment of a compatible tag containing this change. Editing a
variable alone leaves the running backend unchanged. The deployment command
passes both settings to Compose for that invocation. Only the backend container
receives them. The VM's `.env` stays unchanged. A manual container recreation
without the settings uses the disabled defaults. Keep existing data and tokens
intact. Never drop tables to disable access.

After deployment, inspect only the two flags on the running backend. Never
print the full environment. On the VM, run the following read-only check.

```sh
docker exec pto-calendar-backend-prod sh -c '
  printf "PAT_AUTH_ENABLED=%s\nPAT_WRITES_ENABLED=%s\n" "$PAT_AUTH_ENABLED" "$PAT_WRITES_ENABLED"
'
```

Check browser login, an authorized read from each enabled client and the
[rate-limit signals](#81-rate-limit-tuning-and-alerts-253). Keep production
checks read-only unless the maintainer approves a disposable account for writes.

#### Replace an expiring token

Tokens expire after 90 days by default, with a 365-day maximum. In **API access**,
create a replacement with the minimum scopes. At the ten-token limit, revoke an
unused token first. For the shared profile, run `pto auth login` privately and
verify with `pto auth status`. For managed credentials, replace the value in
the trusted launcher or the [Docker secret file](mcp-docker.md). Restart the
affected clients, verify a read and revoke the old token in **API access**.
Removing a local profile or stopping a container leaves the token valid.

#### Respond to suspected disclosure

1. Revoke the affected token immediately in **API access**. If the extent is
   unclear, choose **Revoke all tokens** for that account.
2. Stop affected clients. For a shared profile, use [`pto auth remove`](../cli/README.md#local-removal)
   on the affected profile. Clear any exposed value from launchers and secret
   files. Restart clients only with credentials you trust.
3. Review the affected time window for unexpected access or changes using
   request IDs and audit events. Keep tokens, cookies and note text out of
   incident reports.
4. For a wider incident, disable writes or all token access using the table
   above and redeploy. Verify browser access and the effective flags. Preserve
   PTO records and audit history.
5. Issue a replacement only after containing the exposure. Re-enabling access
   leaves revoked and expired tokens unusable.

For a replacement VM that will restore an existing OCI backup, skip bootstrap
so no temporary user is created:

```bash
export HOST=pto.example.com
export CORS_ORIGIN=https://pto.example.com
export ACME_EMAIL=ops@example.com
export RELEASE_REF=v1.1.0
export OCI_SESSION_SECRET='<session signing key from recovery vault>'
export OCI_RATE_LIMIT_REDIS_URL='<Upstash TLS URL from recovery vault>'
export OCI_BACKUP_ENCRYPTION_KEY='<archive encryption key from recovery vault>'
export OCI_DB_PASSWORD='<database password from recovery vault>'
export OCI_BACKUP_BUCKET=pto-calendar-backups
export OCI_OBJECT_STORAGE_NAMESPACE=<object-storage-namespace>
export OCI_REGION=<oci-region>
export SKIP_BOOTSTRAP=true

sudo -E bash /tmp/setup.sh
```

`setup.sh` installs Docker Engine and Compose, creates the unprivileged
`deploy` user, makes a home-installed OCI CLI available to the backup service,
checks out the exact release, writes `/opt/pto-calendar/.env` with mode `0600`,
builds the stack, enables the encrypted backup timer, and waits for `/health`
and `/ready`.

The normal production runtime is the slim image. The Compose `bootstrap`
profile intentionally uses the build stage because the runtime image does not
contain `tsx` or the TypeScript source used by `db:bootstrap`.

For a brand-new database, set `SKIP_BOOTSTRAP=false` and provide `LEAD_EMAIL`

```bash
sudo -E bash /tmp/setup.sh
```

Do not run the development seed in production.

## 3. Deploying releases

**Release control.** With `OCI_PRODUCTION_DEPLOY_ENABLED=true`, a verified
release deploys automatically. There is no reviewer prompt between verification
and SSH. Obtain release approval and complete the
[database preflight](#52-applying-the-exclusion-constraint-migration-safely)
before pushing a release tag or starting a manual deployment. The tag pattern
also accepts prereleases such as `v3.0.0-rc.1`. Set the repository switch to
`false` to pause new deployments.

The OCI deployment workflow in `.github/workflows/deploy-oci.yml` supports
automatic and manual releases. Leave `rollback_run_id` empty for either.
Only an explicit [manual rollback](#application-rollback) can use a previous
deployment as evidence when the trusted CI files have changed.

- `workflow_run: workflows: [CI], types: [completed]` — observes completed
  CI. Only CI triggered by an eligible release-tag push can qualify.
- `workflow_dispatch` — takes an exact `v`-prefixed release tag, not `master`
  or a bare commit SHA. The release tag's CI must have completed before
  dispatch.

New releases require all eleven CI jobs to pass in one current attempt for the
exact release tag and commit. The `Security scan` job must run and pass
`Audit the locked npm dependency graphs` exactly once. A successful workflow
summary alone is insufficient. Missing, skipped, failed or unverifiable evidence
blocks deployment. Results cannot be combined across runs or attempts.

Every route selects the **latest** eligible release-tag push run
of the exact verified commit, ordered by the canonical `run_number` (which
increases for each distinct run of the workflow and stays the same for a rerun
attempt; `run_id` is identity only, never an ordering key), validated from the
complete commit-scoped run history. A duplicated or contradictory run number,
or creation times that contradict run-number order, fails the gate instead of
being resolved by picking a run. The commit-scoped query also returns genuine
unrelated rows, such as the `master` push of the same commit or another tag;
those are ignored. An entry that could be a release-tag candidate but is
malformed (missing `head_repository`, attempt, run number, canonical
timestamps or identity) fails the gate instead of being dropped, so a newer
malformed entry can never be replaced by an older successful run. The
automatic route additionally requires the triggering run id and attempt to be
that latest candidate.

For ordinary releases, the workflow compares Git object identities for
`.github/workflows/ci.yml`, `infra/security/audit.mjs`, `.nvmrc` and,
when present, `.npmrc` against
the trusted default-branch revision. Required files must be regular blobs.
Missing files, changes to mode or content, and incomplete trees fail verification.
The verifier reads Git metadata and never executes the tag's code.

The accepted verification outputs are bound to the current deploy workflow
attempt (`github.run_attempt`), so a deploy-only rerun cannot inherit the
outputs of an omitted verification job.

Tag CI uses the tagged workflow. Create the release tag only after the
reviewed changes reach `master`. A rerun of an older tag cannot supply the
new workflow's evidence.

Configure these production repository values:

| Variable or secret | Type | Purpose |
|---|---|---|
| `OCI_PRODUCTION_DEPLOY_ENABLED` | variable | Explicit OCI deployment switch |
| `PAT_AUTH_ENABLED` | variable | Allow scoped personal-token authentication |
| `PAT_WRITES_ENABLED` | variable | Allow scoped writes when token authentication is enabled |
| `OCI_HOST` | variable | OCI public hostname (used by HTTP smoke tests and Caddy/CORS) |
| `OCI_DEPLOY_USER` | variable | Usually `deploy`; set to `ubuntu` for the first-time setup.sh run |
| `OCI_KNOWN_HOSTS` | secret | Pinned SSH host key entry |
| `OCI_SSH_HOST` | secret | OCI reserved public IP used to open the SSH connection |
| `OCI_SSH_PRIVATE_KEY` | secret | Dedicated deploy key (private) |

`OCI_HOST` and `OCI_SSH_HOST` are intentionally separate: the production
hostname points at the reserved IP via DNS and is reachable on ports 80 and
443 only, while the deploy workflow SSHes directly to the IP. This keeps the
TLS termination path simple and avoids depending on DNS for the deploy.

There is no direct tag-push trigger in `deploy-oci.yml`: ordinary `master` or
PR CI completion is not a release.

The verifier requires the workflow to run from the default branch (`master`).
It reads no SSH secrets. Only the deploy job uses the three repository secrets
listed above, after the verifier accepts the tag and commit for that attempt.
For a manual deployment, select `master` as the workflow branch and enter the
exact release tag. Confirm the tagged commit was merged into `master`. Keep
the successful **Deploy OCI production** run URL with the release record.

### Mandatory backup before checkout

Every automatic release, manual release and verified rollback runs the same
backup check. The VM extracts `deploy.sh` and `backup.sh` from the exact
commit of the verified workflow on `master` into a private temporary directory.
This protects the first upgrade from v2.0.7 and later rollbacks even when the
installed release predates the check.

1. The VM takes a deployment lock before fetching from `master`. Under that
   lock, `deploy.sh` checks the current tree and verifies the requested ref
   and commit.
2. `backup.sh --verify-upload` uses the running stack's Compose file and
   database. It takes a fresh encrypted backup and reads back both objects
   from OCI. Record the **verified recovery point** object name in the release
   record. A daily backup cannot satisfy this check.
3. Only after verification does the script recheck the ref, check out the
   verified commit, build images and run migrations. It checks health and
   readiness before reporting success.

If the backup or readback fails, the job stops with the original checkout and
services in place. Investigate the backup configuration, disk space, migration
history and instance principal access. Treat partial uploads as unverified.
Correct the cause and start a fresh verified deployment from `master`. Never
retry through an older workflow or a v2 host script that bypasses the check.
For an unfinished migration, follow [the migration recovery procedure](#52-applying-the-exclusion-constraint-migration-safely)
before retrying. Keep the quiet window in place because later writes fall
outside the snapshot.

## 4. Production acceptance

OCI is the source of truth; the one-time database migration is complete.
For every release or recovery, record the exact commit and migration version,
then verify `/health`, `/ready`, login/session persistence, PTO CRUD, team-lead
authorization, CSRF rejection, and the secure host-only SameSite=Lax cookie.

Verify the daily backup timer and an encrypted off-VM archive, and perform a
disposable restore before relying on the recovery path. Use
[`cutover-drill.md`](cutover-drill.md) to record evidence and
[`database-backups.md`](database-backups.md) for the separate disposable and
explicitly confirmed production restore procedures. Do not run development
seed data or bootstrap existing users during recovery.

## 5. Backups and restore

The OCI backup flow is encrypted and off-VM:

- `infra/deploy/backup.sh` dumps the public schema and data from the PostgreSQL
  container.
- It creates an AES-256 encrypted archive and checksum with restrictive file
  permissions.
- It uploads both objects to private OCI Object Storage using an instance
  principal.
- Deployments also [verify the uploaded pair](database-backups.md#pre-deployment-verification)
  before switching releases. Keep the scheduled backup timer enabled.
- `pto-calendar-backup.timer` runs daily at 03:00 UTC and catches up after
  downtime.
- Temporary plaintext files and passphrase files are removed on success and
  failure.

Run a backup manually:

```bash
ssh deploy@pto.example.com
/opt/pto-calendar/infra/deploy/backup.sh
```

List the timer and inspect its latest result:

```bash
sudo systemctl list-timers pto-calendar-backup.timer
sudo journalctl -u pto-calendar-backup.service --since today
```

For a restore drill, download an encrypted OCI Object Storage archive, copy it
to a disposable VM or isolated PostgreSQL target, and use the same validation
steps. Never run the production restore command against a disposable target or
the disposable restore command against production.

Keep `OCI_BACKUP_ENCRYPTION_KEY`, `OCI_SESSION_SECRET`, `OCI_DB_PASSWORD`,
and `OCI_RATE_LIMIT_REDIS_URL` in GitHub repository secrets and mirror them
into a separate password vault. Losing the VM and the key together makes the
encrypted backups unrecoverable; losing `OCI_SESSION_SECRET` invalidates
every browser session; losing `OCI_DB_PASSWORD` requires recovering
`/opt/pto-calendar/.env` from backup or restoring the database into a new
container with a fresh password.

### 5.1 The exclusion constraint and the backup archive (#257)

The owner/date non-overlap invariant is enforced by a PostgreSQL exclusion
constraint (`pto_requests_no_owner_overlap`) over the owner and an inclusive
`daterange`. It needs the trusted `btree_gist` extension, and a schema dump
that only covers the `public` schema omits the extension declaration: such an
archive carries the constraint without the extension it needs and cannot be
applied on a target.

The archive also has to be **consistent**. A schema dump taken before the
#257 migration and a data dump taken after it leave the data with a finished
`_prisma_migrations` marker and the schema without the constraint that
migration installed. Restoring that archive succeeds and looks healthy while
the guard is missing — the ledger says the migration ran, the schema says
otherwise. Such an archive must never be uploaded.

`infra/deploy/backup.sh` therefore:

- exports **one** PostgreSQL snapshot from a dedicated read-only,
  repeatable-read session of its own and passes the same `--snapshot` to both
  the schema dump and the data dump, so both files describe the same database
  state. A migration that commits between the two dumps can no longer split
  the archive;
- reads the extension, the constraint and the Prisma migration status
  **inside the exporting transaction**. It refuses to back up an unfinished
  #257 migration or a schema that disagrees with its recorded migration
  status, including the window between the DDL commit and Prisma's final
  ledger update. No row data, connection detail or snapshot ID is logged;
- when there is no Prisma ledger, accepts only an existing `public` schema
  with no dependent objects. The restore script creates `public` if needed
  and still requires an encrypted pre-restore backup. Do not remove or
  fabricate a ledger to make a populated target pass this check;
- adds `--extension=btree_gist` to the schema dump **only when the snapshot
  has the extension**. A database that predates the migration is dumped
  exactly as before, so an older backup is never blocked;
- refuses to continue when the dumped state does not match the snapshot — the
  schema dump has no constraint the snapshot had, or has one the snapshot did
  not have — and when a dump carries the constraint without the extension.
  The backup fails with a clear error and **nothing is uploaded**;
- keeps the exporter alive for both dumps, then closes the connection before
  encryption or upload. Failure or a caught interrupt closes the exporter
  and removes incomplete local artifacts;
- changes nothing else: the encryption, the instance-principal upload, the
  target confirmation, the secret handling and the file permissions are
  untouched, the archive still holds exactly `schema.sql` and `data.sql`, and
  the extension selection stays limited to the one known extension.

Restoring such an archive re-creates the extension before the constraint, so
the restored database enforces the invariant exactly like the source. The
restore order (schema, then data) and the shared SQL sanitizers are unchanged.

### 5.2 Applying the exclusion-constraint migration safely

The migration that adds the constraint needs the `btree_gist` extension:

- `btree_gist` is a **trusted** extension, so the database owner — or a role
  with `CREATE` on the target database — can install it without superuser
  rights. The `pto` role owns the OCI database and can create it.
- The role that applies the migration must own `pto_requests` (or be a member
  of the role that owns it) and needs `CREATE` on the database when the
  extension is not installed yet. A pre-installed extension must be in
  `public` so a schema-only `public` archive can restore it.
- The extension must exist in the target's PostgreSQL installation. The pinned
  `postgres:16-alpine3.24` image ships the `contrib` extensions, including
  `btree_gist`; a self-built or non-contrib PostgreSQL must have it
  installed first, otherwise the migration stops with a clear error.
- The migration **preflights** the existing rows. If two PTO entries of one
  owner already overlap, it stops with a sanitized, actionable report: how
  many stored entries end before they start and how many overlap another entry
  of the same owner. No entry data is listed, nothing is deleted, rewritten
  or merged, and no automatic SQL clean-up runs.
- Before an approved rollout, install the extension-aware backup script,
  verify an encrypted pre-migration backup, and schedule a maintenance
  window. The migration holds `ACCESS EXCLUSIVE` on `pto_requests` through
  the preflight and index build. It fails if it cannot acquire a lock within
  five seconds; that bound is for lock acquisition, not index build time.
- If preflight fails, have the data steward identify and resolve conflicts in
  an authorized workflow. Once an operator verifies the failed migration
  rolled back and the invariant can be installed, mark the failed Prisma
  migration `--rolled-back` before retrying `migrate deploy`. Do not mark a
  failed migration applied or repair records automatically.

An application rollback does not require removing this constraint; it
enforces the earlier application's overlap rule as well. Removing it or
restoring a pre-migration backup is a separately approved database operation:
it would discard the concurrent-write guarantee, and restoring an older
backup can lose later changes. Rehearse recovery on a disposable database,
keep writes stopped during recovery, and verify both the migration history
and constraint before reopening writes.

The disposable PostgreSQL 16.16 roundtrip exercised the backup and restore
arguments on AMD64 with `btree_gist` 1.7. Rehearse recovery on ARM64 before
rollout. When switching between the reviewed PostgreSQL 16 builds, preserve
`pto_pgdata_prod`, confirm the extension and migration history, and keep a
verified backup. Preserve `caddy_data` and `caddy_config` for TLS continuity.
Record the previous release and its image digests for rollback.

## 6. Disaster recovery and rollback

### Application rollback

For a CLI or MCP incident, first consider [disabling writes or token access](#personal-access-tokens-for-cli-and-mcp)
on a compatible release. To roll back the application, use a previously
healthy tag that can read and write the **current** schema. Migrations are
forward-only. This operation does not restore data or undo migrations.

1. Confirm approval, a maintenance window, a fresh recoverable backup, image
   availability, schema compatibility and the return path to the current
   release. Check the [database preflight](#52-applying-the-exclusion-constraint-migration-safely).
   **Before returning to v2 after the overlap migration**, ensure the backup
   timer runs the reviewed extension-aware `backup.sh` from outside the
   checkout. The default service follows the checkout, and the v2 script
   omits the `btree_gist` declaration. Keep the database and TLS volumes.
2. Open **Actions → Deploy OCI production → Run workflow**. Select
   `master` and enter the exact release tag in `ref`. In `rollback_run_id`,
   enter the numeric ID from the earlier successful **Deploy OCI production**
   URL. The CI run ID and individual job ID will fail verification.
3. Check the tag and run ID together before dispatch. A successful verification
   starts deployment immediately when `OCI_PRODUCTION_DEPLOY_ENABLED=true`.
   Never move a tag, rerun the old CI or deployment workflow, or bypass a
   failed check over SSH.
4. Confirm the expected commit, `/health`, `/ready`, browser login and
   authorized reads. Check the backup timer and verify a new archive on a
   disposable restore target. Record the outcome. The v2 application lacks
   CLI and MCP access even if the repository switches remain enabled.

#### Verified historical deployments

These earlier runs predate automatic recording of the release identity.
The verifier pins their full tag object, commit, CI run and deployment
identities. The short commits here are for recognition only.

| Tag | Commit | OCI deployment run ID |
|---|---|---|
| `v2.0.7` | `f7b02d56` | [39882273449](https://github.com/lhsalas/pto-calendar/actions/runs/39882273449) |
| `v2.0.6` | `414054d6` | [39879014512](https://github.com/lhsalas/pto-calendar/actions/runs/39879014512) |
| `v2.0.5` | `d76016c9` | [39875765354](https://github.com/lhsalas/pto-calendar/actions/runs/39875765354) |
| `v2.0.4` | `9368b815` | [39872637956](https://github.com/lhsalas/pto-calendar/actions/runs/39872637956) |
| `v2.0.3` | `b362caf5` | [39867776916](https://github.com/lhsalas/pto-calendar/actions/runs/39867776916) |
| `v2.0.2` | `f7eaa51b` | [39855597216](https://github.com/lhsalas/pto-calendar/actions/runs/39855597216) |
| `v2.0.1` | `fb025bc7` | [39840405966](https://github.com/lhsalas/pto-calendar/actions/runs/39840405966) |
| `v2.0.0` | `9169b9d4` | [32653509445](https://github.com/lhsalas/pto-calendar/actions/runs/32653509445) |

The verifier requires the original successful CI and deployment attempts for
these records. Only `v2.0.0` and `v2.0.1` used the ten-job pipeline before
the npm audit job existed. All newer releases require all eleven jobs and
the audit step. No v1 deployment is listed.

For later releases, the last successful deployment step records a SHA-256
digest of the tag ref, tag object, commit and CI run ID and attempt in its
name. The verifier checks that record against GitHub's job history and the
deployment workflow's history on `master`. Both the actual deployment and
the smoke test must have succeeded in the same attempt. Rerunning tag CI
changes the attempt number and invalidates the earlier deployment record.
A skipped deployment, an unavailable run, a same-name branch or a replaced
tag also stops rollback.
Keep the original evidence available. If it is missing, prepare a reviewed
fix on `master` and use the normal release process.

### VM recovery

1. Provision a replacement ARM64 OCI VM with the same network and hostname.
2. Install the OCI CLI and configure instance-principal Object Storage access.
3. Run `setup.sh` with the known release tag and the preserved secrets.
4. Restore the latest encrypted OCI backup with `restore-oci.sh`.
5. Verify `/health`, `/ready`, login, authorization, and PTO CRUD.
6. Repoint the reserved IP or DNS record if the original VM cannot be reused.

Recovery stays on OCI. Legacy services are not a supported rollback target:
their database may be stale. Do not route production traffic back to them.

## 7. Release and recovery tags

`v1.0.0` is an immutable historical OCI snapshot from before the later Cloud
Run migration and security/runtime fixes. The current pre-OCI GCP/Firebase
state is preserved as the non-release tag `pre-oci-master-20260822`.

After a change is merged and tested, create a new annotated release tag
(choose the next unused version; never move an existing tag):

```bash
git checkout master
git pull --ff-only
git tag -a vX.Y.Z -m "Describe the tested release"
git push origin vX.Y.Z
```

Protect release tags in GitHub. The OCI workflow deploys the exact tag after
the matching CI run succeeds.

## 8. Monitoring checklist

- Check Caddy certificate renewal and HTTPS responses.
- Check `/health` and `/ready` separately.
- Check PostgreSQL volume usage and Docker image cache usage.
- Check Upstash usage and rate-limit errors.
- Check backup timer status and Object Storage object timestamps.
- Review application logs for request IDs without exposing cookies, tokens, or
  passwords.
- Run a disposable restore drill at least quarterly and after backup-script
  changes.

### 8.1 Rate-limit tuning and alerts (#253)

The API enforces two families of budgets against the same shared Redis store.
The address-based limiter is the emergency high-water for one client address;
the per-caller budgets are charged against a **verified** user or token, so a
team behind one office address does not share a single budget.

| Variable | Default | Meaning | Raise it when |
| --- | --- | --- | --- |
| `RATE_LIMIT_MAX` | 100 / 15 min | High-water requests per client address. **It is the first ceiling every request meets**, so users behind one office address share it | The office address legitimately exceeds it. Raise it *before* expecting the per-caller budgets to isolate those users |
| `AUTH_RATE_LIMIT_MAX` | 5 / 15 min | Failed browser logins per client address | Never raise it for an office address; it is a credential-guessing bound |
| `RATE_LIMIT_ATTEMPT_WINDOW_MS` | 15 min | Window of the attempt controls (failed bearer verifications, issuance, issuance password) | Only when the observed attempt rate needs a longer average; bounded to 1 s .. 24 h |
| `RATE_LIMIT_BEARER_FAILURE_MAX` | 20 / attempt window | Failed personal-token verifications per client address | A legitimate client retries a mistyped token; a verified secret is refunded, so this only counts real failures |
| `RATE_LIMIT_QUOTA_WINDOW_MS` | 60 s | Window of the sustained-traffic budgets | Only when the observed agent throughput needs a longer average |
| `RATE_LIMIT_USER_QUOTA_MAX` | 600 / window | Authenticated requests per verified user | A busy integration genuinely needs more throughput |
| `RATE_LIMIT_TOKEN_QUOTA_MAX` | 300 / window | Authenticated requests per verified token | One token is legitimately shared by several jobs of the same owner |
| `RATE_LIMIT_TOKEN_ISSUANCE_MAX` | 20 / attempt window | Token creations per verified owner | Never below the ten active tokens per owner |
| `RATE_LIMIT_TOKEN_PASSWORD_MAX` | 20 / attempt window | Issuance password verifications per verified owner. The attempt is charged before the comparison and is not given back, so this bounds the comparisons themselves | Only when a legitimate owner provisions several tokens at once |

Every value in that table is an operator override in `docker-compose.prod.yml` and
`docker-compose.app.yml` (`${VARIABLE:-default}`), so an explicit bounded
override reaches the running container. Nothing is raised automatically: with
the conservative defaults the shared address high-water still binds first, and
the per-caller budgets only become the effective limit below that ceiling.

Alert on these signals:

- A rising share of `429 RATE_LIMITED` responses with the message
  `Too many requests. Try again later.` can come from the shared IP limiter or
  a verified-user or verified-token budget. The message alone does not identify
  the exhausted budget. Check whether rejections affect several callers behind
  one address or are concentrated on one verified caller before raising a limit.
- `429` responses with `Too many failed credential attempts. Try again later.`
  — the failed-bearer budget is exhausted for one address. This is a
  credential-guessing signal, not a tuning signal.
- Any `500` response while a rate-limit store is unreachable: the API fails
  closed by design. Restore the Redis connectivity instead of lowering a limit.
- The probes (`/health`, `/ready`) are exempt from every budget, so a probe
  loop never consumes a user budget and never appears in these signals.

Tuning is independent of the credential lifetime (`90` day default, `365` day
hard maximum) and of the ten active tokens per owner. Change a budget, not a
credential property, when an agent needs more throughput.

## 9. GitHub configuration retirement

The repository retirement is tracked in #223, following the local-archive
restore helper in #224. Operational GitHub cleanup is tracked separately in
#222. Before deleting configuration, record successful scheduled OCI backups
and the operator's prior successful OCI restore, merge the workflow retirement,
and confirm no legacy
jobs are queued or running. Verify the OCI deploy path and public probes.

Remove only these obsolete **repository secrets**:

- `GCP_BACKUP_SERVICE_ACCOUNT`
- `GCP_DEPLOY_SERVICE_ACCOUNT`
- `GCP_WORKLOAD_IDENTITY_PROVIDER`

Remove only these obsolete **repository variables**:

- `BACKUP_BUCKET`, `FIREBASE_PROJECT_ID`, `FIREBASE_SITE_ORIGIN`
- `GCP_ARTIFACT_REGISTRY_REPOSITORY`, `GCP_BACKUP_DB_URL_SECRET`
- `GCP_BACKUP_ENCRYPTION_KEY_SECRET`, `GCP_DATABASE_URL_SECRET`
- `GCP_DIRECT_URL_SECRET`, `GCP_FALLBACK_DEPLOY_ENABLED`, `GCP_PROJECT_ID`
- `GCP_RATE_LIMIT_REDIS_URL_SECRET`, `GCP_REGION`
- `GCP_RUNTIME_SERVICE_ACCOUNT`, `GCP_SESSION_SECRET_SECRET`

Retain all eight OCI workflow inputs from section 3 and all four recovery secrets
from section 2. Re-inventory names only: expect seven repository secrets and
five variables unless unrelated entries were added. Preserve environment
settings and unrelated configuration. Deleting GitHub entries does not revoke
Google IAM, delete cloud secrets/archives, or alter the Firebase redirect;
cloud teardown requires a separate approved task.
