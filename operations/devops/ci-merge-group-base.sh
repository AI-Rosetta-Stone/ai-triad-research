#!/usr/bin/env bash
# t/876 (INCIDENT): the base for a merge_group run's scope is MAIN'S TIP, not merge_group.base_sha.
#   ci-merge-group-base.sh <head_sha> <entry_base_sha>
# Writes `base=<sha>` to $GITHUB_OUTPUT (stdout if unset); `base=` (EMPTY) on any failure.
#
# Why: for every queue entry after the first, merge_group.base_sha is the PREVIOUS ENTRY's commit, so
# base_sha..head_sha is that entry's own diff. On 2026-11-30 #5687 (queued behind #5647) diffed only its own
# 19 files, skipped test-powershell, went green, and HEADGREEN merged #5647, whose own run was red.
# merge-base(head_sha, origin/main) is main's tip when the group was built (or later, if earlier entries have
# landed since), so the diff covers every queued entry that is not on main yet.
#
# Fail-safe: an EMPTY base makes ci-merge-group-scope.sh choose the FULL suite with a WARN (its "SHA missing"
# arm), so any failure here can only run MORE jobs, never fewer.
set -uo pipefail

out=${GITHUB_OUTPUT:-/dev/stdout}
head=${1:-} entry=${2:-}

emit() { # <base> <message> [warn]
  echo "base=$1" >>"$out"
  if [ "${3:-}" = warn ]; then echo "::warning::t/876 merge_group base: $2"; else echo "t/876 merge_group base: $2"; fi
  exit 0
}

[[ $head =~ ^[0-9a-f]{40}$ ]] || emit "" "head SHA missing or malformed ('$head'); base left empty, so the FULL suite runs" warn
# Refresh main explicitly: the checkout's refs may predate a merge that landed while the group was building.
if ! err=$(git fetch --quiet --no-tags origin +refs/heads/main:refs/remotes/origin/main 2>&1); then
  emit "" "git fetch of main failed ($(printf '%s' "$err" | tr '\n' ' ' | head -c 200)); base left empty, so the FULL suite runs" warn
fi
if ! base=$(git merge-base "$head" refs/remotes/origin/main 2>&1) || ! [[ $base =~ ^[0-9a-f]{40}$ ]]; then
  emit "" "git merge-base $head origin/main failed ($(printf '%s' "$base" | tr '\n' ' ' | head -c 200)); base left empty, so the FULL suite runs" warn
fi
if [ "$base" = "$head" ]; then
  emit "" "merge-base equals head ($head is already on main); base left empty, so the FULL suite runs" warn
fi
if [ -n "$entry" ] && [ "$entry" != "$base" ]; then
  emit "$base" "main's tip $base (this entry's merge_group.base_sha $entry is an earlier queue entry; the scope covers it too)"
fi
emit "$base" "main's tip $base"
