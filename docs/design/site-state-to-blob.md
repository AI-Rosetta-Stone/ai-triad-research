# Moving the hosted site's state off the file share into versioned blob storage

**Last updated:** 2026-12-23  **Author:** Platform Architect

**Status:** Reviewed. The Tech Lead and Security ruled on its points (t/2425, 2026-12-17), and
ServerStorage reviewed it as implementer (t/2425#7). The build is ticketed under t/2425, and
those tickets are the record of its progress. This document is not kept in step with them.
**Decision behind it:** D-195, option (c). The PI chose no new Azure resource.

## The short version

The production site keeps configuration and audit records as plain files on one Azure file
share. A file overwritten or deleted there cannot be recovered. They move, store by store, into
the blob containers the site already has, where every write keeps the previous version.

Each store moves through the same phases, one per release, and every phase but the last can be
undone. The phase a store is in is a setting on the deployed revision, so going back is a
redeploy and never a data operation. The stores whose loss hurts
most move first. The append-heavy logs move last and need a different blob shape.

Three things needed a ruling before any build. They are listed at the end with their answers.

## What is on the share

From my read of `origin/main` on 2026-12-17 (paths under `getStateRoot()`, non-test code).
ServerStorage's inventory on t/2425#4, with its corrections on t/2425#7, is fuller than this
table and is the one to build from.

| Store | File under the state root | Written | Group |
|---|---|---|---|
| Authorized users | `authorized-users.json` | By an admin, rarely | 1 |
| Admin allowlist | `admin/admin-allowlist.json` | By an admin, rarely | 1 |
| Role records | read at boot (`server.ts:1232`) | By an admin, rarely | 1 |
| Feature flags | `admin/feature-flags.json` | By an admin, rarely | 1 |
| Runtime configuration | `admin/runtime-config.json` | By an admin, rarely | 1 |
| Provider bindings | `admin/provider_bindings.json` | By an admin, rarely | 1 |
| Proxy tiers | `proxy-tiers.json` | By an admin, rarely | 1 |
| Feature-flag audit | `admin/feature-flags-audit.ndjson` | Appended on each flag change | 2 |
| Calibration log and history | `calibration/...` | Appended per debate | 2 |
| Flight-recorder dumps | `flight-recorder/` | One file per dump | 2 |
| Telemetry | `admin/telemetry/` | Write pattern not read by me | 2 |
| AI call log | `ai-call-log.jsonl` | Appended on every AI call | 3 |

**Not moving, with the reason:**

- `cache/node-source-index-snapshot-hashes.json` is a cache and can be rebuilt.
- `policy_actions.lock` is a lock file.
- The anonymous-session secret is not on the hosted share at all. On a hosted container it is
  read by name from the environment's Key Vault and fails closed without it
  (`security/anonSessionSecret.ts:8-12`). The file under the state root is the local and
  desktop path only (`:131`). An earlier version of this document cited line 131 as if it were
  the hosted path; that was my misreading, and Security's separate ticket for it (t/2434) is
  cancelled. Nothing in this move touches the secret.
- The analytics records already go to blob in production (`server.ts:1329`).

## Where it goes

**In an existing container, under a new prefix, with its own version-retention rule.**

- No new container. That matches the PI's choice, and ServerStorage's note that the module
  uses the `state` and `admin` kinds under existing containers.
- The prefix is new and is not shared with anything else, so one lifecycle rule covers it and a
  named read grant can be reasoned about.
- **Security ruled the place (t/2425): `user-content` in production and `staging-user-content`
  on staging, under the new prefix `site-state/`.** It adds no new reader, because the same
  identities already read every user's data there. It stays out of the `topics` containers, so
  topic code can never reach site configuration, and out of `admin/`, which has a 7-day rule.
- The prefix gets a 30-day version-retention rule and NO delete or age rule, pinned by a test.
  No named read grant is given on it.

**What "30 days of recovery" means here.** Deleted blobs and deleted versions are kept by soft
delete for 30 days (`deploy/azure/main.bicep:669-676`). How long an OVERWRITTEN blob's earlier
versions last depends on a lifecycle rule per prefix (`main.bicep:1111`): 30 days for user
content, 7 days for today's `user-content/admin/`, each followed by the 30 days of soft delete.
A prefix with no rule keeps every version for ever. So the new prefix needs a rule, and adding
one is a template change with no new resource. The Tech Lead ruled 30 days, landing with or
before the first store's dual-write phase (T2 with Security).

## One module, and what each store keeps

ServerStorage builds one blob state-store module and every store calls it. No owner writes blob
code of its own. The module provides:

- **Read with a version tag.** A store keeps its 30-second refresh; the module asks the service
  only whether the blob changed.
- **Conditional write.** A write succeeds only if the blob is still the version that was read.
  Two replicas that read, change and rewrite a plain file can lose one of the changes; with a
  conditional write the second one is refused and retried.
- **The phase per store,** read from the revision's settings.
- **The fallback counter per named store,** with one WARN at a call site that names the store.

Each store keeps, unchanged, what it does today when its data cannot be read. For example a
missing authorized-users list in required-auth mode denies every sign-in
(`authorizedUsers.ts:85`). A blob that cannot be reached is treated the same way as that file
being unreadable. The desktop app and local runs have no blob storage and keep files.

## The phases, per store

| Phase | Writes go to | Reads come from | Leaves the phase when |
|---|---|---|---|
| 0. File | File | File | The module is on main and the store is wired |
| 1. Seed | File | File | A one-time copy to blob is read back and matches byte for byte |
| 2. Dual write | File, then blob | File. The blob is read in shadow and compared; on a mismatch the blob is repaired from the file and the mismatch is counted | A set period with zero mismatches |
| 3. Blob first | Blob, then file | Blob. The file only as fallback, with a WARN and a count | A set period with zero fallbacks |
| 4. Blob authoritative | Blob, then file | Blob. A failure is an error, never a fallback | A set period with no rollback needed |
| 5. File retired | Blob | Blob | The file is renamed, kept read-only, removed later |

- **One phase step per release, never two** (ServerStorage's review). During a deploy the old
  and the new revision run side by side. Any two ADJACENT phases are safe together: the file
  stays the source through phase 2, and both copies are written from phase 2 to phase 4. Phases
  that are two apart are not safe together, because one side may read a copy the other does not
  write.
- **A phase step is two landings, never one** (Tech Lead, on t/2429). First ServerStorage's
  code release, which must behave correctly under both the current phase and the next. Then,
  after that release has been watched, DeployAzure flips the store's phase setting, config
  only, under the Tech Lead's production go. The flip starts the seven-day clock and rolls back
  without the code.
- **The file is written until phase 5** (ServerStorage's review), so a rollback at any earlier
  point finds the file in step. Phase 5 is the one-way step.
- **Stores the server only reads** (ServerStorage's review): `authorized-users.json`,
  `proxy-tiers.json` and `role-records.json` have no writer in the server. An operator places
  them on the share. For them the phases apply to the provisioning step: it writes the file,
  then both, then the blob only, while the server's read side moves through the same phases.
  How an operator writes to the prefix, and who may, is a runbook change for DeployAzure with
  Security (t/2428). Security's rule: a time-boxed named grant used by one script that writes
  conditionally and reads back; no admin route and no CI job; for a revocation the blob is
  written before the file.
- **The server never repairs an operator-written store.** Phase 2's repair from the file is for
  stores the server writes. For the three above a mismatch is counted and reported only:
  the script is their one writer, and during a revocation the blob is ahead of the file on
  purpose.

- **The phase is an environment setting on the revision,** not a value in runtime
  configuration. Runtime configuration is one of the stores being moved, so it cannot hold the
  switch for its own move. A rollback of the revision brings back the earlier phase.
- **One value holds every store's phase, and a store left out of it is at phase 0** (found
  reading the flip runbook, t/2429#10; I missed it in the module review). The module refuses an
  unknown name, a duplicate and a phase above 5. It does not refuse a missing entry or a jump of
  several phases. So a flip changes exactly one entry and the before and after lists are
  compared entry by entry; the value lives in the deployment template, because a value set by
  direct update alone is removed by the next release. **Ruled by the Tech Lead (t/2429#11):**
  the module refuses a start in which a wired store is not named, phase 0 included
  (ServerStorage, in the first wiring change); the list is in `main.bicep` and a template test
  pins it exactly, so a flip is a deliberate edit of that test (DeployAzure, T2), which is also
  the check against a jump of several phases; no store is wired until both are merged. The
  refusal applies only where blob storage is configured, and the template value (t/2565) is
  released before the first wiring change (t/2429#13).
- **Leaving phase 3 for an authorization store** (t/2429#13): those stores never fall back, so
  "zero fallbacks" is always true for them. Their condition is seven days with blob errors and
  mismatches at zero.
- **Going back one phase never loses a write** up to phase 4, because both copies are written.
- **The set period is seven days for each of the two waits, with at least three real writes
  compared per store** (Tech Lead, t/2425). A store with fewer writes stays in the phase
  longer. An admin-only store may use a logged canary write to reach three.
- **The admin allowlist on production has nothing to write, so it has its own conditions**
  (Tech Lead, t/2429#50 and #53). On 2026-12-23 neither its file nor its blob existed there, and
  the Tech Lead ruled out a made-up entry. For this store, on production only, the three-write
  count is dropped. In its place the server logs one INFO line per process per UTC day, naming
  the store, the first time a read compares the two copies and finds them equal. Both absent
  counts as equal. In phases 3 and 4 a read that finds both absent makes no other comparison, so
  it logs the line too.
  - **The conditions:** leaving phase 2 and leaving phase 3 each need seven days with mismatches
    and blob errors at zero, and that line on at least three different days. The wait runs on
    until three days show it. Without the line, zero is also what a store that nothing read
    would show.
  - **What stays unproven:** a blob write by production's identity for this store. A failed blob
    write in phase 2 is counted and the file stays the source. In phase 3 it refuses the change
    and writes nothing. So the first real production write to this store, in any phase, is
    followed by a compare of the two copies by hand, recorded on t/2429.
  - **Staging** does the three writes with a test entry, after it has logged the both-absent
    compare. Once the test entry is removed the file exists with an empty list, and staging has
    left the path production stays on.
  - **An absent list is logged with its own cause,** `admin-allowlist-absent`, still a WARN and
    still failing closed, so that `admin-allowlist-unreadable` means a fault.
  - The other stores have data and keep the three-write rule.
- **Staging runs each phase first.**
- **The three authorization stores never fall back to the file** (Security, t/2425): the
  authorized-users list, the admin allowlist and the role records. A stale file could give back
  access that was revoked. For them, in phase 3 a blob that cannot be read is treated as the
  store being unreadable is today, which refuses. A blob that DISAGREES with the file is served,
  and the mismatch is counted and WARNed (Tech Lead with Security, t/2426#7). An earlier version
  of this document refused on a disagreement too. That was wrong: a revocation is written to the
  blob before the file, so the two disagree during every revocation, and the refusal would have
  been an outage. The file is still written in phase 3, so going back to phase 2 is safe. The
  other stores may fall back with the WARN.
- **Only reads fall back in phase 3, never writes** (my review, t/2426#8). A blob write that
  fails in phase 3 fails the write and nothing is written. A write to the file alone would be
  lost as soon as the blob is read again.
- **No step back into phase 2 while a store's mismatch count is above zero** (t/2426#8). Phase 2
  repairs the blob from the file, so a file left stale by a failed file write would overwrite
  the newer blob. The file is brought in step first.
- **No admin change to a store while its phase flip is rolling out, and one compare of the two
  copies when the old revision is gone** (t/2426#8). With phases 2 and 3 running together, a
  phase 2 replica that reads between a phase 3 replica's blob write and its file write repairs
  the blob back to the old text.

## The append-heavy stores

A versioned blob that is appended to on every call would keep one version per append. That would
cost more than the backup the PI declined.

- **Flight-recorder dumps** are already one file per dump. Each becomes one blob, written once.
- **The audit and calibration logs** are appended rarely. Each becomes dated segment blobs: the
  current day's segment is rewritten on append, and earlier days are never touched.
- **The AI call log** is appended on every AI call, by every replica. **ServerStorage chose an
  append blob per day per replica** (its review on t/2425, from the service's documentation,
  which I have not read myself): an append creates no version and so no version cost, a delete
  is covered by soft delete, one writer owns each blob, and a blob is rolled before 49,000
  appends. Each call is one append and nothing is buffered, so no line is lost on a crash.
  Still to check on staging, with DeployAzure: how the lifecycle rules treat append blobs.
  Today's version-retention rules name block blobs only (`main.bicep:1111`).
- **The call log is off in production** (DeployAzure's read, t/2427): `AI_CALL_LOG_ENABLED` is
  not set, so there is nothing to move. It gets a condition instead: on the hosted site it is
  not enabled until its writer uses the append-blob shape, so switching it on cannot write to
  the share again.
- **Rates** (DeployAzure, t/2427): about 100 to 500 AI calls a day and about 100 to 300
  telemetry writes a day. At those rates telemetry and the calibration log use the append-blob
  shape too. A day's segment rewritten on each append would make hundreds of versions a day.
- **Retention of the logs is not changed by this move.** Nothing deletes them by age today. If
  that should change, it is a separate decision.

## Order of work

1. **The module, unwired** (ServerStorage), with the lifecycle rule for the new prefix
   (DeployAzure, T2 with Security).
2. **Group 1, one store per change,** authorized users and the allowlist first. Each store's
   owner makes the two-line change to call the module; ServerStorage reviews.
3. **Group 2.**
4. **Group 3,** after the shape is chosen.
5. **An admin view of each store's phase and counters** (TaxonomyServer), so "zero fallbacks for
   the period" is read from the site and not from logs.

The gap the PI accepted closes for a store when it reaches phase 2, because from then on a
second, versioned copy exists.

## Risks

| Risk | How the plan handles it |
|---|---|
| Blob storage is unreachable at start-up | Each store keeps its current behaviour for unreadable data. Up to phase 3 the file is still read |
| The two copies drift during dual write | The shadow compare counts mismatches, and a store does not advance with any |
| A phase setting is wrong after a rollback | The setting travels with the revision |
| A read grant on the container exposes the user list | Security chooses the container and prefix before the module is built |
| The move stalls half way | A store in phase 2 or 3 is already protected. A stall leaves cost, not exposure |

## Rulings asked for before the build

1. **Security:** which existing container and prefix. Ruled on 2026-12-17: `user-content` and
   `staging-user-content`, prefix `site-state/`; no fallback for the three authorization
   stores. (Its point about the anonymous-session secret was withdrawn: the secret is already
   in Key Vault on the hosted site.)
2. **Tech Lead:** the waiting periods. Ruled on 2026-12-17: seven days each and at least three
   real writes compared; the 30-day rule for the new prefix; the phase as an environment
   setting; protection counted from the dual-write phase. Amended on 2026-12-23 for the admin
   allowlist on production, which has nothing to write (t/2429#50 and #53; the conditions are
   in the phases section).
3. **ServerStorage, with DeployAzure:** the AI call log's shape, after checking how append blobs
   behave under versioning and lifecycle rules. ServerStorage chose the append blob per day per
   replica. The check on staging is open (t/2427).
