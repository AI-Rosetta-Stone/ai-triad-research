# Runbook: GitHub Outage

**Trigger:** `alert-fallback-active` fires (a `storage.fallback` log line in the last 15 minutes).

**What this alert means.** `storage.fallback` is logged when the GitHub backend FAILED TO INITIALISE (`server.ts:1359-1373`: GitHub unreachable or no credentials at start). It does NOT mean a fallback copy is being served: **there is no fallback.** The image's `fallback-data/` snapshot is copied in by the Dockerfile and nothing reads it, and no "offline mode" banner exists (t/2547#2, TL ruling p/471#270). Whether to build an outage fallback is a PI product decision, not yet made.

## What users get today
- **Warm replica** (disk cache already holds the data): serves what the cache holds. A cache miss returns nothing, or an error for a strict read. Writes are refused. There is no banner saying so.
- **Cold replica** (new revision, scale-from-zero, restart; the production cache is ephemeral on purpose, about one cold start an hour): `initialize` fails, `storage.fallback` is logged, and **no topic data is served until GitHub returns.** The alert is this case.

## Symptoms
- `/health` `storage.fallbackActive: true` means the GitHub **circuit breaker is open** (`routes/meta.ts:354`), not that a fallback is serving.
- Flight recorder / console logs show `storage.fallback` (init failed) or `github.api.*` errors.

## Steps

1. **Verify GitHub status:** https://www.githubstatus.com/
2. **Find out which case it is:** `curl .../health | jq '.storage, .github.circuitState'`, and read the revision logs for `storage.fallback`. A `storage.fallback` line on that replica means it failed to initialise: it is cold and serves no topic data. A circuit open without that line is a warm replica serving its cache.
3. **Do not restart or redeploy replicas during the outage.** A restart empties the cache and turns a warm replica into a cold one that serves nothing. Do not cut a release until GitHub is back.
4. **Recovery:** the circuit breaker probes every 30 s growing to 5 min (exponential backoff) and closes when GitHub answers. A replica that logged `storage.fallback` at start is not shown to retry initialisation (read only `server.ts:1340-1376`, which has no retry): after GitHub is back, check its logs and `/health`, and restart that revision if it still serves no topic data.
5. **If prolonged (over 1 hour):** tell users there is an outage and that topic data is unavailable or read-only. There is no automatic banner.
6. **After recovery:** check that `github.api.response` events resume, `/health` shows `circuitState: closed`, and a topic page loads.

## Prevention
- Daily image builds do NOT help an outage: the baked snapshot is unread. Do not rely on image freshness.
- The circuit breaker with adaptive half-open probing keeps recovery fast once GitHub returns.
- The gap (GitHub outage plus cold start leaves the site with no data) is open as a PI decision (Platform Architect, t/2547).
