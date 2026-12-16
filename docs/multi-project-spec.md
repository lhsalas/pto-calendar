# PTO Calendar · Multiple projects and teams

**v4.0.0 · Delivery plan · 15 December 2026**

Each project has one team and one PTO calendar. Members see the calendar for their team. Project managers (PMs) see a combined, read-only calendar for their assigned projects. One administrator manages the organization.

The CLI and MCP release is v3.0.0. Multiple projects, transfers and account deactivation belong to v4.0.0. Section 3 explains which dates survive a transfer. Section 4 covers account and project settings. Section 7 sets the release order. Section 9 links the GitHub stories and shows which can run in parallel.

## 1. Who can do what

| Action | Member | Team lead | PM | Admin acting only as admin |
| --- | --- | --- | --- | --- |
| View PTO dates, names and day parts | Own team | Own team | Assigned projects | No |
| Read notes in PTO details, including past entries | Own entries on current team | Own team | Assigned projects | No |
| Create PTO | For self | For self | No | No |
| Edit or delete PTO | Own PTO from current membership | Team PTO from current memberships | No | No |
| Invite ordinary members | No | Own team | No | See §4 |
| Appoint leads or assign PMs | No | No | No | Yes |
| Manage projects, transfers and account status | No | No | No | Yes |
| Maintain shared public holidays | No | No | No | Yes |

- **One current team per member or lead.** A transfer ends one membership and starts another. Multiple leads can serve a team. Only the admin appoints them. An active project must always have at least one active lead.
- **Exactly one admin.** Administrative authority is separate from membership. The admin may also lead one team using the same account. Managing another project does not give them its PTO, notes or absence totals.
- **PMs have no home team.** They never record PTO, manage people or act as leads. They may oversee multiple projects. The admin controls their assignments.
- **PTO is immediate.** Saving puts the booking on the calendar. Keep the current date ranges, AM/PM/full-day rules, weekend restrictions, overlap prevention and edit safeguards. There is no approval queue.
- **One shared holiday calendar.** Only the admin creates, imports or removes holidays. Every team sees the same holidays. The combined PM view shows each holiday once.

**Example.** Ana is admin and leads Atlas. She can set up Beacon and appoint its leads, but she cannot open Beacon's PTO. Ben leads Beacon and can invite only Beacon members. Casey is a PM assigned to Atlas and Beacon. Casey can read both projects' historical notes but cannot edit a booking or see a third project, Cedar.

## 2. Everyday workflows

### Start a project

The admin opens **Projects**, creates a named project and appoints the first lead. The app supplies the team and calendar automatically. The admin can invite a new lead with a one-time link or promote an active member of that same team. Demotion returns a lead to ordinary membership in place. The last active lead must have a replacement before demotion, transfer or deactivation while the project is active.

The admin can invite PMs, assign projects and remove individual assignments. Both the PM invitation and assignment screens explain that access includes **all existing and future notes**. Removing an assignment ends access to that project on the next request, including requests made with a saved detail link. Other assignments continue to work.

### Invite a teammate

1. A lead opens **Manage team**. The project name is visible. The form asks for the member's name and email. There is no role or project selector.
2. The lead copies the one-time setup link and shares it privately. The app shows the expiration time. It does not send email.
3. The recipient sets a password and opens the intended team calendar. The server gets the project and role from the invitation. Editing the URL or request cannot change either.
4. The lead can reissue an expired or pending member link, invalidating the previous link, or revoke an unclaimed invitation. A used link cannot be redeemed again. Account recovery is a separate action.

### Record and manage PTO

Members and leads land directly on their named calendar. The month grid and 90-day list keep their current navigation. A member can inspect a teammate's dates and day part. Only an owner with access to the project, its leads and its assigned PMs can read the note in details. A lead can edit or delete any current member's booking, including another lead's. See §3 for retained history. Nobody creates PTO for someone else.

Use the following text beside the note field when creating or editing PTO.

> You, your team leads and any PM assigned to this project can read this note. This includes PMs assigned later.

