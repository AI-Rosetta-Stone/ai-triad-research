# Runbook: flipping a state store's phase (t/2425, t/2426, t/2428)

Status: DRAFT for Platform Architect and Security to read. Nothing in this runbook has been run. It holds the rules Platform Architect passed on (p/478#40, TL ruling t/2426#9 item 3; criteria on t/2429#6, #7 and #10 for the server-written stores and t/2431#2 for the operator-written stores) and the flip procedure the TL set (p/478#30, t/2429#2). The state-share copy itself is in `prod-state-share-migration.md`.

**The setting.** One environment value on the revision holds every store's phase: `SITE_STATE_PHASES`, a comma-separated list (`feature-flags=2,runtime-config=0`). A store that is not in the list is at phase 0. The module (`siteStateStore.ts`) refuses an unknown store name, a duplicate and a phase above 5. **It does not refuse a missing store or a jump of several phases** (the refusal of a wired store that is not named arrives with ServerStorage's first wiring change, t/2429; until then nothing refuses it), so a list retyped with one entry dropped sends that store back to phase 0 on a revision that starts cleanly, and its reads go back to a file that may be stale (for the authorized-users list that can give back revoked access).

**What a flip is.** A change of exactly ONE entry of `SITE_STATE_PHASES`, by one phase step, as a config-only change: no code in the same deploy (TL, t/2429#2).

## The value lives in the template

`SITE_STATE_PHASES` must be in `main.bicep` for each environment, and a flip is a change to it there. A direct `az containerapp update` is allowed only when the same value is merged to the template before the next release; otherwise the next release, built from the template, deploys a revision without the value and every store silently returns to phase 0. The template test `tests/BicepSiteStatePhases.Tests.ps1` pins the exact list for prod and staging, so that changing a phase is a deliberate edit of the test in the same PR (required by the TL, t/2429#11; the template change is t/2565, PR #7861). The value is released and read back on staging and production before the release that carries ServerStorage's first wiring change, because that change makes the module refuse a wired store that is not named.

## Before any flip

1. The code release that is correct in both the current and the next phase (ServerStorage's) has been deployed and watched. Only adjacent phases are safe together while two revisions overlap.
2. The flip is under the Tech Lead's production go. Staging takes each flip first, and its result is posted on the store's ticket before the production go is asked for.
3. **The condition for leaving the current phase is met, posted on the store's ticket with the log query used** (Platform Architect, t/2429#10):
   - phase 1 to 2: the seed is done and the compare of rule 2 says `identical: yes`;
   - phase 2 to 3: seven days with `mismatches` at zero and at least three `dualWrites` (a canary write counts as one; t/2429#7);
   - phase 3 to 4: seven days with `fallbacks` at zero; **for the three authorization stores** (authorized-users, admin-allowlist, role-records) phase 3 never falls back, so the condition is seven days with `blobErrors` and `mismatches` at zero (Platform Architect, t/2429#13).
   The seven-day clock (it starts at the flip) serves exactly this condition.
4. The current `SITE_STATE_PHASES` is read from the running revision and posted as the before list.

## The rules

**Rule 1: nothing else touches the store while its flip rolls out.** The flip is announced before it starts. No admin change to the store (flags, runtime config, allowlist, authorized users, role records, proxy tiers, whichever store it is) and no provisioning-script run for it, from the moment the flip revision is created until the old revision has no replicas. With phases 2 and 3 running together, a phase 2 replica that reads between a phase 3 replica's blob write and its file write repairs the blob back to the old text.

**Rule 2: compare the two copies once, when the old revision has no replicas, and record it.** At that moment nothing is writing to the old side. Hash both copies and post exactly this: the two hashes and `identical: yes` or `identical: no`. Hashes only, never content (the operator-written stores hold user records). Reading a hash needs read access to the share and the blob: use a named grant under the storage-access rule (posted first, one container or share, removed the same day). **If `identical: no`, STOP.** Post the two hashes and each copy's last-modified time. The store's owner and the Tech Lead decide which copy is right (with Security for the three authorization stores). Age does not decide it: with phases 2 and 3 running together the FILE can be right (a phase 2 replica repaired the blob to old text), and after a failed file write in phase 3 or 4 the BLOB can be right.
   - **Operator-written stores** (authorized users, role records, proxy tiers): nothing is ever copied by hand. The file is brought in step by the provisioning script of t/2428, the one writer Security allowed.
   - **Server-written stores:** a copy is made only after the decision above, under a named grant and the Tech Lead's go, and the compare is then repeated.

**Rule 3: no step back into phase 2 while the copies differ, and never on an old compare.** The compare of rule 2 is made once, at the flip, and the copies can drift afterwards (a failed file write is counted and the blob keeps serving). Immediately before any step back into phase 2: repeat the compare, and read the store's `mismatches` and `fileWriteErrors` WARN lines since the flip (counters reset at a restart, so read the logs, t/2429#6 item 3). If the copies differ or either count is above zero, stop and follow rule 2's `identical: no` path first. This matters most for the operator-written stores: phase 2 reads the file, so a revocation that exists only in the blob would be undone by stepping back.

## The flip, in order

1. Staging: change the one entry in **three places in one PR**: the value in `deploy/azure/main.bicep` (`stagingEnvOverrides` for staging, `baseEnv` for production), the expected list in `tests/BicepSiteStatePhases.Tests.ps1`, and, for a production flip, the `SITE_STATE_PHASES` entry of `ExpectedEnvVars` in `.github/workflows/deploy-azure.yml` (a workflow file with its own review). Then apply it as a config-only change (see "Which run applies it") and read the revision's env back.
2. **Compare the lists entry by entry** and post both lists: every entry other than the flipped one is identical, and the flipped one differs by exactly one step. A missing entry, an extra entry or a larger jump is a stop.
3. Production, after the Tech Lead's go: the same, as a config-only revision with a rollback target; the revision named `deploy-<sha7>-<tag>` for a direct update (with the template change already merged, see above), or through the release tool when it rides a release; never in the same change as a code deploy.
4. During the rollout apply rule 1. When the old revision has no replicas, apply rule 2.
5. Read back on the new revision: the WHOLE `SITE_STATE_PHASES` list equals the intended after list; `/health` is healthy; a read through the store returns the same content as before the flip (compare by hash or count, not by printing records).
6. Note the date on the store's ticket: the seven-day clock for the NEXT exit condition starts now.

## Which run applies it

- **A staging-only flip:** `deploy-azure.yml` is production-only, so it is not that. `deploy-staging.yml` runs on a Container Image build and its `Sync-StagingEnv.ps1` step reconciles the staging app's env to the staging values in `main.bicep` (the template apply), then deploys the new revision at 0% traffic behind its smoke gate. So a staging flip merges to main and rides a staging deploy of a main SHA (dispatch the Container Image workflow for that SHA, as for any staging build). Read the env back on the staging serving revision afterwards. This path is read from the workflows, not yet run for a flip.
- **A production flip:** the production deploy (`deploy-azure.yml`, the TL's go) applies the template to both apps, so the production value and, in the same apply, staging's value move together; that is why the staging flip is merged and read back first and the production go asks for a template whose staging value has already been proved.
- A direct `az containerapp update` is only for a TL-approved config-only change, with the same value merged to the template before the next release.

## Rolling a flip back, and the one-way step

A flip to phases 1 to 4 rolls back without the code: set the entry back one step on a new revision as a config-only change, applying rule 3 first if the target is phase 2.

**Phase 5 is one-way.** From phase 5 the file is no longer written, so there is no step back below 4 without a copy decided under rule 2. The flip to 5 needs its own Tech Lead go and says so in the go request.

## Not covered here

What each phase reads and writes (t/2426 and the module). The operator provisioning steps for the three operator-written stores (t/2428). The state-share copy and delete (`prod-state-share-migration.md`). The revision naming and release-tool wording in step 3 are DeployAzure's and not yet checked against a real flip.
