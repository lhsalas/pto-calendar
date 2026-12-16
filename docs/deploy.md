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
floor. `backend/Dockerfile` and `frontend/Dockerfile` pin the same Docker
Official Node 26 Alpine index by digest. Each Node stage installs the signed
Alpine OpenSSL and BusyBox fixes using
`infra/runtime-base-images/install-node-alpine-fixes.sh`. The security job
scans the pinned upstream base, and Docker smoke builds and checks the actual
application images on native ARM64.

The [temporary exceptions](image-risk-acceptance.md) expired on December 15 UTC.
The inventory now permits zero exceptions. [Candidate CI](../infra/runtime-base-images/candidates/README.md)
builds and verifies Caddy and Node without publishing or changing the production pins.
The backend runtime copies the native Prisma schema engine from its matching
build stage so migrations work without downloading it at startup.
Keep #247 open until verified replacements pass the full release gates.
The dated [#248 review](node-security-review-2026-11-15.md)
records the retired 24.22.3 pin and does not authorize its successor.

Update these pins together for a new Node.js LTS release.

1. `.nvmrc`.
2. `MINIMUM_SUPPORTED_VERSION` in `infra/tests/node-version.mjs`.
3. The `FROM` digest in `backend/Dockerfile` and `frontend/Dockerfile`.
4. The `engines.node` floor in the root and agent workspace manifests and lockfile.
5. For an LTS major upgrade, `SUPPORTED_MAJOR`, the `@types/node` versions, and
   the Dependabot rule for the Node types.

`npm run node:baseline:check` fails when these drift, and the Docker smoke
job exports and executes both Node builder stages and the backend runtime,
requiring an exact version match. The backend build stage also supplies
all-in-one migrations and production bootstrap; production migrations use the
runtime stage. The final frontend image is nginx and contains no Node runtime.

For current immutable pins and evidence, see [the image-risk policy](image-risk-acceptance.md).
The custom base-image publisher verifies native AMD64 and ARM64 before upload.
Production release verification requires a successful security scan for the
exact release source and image pins.

### Private candidate images

The [private GHCR publisher](../infra/runtime-base-images/candidates/README.md#private-ghcr-design)
is on hold. Production still uses the existing pins.
Before adopting private images, verify each item below.

- Use a separate, expiring [classic token](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#authenticating-to-the-container-registry)
  for `lhsalas` with only `read:packages`. It can read other packages accessible
  to that account. GHCR does not support fine-grained personal tokens. Save it
  only as `GHCR_PULL_TOKEN` in the [production environment](#production-environment).
  Keep it out of repository secrets, the checkout, Compose files, build
  arguments and logs. Never grant the public repository Actions package access.
- Follow the [private controller scan](image-risk-acceptance.md#private-controller-scan)
  procedure for each new release attempt. Trivy uses the private workflow's
  read-only job token. Keep `GHCR_PULL_TOKEN` exclusive to the protected
  deployment and marker check. A separate controller job signs automatically
  with its own repository secret. The owner dispatches the scan and relays
  the signed result to the application from an authorized GitHub session.
- On a clean host, verify fresh pulls by digest for the target and rollback
  versions before touching running services. Confirm the ARM64 build, Caddy
  pull and migrations work with the deployment identity. Verify anonymous
  and expired credentials fail and that a pull failure leaves the app running.
  Rehearse rotation and rollback while the old images remain accessible.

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

### Personal-token rollout remains disabled

`PAT_AUTH_ENABLED=false` and `PAT_WRITES_ENABLED=false` are the application
defaults in every environment; `backend/.env.example` makes both explicit.
#251's scoped REST foundation is **not** production enablement. Do not enable
either flag on the VM as part of this delivery. The ADR's separate
audit/quota/query/client/read-only/write pilot gates must pass first.

When a later authorized rollout explicitly enables authentication, the write
flag remains a separate gate: issued write scopes alone cannot mutate. Turning
auth off denies PAT requests without changing browser cookies; turning writes
off leaves eligible read/status requests available. Configuration changes take
effect at application startup; no route or client flag can override them.
Keep CORS exact-origin and retain HTTPS/normal browser CSRF protections.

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

**Production hold (owner-authorized 2026-11-21, #309).** #247 remains open
and blocks #269. `OCI_PRODUCTION_DEPLOY_ENABLED` remains `false`, and neither
deployment route is authorized during the hold. Exact-release verification
does not lift the hold, change the flag, create or publish a release, or
authorize a release tag, dispatch, direct-host recovery, or other production
action.

The OCI deployment workflow is `.github/workflows/deploy-oci.yml`. Once
separately authorized and enabled, it has two entrypoints:

- `workflow_run: workflows: [CI], types: [completed]` — observes completed
  CI. Only CI triggered by an eligible release-tag push can qualify.
- `workflow_dispatch` — takes an exact `v`-prefixed release tag, not `master`
  or a bare commit SHA. The release tag's CI must have completed before
  dispatch.

Both routes fail closed unless the canonical `lhsalas/pto-calendar#247` was
closed as completed **strictly before** the qualifying CI attempt started
(same-second equality is not evidence), and a single trusted CI run's current
attempt for the exact release-tag ref and commit SHA shows that every job
passed. The three real steps of `Security scan` — the npm dependency audit, the
pinned production image (Trivy) scan, and `Require conclusive scan routing` —
must each actually run and pass. Overall workflow success alone is
insufficient. There is no fallback to an older attempt, an older run, evidence
combined across runs or attempts, or a PR run where `Security scan` is skipped.
Missing, pending, mismatched, skipped, or failed evidence prevents deployment,
as do transient API problems that prevent verification.

Both routes use the same selector: the **latest** eligible release-tag push run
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

The release commit's CI definition and reviewed scanner code and acceptance
policy must be object-identical to the trusted default-branch workflow
snapshot: `.github/workflows/ci.yml`, the `infra/security` subtree,
`.trivyignore.yaml` and `.nvmrc` are compared as immutable Git object ids,
while `.npmrc` and a root `trivy-secret.yaml` (Trivy's default
`--secret-config`, resolved from the repository-root scan working directory)
are compared by presence and regular-blob identity, from complete,
non-truncated recursive trees. Nothing from the release commit is checked out,
imported or executed. A mismatched CI or scanner revision therefore cannot
supply release evidence, and a branch that merely shares the short
`head_branch` form of a release tag cannot satisfy the gate either.

The accepted verification outputs are bound to the current deploy workflow
attempt (`github.run_attempt`), so a deploy-only rerun cannot inherit the
outputs of an omitted verification job.

Tag CI uses the tagged revision's workflow. The #309 guard covers the
configured `v*.*.*` tag trigger for a revision that contains the guard. With
#334, only pull requests skip `Security scan`; configured release tags,
`master` pushes, and scheduled CI run the full job. Neither guard protects
older revisions (for example `82cfc73`, which could skip the job) or tags
outside the trigger.

Configure the repository variables and production secrets below.

| Variable or secret | Type | Purpose |
|---|---|---|
| `OCI_PRODUCTION_DEPLOY_ENABLED` | variable | Keep `false` during the hold |
| `OCI_HOST` | variable | OCI public hostname (used by HTTP smoke tests and Caddy/CORS) |
| `OCI_DEPLOY_USER` | variable | Usually `deploy`; set to `ubuntu` for the first-time setup.sh run |
| `OCI_KNOWN_HOSTS` | secret | Pinned SSH host key entry |
| `OCI_SSH_HOST` | secret | OCI reserved public IP used to open the SSH connection |
| `OCI_SSH_PRIVATE_KEY` | secret | Dedicated deploy key (private) |
| `GHCR_PULL_TOKEN` | production environment secret | Private Caddy or Node pulls and the separate marker check |

`OCI_HOST` and `OCI_SSH_HOST` are intentionally separate: the production
hostname points at the reserved IP via DNS and is reachable on ports 80 and
443 only, while the deploy workflow SSHes directly to the IP. This keeps the
TLS termination path simple and avoids depending on DNS for the deploy.

There is no direct tag-push trigger in `deploy-oci.yml`: ordinary `master` or
PR CI completion is not a release.

### Production environment

In **Settings → Environments → production**, allow only the `master` branch,
require approval from `lhsalas` and disable administrator bypass. The sole
reviewer may approve a run they started. Review the workflow commit, verified
tag, SHA and CI attempt before approval. Reject historical runs, unexpected
workflows and any request during the hold. A branch filter alone cannot
identify a rerun from an older commit on the same branch.

Environment rules protect environment secrets. Before re-enabling production,
move the three SSH secrets to this environment from a trusted copy, verify the
new credentials and retire the repository copies. Until then, workflows outside
the environment may still request repository credentials. Confirm the trusted
branch and historical workflow controls independently before lifting the hold.

The read-only gate reads the release's two Dockerfiles and Compose file as
data. After all release checks pass, it outputs the exact digest-pinned private
references or `public`. In the deployment workflow only the approved SSH step
for private pins receives the registry token. The runner sends it on standard
input over pinned SSH.
The VM fetches `master` and runs `infra/deploy/deploy.sh` from the matching
workflow commit, even when its working tree still contains an older script.
If `master` moved during approval, start over with fresh verification.

As `deploy`, the script verifies the tag and SHA, logs into GHCR with
`--password-stdin` and pulls the approved ARM64 digests before changing
the checkout or services. It checks out the exact commit, pulls missing
service images and builds the remaining images. A preparation failure
restores the prior checkout and leaves services running.

Authentication uses a private directory under `/dev/shm`. The script removes
it after the build, on preparation errors and on handled signals. Check for
abandoned `pto-ghcr.*` directories after forced termination. Compose starts
with `--no-build --pull never` after credential removal. Once startup begins,
migrations can change the schema, so a failure leaves the new revision checked
out for diagnosis. A public-only release or rollback needs no registry token.

To rotate, update the environment secret, verify fresh pulls of both target
and rollback digests in an approved test, then revoke the old token. After
the last private rollback window, remove the secret and revoke the token.
This support does not authorize publishing images or enabling deployments.

### Verify private marker access

The [manual marker check](../.github/workflows/oci-ghcr-check.yml) is separate
from deployment. It requires specific owner authorization for a pull-only test
and a reviewed workflow on `master`. Leave `OCI_PRODUCTION_DEPLOY_ENABLED` at
`false`. Only `lhsalas` can start a fresh **Check private GHCR pulls on OCI**
run from `master`. Inspect the workflow revision before approving the
`production` request. GitHub [applies the approval rules without recording a
deployment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/control-deployments).

The runner checks the token owner, exact scope, expiry, private package IDs
and current `master` revision before opening SSH. As `deploy` the VM contacts
the registry for each pinned text marker, pulls the ARM64 image and compares
its platform and configuration ID with the original receipt. Require a green
job with **both** marker confirmations. A skipped job proves nothing.
The test removes its temporary credentials. The two inert images may remain
in Docker's cache. It never runs them or touches the application checkout.
Production digests and rollback images still need their own verification.

### Manual recovery

Do not fall back to direct-host recovery on the VM if verification fails.
After the hold is lifted, obtain separate authorization for recovery. Use
the approved workflow for private pins. For public-only releases, use the
verified release ref and expected commit SHA:

```bash
ssh deploy@<reserved-public-ip>
cd /opt/pto-calendar
./infra/deploy/deploy.sh '<verified-release-ref>' '<exact-verified-commit-sha>'
```

`deploy.sh` fetches tags, validates the ref and supplied expected commit,
checks for a clean tree, builds the current ARM64 images, runs migrations,
restarts the application, and verifies health/readiness. Prefer an immutable
release tag or commit for repeatable recovery.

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
  `postgres:16-alpine` image ships the `contrib` extensions, including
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

Verification uses disposable PostgreSQL 16.14 and the production dump and
restore arguments. Offline inspection found the trusted extension and UUID
GiST operator class in the pinned `linux/arm64` image. This is not an ARM64
runtime test, a production restore certification, or rollout approval.

## 6. Disaster recovery and rollback

### Application rollback

For a code-only problem, deploy a known-good OCI release tag if its Prisma
schema is compatible with the current database. Migrations are forward-only;
do not deploy `v1.0.0` against the current schema because it predates
`session_version`.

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

Retain the OCI workflow inputs from section 3 and all four recovery secrets
from section 2. Check names in the repository and production environment
separately. Preserve the production rules, any active private pull token and
unrelated configuration. Deleting GitHub entries does not revoke
Google IAM, delete cloud secrets/archives, or alter the Firebase redirect;
cloud teardown requires a separate approved task.