### Review multiple projects

A PM opens the combined calendar with all assigned projects selected. The same filters work on the month grid and the 90-day list. Keep the selection while navigating dates or switching views. Let the PM select one, several or all projects.

Show project names on entries, crowded-day overflow, list rows and details. Similar names and colors must remain distinguishable. A PM can open a note without entering edit mode. Omit **My team**, **Add PTO**, date-cell creation, edit, delete and roster controls. Distinguish no assignments, no matching PTO and a failed load. An empty selection never expands access.

## 3. Transfers, deactivation and history

| Event | Agreed result |
| --- | --- |
| A PM is assigned today | All project PTO is readable, including notes written before assignment and before migration. |
| A PM loses an assignment | That project's bookings and notes are no longer available through the app or API. |
| Someone changes teams | The admin transfers the existing account. Keep past PTO and remove future PTO. No booking is copied to the new calendar. |
| Someone leaves | The admin deactivates the account. Keep past PTO and remove future PTO. Reactivation does not recreate removed bookings. |
| A project ends | The admin can archive and restore the project. Archiving alone preserves all bookings. Apply the removal rule only when a person transfers or is deactivated. |

### Transfer or deactivate an account

The admin selects **Transfer** or **Deactivate**. Transfer requires a different active project. Confirm the date, time zone and team change. Warn that future PTO and its notes will be permanently deleted without revealing other teams' bookings, counts or notes. A failed check leaves everything unchanged.

Revoke access to the old team immediately. A transferred lead joins as a member until appointed again. Allow transfers out of archived projects. PM assignments remain separate.

### Keep today and delete from tomorrow

The server uses today's Bogotá date (`America/Bogota`) at confirmation. Changes take effect immediately. Show the exact date independently of the calendar's UTC Today marker. Reconfirm if midnight passes.

| Action on 16 December 2026 | Result for either action |
| --- | --- |
| PTO ended on 15 December | Keep the booking and note unchanged in the original project. |
| A half day on 16 December | Keep today's booking, including its day part. |
| PTO runs from 14 to 18 December | Shorten the booking to 14–16 December, retaining its ID and note. Delete the future portion. |
| PTO starts on 17 December or later | Permanently delete the booking and note. The dates become available again. There is no recovery through reactivation. |

Keep today even on a weekend within an existing range. This administrative shortening alone may end on a weekend. Normal booking rules still apply.

Keep history read-only in the original project. Its leads and assigned PMs retain note access. The person who moved loses the former calendar, including their own old entries. The new team receives no history. Keep only a minimal deletion event without booking contents.

### Notice before PM access

The rollout owner should send this notice before granting any PM access and allow time to review existing notes.

> We’re adding project managers to PTO Calendar. Once assigned to your project, a PM can read all PTO notes on its calendar, including notes you wrote before this change. PMs cannot edit your PTO. Please review your existing notes before [rollout date]. Contact [support contact] if you need help.

## 4. Account and project defaults

