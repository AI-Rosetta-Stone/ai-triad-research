#!/bin/sh
# sweep-landed-worktrees.sh — remove linked worktrees whose branch has landed.
#
# WHY: land-from-worktree step 8 (`git worktree remove`) is a manual step that agents skip after
# their PR merges, so merged worktrees accumulate (509 at last count). This sweep automates it.
# PI rule (t/9, p/4#32, 2026-11-25): remove your worktree when its PR merges. TL (p/12#242): enforce it
# for a worktree whose branch has merged AND whose tree is clean; WARN and skip otherwise; never force.
#
# A worktree is removed ONLY when ALL of:
#   - it is not the main checkout, not locked, and has a branch (detached worktrees are left alone);
#   - it is not kept: not listed in worktree-keep.json and without a .keep-worktree marker (t/3549, worktree-keep.mjs). If the list
#     cannot be read, NOTHING is removed and the run does not report itself complete;
#   - its branch has MERGED: its PR's state is MERGED, and HEAD is that PR's head SHA or an ancestor of it
#     (so every local commit is in the merged PR). A PR is required, and HEAD-on-origin/main is NOT
#     enough: a fresh worktree cut from main, or a reused branch name reset to main, must never be swept;
#   - its working tree is clean: no modified, staged or untracked (non-ignored) files. A merged worktree
#     that is NOT clean is skipped with a WARN naming it and the counts, so its owner can act; it is
#     never removed with --force, and `git worktree remove` without --force refuses dirty trees anyway;
#   - it holds nothing `git worktree remove` would silently delete: no nested worktree or repo below its
#     root, and no ignored file outside the cache allowlist (node_modules, dist, out, build, coverage,
#     .tsbuildinfo, .pytest_cache, __pycache__, .gate-telemetry, release). Otherwise WARN and skip (SO p/44#123);
#   - no file in it (outside node_modules and .git) was modified in the last 2 hours, so an agent
#     mid-work is never swept (Security p/278#9).
# Every removal, WARN and skip is logged with its reason. A failed git read or file scan removes nothing.
# The local branch is deleted under the same test. Remote branches are NOT touched here: the repo
# setting delete_branch_on_merge handles new merges.
#
# Usage: sh operations/devops/sweep-landed-worktrees.sh [--dry-run]
# Non-blocking by design (errors logged, exit 0). Every removal, WARN and skip is logged with its reason.
# Test seams: SWEEP_GH overrides the gh command; SWEEP_RECENT_MINUTES overrides the 120-minute idle window; SWEEP_MIN_AGE_HOURS the 24 h age floor; SWEEP_KEEP_FILE the keep list (operations/devops/sweep-landed-worktrees.test.mjs).

DRY=0
[ "$1" = "--dry-run" ] && DRY=1
GH=${SWEEP_GH:-gh}
RECENT_MIN=${SWEEP_RECENT_MINUTES:-120}   # Security p/278#9: no file modified in the last 2 hours
# t/1559 (Lead p/233#724): an AGE FLOOR on top of the 2 h idle window. The idle window alone removed .worktrees/ps-aph2 about 5 h after its owner's last
# push while the owner was still mid-task. A merged, clean worktree is now also kept until ALL of these are older than SWEEP_MIN_AGE_HOURS (default 24):
# the branch tip's commit time, the worktree's creation time (the mtime of its .git file, written once when it is made) and every file in it. A time
# that cannot be read is a skip (fail closed). A value that is not a whole number of hours is ignored in favour of 24.
MIN_AGE_H=${SWEEP_MIN_AGE_HOURS:-24}
case "$MIN_AGE_H" in ''|*[!0-9]*) MIN_AGE_H=24 ;; esac
# t/2986: a TIME BUDGET. On 12-23 the scheduled task's 30 min limit killed a run in the middle of a removal (one worktree half-removed, no record).
# A removal is only STARTED while at least SWEEP_REMOVAL_SECONDS are left of SWEEP_BUDGET_SECONDS; the rest are deferred to the next run.
BUDGET_S=${SWEEP_BUDGET_SECONDS:-1200}
case "$BUDGET_S" in ''|*[!0-9]*) BUDGET_S=1200 ;; esac
RESERVE_S=${SWEEP_REMOVAL_SECONDS:-300}
case "$RESERVE_S" in ''|*[!0-9]*) RESERVE_S=300 ;; esac
START_S=$(date +%s)

# Read before the cd below: "$0" may be relative.
HERE=$(cd "$(dirname "$0")" 2>/dev/null && pwd -P)

ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
cd "$ROOT" || exit 0
MAIN_ROOT=$(cd "$(git rev-parse --git-common-dir)/.." 2>/dev/null && pwd -P)

