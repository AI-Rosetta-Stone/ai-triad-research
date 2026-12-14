#!/usr/bin/env bash
# t/4586 (DevOps follow-up AC): alert when prod's GitHub App installation quota drops
# under 10% remaining -- the exact quota t/4584 showed can be silently exhausted by
# concurrent cold boots, now visible via the server's public /health endpoint
# (githubRateLimitRemaining / githubRateLimitResetsAt, landed in t/4586#2/#3/#4).
#
# GitHub App installation tokens get a 5000/hour budget, so 10% = 500 remaining
# (overridable via the 2nd arg for testing against a different assumed ceiling).
#
# Usage: check-github-rate-limit.sh <health_url> [limit_ceiling]
#        check-github-rate-limit.sh --file <path|-> [limit_ceiling]   (t/1981: evaluate a /health body
#                                                                      already fetched; makes NO request)
# Prints a JSON object: {"shouldAlert": bool, "kind": "...", "remaining": n, "resetsAt": "...", "percent": n}
# Exits 0 always (alerts, never fails closed/open).
set -uo pipefail

FILE_MODE=0
HEALTH_URL=""
HEALTH_FILE=""
if [ "${1:-}" = "--file" ]; then
  FILE_MODE=1
  HEALTH_FILE="${2:-}"
  shift 2 2>/dev/null || shift $#
else
  HEALTH_URL="${1:-}"
  shift 1 2>/dev/null || true
fi
# an empty ceiling (a workflow_dispatch input left blank) also means the default
LIMIT_CEILING="${1:-5000}"

# t/4970: prod runs minReplicas:0 (scale-to-zero). A cold start can take longer than a single
# 15s attempt, which was misread as "unreachable" -- a false health-check-failed alarm on every
# check that happened to land on a cold replica (alert #5279, reopening since 2026-11-19; live
# 2026-11-21: first attempt timed out at 20s, the next two returned 200 in under a second).
# Retry up to 3 times with a longer per-attempt timeout and a short backoff; only alert once
# every attempt has failed. Still fail-closed: a genuinely unreachable /health after all
# retries is still health-check-failed, never silently read as "quota healthy".
MAX_ATTEMPTS=3
ATTEMPT_TIMEOUT_SECONDS=45
BACKOFF_SECONDS=5

ATTEMPT=1
BODY=""
if [ "$FILE_MODE" = "1" ]; then
  # t/1981: file mode makes NO request. The health-monitor job already fetched /health once (only
  # when the app was warm and its probe passed) and hands that body in here. A file that is
  # missing, unreadable or empty is the same fail-closed health-check-failed as an unreachable URL.
  if [ "$HEALTH_FILE" = "-" ]; then
    BODY=$(cat 2>/dev/null) || BODY=""
  elif [ -r "$HEALTH_FILE" ]; then
    BODY=$(cat "$HEALTH_FILE" 2>/dev/null) || BODY=""
  fi
  if [ -z "$BODY" ]; then
    echo "WARN: file mode: no /health body in '${HEALTH_FILE}' (missing, unreadable or empty)" >&2
    ATTEMPT=$((MAX_ATTEMPTS + 1))
  fi
else
  while [ "$ATTEMPT" -le "$MAX_ATTEMPTS" ]; do
    if BODY=$(curl -fsS --max-time "$ATTEMPT_TIMEOUT_SECONDS" "$HEALTH_URL" 2>&1); then
      break
    fi
    if [ "$ATTEMPT" -lt "$MAX_ATTEMPTS" ]; then
      echo "WARN: health check attempt ${ATTEMPT}/${MAX_ATTEMPTS} failed (cold start?) -- retrying in ${BACKOFF_SECONDS}s" >&2
      sleep "$BACKOFF_SECONDS"
    fi
    ATTEMPT=$((ATTEMPT + 1))
  done
fi

if [ "$ATTEMPT" -gt "$MAX_ATTEMPTS" ]; then
  echo '{"shouldAlert": true, "kind": "health-check-failed", "remaining": null, "resetsAt": null, "percent": null}'
  exit 0
fi

REMAINING=$(echo "$BODY" | jq -r '.githubRateLimitRemaining // empty')
RESETS_AT=$(echo "$BODY" | jq -r '.githubRateLimitResetsAt // empty')

# A field genuinely absent from /health (not yet deployed, or server-side regression)
# is its own distinct alert -- never silently read as "healthy", same discipline as
# t/4567's liveness-check-failed class.
if [ -z "$REMAINING" ]; then
  echo '{"shouldAlert": true, "kind": "field-missing", "remaining": null, "resetsAt": null, "percent": null}'
  exit 0
fi

PERCENT=$(( REMAINING * 100 / LIMIT_CEILING ))

if [ "$PERCENT" -lt 10 ]; then
  jq -nc --argjson remaining "$REMAINING" --arg resetsAt "$RESETS_AT" --argjson percent "$PERCENT" \
    '{shouldAlert: true, kind: "quota-low", remaining: $remaining, resetsAt: $resetsAt, percent: $percent}'
else
  jq -nc --argjson remaining "$REMAINING" --arg resetsAt "$RESETS_AT" --argjson percent "$PERCENT" \
    '{shouldAlert: false, kind: "healthy", remaining: $remaining, resetsAt: $resetsAt, percent: $percent}'
fi