| Decision | Recommended behavior |
| --- | --- |
| Draft project | New projects start in **Draft**. The admin can set up leads or archive the draft. Block calendar and note access, ordinary member invitations and PM assignments until a lead accepts or the admin promotes an active member of the same project. Activate in that same operation. A pending invitation never counts as a lead. |
| Role combinations | The admin can retain one team membership as a lead or ordinary member. Block admin self-transfers and self-appointment as lead. Establish the admin's team role during setup or audited recovery. PM accounts are exclusively PMs. A project can have several PMs. |
| Invitation authority | Any active lead can issue, reissue or revoke ordinary member links for their team. Only the admin manages lead and PM links. Reissue replaces the issuer and invalidates the previous link. Loss of issuing authority invalidates outstanding links. |
| Existing email | Keep one account per normalized email. Block invitations to registered accounts with neutral guidance. Keep one pending link per email for the same target and role. If separate invitations compete, the first valid acceptance creates the account and atomically invalidates all others for that email. |
| Transfer eligibility | Only an active member or lead can move. Reject a move to the same team, an inactive destination or a second concurrent membership. Invitations cannot transfer existing accounts. Protect the last active lead of an active project. |
| Deactivate an account | Block sign-in and existing credentials immediately. Apply §3 to PTO, close the current membership, revoke setup and reset links for the account and links it issued, and clear PM assignments. Protect the sole admin and last active lead of an active project. |
| Reactivate an account | Restore a former team user as an ordinary member of their previous team. An archived project stays hidden until restored or the person transfers. Require explicit reappointment as lead or reassignment as PM. Old credentials and deleted PTO never return. |
| Archive a project | Remove it from calendars and block all bookings, note reads and invitations. Preserve roster, roles and history. The admin can inspect setup and account status without seeing PTO. Revoke project links and remove that project from current and pending PM assignments. Affected PMs keep access to other assigned projects. |
| Reactivate a project | Restore the same team and PTO. Confirm at least one active lead or return to Draft until one is in place. The admin explicitly reassigns PMs. Never revive revoked links. |
| Account recovery | Keep ordinary member password resets with the lead of that team. Exclude self-reset, administrators, leads, PMs and other teams from that power. Use audited operator recovery for privileged users. Transfer the single admin grant atomically to an active, eligible non-PM. The outgoing admin retains any team role. Deactivate an outgoing admin with no team. |

**Archive confirmation**

> Archiving hides this calendar and preserves the team's PTO. Transferring or deactivating someone separately removes their future PTO.

An admin with no accessible calendar opens **Projects**. Other users without calendar access see the reason and a sign-out action. An unassigned PM sees the empty PM view.

## 5. Implementation contract

### Data and permissions

- Each project has a stable ID, unique name, state, roster and calendar. Renaming it changes only the label.
- Keep a history of memberships with a user, project, role and start and end timestamps. Enforce at most one open membership per user and one independent admin grant. PMs have zero or more distinct assignments and no team membership.
- Bind each PTO entry to its original membership, owner and project. A transfer closes a membership without rewriting that history. Scope reads by project before checking ownership. A historical owner ID cannot grant access to a previous team. Keep holidays global.
- Apply §3 atomically with membership, revocation and audit. Serialize transfers, saves, retries and last-lead checks. Increment shortened booking versions. Retained dates still block overlaps across projects. Reject writes outside the current membership period.
- Hard-delete future rows. Purge corresponding create-replay snapshots for deleted or shortened entries. Audit only the action, actor and credential attribution, target IDs, time and request ID. Never store a copy of deleted PTO, dates or notes in that event. Preserve prior audit records and existing backup retention.
- Store invitation email, issuer, role, target, expiry, status and secret digest. Bind member and lead links to one project. Recheck PM assignments at redemption, dropping withdrawn or archived projects. Links default to 24 hours. Show each secret once. Exclude it from logs, lists and browser storage.
- Accept invitations, replace the admin and change roles atomically. Prevent concurrent demotions leaving an active team without a lead. Audit actor, target, project and outcome in the same transaction without notes or secrets.

### API and clients

| Surface | Required behavior |
| --- | --- |
| Login, setup and `GET /auth/me` | Return the current viewer's team, admin status, PM grants and relevant capabilities. Keep project management separate from calendar access. Preserve the minimal personal-token response. |
| Project, assignment and account management | Session-only admin actions for project setup, lead and PM assignment, transfers, deactivation, archiving and restoration. Check the expected membership and destination at confirmation. No calendar payloads in management responses. |
| `/users`, invitations and setup | Admins manage rosters. Leads see only their team. Members and PMs have no directory. Omit emails and roles from PTO. Follow §4 for resets. Show invitation status. Recheck issuer, project and pending link eligibility at acceptance. |
| `GET /pto` | Scope database queries before owner filters, counts, sorting and pagination. Omit notes on every list. Label and filter paged results by project. Reject missing and inaccessible selections identically. Check access on each page. Refresh filters and restart on a grant or cursor change. |
| `GET /pto/{id}` | A foreign ID and a missing ID return the same 404. Separate note-read authority from edit authority. Return no private note to an ordinary teammate. |
| `POST`, `PUT`, `PATCH`, `DELETE` for PTO | Derive project and owner from the signed-in user on creation. Reject client attempts to set or change ownership. Recheck membership on writes and keyed retries. Preserve version checks, overlap rules and audit history. |
| `/holidays` | Share the overlay. Restrict global holiday edits, deletion and preset imports to the administrator. |
| Personal tokens, CLI and MCP | Use current project rights intersected with token scopes. Note access additionally requires explicit note-read scope. PMs can only read. Only actual team leads may receive team write scopes. Keep client rollout flags unchanged. |

