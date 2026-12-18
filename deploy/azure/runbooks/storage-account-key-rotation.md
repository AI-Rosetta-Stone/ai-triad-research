# Storage account key: who can read it, where it is used, and how to rotate it

Status: runbook only (t/2186, Security's item 3). **No key has been rotated and none is to be rotated by following this page until the owner names a reason and a date.** Written 2026-12-14 from `deploy/azure/main.bicep` at origin/main and a read of the live environment.

The account is `staitriadkvwl3nywge4iw` (prod and the shared staging containers). Shared-key access is not disabled on it, because Azure Container Apps mounts Azure Files with the account key.

## Where the key is used

Six Azure Files registrations in the managed environment `cae-aitriad` hold a copy of the key. They are read at mount time, when a replica starts.

| Registration | Share | Mode | Used by | Declared in `main.bicep` |
|---|---|---|---|---|
| `taxonomy-data` | `taxonomy-data` | ReadWrite | prod (`/mnt/shared`) | **No** (managed outside the template) |
| `taxonomy-data-ro` | `taxonomy-data` | ReadOnly | staging (`/mnt/shared`) | Yes (`envStorageSharedRO`) |
| `taxonomy-state-prod` | `taxonomy-state-prod` | ReadWrite | prod (`/mnt/prod-state`) | Yes (`envStorageProdState`) |
| `taxonomy-data-staging` | `taxonomy-data-staging` | ReadWrite | staging (`/mnt/staging-state`) | Yes (`envStorageStagingState`; its account is `staitriadstg19` when `stagingStateOnSeparateAccount` is true, default false) |
| `topics` | `topics` | ReadWrite | prod (`/mnt/topics`) | Yes (`envStorageTopics`, t/2418; the file SHARE shares its name with the blob container `topics`, a different service) |
| `staging-topics` | `staging-topics` | ReadWrite | staging (`/mnt/topics`) | Yes (`envStorageStagingTopics`, t/2418; same name as the blob container `staging-topics`, a different service) |

The five declared registrations take `listKeys().keys[0]` (key1) at deploy time. `taxonomy-data` is not in the template, so a template deploy does not update it: it has to be updated by hand (below). Separately, `main.bicep` reads the Log Analytics workspace's shared key (`logAnalytics.listKeys()`), which is a different key and is not covered here.

I found no application code that reads the storage account key (a search of the server, scripts and workflows); the app reaches blobs with its managed identity.

## Who can read the key

`Microsoft.Storage/storageAccounts/listKeys/action` is held by: the Owner login on the subscription, and the deploy identity `github-ai-triad-deploy` (Contributor on the resource group). Any holder of the key reaches every container and share regardless of role assignments or conditions. The roles and the key must therefore be reviewed together (t/2186).

To see who read it: Azure Activity Log, operation `Microsoft.Storage/storageAccounts/listKeys/action`, scope the account. (The template evaluates `listKeys()` at FIVE storage-account sites, one per declared registration, plus one on the Log Analytics workspace, which is a different resource; counted from `main.bicep` on 2026-12-17, t/2529. Read on 2026-12-17 from the Activity Log of the `ai-triad` resource group (`az monitor activity-log list --max-events 5000`; the default is only 50 and silently truncates): three deploys, at 00:11, 01:06 and 02:15 UTC, each left ONE Started/Succeeded pair of `Microsoft.Storage/storageAccounts/listKeys/action`, by the deploy identity, not five; the 10:37 UTC release left none in that window. Why one pair and not five, and why none for that release, is not established, so do not treat a count of events as a check until it is.)

## Do not rotate casually

Regenerating key1 invalidates every registration that still holds the old value. Replicas that are running keep their mount until the SMB session drops; a replica that starts, or a mount that reconnects, after the change fails with an authentication error and the app starts without its data root or state root. Prod's `taxonomy-data` registration is the one the template cannot fix.

## Procedure (two-key swap, staging first)

Preconditions: a reason and the TL's go; Security informed; low-traffic hour; nobody running a deploy; `/health` and `/readyz` known good on both apps; the current key values are never written to a ticket, chat or log.

1. **Move the registrations to key2 first.** Change the five declared registrations to read `listKeys().keys[1].value` (one-line template change, T2, what-if shows only those five registrations modified). Deploy to staging first and wait for its new revision to mount and answer `/health`.
2. **Update the external registration** with the same key2 value, without printing it: `az containerapp env storage set --name cae-aitriad -g ai-triad --storage-name taxonomy-data --azure-file-account-name staitriadkvwl3nywge4iw --azure-file-account-key <key2 read inside the command> --azure-file-share-name taxonomy-data --access-mode ReadWrite`. Read key2 with `az storage account keys list` in the same command so it is never shown; a script with try/finally, the key in a variable only.
3. **Restart each app onto the new registrations** (a new revision; the TL's release route for prod). Check each mount: the app answers `/health`, `/readyz` is ready, a write to the state share succeeds (staging first), the staging smoke passes.
4. **Only then regenerate key1:** `az storage account keys renew --account-name staitriadkvwl3nywge4iw -g ai-triad --key key1`. Nothing uses key1 any more, so nothing should break; watch for mount or authentication errors for an hour.
5. **Optionally swap back** (point at key1 again, then regenerate key2) so the next rotation starts the same way. Not needed if the template keeps reading `keys[1]`.

Rollback at step 1 to 3: point the registrations back at key1 (still valid) and redeploy. After step 4 there is no rollback to the old key: restore by pointing at the new key.

Note that any holder of the old key (a copy in a script, a person) loses access at step 4. Anything outside the six registrations that uses the key must be found first: `deploy/azure/deploy.ps1` (the legacy seeding path) reads it with `az storage account keys list` at run time, so it needs no change, and no workflow reads it.

## Verification record to post on the ticket

Before and after, for each app: replica health, `/readyz`, the mount listing (`az containerapp env storage list`: names, shares, modes, never the key), one write to each writable share on staging, and the activity-log entries for the rotation (who, when).

## Disabling shared-key access

Not possible today: the Container Apps Azure Files mounts require the account key. It would need either an identity-based way to mount (not available for Container Apps Azure Files as far as this page's author knows; not verified against current documentation) or moving the data off Azure Files. Until then the container separation protects against role grants and named reads, not against the key (Security, t/2178#17).

## Additions from Security's read (t/2186, p/249#294 to #303)

- **A key in an `az` argument is visible in the process list.** Run any command that carries a key from an unshared session, and read the key inside the command (`$(az storage account keys list ...)`), never paste it. Prefer the script-with-try/finally form above; the key lives only in a variable.
- **List the SAS users before step 4.** An account-key-signed SAS token is invalidated when its key is regenerated. Before regenerating key1, list what issues or holds SAS tokens for this account (the app, scripts, any person) and move them off key1 first.
- **Compromise variant.** If the key is believed exposed, do not do the two-key swap: regenerate BOTH keys back to back (`--key key1`, then `--key key2`) and accept the mount outage; then redeploy staging and prod and update the external `taxonomy-data` registration with the new key at once. Record the time of each step.
- **Alerting on `listKeys`.** An alert on `Microsoft.Storage/storageAccounts/listKeys/action` by anyone but the deploy identity is NOT cheap to build here from the Activity Log alone (the template evaluates it at five storage-account sites per release, the events seen per deploy were one Started/Succeeded pair in the three deploys read, not five, see above, and the Owner login's use is legitimate); if wanted, it needs an Activity Log alert rule with a caller filter, tracked as its own ticket. Until then the Activity Log query above is a check, NOT proof: a quiet log does not show that nobody read the key (the 10:37 UTC release on 2026-12-17 left no `listKeys/action` event in the window read).
