# Runbook: GitHub Outage

**Trigger:** `alert-fallback-active` fires (a `storage.fallback` log line in the last 15 minutes), or users report that topic data is missing while GitHub is down.

**There is no fallback copy and no banner.** The image's `fallback-data/` snapshot is copied in by the Dockerfile and nothing reads it, and no "offline mode" banner exists (t/2547#2, TL ruling p/471#270). There is none and none is planned (PI decision D-208, t/2548#7). `alert-fallback-active` does not mean "a fallback is serving".

## What users get today
- **Warm replica** (its cache already holds the data): serves what the cache holds. A cache miss returns nothing, or an error for a strict read. Writes are refused. Nothing tells the user.
- **Cold replica** (new revision, scale-from-zero, restart; the production cache lives in the container and is empty on a new replica, about one cold start an hour): serves no topic data until GitHub returns.

## Three start failures (t/2548#2, t/2551): tell them apart by the log line
1. **`github.api.error: initialize data load failed`**: a GitHub token WAS available and GitHub answered with a failure (nothing threw). The replica **retries the full load every 60 seconds by itself**, logs `storage.init.recovered` when it works, and `/healthz` reports 503 until then. **Wait. A restart does not help.** This line does not fire `alert-fallback-active`.
2. **`storage.fallback: no GitHub credentials available — running in fallback mode`**: the start returned before the load and before polling began (`githubAPIBackend.ts:441-454`; polling starts only at `:494`). **This is the likely line when a cold replica starts while GitHub's API is fully unreachable**: in hosted mode a failed GitHub App token mint is absorbed into "no credentials" (`githubAppAuth.ts:579`). Neither production nor staging has a `GITHUB_TOKEN` fallback deployed (env names read 12-17: only the GitHub App settings are set), so there is no second path. **This replica does NOT recover by itself** (ServerStorage, t/2551#4): no polling, no poll lease, readiness stays `loading`. **Restart it once GitHub is reachable**, then confirm `/healthz` and `/health`. ServerStorage is fixing this in a separate T2 PR; until that fix is deployed, the restart is required. This line fires `alert-fallback-active`.
   - **Production (one replica, no lease; `MAX_REPLICAS` is 1):** the replica can report healthy again once GitHub is back and still be wrong. It becomes ready through a lazy listing and never starts polling, so it serves data that does not update. **A green `/healthz` is not recovery for this replica: restart it once GitHub is reachable.**
   - **Staging (two replicas, a lease):** the same start stays 503, or serves the cached manifest's old commit.
   - This account is from reading the code (`config.ts:617-620`, t/2551#4); `readFile` on an empty tree was not traced, and a staging rehearsal of the fix shows the production arm only with `MAX_REPLICAS=1`.
3. **`storage.fallback: GitHubAPIBackend initialization failed`**: `initialize` THREW. No retry; stays failed until restarted. **Restart that revision once, after GitHub is reachable.** This line also fires `alert-fallback-active`.

## Steps

1. **Verify GitHub status:** https://www.githubstatus.com/
2. **Which case is it?** Read the revision's console logs for the three lines above, and `curl .../health | jq '.storage, .github.circuitState'`. `storage.fallbackActive: true` only means the GitHub circuit breaker is open (`routes/meta.ts:354`); it is not a fallback serving.
3. **Never restart or redeploy a SERVING replica during the outage, in either environment.** In production the cache is in the container, so a restart empties it and turns a warm replica into one that serves nothing. On staging the cache sits on a share and survives, but the start still fails: the head commit cannot be read and the cached manifest is not accepted (`githubAPIBackend.ts:458-460`). Do not cut a release until GitHub is back.
4. **Recovery:** the circuit breaker probes every 30 s growing to 5 min (exponential backoff) and closes when GitHub answers. Case 1 replicas become ready by themselves within about a minute of that; case 2 and 3 replicas need the one restart, after GitHub is reachable.
5. **If prolonged (over 1 hour):** tell users there is an outage and that topic data is unavailable or read-only. There is no automatic banner.
6. **After recovery:** check that `github.api.response` events resume, `/health` shows `circuitState: closed`, `/healthz` is 200 on every replica, and a topic page loads.

## Prevention and gaps
- Daily image builds do NOT help an outage: the baked snapshot is unread. Do not rely on image freshness.
- **`alert-fallback-active` also fires on lines that are NOT an outage:** `storage.fallback: writeFile(<path>) had no baseSha — using the cache-derived SHA` and `storage.fallback: writeFile(<path>) overlay write had no baseSha — no precondition` (`githubAPIBackend.ts:1364`, `:4795`) are writes made without a known base version. Read the line before treating the alert as a GitHub outage: a `writeFile` line with GitHub healthy is not cases 1 to 3 (check `/health` `github.circuitState` and the revision's `github.api.error` lines first). The other `storage.fallback` events in that file (disk cache write-through failed, `:2928`, `:2975`) go to the flight recorder with a different log text and are not what the alert query matches; that is read from the code, not observed.
- `alert-fallback-active` covers cases 2 and 3 but not case 1 (it logs `github.api.error`, which self-heals). An alert for case 1 is not built.
- A GitHub outage plus a cold start leaves the site with no data. That is accepted: no outage fallback will be built (PI decision D-208, t/2548#7).
- `refreshRepoVisibility` cannot throw at start (it catches and logs at INFO, `githubAPIBackend.ts:3111-3140`; Platform Architect). A case 2 replica not recovering is being fixed (ServerStorage, t/2551#4); remove the restart requirement from case 2 only after that fix is deployed.
