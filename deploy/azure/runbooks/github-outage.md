# Runbook: GitHub Outage

**Trigger:** `alert-fallback-active` fires (a `storage.fallback` log line in the last 15 minutes), or users report that topic data is missing while GitHub is down.

**There is no fallback copy and no banner.** The image's `fallback-data/` snapshot is copied in by the Dockerfile and nothing reads it, and no "offline mode" banner exists (t/2547#2, TL ruling p/471#270). Whether to build an outage fallback is a PI product decision, not yet made. `alert-fallback-active` does not mean "a fallback is serving".

## What users get today
- **Warm replica** (its cache already holds the data): serves what the cache holds. A cache miss returns nothing, or an error for a strict read. Writes are refused. Nothing tells the user.
- **Cold replica** (new revision, scale-from-zero, restart; the production cache lives in the container and is empty on a new replica, about one cold start an hour): serves no topic data until GitHub returns.

## Two different start failures (t/2548#2): tell them apart by the log line
1. **`github.api.error: initialize data load failed`** (the ordinary outage: GitHub answers with a failure, nothing throws). The replica **retries the full load every 60 seconds by itself**, logs `storage.init.recovered` when it works, and `/healthz` reports 503 until then. **Wait. Do not restart: a restart does not help.** This line does not fire `alert-fallback-active`.
2. **`storage.fallback: GitHubAPIBackend initialization failed`** (`initialize` THREW, or no GitHub credentials). This replica does NO retry and stays failed until restarted. This is the line `alert-fallback-active` matches. **Once GitHub is reachable again, restart that revision once** and confirm `/healthz`.

## Steps

1. **Verify GitHub status:** https://www.githubstatus.com/
2. **Which case is it?** Read the revision's console logs for the two lines above, and `curl .../health | jq '.storage, .github.circuitState'`. `storage.fallbackActive: true` only means the GitHub circuit breaker is open (`routes/meta.ts:354`); it is not a fallback serving.
3. **Never restart or redeploy a SERVING replica during the outage, in either environment.** In production the cache is in the container, so a restart empties it and turns a warm replica into one that serves nothing. On staging the cache sits on a share and survives, but the start still fails: the head commit cannot be read and the cached manifest is not accepted (`githubAPIBackend.ts:458-460`). Do not cut a release until GitHub is back.
4. **Recovery:** the circuit breaker probes every 30 s growing to 5 min (exponential backoff) and closes when GitHub answers. Case 1 replicas become ready by themselves within about a minute of that; case 2 replicas need the one restart in the list above.
5. **If prolonged (over 1 hour):** tell users there is an outage and that topic data is unavailable or read-only. There is no automatic banner.
6. **After recovery:** check that `github.api.response` events resume, `/health` shows `circuitState: closed`, `/healthz` is 200 on every replica, and a topic page loads.

## Prevention and gaps
- Daily image builds do NOT help an outage: the baked snapshot is unread. Do not rely on image freshness.
- `alert-fallback-active` misses the ordinary outage (case 1 logs `github.api.error`, not `storage.fallback`). An alert for it is not built.
- The gap (a GitHub outage plus a cold start leaves the site with no data) is a PI decision (Platform Architect, t/2547, t/2548).
- Not yet read: whether `refreshRepoVisibility` at start can throw during an outage; if it can, an ordinary outage lands on the no-retry path (case 2). Asked of ServerStorage.
