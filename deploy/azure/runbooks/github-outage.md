# Runbook: GitHub Outage

**Trigger:** `alert-fallback-active` fires (a `storage.fallback` log line in the last 15 minutes), or users report that topic data is missing while GitHub is down.

**There is no fallback copy and no banner.** The image's `fallback-data/` snapshot is copied in by the Dockerfile and nothing reads it, and no "offline mode" banner exists (t/2547#2, TL ruling p/471#270). There is none and none is planned (PI decision D-208, t/2548#7). `alert-fallback-active` does not mean "a fallback is serving".

## What users get today
- **Warm replica** (its cache already holds the data): serves what the cache holds. A cache miss returns nothing, or an error for a strict read. Writes are refused. Nothing tells the user.
- **Cold replica** (new revision, scale-from-zero, restart; the production cache lives in the container and is empty on a new replica, about one cold start an hour): serves no topic data until GitHub returns.

## Three start failures (t/2548#2, t/2551): tell them apart by the log line
1. **`github.api.error: initialize data load failed`**: a GitHub token WAS available and GitHub answered with a failure (nothing threw). The replica **retries the full load every 60 seconds by itself**, logs `storage.init.recovered` when it works, and `/healthz` reports 503 until then. **Wait. A restart does not help.** This line does not fire `alert-fallback-active`.
2. **`storage.fallback: no GitHub credentials available — running in fallback mode`**: the start found no credentials (in hosted mode a failed GitHub App token mint is absorbed into "no credentials", `githubAppAuth.ts:579`), which is the likely line when a cold replica starts while GitHub's API is fully unreachable. **From release 2c37ccbb1 (PR #7847, t/2551) this replica recovers by itself:** it starts the same 60-second recovery as case 1, re-mints a token on each poll, and becomes ready by itself once GitHub is back (`storage.init.recovered`). **Wait. Do not restart.** This line fires `alert-fallback-active`, which in this case is an early notice, not an instruction to restart.
   - **What was and was not seen:** on staging (build 7b5ae4200, 2026-12-18) with the token mint made to fail at start, `/healthz` and `/readyz` reported `failed` (not ready, not `warming`) and the re-mint loop ran about every 60 seconds (three attempts, t/2551#21); a start with the working mint was healthy and served data. The step from "mint works again" to "replica ready" on the SAME replica was NOT rehearsed (that needed a vault role that can also read secret values, refused, t/2551#21); it rests on ServerStorage's unit test. If a replica that logged this line is still not ready 10 minutes after GitHub is back, restart it once and say so on t/2551.
   - **Before that release** (older revisions) this case did NOT recover: no polling, no lease, and on production's single replica a green `/healthz` could be wrong. That is no longer the behaviour of the deployed build.
3. **`storage.fallback: GitHubAPIBackend initialization failed`**: `initialize` THREW. No retry; stays failed until restarted. **Restart that revision once, after GitHub is reachable.** This line also fires `alert-fallback-active`.

## Steps

1. **Verify GitHub status:** https://www.githubstatus.com/
2. **Which case is it?** Read the revision's console logs for the three lines above, and `curl .../health | jq '.storage, .github.circuitState'`. `storage.fallbackActive: true` only means the GitHub circuit breaker is open (`routes/meta.ts:354`); it is not a fallback serving.
3. **Never restart or redeploy a SERVING replica during the outage, in either environment.** In production the cache is in the container, so a restart empties it and turns a warm replica into one that serves nothing. On staging the cache sits on a share and survives, but the start still fails: the head commit cannot be read and the cached manifest is not accepted (`githubAPIBackend.ts:458-460`). Do not cut a release until GitHub is back.
4. **Recovery:** the circuit breaker probes every 30 s growing to 5 min (exponential backoff) and closes when GitHub answers. Case 1 and case 2 replicas become ready by themselves within about a minute of that (case 2 since release 2c37ccbb1; see the not-rehearsed note above); case 3 replicas need the one restart, after GitHub is reachable.
5. **If prolonged (over 1 hour):** tell users there is an outage and that topic data is unavailable or read-only. There is no automatic banner.
6. **After recovery:** check that `github.api.response` events resume, `/health` shows `circuitState: closed`, `/healthz` is 200 on every replica, and a topic page loads.

## Prevention and gaps
- Daily image builds do NOT help an outage: the baked snapshot is unread. Do not rely on image freshness.
- **`alert-fallback-active` also fires on lines that are NOT an outage:** `storage.fallback: writeFile(<path>) had no baseSha — using the cache-derived SHA` and `storage.fallback: writeFile(<path>) overlay write had no baseSha — no precondition` (`githubAPIBackend.ts:1364`, `:4795`) are writes made without a known base version. Read the line before treating the alert as a GitHub outage: a `writeFile` line with GitHub healthy is not cases 1 to 3 (check `/health` `github.circuitState` and the revision's `github.api.error` lines first). The other `storage.fallback` events in that file (disk cache write-through failed, `:2928`, `:2975`) go to the flight recorder with a different log text and are not what the alert query matches; that is read from the code, not observed.
- `alert-fallback-active` covers cases 2 and 3 but not case 1 (it logs `github.api.error`, which self-heals). An alert for case 1 is not built.
- A GitHub outage plus a cold start leaves the site with no data. That is accepted: no outage fallback will be built (PI decision D-208, t/2548#7).
- `refreshRepoVisibility` cannot throw at start (it catches and logs at INFO, `githubAPIBackend.ts:3111-3140`; Platform Architect). The case 2 recovery fix (ServerStorage, t/2551, #7847) is deployed from release 2c37ccbb1.
