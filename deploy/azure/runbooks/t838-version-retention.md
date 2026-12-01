# Blob version retention (t/838)

Lifecycle rules in `deploy/azure/main.bicep` (`versionRetentionRules`) delete **non-current blob versions** after a set age. The PI approved the figures on 2026-11-30 (t/838#11). Security's counts and reasoning are on t/838#3.

## What the rules do

Six rules, three ages, two environments. Each has a `version` delete action only and no `baseBlob` action, so **a current blob is never deleted by these rules**.

| Age (days after the version was created) | Prod prefixes | Staging prefixes |
|---|---|---|
| 30 | `user-content/users/`, `community/`, `brief-exports/` | `staging-user-content/users/`, `staging-community/`, `staging-brief-exports/` |
| 7 | `user-content/_system/`, `user-content/public/`, `user-content/mnt/`, `user-content/admin/` | `staging-user-content/_system/`, `…/public/`, `…/mnt/`, `…/admin/` |
| 90 | `analytics/` | `staging-analytics/` |

Staging is armed by `versionRetentionStagingEnabled` (true). Prod is armed by `versionRetentionProdEnabled`. The prod rules reach prod only at a prod apply of `main.bicep`, not at merge.

Not covered, because they were not in the approved proposal: `user-content/support-cases/`, `user-content/preferences/` and `user-content/anon-oped-spend/`. Their versions stay unbounded. `oped-runs`, `oped-sets`, `inquiry-results` and the `oped-shares.json` registry sit under `users/{sid}/`, so the 30-day `users/` rule covers them. `anon-oped/` and `anon-debate-counter/` have their own rules (t/671, t/817).

## How the age counts

**A version's age counts from when its content was written, not from when it stopped being current.** An overwrite makes the old content a previous version, and that version's clock started when the content was first written.

So a previous version of a long-stable blob is already old. If a blob written 100 days ago is overwritten today, its previous version is 100 days old and is **deleted at the first policy run after the rule is live**, not 30 days after the overwrite. The same holds for the 7-day and 90-day prefixes.

This is why the first prod run is a one-pass backlog deletion: every previous version past its limit goes at once. Security counted about 10,003 + 155 + 62 + 14 previous versions in `user-content`, `community`, `analytics` and `brief-exports`, the oldest 160 days (t/838#3). The PI approved that (t/838#11).

## Recovery

**Recovery after an overwrite is soft delete plus undelete, not restoring a version.** Do not count on a previous version still being there: for a long-stable blob it is past its age limit already, so the first policy run deletes it.

A version that a rule deletes is **soft-deleted** and kept for the account's soft-delete window (30 days; container soft delete is also 30 days). Undelete brings it back until that window ends. After that the content is gone.

Counting from the version's creation, the ceiling is its age limit plus the 30 days of soft delete (60 days for `users/`). For a previous version that was already old, the window is the 30 days of soft delete from the day of the run.

## Order of work

1. **Staging first** (`versionRetentionStagingEnabled`): the staging rules apply at the next apply that carries them. Policies run about once a day, so the first deletion appears up to a day later.
2. **Prod arming** (`versionRetentionProdEnabled`) is its own commit. It applies at the next prod deploy.
3. A lifecycle policy is **replaced wholesale** on each prod apply, so the policy in `main.bicep` is the whole truth. Read it back after every apply.

## Reads around the prod apply

Counts and ages only. Never print blob names, user ids or content.

**Before the apply**, and again **after the first policy run** (Security does these counts, t/838#11):

- Per container (`user-content`, `community`, `analytics`, `brief-exports`): current blobs, previous versions, soft-deleted blobs, and the oldest previous version.
- **The count of current blobs must NOT change across the first policy run.** If it drops, the rules are reaching live data. Stop, and disarm by setting `versionRetentionProdEnabled` to false and redeploying.
- Previous versions past each limit should go to zero (or to the number created since the run).
- Soft-deleted blobs should rise by roughly the versions removed.

**After the apply:** read the live policy (`az storage account management-policy show`) and confirm the rule names, the `version`-only actions and the prefixes match the table above, and that the four existing rules (brief-exports, anon-oped staging and prod, anon-debate-counter staging) are unchanged.

## Rollback

Set `versionRetentionProdEnabled` (or the staging flag) to false and apply. That removes the rules. Versions already deleted stay soft-deleted for their remaining 30 days and can be undeleted in that time. Nothing returns after that.

## Re-open triggers

- Any other prefix needs a version limit (the "not covered" list above).
- The soft-delete window changes (the Backup decision is on t/850), which changes the recovery ceiling stated here.
