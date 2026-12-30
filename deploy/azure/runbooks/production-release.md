# Runbook: Production Release

**Trigger:** New code ready to deploy to production (feature merge, bug fix, or scheduled release)

**Owner:** DevOps/Azure owns the deploy pipeline. App roles own pre-build verification.

## Prerequisites

- Azure OIDC credentials configured in GitHub Actions secrets (`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`)
- OAuth secrets configured (`GH_OAUTH_CLIENT_ID`, `GOOGLE_CLIENT_ID`, `AAD_CLIENT_ID`, etc.)
- `ADMIN_USERS` GitHub Actions variable set
- Access to trigger `workflow_dispatch` on the repo

## Conditional Gate: Serialize-Phase Canary (staging, pre-promotion)

If this release touches the **serialize path specifically** — the synthetic-embeddings endpoint (`routes/taxonomy.ts`, `getSyntheticEmbeddingsBuffer`), the chunk-yield JSON serializer (`httpKit.ts` `jsonStringifyChunked`), or the corpus loader (`fileIO.loadSyntheticEmbeddings`) — run the **[serialize-canary](./serialize-canary.md)** probe on a fresh staging revision **before** promoting to production. It exercises *and* asserts the response serialize phase under the loop-sampler — the phase the t/3165 storm-canary silently omitted (phase-blind false-green; t/3236). **Compute-path-only deltas** (worker-pool internals, queue-depth gauges, shed-token observability) leave the serialize tail byte-identical and are **N/A** (t/3236#11) — do not confuse "embeddings load/serve" broadly with the serialize phase this gate guards.

## Step 1: Pre-Build Verification (App Side)

1. Run the full verify gate:
   ```bash
   cd taxonomy-editor && npm run verify
   ```
   This runs tsc (main + server) + eslint + depcruise + vitest + vite build.

2. Ensure working tree is clean of stray files. Commit by **explicit pathspec** — never `git add -A` (it stages overlay files like `AGENTS.md`/`.orca*`).

3. Push to `main`. Wait for CI to complete. The deploy workflow checks only `test-container` on the deployed commit (see the deploy steps below); `ci-gate` in `ci.yml` is the merge-queue gate.

## Step 2: Build Container Image

1. Trigger the Container Image workflow using the validated dispatch script (t/2487):
   ```powershell
   ./operations/devops/Invoke-ContainerBuild.ps1 -Sha <full-or-short-sha>
   ```
   The script resolves short SHAs, waits for the full ci.yml run to reach `success`,
   then dispatches. Bare `gh workflow run container.yml` bypasses these guards — do not
   use it directly.

2. Wait for the build to complete (the script prints the run URL; watch it):
   ```bash
   gh run watch <run-id> --exit-status
   ```

3. Verify the image exists in GHCR:
   ```bash
   gh api orgs/ai-rosetta-stone/packages/container/taxonomy-editor/versions --jq '.[0].metadata.container.tags'
   ```

## Before asking for the go: the settings the deploy will apply (t/2429)

A production deploy applies `deploy/azure/main.bicep` from **main's head at dispatch**, to both the production and staging apps. The release tool dispatches `deploy-azure.yml` with `--ref main`; `sha` picks only the image. So a settings change merged after the released commit still goes out with the release.

1. Read `SITE_STATE_PHASES` in main's `main.bicep` for both apps (`baseEnv` is production, `stagingEnvOverrides` is staging) and compare each with that app's running revision. A difference that is not an approved flip is a stop ([state-store-phase-flip](./state-store-phase-flip.md)).
2. Run the production what-if against that same main head, and put its full SHA in the go request.
3. Right before dispatch, compare main's head with that SHA. If `deploy/azure/` or `.github/workflows/deploy-azure.yml` changed in between, repeat 1 and 2:
   ```bash
   git fetch origin main && git diff --stat <checked-sha> origin/main -- deploy/azure .github/workflows/deploy-azure.yml
   ```

## Step 3: Deploy to Azure

1. Trigger the deploy workflow (**once only** — duplicate dispatches are queued, not cancelled; the deploy concurrency group has `cancel-in-progress: false`). Pass the **commit SHA** you built in Step 2 — the deploy resolves its permanent `sha-<commit>` tag to an immutable `@sha256` digest and pins the revision to it (deploy-by-digest, t/3679). There is **no `image_tag`/`:latest` path** — an empty/missing `sha` aborts with an actionable message:
   ```bash
   gh workflow run deploy-azure.yml --ref main \
     -f environment=production \
     -f auth_mode=optional \
     -f sha=<full-40-hex-commit-sha> \
     -f go_ref='t/N#M <the ticket comment that records the go> <full-40-hex-sha>'
   ```
   `sha` is the SAME sha passed to Invoke-ContainerBuild.ps1 in Step 2, and production needs the FULL sha (t/949). `go_ref` is REQUIRED for production: the preflight refuses an empty or non-matching one. By hand, `go_ref` is the ticket comment that records the go, then the full sha: for example `t/946#9 go sha 8545f57e53d1ec49e731accf0f51d6abb0ee4a83`. Since D-92 (PI, 2026-12-09, t/1703) the per-release go is the Tech Lead's ticket comment (`t/N#M <sha>`, approved by `TL (PI delegation D-92)`), and the `production` GitHub environment has no required reviewers, so the deploy job no longer waits for a click; every automated gate (staging smoke, persona matrix, what-ifs, serialize canary, preflight, automatic rollback) is unchanged. If someone re-adds required reviewers, the deploy job again waits for approval and the release tool's approval-wait handling (t/1549) applies. `Deploy-TaxEditorRelease -Go` checks the same rule and sends it for you.

   **Who verifies the go (t/1726, t/1727):** the pipeline (`deploy-azure.yml`) checks only the FORMAT of `go_ref`; it does not read the ticket. The release cmdlet does, before any production dispatch, through the tickets app (loopback daemon only). It refuses unless ALL of these hold:
   - the comment named by `go_ref` exists on that ticket and is the ticket's LAST write (`lastChange` is that comment and `updatedBy` is a go author), so a later comment, or closing the ticket, voids the go until it is posted again;
   - the comment's author is in `goAuthorCollaboratorIds` in `release-policy.json` (the Tech Lead);
   - it names exactly the release sha and no other full 40-hex sha;
   - it says `production go` or `go production`, and none of `no-go`, `do not deploy`, `don't deploy`, `on hold`, `hold off`, `not approved`;
   - it is at most 24 hours old (a hard ceiling; `-GoMaxAgeHours` can only lower it) and not dated in the future.
   If the tickets app is unreachable, `INTERWEAVE_DAEMON_URL` is not a loopback address, or the answer is an error, the cmdlet refuses: there is no skip and no override. **Honest limit:** the comment is an audit trail, not a signature. `author` and `updatedBy` are set from the session only on the MCP route; a plain HTTP write to the daemon can set them. A go written for the Tech Lead by another agent session is stopped by the `updatedBy` check; a go forged over plain HTTP is not, and only the narrow set of people who can dispatch stands in the way (no cryptography is involved). The real control is who can dispatch production: do not dispatch it by hand, and do not paste a `go_ref` the Tech Lead did not post.

2. Monitor the deploy:
   ```bash
   gh run list --workflow=deploy-azure.yml --limit=1
   gh run watch <run-id>
   ```

3. The workflow automatically:
   - Verifies CI passed for the **deployed commit** (`sha`), not the dispatch HEAD (checks `test-container` only; `test-electron` is not checked by name)
   - Resolves the commit's per-SHA tag to an immutable `@sha256` digest and pins to it — aborts fail-closed if the tag is absent (this replaces the old tag-existence check)
   - Runs Bicep what-if (checks for unexpected deletions)
   - Deploys Bicep template (infra + app config) with the digest-pinned image
   - Creates new revision at 0% traffic (pinned to the digest; `IMAGE_DIGEST`/`IMAGE_DEPLOYED_AT` stamped as env)
   - Asserts the revision's resolved image ref equals the intended digest before any traffic shift
   - Health checks the new revision (Phase 1: server up, Phase 2: data loaded)
   - Runs acceptance tests (18 endpoint checks across 8 categories)
   - Shifts 100% traffic to new revision on success
   - Auto-rollback on failure (deactivates failed revision, restores previous)

## Step 4: Post-Deploy Verification

1. Confirm the live revision matches the expected commit. Use `/health` `buildSha`, not `headSha` (`headSha` is the dispatch branch tip, not the deployed SHA):
   ```bash
   curl -s https://taxonomy-editor.yellowbush-aeda037d.eastus.azurecontainerapps.io/health | python -m json.tool | grep -i buildSha
   ```

2. Check production health:
   ```bash
   curl -s https://taxonomy-editor.yellowbush-aeda037d.eastus.azurecontainerapps.io/health | python -m json.tool
   curl -s https://taxonomy-editor.yellowbush-aeda037d.eastus.azurecontainerapps.io/healthz
   ```

3. Or use the PowerShell diagnostics:
   ```powershell
   Import-Module ./scripts/AITriad/AITriad.psm1
   Invoke-TaxEditorSmokeTest -Detailed
   ```

4. Spot-check core flows in browser:
   - Root URL renders (sign-in page or anonymous read-only)
   - Taxonomy tree loads, node detail opens
   - Debate tab loads
   - Sync save-bar shows status
   - Conflict badge degrades gracefully when no conflicts exist

5. Scan flight-recorder logs for startup errors:
   ```bash
   az containerapp logs show --name taxonomy-editor -g ai-triad --type console --tail 50
   ```

## Rollback

**Gated one-command rollback (t/266).** Every prod deploy prints the previous revision's name and this command in its run's job summary ("Rollback target"), so no lookup is needed. After AC2 passes and a 15-minute green soak, the `retire-previous-revision` job **deactivates** the previous revision, because an active 0%-traffic rollback target was found holding a replica for hours (t/264, t/266#4). Roll back with:

```bash
./operations/devops/Invoke-GatedRollback.ps1 -RevisionName <previous-revision>
```

It activates the revision, waits until it is **Provisioned** and **healthy + `/readyz` warm on its own FQDN** (the deploy's own pre-shift standard), and only then shifts 100% traffic and verifies weight 100 + `/health`. If the revision fails to provision, stays cold, or reports a definitive `/readyz` failure, it **refuses and shifts nothing** (exit 1). Never shift traffic onto a just-activated revision by hand without that wait: a cold or still-provisioning revision at 100% is an outage. Activating a still-active revision is a no-op, so the same command works whether or not it was retired. **Measured (staging drill, 2026-11-11, `-MeasureOnly`, t/266):** activate → Provisioned in 4.8–6.5s, and activate → healthy + `/readyz` warm in **45–47s** (2 samples, staging-295ad67 and staging-e326e9a, 0.25 vCPU). Budget **about 1–2 minutes** end to end, including the traffic shift and verification. Prod (1.5 vCPU) should warm no slower, but hasn't been drilled. The script's own timeouts are 300s to provision and 420s to warm, after which it refuses.

**Manual fallback** (only if the script itself can't run, e.g. no checkout at hand). Do the same steps by hand, and **don't shift until `/readyz` says ready**:

```bash
az containerapp revision activate --name taxonomy-editor -g ai-triad --revision <previous-revision>
FQDN=$(az containerapp revision show --name taxonomy-editor -g ai-triad --revision <previous-revision> --query properties.fqdn -o tsv)
# repeat until it returns {"status":"ready",...} with HTTP 200 (about 45s on staging); a {"status":"failed"} means STOP, don't shift
curl -s -w ' %{http_code}\n' "https://$FQDN/readyz"
az containerapp ingress traffic set --name taxonomy-editor -g ai-triad --revision-weight "<previous-revision>=100"
```

A just-activated revision can read `Stopped` for a few polls; the script treats that as transient until its timeout. Only `Failed` refuses at once.

Then deactivate the broken revision (step 3 below).

**When the soak fails:** the previous revision is **not** retired (it stays active), known-good is **not** moved to the new image, and an ops-alert issue (`prod-soak-alert`) is opened. The run itself stays green (CD and the known-good liveness check read successful runs only); the alert is the signal. Decide whether to roll back with the command above.

**Cancelling `retire-previous-revision` is safe.** It only ever deactivates the previous revision after a green soak; cancelling it leaves the previous revision active (today's pre-t/266 state), frees the deploy queue (the run holds the `deploy-production` concurrency group and makes `deploy-staging.yml` wait), and skips known-good tagging for that run.

If post-deploy issues are found after traffic shift and the job summary isn't at hand:

1. List revisions and identify the previous good one:
   ```bash
   az containerapp revision list --name taxonomy-editor -g ai-triad \
     --query "[?properties.active].{name:name, traffic:properties.trafficWeight, created:properties.createdTime}" -o table
   ```

2. Shift traffic back to the previous revision:
   ```bash
   az containerapp ingress traffic set --name taxonomy-editor -g ai-triad \
     --revision-weight "<previous-revision>=100"
   ```

3. Deactivate the broken revision:
   ```bash
   az containerapp revision deactivate --name taxonomy-editor -g ai-triad \
     --revision "<broken-revision>"
   ```

The deploy workflow handles this automatically when health checks or acceptance tests fail. Manual rollback is only needed for issues discovered after the workflow completes.

**Rollback-anchor durability (t/3679 + t/3756).** A rollback target is only valid while its image is **tagged** or within the untagged-retention window. `ghcr-cleanup.yml` deletes **untagged** images older than 30 days (keeping the 5 most-recent untagged). Since deploy-by-digest (t/3679) makes `container.yml` push a **permanent `sha-<commit>` tag** for every built image, every deploy-pinnable image now stays **tagged → preserved**, so its digest remains pullable as a rollback target indefinitely — this is the going-forward fix. **Caveat for images built before t/3679 landed:** those were only ever tagged `:latest`, so once `:latest` moved past them they went untagged and prune at ~30 days. To roll back to a pre-t/3679 image, first confirm it still exists (`gh api orgs/ai-rosetta-stone/packages/container/taxonomy-editor/versions`) before relying on it; if you need a specific old digest preserved, tag it durably (`docker buildx imagetools create --tag ghcr.io/ai-rosetta-stone/taxonomy-editor:rollback-<date> <digest-ref>`). To forward-deploy a known-good digest directly, see the recovery path in [digest-pin-upgrade.md](digest-pin-upgrade.md).

## Deploy Hold

**Lifted.** The 2026-07-04 hold (below) was superseded by subsequent authorized deploys (revisions `taxonomy-editor--anonpull` on 2026-07-05, `taxonomy-editor--deploy-d6a05b2-9294` on 2026-07-07) — this note just wasn't updated at the time. No hold is in effect as of 2026-07-07; deploys proceed under normal owner-request authorization.

**2026-07-04 — Owner decision (historical, superseded above): NO production deploy until explicitly authorized.** Current prod is stable on ca8e7428 (July 1 code) against the migrated data. The cc→sit migration (t/1308) landed in the data repo but the code repo has accumulated significant changes (quality gates, doc-accuracy gates, dependency patches, cc→sit code-side tightening). Risk assessment deferred a deploy despite green CI.

## Alerts & Monitoring

### Azure Monitor Alerts (Bicep-managed)

All alerts route to the `ag-aitriad-restart-alert` action group, which emails `ALERT_EMAIL` (GitHub Actions variable). **If `ALERT_EMAIL` is not set, all alerts evaluate but notify nobody** — this was the root cause of the 2026-07-05 outage going undetected.

| Alert | Severity | Trigger | Window |
|-------|----------|---------|--------|
| `alert-image-pull-failure` | 0 (Critical) | Any `ImagePullBackOff` event | 5min eval / 10min |
| `alert-restart-loop` | 1 (Error) | 5+ `ContainerBackOff`/`StoppingContainer`/`ImagePullBackOff` in window | 5min / 10min |
| `alert-github-api` | 1 (Error) | Rate limit remaining < 1,000, a 429 or degraded rate limit, more than 15 API errors, or a 403 refusal. The `Fault` column says which | 15min / 15min |
| `alert-cache-degraded` | 2 (Warning) | 50+ cache misses | 5min / 5min |
| `alert-fallback-active` | 1 (Error) | A `storage.fallback` log line: the GitHub backend failed to initialise (no fallback copy is served; see `github-outage.md`) | 15min / 15min |
| `alert-paid-fallback-overflow` | 2 (Warning) | Paid Gemini fallback key served a request (free pool exhausted → billable overflow; expect ~0) | 15min / 60min |
| `alert-branch-divergence` | 3 (Info) | Session branch 10+ commits behind | 15min / 15min |
| `alert-stuck-revision-replica` | 2 (Warning) | A prod revision logged its heartbeat in 50+ of 60 minutes with **zero** requests: a replica that never scaled to zero (t/264, t/266). Usually the 0%-traffic previous revision; deactivate it, or roll back with `Invoke-GatedRollback.ps1` if it's the serving one. Mutes 6h | 15min / 60min |
| `alert-replica-hours-24h` | 2 (Warning) | Over 16 replica-hours (about 24 billed vCPU-h) in 24h, summed across revisions from the heartbeat. The budget is 48 vCPU-h/day (t/260). Mutes 12h | 60min / 24h |

### External Availability Probe (GitHub Actions)

`health-monitor.yml` runs every 30 minutes (t/1981), checking `/health`, `/healthz`, and `/api/data/available`. 3/3 consecutive failures create a GitHub issue with label `health-alert`. Recovery auto-closes the issue. This catches connection timeouts (the 2026-07-05 outage signature — curl returns "000" on timeout).

**Owner action:** watch the repository for issues with the `health-alert` label to receive email notifications.

### Response Steps

1. **ImagePullBackOff alert:** Check GHCR package visibility (`ghcr.io/ai-rosetta-stone/taxonomy-editor` must be public). Verify `registries` is empty on the container app (`az containerapp show --name taxonomy-editor -g ai-triad --query 'properties.configuration.registries'`). If a credential was re-added, remove it and create a new revision.
2. **Restart loop alert:** Check container logs (`az containerapp logs show --name taxonomy-editor -g ai-triad --type console`). May indicate app crash, OOM, or bad deploy. Rollback to previous revision if needed.
3. **Health check issue:** Run `Invoke-TaxEditorSmokeTest -Detailed` for full diagnosis. Check Azure status page for platform outages.

## Registry Auth (GHCR)

**`ghcr.io/ai-rosetta-stone/taxonomy-editor` must remain a public package.** Anonymous pulls are the production auth mode — no registry credentials are configured on the container apps. A visibility flip on the GHCR package = outage.

If the image ever needs to go private, design around **ACR + managed identity**. Do not rotate or re-add a PAT — PATs rot, and the 2026-07-05 outage (expired GHCR PAT → ImagePullBackOff on every replica recycle) is the proof.

**Snapshot semantics:** ACA bakes registry credentials into the **revision snapshot at revision-creation time**. Changing app-level registry config (adding, removing, or updating credentials) does NOT affect existing revisions — restarts of a pre-existing revision still pull with whatever credential was frozen in its snapshot. To apply a registry config change, you must create a **new revision** (revision copy). `az containerapp registry remove` exits 0 even when ARM rejects the change (409 ContainerAppRegistryInUse) — always read back `properties.configuration.registries` to verify.

## Known Issues

- **Duplicate dispatch**: `gh workflow run` occasionally emits two `workflow_dispatch` events. The deploy workflow has `cancel-in-progress: false`, so a duplicate is queued behind the running one, not cancelled. If you see a failed run alongside a successful one for the same commit, check both before investigating.
- **AlertsManagement RP warnings**: Bicep may emit stderr warnings about the AlertsManagement resource provider. These don't affect deployment (`failOnStdErr: false` is set).