The server enforces every rule. Invalidate old sessions and personal tokens on transfer or deactivation. Prevent stale forms, cached grants and keyed retries from exposing removed bookings or writing into the wrong team. Refresh permissions on focus or denial. Clear unauthorized entries and notes and ignore late responses.

Use the paged feed for combined calendars so the existing 1,000-row legacy limit cannot hide absences. Preserve ordering across pages, bind cursors to the viewer and selection, and signal partial failures. Support small screens, keyboard navigation, visible focus, accessible project labels, both themes and explicit loading, retry and empty states.

## 6. Migration and backup rehearsal

**The upgrade preserves all PTO, including future bookings.** Removing future dates applies only to a subsequent transfer or deactivation. Migration must never run that cleanup on the original team.

### Upgrade the existing calendar

Name the original project and designate one active existing lead as the sole admin without losing their team role. Map the current team to it and preserve accounts, credentials, colors, dates, notes, revisions, audit attribution and holidays. Cover the earliest existing PTO when assigning the initial membership period. Create no PM assignments automatically. Stop for ambiguous admin mappings or unresolved legacy setup and reset links.

### Test with historical PostgreSQL backups

1. **Select snapshots.** Use authorized older encrypted PostgreSQL backups from OCI Object Storage, including their matching checksums. Aim for two distinct migration baselines, including a recent pre-v4 snapshot. Record any unavailable baseline. Test fresh bootstrap separately.
2. **Restore in isolation.** Follow `docs/database-backups.md`. Verify the disposable target independently and use `bin/restore-backup.mjs` with `--allow-disposable-target` in a separate, short-lived database per snapshot. Keep the source archives unchanged. Exclude production, shared development and CI databases. The restore helper resets its target schema.
3. **Rehearse the real upgrade.** Record the source schema version from `_prisma_migrations` and baseline counts. Apply outstanding migrations in order using the same deployment procedure planned for v4. Run it twice to check safe retries. Never use reset, development seed or schema push on the restored database.
4. **Prove preservation and isolation.** Compare account, membership, PTO, audit and holiday counts. Check original IDs, dates, notes and versions in place. Verify exactly one admin and no orphaned or cross-project bookings. Use synthetic users and entries for transfer, deletion, deactivation and second-team access tests in isolation.
5. **Report and clean up.** Record schema versions, durations, aggregate counts, retry and recovery results. Keep private data, notes, passwords, hashes, tokens, keys, database URLs and archives out of issues, logs and CI artifacts. Destroy disposable databases and temporary working copies after each exercise.

### Rollout and recovery

Notify users before enabling PM access as described in §3. Record delivery, the review window and a decision about unreachable users' historical notes. Test a second project in staging before enabling it in production. Take a fresh verified backup before cutover. If isolation fails, suspend access and onboarding. Once multiple projects exist, use a compatible fix or a tested restore that reconciles intervening writes. An older global-calendar server would expose other teams' data.

## 7. Branches and release order

| Version | Scope |
| --- | --- |
| `v3.0.0` | The pending CLI and MCP release. Keep all v4 changes out of this release, including migrations, clients and configuration. |
| `v4.0.0` | Multiple projects, team isolation, transfers, account lifecycle, PM access, invitations and shared holidays. Tag only the fully merged and tested commit on `master`. |