if ! command -v "$GH" >/dev/null 2>&1; then
  echo "sweep-landed-worktrees: WARN gh not found; skipping sweep (no PR state available)" >&2
  exit 0
fi

git fetch --quiet origin 2>/dev/null

# t/3549: the worktrees their owners asked to keep, one "path<TAB>why" line each, in git's own path form. No list = no removals.
if ! KEPT=$(node "$HERE/worktree-keep.mjs") || [ "$(printf '%s\n' "$KEPT" | tail -n 1)" != "keep-list-read" ]; then
  echo "sweep-landed-worktrees: WARN the keep list could not be read (see the line above); nothing is removed (t/3549)" >&2
  exit 0
fi

git worktree list --porcelain | awk '
  /^worktree /{p=substr($0,10)}
  /^branch /{b[p]=substr($0,8)}
  /^locked/{l[p]=1}
  /^$/{ if (p!="") print p "\t" b[p] "\t" (l[p]?"locked":""); p=""; }
  END{ if (p!="") print p "\t" b[p] "\t" (l[p]?"locked":"") }' |
while IFS="$(printf '	')" read -r path ref locked; do
  [ "$(cd "$path" 2>/dev/null && pwd -P)" = "$MAIN_ROOT" ] && continue   # the shared checkout: never
  skip() { echo "sweep-landed-worktrees: skip $path${branch:+ ($branch)}: $1" >&2; }
  branch=""
  [ -n "$locked" ] && { skip "locked"; continue; }
  by=$(printf '%s\n' "$KEPT" | P="$path" awk -F'\t' '$1 == ENVIRON["P"] { print $2; exit }')
  [ -n "$by" ] && { skip "kept ($by)"; continue; }
  [ -z "$ref" ] && { skip "detached (no branch)"; continue; }
  branch=${ref#refs/heads/}
  [ -d "$path" ] || { skip "folder missing"; continue; }
  # t/2986: a registered worktree with no .git file is HALF-REMOVED. git run inside it walks up to the repo above, so nothing below may run git there.
  if [ ! -e "$path/.git" ]; then
    echo "sweep-landed-worktrees: WARN $path${ref:+ (${ref#refs/heads/})} is half-removed (registered, no .git file; t/2986). git run inside it acts on the repository above it. Left in place for a person to inventory." >&2
    continue
  fi
  head=$(git -C "$path" rev-parse HEAD 2>/dev/null) || { skip "git read failed (rev-parse HEAD); fail closed"; continue; }

  # 1. Has the branch merged? A MERGED PR is required: "HEAD on origin/main" alone would also match a
  #    worktree an agent has just created from main and not yet committed to, which must never be swept.
  pr=$("$GH" pr view "$branch" --json state,headRefOid -q '.state + " " + .headRefOid' 2>/dev/null)
  case "$pr" in
    MERGED*) ;;
    "") skip "no PR (or gh read failed)"; continue ;;
    *) skip "PR ${pr%% *}, not merged"; continue ;;
  esac
  merged_oid=${pr#MERGED }
  if [ "$head" = "$merged_oid" ]; then merged="PR MERGED at its head"
  # HEAD behind the PR head (an ancestor of it): every local commit is in the merged PR. Not "HEAD on
  # origin/main": with squash merges a branch's own commits never reach main, so that test mostly matched a
  # REUSED branch name reset to main, which an old merged PR then wrongly vouched for (Quality p/119#112).
  # A PR head object missing locally fails the test, so nothing is removed (fail closed).
  elif git -C "$path" merge-base --is-ancestor HEAD "$merged_oid" 2>/dev/null; then merged="PR MERGED, HEAD within the PR"
  else
    skip "HEAD $head is neither the PR head $merged_oid nor behind it (a commit not in the merged PR, or a reused branch name)"
    continue
  fi

  # 2. Merged: is the tree clean? (modified/staged, and untracked non-ignored files, counted apart.)
  #    A failed read is never read as clean (Security p/278#9 condition 4: fail closed).
  st=$(git -C "$path" status --porcelain --untracked-files=no 2>/dev/null) || { skip "git read failed (status); fail closed"; continue; }
  ut=$(git -C "$path" ls-files --others --exclude-standard 2>/dev/null) || { skip "git read failed (ls-files); fail closed"; continue; }
  modified=$(printf '%s' "$st" | grep -c . | tr -d ' ')
  untracked=$(printf '%s' "$ut" | grep -c . | tr -d ' ')
  if [ "$modified" != "0" ] || [ "$untracked" != "0" ]; then
    echo "sweep-landed-worktrees: WARN $path ($branch) has merged ($merged) but is not clean: $modified modified/staged, $untracked untracked. Left in place; commit (and push) or discard the changes, never git stash (the stash list is shared across worktrees), then it is removed on the next sweep." >&2
    continue
  fi

  # 2b. Clean by git status is not enough: a non-forced `git worktree remove` still DELETES ignored files,
  #     including a whole nested worktree under an ignored .worktrees/ with its uncommitted WIP (SO t/9,
  #     p/44#123, reproduced). So: (a) skip any worktree that contains another worktree or repo (a .git file
  #     or dir below its root); (b) skip any worktree with ignored files outside the cache allowlist
  #     (rebuildable output only). Both reads fail closed.
  nested=$(find "$path" -name node_modules -prune -o -name .git ! -path "$path/.git" -print -quit 2>/dev/null) \
    || { skip "nested-repo scan failed; fail closed"; continue; }
  if [ -n "$nested" ]; then
    echo "sweep-landed-worktrees: WARN $path ($branch) has merged but contains another worktree or repo (${nested%/.git}). Left in place: removing it would delete that tree's files, ignored or not. Remove the inner one first." >&2
    continue
  fi
  ign=$(git -C "$path" ls-files --others --ignored --exclude-standard --directory 2>/dev/null) \
    || { skip "git read failed (ignored files); fail closed"; continue; }
  # Cache allowlist (SO p/44#123): an entry is rebuildable if ANY path component is one of these names,
  # or it is a *.tsbuildinfo file. One exact path is also rebuildable (t/3544, Debate Engine p/319#85): the debate engine's local threshold tuning, reseeded from the
  # tracked calibration-config.json. Everything else ignored (a .env, .claude/settings.local.json, a
  # scratch dir, a nested .worktrees/) would be lost, so it blocks the removal.
  kept=$(printf '%s\n' "$ign" | awk -F/ '
    NF == 0 || $0 == "" { next }
    $0 == "lib/debate/calibration-config.local.json" { next }
    {
      for (i = 1; i <= NF; i++) {
        c = $i
        if (c == "node_modules" || c == "dist" || c == "out" || c == "build" || c == "coverage" ||
            c == ".tsbuildinfo" || c == ".pytest_cache" || c == "__pycache__" || c == ".gate-telemetry" ||
            c == "release" || c ~ /\.tsbuildinfo$/) next
      }
      print
    }')
  # t/2310 (Lead p/233#1534): git reports an ignored directory COLLAPSED (`poviewer/`) when everything in it is ignored, and the awk above cannot see inside it. A collapsed directory whose ONLY content is
  # node_modules (at any depth: nothing in it lies outside a node_modules directory) is the same rebuildable cache the allowlist already accepts: the leftover of a workspace package that no longer exists.
  # Anything else collapsed (a lib/ holding only build/, a dir with a .env) stays blocking, and an unreadable directory (find fails) stays listed (fail closed).
  kept=$(printf '%s\n' "$kept" | while IFS= read -r entry; do
    [ -z "$entry" ] && continue
    case "$entry" in
      */)
        if outside=$(find "$path/${entry%/}" -mindepth 1 -name node_modules -prune -o -print -quit 2>/dev/null) && [ -z "$outside" ]; then continue; fi ;;
    esac
    printf '%s\n' "$entry"
  done)
  if [ -n "$kept" ]; then
    n_kept=$(printf '%s\n' "$kept" | grep -c . | tr -d ' ')
    first=$(printf '%s\n' "$kept" | head -n 1)
    echo "sweep-landed-worktrees: WARN $path ($branch) has merged but holds $n_kept ignored path(s) outside the cache allowlist (first: $first). Left in place: worktree remove would delete them. Move or delete them, then it is removed on the next sweep." >&2
    continue
  fi

  # 3. Merged and clean: was any file touched recently? An agent mid-work must never be swept
  #    (Security p/278#9 condition 1). node_modules and .git are not work; a failed scan is fail closed.
  recent=$(find "$path" \( -name node_modules -o -name .git \) -prune -o -type f -mmin "-$RECENT_MIN" -print -quit 2>/dev/null) \
    || { skip "file-age scan failed; fail closed"; continue; }
  [ -n "$recent" ] && { skip "a file was modified in the last $RECENT_MIN minutes ($recent)"; continue; }

  # 3b. t/1559: the age floor (see MIN_AGE_H above). Fail closed on any unreadable time.
  if [ "$MIN_AGE_H" -gt 0 ]; then
    floor_s=$(( MIN_AGE_H * 3600 )); now_s=$(date +%s)
    tip_s=$(git -C "$path" log -1 --format=%ct HEAD 2>/dev/null)
    case "$tip_s" in ''|*[!0-9]*) skip "the branch tip's commit time is unreadable; fail closed (age floor, t/1559)"; continue ;; esac
    if [ $(( now_s - tip_s )) -lt "$floor_s" ]; then skip "the branch tip is newer than ${MIN_AGE_H} h ($(( (now_s - tip_s) / 3600 )) h old; age floor, t/1559)"; continue; fi
    born_s=$(stat -c %Y "$path/.git" 2>/dev/null)
    case "$born_s" in ''|*[!0-9]*) skip "the worktree's creation time is unreadable; fail closed (age floor, t/1559)"; continue ;; esac
    if [ $(( now_s - born_s )) -lt "$floor_s" ]; then skip "the worktree is newer than ${MIN_AGE_H} h ($(( (now_s - born_s) / 3600 )) h old; age floor, t/1559)"; continue; fi
    touched=$(find "$path" \( -name node_modules -o -name .git \) -prune -o -type f -mmin "-$(( MIN_AGE_H * 60 ))" -print -quit 2>/dev/null) \
      || { skip "file-age scan failed; fail closed (age floor, t/1559)"; continue; }
    [ -n "$touched" ] && { skip "a file was modified in the last ${MIN_AGE_H} h ($touched; age floor, t/1559)"; continue; }
  fi

  # 4. Merged, clean and idle: remove (never --force) and delete the local branch (never a remote one).
  if [ "$DRY" = 1 ]; then
    echo "sweep-landed-worktrees: WOULD remove $path ($branch, $merged)"
    continue
  fi
  used=$(( $(date +%s) - START_S ))
  if [ $(( used + RESERVE_S )) -gt "$BUDGET_S" ]; then
    skip "deferred to the next run: ${used} s of the ${BUDGET_S} s budget are used and a removal is only started with ${RESERVE_S} s left (t/2986)"
    continue
  fi
  # Printed BEFORE the removal, so a run that is killed mid-removal names the worktree it was in.
  echo "sweep-landed-worktrees: removing $path ($branch)"
  # t/3544: links under node_modules go first, the links only (worktree-links.mjs). git cannot delete a Linux link and leaves junctions behind.
  if ! links=$(node "$HERE/worktree-links.mjs" "$path" 2>&1) || ! printf '%s\n' "$links" | tail -n 1 | grep -q '^links-cleared '; then
    echo "sweep-landed-worktrees: WARN could not remove $path: its links could not be cleared, so git was not asked to remove it: $(printf '%s' "$links" | tr '\n' ' ' | cut -c1-300)" >&2
    continue
  fi
  if err=$(git worktree remove "$path" 2>&1); then
    echo "sweep-landed-worktrees: removed $path ($branch, $merged)"
    # t/2986: git can report success and leave a folder behind. Say so; nothing more is deleted.
    [ -e "$path" ] && echo "sweep-landed-worktrees: WARN removed, folder left: $path" >&2
    git branch -D "$branch" >/dev/null 2>&1 && echo "sweep-landed-worktrees: deleted local branch $branch"
  else
    # t/3544: git can fail AFTER deleting files and dropping its record, so say what is true now, with git's own words.
    if [ ! -e "$path" ]; then state="the folder is gone"
    elif [ ! -e "$path/.git" ]; then state="PARTLY DELETED: it has no .git, so git run inside it acts on the repository above it, and the sweep will not visit it again"
    elif git worktree list --porcelain | grep -qxF "worktree $path" && [ -z "$(git -C "$path" status --porcelain --untracked-files=no 2>&1)" ]; then state="still a worktree, tracked files intact (node_modules links are cleared)"
    else state="PARTLY DELETED: check it by hand"
    fi
    echo "sweep-landed-worktrees: WARN could not remove $path; $state. git: $(printf '%s' "$err" | tr '\n' ' ' | cut -c1-300)" >&2
  fi
done
# t/3544: a folder under .worktrees/ that is no longer a git worktree is never visited above. One line names them all; nothing is deleted.
orphans=""
for d in "$MAIN_ROOT"/.worktrees/*/; do
  d=${d%/}
  [ -d "$d" ] || continue
  [ -d "$d/.git" ] && continue   # a repository of its own
  gitdir=$(sed -n 's/^gitdir: //p' "$d/.git" 2>/dev/null)
  case "$gitdir" in ''|/*|[A-Za-z]:*) ;; *) gitdir="$d/$gitdir" ;; esac
  [ -n "$gitdir" ] && [ -d "$gitdir" ] || orphans="$orphans ${d##*/}"
done
[ -n "$orphans" ] && echo "sweep-landed-worktrees: WARN folder(s) under .worktrees/ that are not git worktrees (a person checks them; nothing is deleted):$orphans" >&2
# t/727 (SO t/727#3): the one line every completed walk prints. run-worktree-sweep.mjs requires it, so a
# run that exited 0 without walking the worktrees (no gh, not a repo, a shell that did nothing) is not
# reported as a clean sweep. The early exits above deliberately do not print it.
echo "sweep-landed-worktrees: done"
exit 0
