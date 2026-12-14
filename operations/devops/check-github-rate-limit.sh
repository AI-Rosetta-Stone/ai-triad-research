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
# kinds: healthy | quota-low | health-check-failed | field-missing | field-invalid (t/1981). A bad limit_ceiling exits 2 with nothing on stdout.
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

# Security p/131#427 (t/1981): bash arithmetic evaluates the CONTENT of a variable as an expression, so a value like a[$(cmd)]
# from a /health body (or a ceiling argument) would run a command on the runner. Nothing from the body or the arguments reaches
# arithmetic, jq --argjson or the alert text before it has matched a strict pattern: plain decimal digits, no leading zero
# (bash reads 010 as octal), at most 15 of them (fits a 64-bit integer after * 100). The ceiling must also be >= 1 (no divide by zero).
readonly RE_COUNT='^(0|[1-9][0-9]{0,14})$'
readonly RE_CEILING='^[1-9][0-9]{0,14}$'
readonly RE_ISO_TIME='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$'
if ! [[ "$LIMIT_CEILING" =~ $RE_CEILING ]]; then
  echo "ERROR: limit_ceiling must be a whole number of at least 1 (plain digits, no sign, no leading zero, at most 15 digits); refusing to run" >&2
  exit 2
fi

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

# A value that is present but is not a plain count (a string, a float, a negative number, an expression) is its own alert kind,
# never "healthy" and never evaluated.
if ! [[ "$REMAINING" =~ $RE_COUNT ]]; then
  echo '{"shouldAlert": true, "kind": "field-invalid", "remaining": null, "resetsAt": null, "percent": null}'
  exit 0
fi
# The reset time only ever reaches the alert text; one that is not an ISO-8601 timestamp is dropped (WARN), the quota verdict stands.
if [ -n "$RESETS_AT" ] && ! [[ "$RESETS_AT" =~ $RE_ISO_TIME ]]; then
  echo "WARN: githubRateLimitResetsAt is not an ISO-8601 timestamp; left out of the alert" >&2
  RESETS_AT=""
fi

PERCENT=$(( REMAINING * 100 / LIMIT_CEILING ))

if [ "$PERCENT" -lt 10 ]; then
  jq -nc --argjson remaining "$REMAINING" --arg resetsAt "$RESETS_AT" --argjson percent "$PERCENT" \
    '{shouldAlert: true, kind: "quota-low", remaining: $remaining, resetsAt: $resetsAt, percent: $percent}'
else
  jq -nc --argjson remaining "$REMAINING" --arg resetsAt "$RESETS_AT" --argjson percent "$PERCENT" \
    '{shouldAlert: false, kind: "healthy", remaining: $remaining, resetsAt: $resetsAt, percent: $percent}'
fi