### Work on a dedicated branch

The remote branch `lhsalas/feat-multi-team-admin` is the integration branch for all v4 work until `v3.0.0` ships. It started from `master` at `9f5428b`. The repository default remains `master`.

1. Fetch the latest `origin/lhsalas/feat-multi-team-admin` and create a separate working branch for each change, including documentation, tests and fixes.
2. Commit and push only the working branch. When the change is ready, open a PR with `lhsalas/feat-multi-team-admin` explicitly selected as the base.
3. Review the diff and pass the required checks before merging the PR into the integration branch. Never push work directly to that branch. Delete only the completed working branch.

Track each merged PR until it reaches the default branch. Bring necessary v3 fixes into v4 through the same PR process. Keep v4 changes out of the v3 release.

### Wait for v3 before merging into master

**No v4 work merges into `master` until v3.0.0 ships, even if v4 finishes early.** Record the v3 tag, exact commit and confirmed release outcome. A candidate branch, passing CI or an unshipped tag alone does not open the merge window.

After v3 ships, reconcile the feature branch with `master`. Merge reviewed, independently safe changes incrementally through PRs, even while other v4 work continues. Track which commits have landed and rerun checks against the latest base. Keep the original project working and do not admit a second team until all access paths enforce isolation.

### Tag and verify v4

1. Release v3 first. Keep its separate CLI/MCP rollout checks in [#269](https://github.com/lhsalas/pto-calendar/issues/269). Confirm all v4 work reached `master`, the exact commit passed full CI, migration rehearsals passed and the user notice is complete.
2. Follow `docs/deploy.md`. The production hold in [#247](https://github.com/lhsalas/pto-calendar/issues/247) blocks deployment while open. Its closure as completed must precede qualifying tag CI. Recheck the hold, deployment authorization and trusted CI and scanner files before publishing a release tag.
3. Create the annotated tag `v4.0.0` on the verified `master` commit. Confirm the tag is unused, publish only that tag and verify its target. Never move or overwrite a tag. Monitor tag CI and the OCI release gate, which can deploy automatically when enabled. Record the commit, migration version and outcome. Never bypass a failed gate.

## 8. Release acceptance scenarios

Use three projects, Atlas, Beacon and Cedar. Give Atlas two leads and Beacon and Cedar one each. Include members in each project, a PM assigned to Atlas and Beacon and an unassigned PM. Test the sole admin in separate runs as an Atlas lead, an Atlas member and an admin without a team.

| Scenario | Pass condition |
| --- | --- |
| Member on Atlas | Both views show Atlas only. Own PTO saves immediately. Peer dates are visible, peer notes are hidden. A forged Beacon request cannot read or write PTO. |
| Lead on Beacon | Can manage Beacon bookings and invite members. Cannot list or reset Atlas users, grant lead status or change holidays. |
| Admin with and without a team | Can manage all projects and holidays. The teamless admin sees no PTO. The Atlas member can edit only their own PTO and the Atlas lead can edit the team's PTO. No variant sees Beacon PTO or can self-appoint there. |
| PM with two assignments | Sees Atlas and Beacon together, filters either, opens a pre-migration note and never sees Cedar. Every PTO write and directory request is denied. |
| Lost PM access | Removing Beacon blocks saved links, the next page, personal-token requests and new note loads. Atlas remains available. No assignments produces a clear empty state. |
| Link lifecycle | Reissue invalidates the first link. Revocation and expiry prevent setup. A lead cannot list or reissue a privileged link. Two simultaneous member redemptions for one email create exactly one account and one intended membership. |
| Last lead | Concurrent demotions, transfers and deactivations leave at least one active lead in every active project. A pending invitation cannot satisfy the rule. |
| Transfer | Move an Atlas lead to Beacon as a member after appointing a replacement. Prove exactly one team remains current. Old links, sessions, tokens and editor retries cannot read or modify Atlas. No Atlas notes appear on Beacon. |
| Transfer and deactivation cutoff | Exercise §3 for AM/PM, weekends, UTC date differences and Bogotá midnight. Verify hard deletion, replay cleanup and minimal audit. Retained dates block overlaps. Deleted dates can be booked again. Test duplicate, failed and concurrent changes. |
| Reactivation and archival | Reactivation never revives removed PTO, stale credentials or invites. Archiving alone preserves bookings. Transfer a person out of an archived project and verify the right history remains after restoration. |
| Scale and accessibility | More than 1,000 selected bookings remain reachable. Same-name users, busy days, shared holidays, rapid filters, keyboard and narrow screens work in both views. |
| Upgrade and recovery | After isolated historical restores, the migration preserves past and future bookings. Repeated upgrades and recovery preserve isolation. Evidence contains no user data. |
| Release separation | Confirm v3 excludes v4. No v4 merge precedes v3 shipment. Verify incremental merges remain safe and the v4 tag targets the fully tested, merged `master` revision. |

Run policy unit tests, PostgreSQL integration and concurrency tests, browser journeys and client contract tests. Follow the repository's current coverage and CI requirements, including 100% authorization coverage and the 95% per-workspace floor for lines, branches and functions. Use disposable test data for destructive scenarios.

## 9. GitHub stories and dependencies

[Tracker #366](https://github.com/lhsalas/pto-calendar/issues/366) groups 20 stories. Start with [#367](https://github.com/lhsalas/pto-calendar/issues/367), then [#368](https://github.com/lhsalas/pto-calendar/issues/368). Calendar reads ([#369](https://github.com/lhsalas/pto-calendar/issues/369)), invitations ([#372](https://github.com/lhsalas/pto-calendar/issues/372)) and holiday permissions ([#379](https://github.com/lhsalas/pto-calendar/issues/379)) can then proceed in parallel.

A wave shows the earliest point a story can start. Begin as soon as its own prerequisites land on the target branch. Check GitHub for current status. The release conditions in §7 apply separately.

| Wave | Story | Depends on |
| --- | --- | --- |
| 1 | [#367](https://github.com/lhsalas/pto-calendar/issues/367) · Model project calendars and membership history and migrate the original team | — |
| 2 | [#368](https://github.com/lhsalas/pto-calendar/issues/368) · Resolve live permissions and separate admin, lead and PM access | [#367](https://github.com/lhsalas/pto-calendar/issues/367) |
| 3 | [#369](https://github.com/lhsalas/pto-calendar/issues/369) · Scope calendar lists, filters, cursors and detail reads | [#368](https://github.com/lhsalas/pto-calendar/issues/368) |
| 3 | [#372](https://github.com/lhsalas/pto-calendar/issues/372) · Scope rosters, password recovery and one-time invitations | [#368](https://github.com/lhsalas/pto-calendar/issues/368) |
| 3 | [#379](https://github.com/lhsalas/pto-calendar/issues/379) · Restrict shared holiday management to the admin | [#368](https://github.com/lhsalas/pto-calendar/issues/368) |
| 4 | [#370](https://github.com/lhsalas/pto-calendar/issues/370) · Enforce project ownership on PTO writes and retries | [#369](https://github.com/lhsalas/pto-calendar/issues/369) |
| 5 | [#371](https://github.com/lhsalas/pto-calendar/issues/371) · Apply project permissions to personal tokens, CLI and MCP | [#370](https://github.com/lhsalas/pto-calendar/issues/370) |
| 5 | [#373](https://github.com/lhsalas/pto-calendar/issues/373) · Create projects and maintain active leads | [#370](https://github.com/lhsalas/pto-calendar/issues/370), [#372](https://github.com/lhsalas/pto-calendar/issues/372) |
| 5 | [#375](https://github.com/lhsalas/pto-calendar/issues/375) · Keep PTO through today and hard-delete future bookings when membership ends | [#370](https://github.com/lhsalas/pto-calendar/issues/370) |
| 6 | [#374](https://github.com/lhsalas/pto-calendar/issues/374) · Invite PMs and manage project assignments | [#369](https://github.com/lhsalas/pto-calendar/issues/369), [#373](https://github.com/lhsalas/pto-calendar/issues/373) |
| 6 | [#380](https://github.com/lhsalas/pto-calendar/issues/380) · Update sign-in routing, team calendars and note visibility | [#370](https://github.com/lhsalas/pto-calendar/issues/370), [#375](https://github.com/lhsalas/pto-calendar/issues/375) |
| 7 | [#376](https://github.com/lhsalas/pto-calendar/issues/376) · Deactivate and reactivate accounts with credential revocation | [#373](https://github.com/lhsalas/pto-calendar/issues/373), [#374](https://github.com/lhsalas/pto-calendar/issues/374), [#375](https://github.com/lhsalas/pto-calendar/issues/375) |
| 7 | [#381](https://github.com/lhsalas/pto-calendar/issues/381) · Give leads a team roster and invitation controls | [#372](https://github.com/lhsalas/pto-calendar/issues/372), [#380](https://github.com/lhsalas/pto-calendar/issues/380) |
| 7 | [#383](https://github.com/lhsalas/pto-calendar/issues/383) · Build the combined read-only PM calendar and filters | [#374](https://github.com/lhsalas/pto-calendar/issues/374), [#380](https://github.com/lhsalas/pto-calendar/issues/380) |
| 8 | [#377](https://github.com/lhsalas/pto-calendar/issues/377) · Archive and restore projects with their history | [#376](https://github.com/lhsalas/pto-calendar/issues/376) |
| 9 | [#378](https://github.com/lhsalas/pto-calendar/issues/378) · Transfer accounts atomically between projects | [#375](https://github.com/lhsalas/pto-calendar/issues/375), [#376](https://github.com/lhsalas/pto-calendar/issues/376), [#377](https://github.com/lhsalas/pto-calendar/issues/377) |
| 10 | [#382](https://github.com/lhsalas/pto-calendar/issues/382) · Build admin screens for roles, transfers and account and project status | [#373](https://github.com/lhsalas/pto-calendar/issues/373), [#374](https://github.com/lhsalas/pto-calendar/issues/374), [#375](https://github.com/lhsalas/pto-calendar/issues/375), [#376](https://github.com/lhsalas/pto-calendar/issues/376), [#377](https://github.com/lhsalas/pto-calendar/issues/377), [#378](https://github.com/lhsalas/pto-calendar/issues/378), [#380](https://github.com/lhsalas/pto-calendar/issues/380) |
| 10 | [#384](https://github.com/lhsalas/pto-calendar/issues/384) · Rehearse migration and recovery on isolated historical PostgreSQL backups | [#367](https://github.com/lhsalas/pto-calendar/issues/367), [#378](https://github.com/lhsalas/pto-calendar/issues/378), [#379](https://github.com/lhsalas/pto-calendar/issues/379) |
| 11 | [#385](https://github.com/lhsalas/pto-calendar/issues/385) · Verify end-to-end isolation, PTO history, notice and rollback readiness | [#371](https://github.com/lhsalas/pto-calendar/issues/371), [#379](https://github.com/lhsalas/pto-calendar/issues/379), [#381](https://github.com/lhsalas/pto-calendar/issues/381), [#382](https://github.com/lhsalas/pto-calendar/issues/382), [#383](https://github.com/lhsalas/pto-calendar/issues/383), [#384](https://github.com/lhsalas/pto-calendar/issues/384) |
| 12 | [#386](https://github.com/lhsalas/pto-calendar/issues/386) · Verify v3 separation, complete the master merge and tag v4.0.0 | [#385](https://github.com/lhsalas/pto-calendar/issues/385), [#247](https://github.com/lhsalas/pto-calendar/issues/247), v3 shipped (§7) |

**Outside v4.0.0** — simultaneous membership in multiple teams, PTO approvals, booking for another person, automated invitation emails, custom role design and per-project holiday calendars.
