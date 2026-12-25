#!/bin/sh
# ─────────────────────────────────────────────────────────────────────────────
# pre-push-checks.sh — run CI's fast TypeScript checks on the files a push changes.
#
# WHY: 21% of PR-stage CI runs failed (79/377, 2026-10-29..11-02), and in all but 2
# the failure was real, not a flake: the PR's own vitest tests (test-electron, 69 of
# the 79), tsc errors (renderer-tsc, 24) or lint (e.g. max-lines). Each miss costs a
# 12-minute CI run plus a fix-up push. These checks take about 1-2 minutes locally.
#
# WHAT, per package touched by the push (changed = merge-base(origin/main)..pushed sha):
#   taxonomy-editor/  eslint on changed src files, tsc -p tsconfig.json and
#                     tsc -p tsconfig.main.json (the test-electron + renderer-tsc type
#                     checks), vitest related on the changed files.
#   lib/              eslint on changed files, tsc -p debate/tsconfig.json and
#                     typecheck:brief-nodenext (the lib-lint checks); lib tests run from
#                     taxonomy-editor's vitest config, so changed lib files also go to
#                     vitest related there.
#   *.ps1/.psm1/.psd1 anywhere: parse-only syntax check (Test-PowerShellSyntax.ps1, t/289).
#   *.py anywhere:    python -m py_compile (t/289).
#   .github/workflows/*.yml|*.yaml: a REAL YAML parse of the pushed blobs (check-workflow-yaml.py, t/1003). Only the
#                     changed workflow files, one python process: fast. Unlike the checks above, a missing python,
#                     a missing PyYAML or a missing script BLOCKS (never skips): a parser that is not there is a failure.
# vitest related gets ABSOLUTE paths: taxonomy-editor's vitest root is src/renderer, and
# relative paths silently match no tests.
#
# BLOCKS (exit 1) when a check fails; when node_modules (root or any checked package)
# resolves outside this worktree via a symlink/junction (t/4816 -- pnpm through such a link
# writes into whatever it targets, not this worktree); and, since t/289, when TypeScript checks
# are due but cannot run: pnpm missing, or a package without node_modules (fresh worktree).
# Before t/289 those two failed open, and 7 of 9 worktrees behind one day's compile-broken PRs
# had no node_modules, so broken TypeScript reached CI (t/288#1). FAIL-OPEN with a WARN (exit 0)
# only when the guard itself cannot work: no repo root, no diff, no origin/main, and pwsh or
# python missing (their checks are skipped; CI still runs Pester and the Python tests).
#
# The TypeScript checks run on the WORKING TREE, which can differ from the pushed commit if you
# have uncommitted edits; the script warns when it does. The PowerShell and Python checks read
# the PUSHED blobs (git cat-file), so their verdict is exact whatever the working tree holds.
#
# Overrides (visible in the command): AITRIAD_PREPUSH=skip git push   or   git push --no-verify
#
# Usage:
#   pre-push-checks.sh <base-sha> <head-sha>    run the checks for base..head
#   pre-push-checks.sh --plan <path>...         print the checks for these repo paths (no run)
# ─────────────────────────────────────────────────────────────────────────────

ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "pre-push: WARN cannot find repo root; skipping checks." >&2; exit 0; }
cd "$ROOT" || exit 0

# File lists in a plan line are TAB-separated, so a path containing spaces stays one argument
# (splitting an unquoted list on spaces broke such paths, and globbing could expand a path
# containing * or ?). The runner below splits on TAB only, with globbing off.
TAB=$(printf '\t')

# t/607: the repo-wide PowerShell lint suites (operations/devops/Invoke-PrePushPsLint.ps1) run when a push
# changes any path one of them reads. This is the UNION of that script's SUITES Paths; a pin test
# (tests/PrePushPsLint.Tests.ps1) keeps the two equal. Prefix match, space-separated.
PSLINT_TRIGGERS='tests/ scripts/ ai-models.json lib/ai-config/ .trivyignore'
is_pslint_input() {
  for p in $PSLINT_TRIGGERS; do case "$1" in "$p"*) return 0 ;; esac; done
  return 1
}

is_ts() { case "$1" in *.ts|*.tsx|*.mts|*.cts) return 0 ;; esac; return 1; }
is_lintable() { case "$1" in *.ts|*.tsx|*.mts|*.cts|*.js|*.jsx|*.mjs|*.cjs) return 0 ;; esac; return 1; }

# t/2297 (Debate Engine, #7506): a new camp literal in ANY platform .ts file changes the whole-tree camp-literal baseline, and the one test that regenerates it
# and compares it to the committed file is not among a push's `vitest related` tests (its imports do not reach the changed file), so CI failed what the hook passed.
# is_camp_input: a changed path that can change the baseline (a non-test .ts under the four scanned areas, or the baseline, its generator, the rule, or the test itself).
CAMP_BASELINE_TEST="taxonomy-editor/eslint-rules/__tests__/camp-literal-baseline-generator.test.ts"
is_camp_input() {
  case "$1" in
    lib/eslint-rules/camp-literal-baseline.json|lib/eslint-rules/generate-camp-literal-baseline.mjs|lib/eslint-rules/no-camp-literal.js|"$CAMP_BASELINE_TEST") return 0 ;;
    */node_modules/*|*/__tests__/*|*/__fixtures__/*|*/__snapshots__/*|*/fixtures/*|*/tests/*|*/e2e/*|*/dist/*|*/build/*|*/out/*|*/coverage/*|*/.vite/*) return 1 ;;
    lib/*|taxonomy-editor/*|summary-viewer/*|workflow-app/*) is_ts "$1" && return 0 ;;
  esac
  return 1
}

# check_node_modules_link <node_modules dir> -> 0 if absent or resolves inside $ROOT, 1 if it
# resolves outside (symlink/junction to another checkout). A pnpm invocation through such a
# link writes through it into whatever it targets -- t/4815 was a worktree's node_modules
# junctioned to the shared checkout's, so `pnpm exec` in the worktree rewrote shared links.
#
# Both sides are re-resolved via `pwd -P` (not compared against $ROOT directly): git
# rev-parse's path style (e.g. C:/Users/...) can differ from pwd -P's (e.g. /c/Users/...
# under Git Bash) for the SAME directory, which falsely flagged a real, non-linked directory
# as "outside" when compared against $ROOT as-is (t/4816).
check_node_modules_link() {
  nm="$1"
  [ -d "$nm" ] || return 0
  real=$(cd "$nm" 2>/dev/null && pwd -P) || return 0
  rootreal=$(cd "$ROOT" 2>/dev/null && pwd -P) || return 0
  case "$real" in
    "$rootreal"/*|"$rootreal") return 0 ;;
    *)
      echo "pre-push: ERROR $nm resolves to '$real', outside this worktree root '$ROOT' (symlink/junction?)." >&2
      echo "pre-push:   Running pnpm here would write through the link into whatever it points at (t/4815)." >&2
      echo "pre-push:   Fix: remove the link and run 'pnpm install' directly inside this worktree." >&2
      return 1
      ;;
  esac
}

# plan_for <file list on stdin> -> prints one check per line: "<pkg>|<kind>|<arg>"
plan_for() {
  te_lint=""; te_ts=0; lib_lint=""; lib_ts=0; related=""; ps=""; py=""; pslint=""; yamlwf=""; camp=0
  while IFS= read -r f; do
    [ -z "$f" ] && continue
    is_camp_input "$f" && camp=1
    case "$f" in
      *.ps1|*.psm1|*.psd1) ps="$ps$TAB$f" ;;
      *.py) py="$py$TAB$f" ;;
    esac
    # t/1003: a workflow file directly under .github/workflows/ (GitHub reads no subfolder).
    case "$f" in
      .github/workflows/*/*) ;;
      .github/workflows/*.yml|.github/workflows/*.yaml) yamlwf="$yamlwf$TAB$f" ;;
    esac
    is_pslint_input "$f" && pslint="$pslint$TAB$f"
    case "$f" in
      taxonomy-editor/src/*)
        is_lintable "$f" && te_lint="$te_lint$TAB${f#taxonomy-editor/}"
        is_ts "$f" && { te_ts=1; related="$related$TAB$ROOT/$f"; } ;;
      taxonomy-editor/*)
        is_ts "$f" && te_ts=1 ;;
      lib/*)
        is_lintable "$f" && lib_lint="$lib_lint$TAB${f#lib/}"
        is_ts "$f" && { lib_ts=1; related="$related$TAB$ROOT/$f"; } ;;
    esac
  done
  [ -n "$te_lint" ] && echo "taxonomy-editor|eslint|$te_lint"
  [ "$te_ts" = 1 ] && { echo "taxonomy-editor|tsc|tsconfig.json"; echo "taxonomy-editor|tsc|tsconfig.main.json"; }
  [ -n "$lib_lint" ] && echo "lib|eslint|$lib_lint"
  [ "$lib_ts" = 1 ] && { echo "lib|tsc|debate/tsconfig.json"; echo "lib|script|typecheck:brief-nodenext"; }
  # t/2297: add the camp-literal baseline test ONCE, when it exists in this tree (the baseline is whole-tree, so any camp-literal change can break it). It is under taxonomy-editor/eslint-rules/, which the
  # loop above never adds to `related`, so there is no second copy to remove; the changed-test case in the test file pins that.
  if [ "$camp" = 1 ] && [ -f "$ROOT/$CAMP_BASELINE_TEST" ]; then related="$related$TAB$ROOT/$CAMP_BASELINE_TEST"; fi
  [ -n "$related" ] && echo "taxonomy-editor|vitest-related|$related"
  [ -n "$ps" ] && echo "powershell|parse|$ps"
  [ -n "$pslint" ] && echo "powershell|ps-lint|$pslint"
  [ -n "$py" ] && echo "python|py_compile|$py"
  [ -n "$yamlwf" ] && echo "yaml|workflow-parse|$yamlwf"
  return 0
}

if [ "$1" = "--plan" ]; then
  shift
  for f in "$@"; do echo "$f"; done | plan_for
  exit 0
fi

# Test-only entry point for check_node_modules_link (t/4816): exercises the guard without a
# full base/head run, so a scratch junction/symlink can be asserted refused or passed directly.
if [ "$1" = "--check-link" ]; then
  check_node_modules_link "$2"
  exit $?
fi

BASE=$1; HEAD=$2
if [ -z "$BASE" ] || [ -z "$HEAD" ]; then
  echo "usage: pre-push-checks.sh <base-sha> <head-sha> | --plan <path>..." >&2; exit 0
fi

CHANGED=$(git diff --name-only --diff-filter=ACMR "$BASE" "$HEAD" 2>/dev/null) || {
  echo "pre-push: WARN could not diff $BASE..$HEAD; skipping checks." >&2; exit 0; }
PLAN=$(echo "$CHANGED" | plan_for)
[ -z "$PLAN" ] && exit 0

BLOCK_HINT="Visible override: AITRIAD_PREPUSH=skip git push"
# Test seam (tests/PrePushBlocking.Tests.ps1): lets the pwsh-missing arm run without stripping
# PATH, which on Linux runners also strips git (/usr/bin holds both). It is used ONLY for the
# presence test below; the check itself always runs the literal `pwsh`, so this variable can
# only skip the PowerShell check with a WARN (never fake an `ok`), which AITRIAD_PREPUSH=skip
# already does more broadly.
PWSH=${AITRIAD_PREPUSH_PWSH:-pwsh}

# TypeScript preconditions (t/289): if TypeScript checks are due and cannot run, BLOCK. Every
# missing package is reported at once, before any check runs, so one fix-up covers them all.
TS_PKGS=$(echo "$PLAN" | while IFS= read -r s; do
  case "$s" in powershell\|*|python\|*|yaml\|*|'') ;; *) echo "${s%%|*}" ;; esac
done | sort -u)
if [ -n "$TS_PKGS" ]; then
  if ! command -v pnpm >/dev/null 2>&1; then
    echo "pre-push: BLOCKED pnpm not found, so TypeScript checks can't run. Install it (corepack enable), run: pnpm install --frozen-lockfile (in this worktree), then push again. $BLOCK_HINT" >&2
    exit 1
  fi
  # Root node_modules link check (t/4816), before any pnpm call: 2 of 3 real instances found
  # alongside t/4815 were root-level junctions, not per-package ones, and pnpm reads the root
  # workspace link store on every invocation regardless of which package's checks run.
  check_node_modules_link "$ROOT/node_modules" || exit 1
  MISSING=""
  for pkg in $TS_PKGS; do
    if [ ! -d "$ROOT/$pkg/node_modules" ]; then
      echo "pre-push: BLOCKED $pkg has no node_modules, so TypeScript checks can't run. Run: pnpm install --frozen-lockfile (in this worktree), then push again. $BLOCK_HINT" >&2
      MISSING=1
    else
      check_node_modules_link "$ROOT/$pkg/node_modules" || exit 1
    fi
  done
  [ -n "$MISSING" ] && exit 1
fi

# Uncommitted code anywhere under the checked packages (pushed files or not, tracked or
# untracked) makes a TypeScript failure unattributable: tsc and vitest check the whole tree, so
# another agent's half-edit in a shared checkout could fail them. Then those failures WARN
# instead of block. PowerShell/Python verdicts read the pushed blobs, so they always block.
DIRTY=""
if [ -n "$TS_PKGS" ]; then
  DIRTY=$(git status --porcelain --untracked-files=all -- taxonomy-editor lib 2>/dev/null |
    while IFS= read -r line; do is_lintable "${line#???}" && echo "$line"; done)
  [ -n "$DIRTY" ] && echo "pre-push: WARN the working tree has uncommitted code, so TypeScript failures below will warn, not block:
$(echo "$DIRTY" | head -5)" >&2
fi

# extract_pushed <dir> <file>... -> writes each file's PUSHED content ($HEAD) to <dir>/<file>.
# MSYS_NO_PATHCONV: Git Bash would otherwise rewrite the "<sha>:<path>" argument as a path.
extract_pushed() {
  dir=$1; shift
  for f in "$@"; do
    mkdir -p "$dir/$(dirname "$f")" &&
      MSYS_NO_PATHCONV=1 git cat-file blob "$HEAD:$f" > "$dir/$f" || return 1
  done
}

# t/686 (Security, t/682#2): git exports GIT_DIR, GIT_INDEX_FILE, GIT_WORK_TREE and friends to hooks.
# A test that runs real git in its own temp repo inherits them and acts on THIS repo instead (a stray
# local commit and a declined `push origin HEAD:main`, t/682). So every CHILD runner (eslint, tsc,
# pnpm scripts, vitest, the pwsh parse and lint suites, py_compile) runs through run_clean, which drops
# every GIT_* variable in a subshell before exec. The hook's own git calls (extract_pushed, rev-parse,
# status) are not wrapped: they are meant to act on this repo.
run_clean() {
  (
    for v in $(env | sed -n 's/^\(GIT_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
    exec "$@"
  )
}

# t/1009: a file list passed as arguments must stay under Windows' command-line limit (8191 chars through the
# pnpm .cmd shim; a branch of ~66 ABSOLUTE vitest paths at ~120 chars each hit it and blocked the push whatever the
# commits were). for_batches <fn> <file>... runs <fn> once per batch of files, each batch's total argument length
# (each file counts its length + 3 for quotes and a space) at most PREPUSH_ARG_BUDGET (default 6000, leaving room
# for the fixed arguments); a single file longer than the budget gets a batch of its own. Every file lands in exactly
# one batch, in order. FAIL CLOSED: the first failing batch fails the whole step (its status is returned), and an
# empty list fails (a step is only planned when files are due, so none means something is wrong). The files are
# split on TAB, as the step loop does.
PREPUSH_ARG_BUDGET=${AITRIAD_PREPUSH_ARG_BUDGET:-6000}
case "$PREPUSH_ARG_BUDGET" in ''|*[!0-9]*) PREPUSH_ARG_BUDGET=6000 ;; esac
# t/2059: through `pnpm exec` the vitest command line passes TWO cmd.exe hops (pnpm.cmd, then node_modules/.bin/vitest.CMD), each capped
# at 8191 chars, and a long worktree path eats the margin, so a big diff failed with "The command line is too long" even in budget
# batches. When the package's own vitest.mjs exists, vitest_batch runs it with `node` directly: one CreateProcess call, cap 32767,
# so its batches use VITEST_DIRECT_BUDGET (default 20000, or AITRIAD_PREPUSH_ARG_BUDGET when set). Otherwise the pnpm path and the
# smaller budget stand.
VITEST_DIRECT_BUDGET=${AITRIAD_PREPUSH_ARG_BUDGET:-20000}
case "$VITEST_DIRECT_BUDGET" in ''|*[!0-9]*) VITEST_DIRECT_BUDGET=20000 ;; esac
vitest_direct_js() { [ -f "$ROOT/$pkg/node_modules/vitest/vitest.mjs" ] && echo "$ROOT/$pkg/node_modules/vitest/vitest.mjs"; }
_call_batch() {
  _cb_fn=$1; _cb_files=$2; _cb_old=$IFS
  set -f; IFS=$TAB; set -- $_cb_files; IFS=$_cb_old; set +f
  "$_cb_fn" "$@"
}
for_batches() {
  _fb_fn=$1; shift
  if [ "$#" -eq 0 ]; then
    echo "pre-push: BLOCKED a check was due for files but its list is empty (t/1009); refusing to pass it." >&2
    return 1
  fi
  _fb_budget=$PREPUSH_ARG_BUDGET
  [ "$_fb_fn" = vitest_batch ] && [ -n "$(vitest_direct_js)" ] && _fb_budget=$VITEST_DIRECT_BUDGET
  _fb_batch=""; _fb_len=0; _fb_n=0
  for _fb_f in "$@"; do
    _fb_l=$(( ${#_fb_f} + 3 ))
    if [ -n "$_fb_batch" ] && [ $(( _fb_len + _fb_l )) -gt "$_fb_budget" ]; then
      _fb_n=$(( _fb_n + 1 ))
      _call_batch "$_fb_fn" "$_fb_batch" || return $?
      _fb_batch=""; _fb_len=0
    fi
    _fb_batch="$_fb_batch$TAB$_fb_f"; _fb_len=$(( _fb_len + _fb_l ))
  done
  _fb_n=$(( _fb_n + 1 ))
  [ "$_fb_n" -gt 1 ] && echo "pre-push: $_fb_n batches (Windows command-line limit, t/1009)" >&2
  _call_batch "$_fb_fn" "$_fb_batch"
}

# t/2656: `pwsh` missing from PATH on Windows (Git Bash) blocks the push with an environment
# gap, not a code defect: the three TS/PS live-parity tests in
# lib/debate/findSituationBdiViolations.test.ts hard-throw when they cannot resolve `pwsh`
# (t/2643). When pwsh is absent on Windows, the hook looks for a PowerShell 7 install at the
# ONE trusted location — <HKLM ProgramFilesDir>\PowerShell\7 — and, if it verifies, APPENDS that
# install directory to PATH inside run_vitest_batches' subshell: the vitest child processes alone
# see it.
# Appending cannot shadow or reorder any existing resolution, and no other step of this push
# sees the change. The exposure unit is the whole install directory, not a single file: pwsh.exe
# is an apphost that requires its co-located runtime DLLs (pwsh.dll, hostfxr.dll, coreclr.dll,
# …), so a lone executable cannot run; the directory also makes createdump.exe resolvable, which
# is harmless (a real Microsoft tool nothing in the check chain invokes) and unavoidable.
# Fail closed: an executable that cannot be verified keeps the current failure, with an actionable
# diagnostic. Existing resolution (pwsh already on PATH) and non-Windows behavior are unchanged.
# Discovery never skips a test, lowers a gate, relaxes the vitest lock, or touches lock ownership.
#
# Trust boundary (Lead, t/2656#5): the trusted Program Files root comes from the HKLM registry
# (ProgramFilesDir), read with reg.exe — NOT from the $PROGRAMFILES environment variable: the env
# var is process-overridable (any caller can launch the hook with a different value — the test
# suite itself does so to prove the override is ignored), while HKLM is machine-wide and writable
# only by an elevated process. Trust assumptions, stated explicitly: (a)
# HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\ProgramFilesDir is readable by every user and
# writable only by an elevated process — reg.exe is the trusted OS API for it; (b) the directory
# it names carries the standard Program Files ACL (Users: ReadAndExecute; TrustedInstaller /
# SYSTEM / Administrators: FullControl — verified empirically, a non-elevated write is denied), so
# an unprivileged caller cannot plant a reparse point or an untrusted executable inside the
# trusted root; (c) verification still executes the candidate and requires major version 7 —
# defense in depth, not the trust anchor. Fail closed when trust cannot be established (no reg.exe,
# query fails, value malformed): discovery stops and the push keeps the pre-t/2656 failure.
# No environment-provided path is ever a candidate: the earlier AITRIAD_PREPUSH_PWSH_HOME seam was
# removed for exactly this reason, and $PROGRAMFILES joins it in the untrusted list.
# TL ruling (p/143#693): reg.exe itself is the system one, called by ABSOLUTE path: the system
# directory is asked of the OS (GetSystemDirectory, through the msys runtime's /usr/bin/cygpath -S),
# never of %SystemRoot% and never of PATH. A decoy reg.exe earlier on PATH is ignored (tested with
# the real hook and a decoy that would forge the root: the decoy's pwsh is never executed).
# Exposure and RESIDUAL RISK (TL accepted pinning exposure to the PowerShell install dir): (1) the
# whole directory is appended to the vitest children's PATH, so pwsh.exe AND createdump.exe (a
# Microsoft crash-dump tool) become resolvable there; any other command-extension file (the default
# list plus the extensions of this process's PATHEXT, dot-named and `..`-named files included) makes
# discovery fail closed, and so does a directory that cannot be listed completely (the right to list
# a directory is separate from the rights that let pwsh.exe run from it), so a future PowerShell
# release that adds one fails LOUDLY until the pin is updated, never silently; what the pin does NOT
# cover is stated at the function (_2656_unexpected_executables). (2) Anyone who can write HKLM, System32 or Program Files (an
# administrator) defeats the trust anchor: out of the threat model. (3) /usr/bin/cygpath, sh and
# timeout belong to the Git install that runs this hook and are trusted like the hook itself.
# (4) The candidate is executed to read its version, and its directory can change between that
# check and the vitest run (administrator-only write): a self-reported version is not an
# integrity proof. (5) Only the vitest children see the directory; every other step of the push
# is unchanged.
# Test seam (tests/PrePushPwshDiscovery.Tests.ps1):
#   AITRIAD_PREPUSH_PWSH_DISCOVERY=off   never discover (exactly the pre-t/2656 behavior)
PWSH_DISCOVERY_MODE=${AITRIAD_PREPUSH_PWSH_DISCOVERY:-auto}
PWSH_FOR_VITEST_DIR=""
PWSH_DISCOVERY_DONE=""
# t/2656 (Lead, t/2656#3): bound the candidate probe so a hung executable cannot hold the vitest
# lock indefinitely. Seconds; AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT overrides; a non-positive-integer
# value falls back to the default with a WARN (same discipline as the vitest timeout knobs below).
# The knob is parsed inside discover_pwsh_for_vitest, so every discovery diagnostic — including the
# fail-closed ones — is scoped to the route it belongs to (Lead, t/2656#5: a top-level check would
# fire even with discovery off, pwsh present, no vitest step, or on non-Windows).
PWSH_PROBE_TIMEOUT_DEFAULT=20
PWSH_PROBE_TIMEOUT=$PWSH_PROBE_TIMEOUT_DEFAULT
# t/2656 (Lead, t/2656#5): FAIL CLOSED when the probe cannot be bounded. Without coreutils
# `timeout` there is no way to bound a hung candidate, and an unbounded probe could hold the
# vitest lock, so discovery stops rather than run unbounded. The check lives inside
# discover_pwsh_for_vitest, after the mode/pwsh/OSTYPE gates, so it never fires on a route where
# discovery would not run anyway.
_2656_bounded() { _2656_b_secs=$1; shift; timeout "$_2656_b_secs" "$@"; }
# Verify a candidate is a working PowerShell 7: it exists, it is executable, and it runs (BOUNDED by
# PWSH_PROBE_TIMEOUT seconds) and reports major version 7. An unverified executable is never used
# (fail closed); a timed-out probe (rc 124) fails closed like any other bad candidate.
_2656_verify_pwsh() {
  _vp_cand=$1
  [ -f "$_vp_cand" ] || return 1
  [ -x "$_vp_cand" ] || return 1
  _vp_out=$( _2656_bounded "$PWSH_PROBE_TIMEOUT" "$_vp_cand" -NoProfile -NonInteractive -Command 'Write-Output $PSVersionTable.PSVersion.Major' 2>&1 )
  _vp_rc=$?
  [ "$_vp_rc" -eq 0 ] && [ "$(printf '%s' "$_vp_out" | tr -d '[:space:]')" = "7" ]
}
# The trusted Program Files root from the registry (Lead, t/2656#5): HKLM ProgramFilesDir via
# reg.exe, read in the 64-bit view (/reg:64) with a plain-view fallback. MSYS_NO_PATHCONV=1 keeps
# msys from path-converting the /v and /reg:64 switches (empirical: without it reg.exe reports
# "Invalid syntax"). HKLM is machine-wide and writable only by an elevated process, so the value
# is a trust anchor an unprivileged caller cannot forge; an environment-supplied root is never
# consulted.
_2656_registry_program_files() {
  # TL ruling on t/2656 (p/143#693): reg.exe is called by its ABSOLUTE path, never looked up on PATH (a PATH lookup is a hijack route for the
  # trust anchor). The system directory comes from the OS API through the msys runtime's own cygpath (-S = GetSystemDirectory), NOT from the
  # %SystemRoot% variable, which a caller can override as easily as %ProgramFiles%. No cygpath, no directory, no reg.exe there: fail closed.
  _2656_cyg=/usr/bin/cygpath
  [ -x "$_2656_cyg" ] || return 1
  _2656_sysdir=$( "$_2656_cyg" -S -u 2>/dev/null ) || return 1
  case "$_2656_sysdir" in /*) ;; *) return 1 ;; esac
  _2656_regexe="$_2656_sysdir/reg.exe"
  [ -f "$_2656_regexe" ] || return 1
  _2656_reg_out=$( MSYS_NO_PATHCONV=1 "$_2656_regexe" query 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion' /v ProgramFilesDir /reg:64 2>/dev/null )
  _2656_reg_rc=$?
  if [ $_2656_reg_rc -ne 0 ]; then
    _2656_reg_out=$( MSYS_NO_PATHCONV=1 "$_2656_regexe" query 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion' /v ProgramFilesDir 2>/dev/null )
    _2656_reg_rc=$?
  fi
  [ $_2656_reg_rc -eq 0 ] || return 1
  # Value line: "    ProgramFilesDir    REG_SZ    C:\Program Files"
  case "$_2656_reg_out" in *REG_SZ*) ;; *) return 1 ;; esac
  _2656_v=${_2656_reg_out##*REG_SZ}
  _2656_v=${_2656_v#"${_2656_v%%[![:space:]]*}"}
  _2656_v=${_2656_v%"${_2656_v##*[![:space:]]}"}
  case "$_2656_v" in
    [A-Za-z]:\\*) printf '%s\n' "$_2656_v"; return 0 ;;
  esac
  return 1
}
# Exposure check (Lead t/2656#1, #5, #9): the install directory is appended whole, so every file in it
# that the vitest children could resolve as a command would become resolvable. The set is PINNED to
# exactly the two real Microsoft tools a PowerShell 7 install carries (pwsh.exe, createdump.exe); any
# other command-extension file fails closed instead of being exposed. Prints the unexpected names.
# Returns 2, printing nothing, when the directory cannot be enumerated COMPLETELY. What is claimed:
#  (1) COMPLETE ENUMERATION or fail closed. The right to LIST a directory is separate from the
#      traverse and execute rights that let pwsh.exe run from it: verified on this Windows host with an
#      ACL that denies ONLY list-directory (icacls /deny user:(RD)), where pwsh.exe still runs,
#      `[ -r dir ]` still answers yes, `ls -A` fails (rc 2) and a glob matches nothing. So neither a
#      successful verification nor a readable-looking directory proves the listing works, and an empty
#      glob is never read as "clean". The check therefore (a) takes a real listing (`ls -A`, rc must be
#      0) and (b) enumerates by glob with the patterns *, .[!.]* and ..?*, which together cover every
#      name including those starting with a dot or with `..` (only . and .. are special), and (c)
#      requires the two to AGREE on the number of entries, else rc 2 (this also fails closed on a name
#      holding a newline). The glob runs in a SUBSHELL with globbing on, so the caller's `set -f` state
#      is untouched, and no PATH-resolved `find` (which could be the Windows find.exe) is involved.
#  (2) The command-extension set is the default list (exe com bat cmd vbs vbe js jse wsf wsh msc cpl scr
#      pif) UNION the extensions of the PATHEXT of THIS process (a customized PATHEXT adds names that
#      cmd.exe-style resolution would take), lower-cased; entries that are not plain extensions are ignored.
#  NOT claimed: names resolved without an extension through msys, a PATHEXT given to the vitest children
#  that differs from this process's, and ACL effects other than the list-directory deny above (a deny of
#  other rights, an inherited-rights variant, a reparse point inside the directory) were NOT tested.
_2656_unexpected_executables() (
  set +f
  _ue_dir=$1
  _ue_ls=$(ls -A "$_ue_dir" 2>/dev/null) || exit 2
  if [ -n "$_ue_ls" ]; then _ue_lsn=$(( $(printf '%s\n' "$_ue_ls" | wc -l) )); else _ue_lsn=0; fi
  _ue_exts="exe com bat cmd vbs vbe js jse wsf wsh msc cpl scr pif $(printf '%s' "${PATHEXT:-}" | tr 'A-Z' 'a-z' | tr ';' '\n' | sed 's/^\.//' | grep -E '^[a-z0-9_]+$' | tr '\n' ' ')"
  _ue_n=0
  _ue_out=
  for _ue_f in "$_ue_dir"/* "$_ue_dir"/.[!.]* "$_ue_dir"/..?*; do
    [ -e "$_ue_f" ] || [ -L "$_ue_f" ] || continue
    _ue_n=$((_ue_n + 1))
    [ -d "$_ue_f" ] && continue
    _ue_b=${_ue_f##*/}
    _ue_l=$(printf '%s' "$_ue_b" | tr 'A-Z' 'a-z')
    case "$_ue_l" in pwsh.exe|createdump.exe) continue ;; esac
    for _ue_e in $_ue_exts; do
      case "$_ue_l" in
        *."$_ue_e") _ue_out="$_ue_out$_ue_b
"; break ;;
      esac
    done
  done
  [ "$_ue_n" -eq "$_ue_lsn" ] || exit 2
  printf '%s' "$_ue_out"
)
# The exposure unit is the verified install directory itself (not a single file): pwsh.exe is an
# apphost that needs its co-located runtime DLLs, so a lone executable cannot run. The directory
# is APPENDED to PATH inside the vitest step's subshell — never prepended — so no existing
# resolution can be shadowed or reordered; the only newly resolvable names are the install
# directory's own executables (pwsh.exe, createdump.exe — both real Microsoft tools).
discover_pwsh_for_vitest() {
  [ -n "$PWSH_DISCOVERY_DONE" ] && return 0
  PWSH_DISCOVERY_DONE=1
  [ "$PWSH_DISCOVERY_MODE" = off ] && return 0
  command -v pwsh >/dev/null 2>&1 && return 0   # existing resolution preserved
  case "$OSTYPE" in msys*|cygwin*) ;; *) return 0 ;; esac  # non-Windows behavior unchanged
  # Route-scoped diagnostics from here on: every WARN below belongs to the Windows route where
  # pwsh is absent and discovery is about to run (Lead, t/2656#5).
  # (1) The candidate probe must be bounded: fail closed without coreutils `timeout`.
  if ! command -v timeout >/dev/null 2>&1; then
    echo "pre-push: WARN t/2656: coreutils 'timeout' is not on PATH, so the pwsh candidate probe cannot be bounded; discovery is failing closed instead of running an unbounded probe that could hold the vitest lock. Repair the Git install, or add Git's /usr/bin to PATH, and push again." >&2
    return 0
  fi
  # (2) The probe-timeout knob: a non-positive-integer value falls back to the default with a WARN.
  if [ -n "${AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT:-}" ]; then
    case "$AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT" in
      ''|*[!0-9]*) echo "pre-push: WARN t/2656: AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT='$AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT' is not a positive integer; using ${PWSH_PROBE_TIMEOUT_DEFAULT}s." >&2 ;;
      *) if [ "$AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT" -gt 0 ] 2>/dev/null; then PWSH_PROBE_TIMEOUT=$AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT
         else echo "pre-push: WARN t/2656: AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT='$AITRIAD_PREPUSH_PWSH_PROBE_TIMEOUT' is not a positive integer; using ${PWSH_PROBE_TIMEOUT_DEFAULT}s." >&2; fi ;;
    esac
  fi
  # (3) The only candidate: <trusted root from HKLM>/PowerShell/7/pwsh.exe. No environment-
  # provided root is ever scanned (Lead, t/2656#5).
  _2656_checked=""
  _2656_reg_pf=""
  if _2656_reg_pf=$(_2656_registry_program_files); then
    _2656_pf=$(printf '%s' "$_2656_reg_pf" | sed 's|^\([A-Za-z]\):|/\1|; s|\\|/|g')
    _2656_cand="$_2656_pf/PowerShell/7/pwsh.exe"
    _2656_checked="$_2656_cand (trusted root from HKLM ProgramFilesDir: $_2656_reg_pf)"
    if _2656_verify_pwsh "$_2656_cand"; then
      _2656_dir=$(dirname "$_2656_cand")
      _2656_extra=$(_2656_unexpected_executables "$_2656_dir")
      _2656_listrc=$?
      if [ "$_2656_listrc" -ne 0 ]; then
        # Verified, but the directory cannot be enumerated completely (listing is a separate right from the one that lets pwsh.exe run), so
        # what would become resolvable cannot be established: discovery stops (fail closed), exposing nothing.
        _2656_checked="$_2656_checked; candidate $_2656_cand: verified, but its directory could not be listed completely, so the executables that would become resolvable cannot be established; not exposed"
      elif [ -n "$_2656_extra" ]; then
        # Verified, but the directory carries a command-extension file beyond pwsh.exe and createdump.exe: exposing it would make that name
        # resolvable too, so discovery stops (fail closed).
        _2656_checked="$_2656_checked; candidate $_2656_cand: verified, but the install directory holds unexpected executable(s) that would become resolvable ($(printf '%s' "$_2656_extra" | tr '\n' ' ')); not exposed"
      else
        PWSH_FOR_VITEST_DIR=$_2656_dir
        echo "pre-push: t/2656: pwsh is not on PATH; discovered PowerShell 7 at $_2656_cand and scoped it to the vitest child processes only." >&2
        return 0
      fi
    else
      if [ -f "$_2656_cand" ]; then
        _2656_reason="present, failed verification"
      else
        _2656_reason="not present"
      fi
      _2656_checked="$_2656_checked; candidate $_2656_cand: $_2656_reason"
    fi
  else
    _2656_checked="the trusted root could not be established: the system reg.exe could not be located by absolute path or the HKLM ProgramFilesDir query failed"
  fi
  echo "pre-push: WARN t/2656: pwsh is not on PATH and no verified PowerShell 7 installation was found (checked: ${_2656_checked}). The TS/PS parity tests will fail until PowerShell 7 is installed (winget install Microsoft.PowerShell) or its directory is added to PATH. Failing closed, as before." >&2
}
# t/3237: the program the PowerShell PARSE check runs. `pwsh` when it is on PATH (unchanged); else, on Windows, the one trusted install the
# t/2656 lookup above verifies, run by its absolute path (PATH is not changed). Prints nothing and returns 1 when there is none.
# Only the parse check (about 1 s) uses this; the repo lints (23-53 s measured, t/3237) still need `pwsh` on PATH.
parse_check_pwsh() {
  if command -v "$PWSH" >/dev/null 2>&1; then echo pwsh; return 0; fi
  [ "$PWSH_DISCOVERY_MODE" = off ] && return 1
  case "$OSTYPE" in msys*|cygwin*) ;; *) return 1 ;; esac
  command -v timeout >/dev/null 2>&1 || return 1
  _pc_pf=$(_2656_registry_program_files) || return 1
  _pc_cand="$(printf '%s' "$_pc_pf" | sed 's|^\([A-Za-z]\):|/\1|; s|\\|/|g')/PowerShell/7/pwsh.exe"
  _2656_verify_pwsh "$_pc_cand" || return 1
  printf '%s\n' "$_pc_cand"
}

# t/2656: run the vitest batches, with a discovered pwsh scoped to these child processes only.
run_vitest_batches() {
  discover_pwsh_for_vitest
  if [ -n "$PWSH_FOR_VITEST_DIR" ]; then
    ( export PATH="$PATH:$PWSH_FOR_VITEST_DIR"; for_batches vitest_batch "$@" )
  else
    for_batches vitest_batch "$@"
  fi
}

# Batch bodies (t/1009). They read $pkg, $tmp, $pybin, $CHECKYAML and $VITEST_WORKERS from the step loop.
eslint_batch() { ( cd "$ROOT/$pkg" && run_clean pnpm exec eslint --no-warn-ignored "$@" ); }
vitest_batch() {
  # t/1545: the output is also appended to $VT_LOG (the delta run's test count). The status goes through a file because a pipe
  # would report tee's, not vitest's.
  _vb_rc=$(mktemp)
  _vb_js=$(vitest_direct_js)
  if [ -n "$_vb_js" ]; then
    ( cd "$ROOT/$pkg" && { run_clean node "$_vb_js" related --run --passWithNoTests --pool=forks --maxWorkers="$VITEST_WORKERS" --testTimeout="$TEST_TIMEOUT_MS" --hookTimeout="$HOOK_TIMEOUT_MS" "$@"; echo $? >"$_vb_rc"; } 2>&1 | tee -a "${VT_LOG:-/dev/null}" >&2 )
    _vb_st=$(cat "$_vb_rc" 2>/dev/null); rm -f "$_vb_rc"
    return "${_vb_st:-1}"
  fi
  ( cd "$ROOT/$pkg" && { run_clean pnpm exec vitest related --run --passWithNoTests --pool=forks --maxWorkers="$VITEST_WORKERS" --testTimeout="$TEST_TIMEOUT_MS" --hookTimeout="$HOOK_TIMEOUT_MS" "$@"; echo $? >"$_vb_rc"; } 2>&1 | tee -a "${VT_LOG:-/dev/null}" >&2 )
  _vb_st=$(cat "$_vb_rc" 2>/dev/null); rm -f "$_vb_rc"
  return "${_vb_st:-1}"
}
pycompile_batch() { ( cd "$tmp" && run_clean "$pybin" -I -m py_compile "$@" ); }
wfparse_batch() {
  git archive "$HEAD" -- "$@" | ( cd "$tmp" && tar -xf - ) &&
    ( cd "$tmp" && run_clean "$pybin" -I "$CHECKYAML" --root "$tmp" "$@" >&2 )
}

find_python() {
  for py in python3 python; do
    # The Windows Store "python" stub exists on PATH but cannot run code, so probe it.
    command -v "$py" >/dev/null 2>&1 && "$py" -c 'import sys' >/dev/null 2>&1 && { echo "$py"; return 0; }
  done
  return 1
}

# t/379: one `vitest related` at a time per MACHINE. Many agents push from one box; concurrent
# runs each start a full fork pool and starve one another ('Failed to start forks worker', 20
# unrelated files failing, 25-minute runs), so agents reached for AITRIAD_PREPUSH=skip. The lock
# is an owner file holding "<pid> <epoch> <worktree>", created exclusively inside a directory
# (see lock_try; t/436: mkdir alone was not exclusive on uutils coreutils).
#   - Busy: wait, printing who holds it every 30s. Never fail for a busy lock: after
#     AITRIAD_PREPUSH_LOCK_WAIT seconds (default 1200) WARN and skip vitest; CI still runs it.
#   - Stale: the holder's pid is gone (kill -0; hooks all run under Git's one sh, so pids are
#     comparable), or the lock is older than AITRIAD_PREPUSH_LOCK_STALE seconds (default 2700):
#     WARN and take it over. Two waiters can both judge one lock stale in the same instant; the
#     cost of that race is one overlapping run, never a wrong verdict.
#   - Released on exit, interrupt or termination, only by its owner (rename, then verify the owner
#     of what was moved; see remove_lock_if_owner).
# Workers are capped at half the cores, so even an unlocked run (timeout) cannot take the box.
LOCK_DIR=${AITRIAD_PREPUSH_LOCK_DIR:-${LOCALAPPDATA:-${XDG_CACHE_HOME:-$HOME/.cache}}/aitriad/prepush.lock}
LOCK_WAIT=${AITRIAD_PREPUSH_LOCK_WAIT:-1200}
LOCK_STALE=${AITRIAD_PREPUSH_LOCK_STALE:-2700}
LOCK_OWNED=""
CORES=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)
VITEST_WORKERS=$(( CORES / 2 )); [ "$VITEST_WORKERS" -ge 1 ] || VITEST_WORKERS=1

# t/436 (TL p/9#314, option a; Quality t/436#23): remove the lock ONLY if its owner is exactly $1,
# without ever deleting another holder's lock. Used by the stale takeover and by release. A check of
# the owner followed by rm -rf is not atomic: the lock can change hands in between. Renaming the
# lock dir is atomic, so after the rename we check the owner of what we moved: if it is still $1,
# delete it; if another holder took the lock in the window between our read and our rename, put it
# back. The race that remains (someone takes the free slot in the instant between our rename and our
# put-back) is reported with a WARN; that holder keeps its lock directory under the .reap name and
# is never deleted by this path.
remove_lock_if_owner() {
  reap="$LOCK_DIR.reap.$$"
  mv "$LOCK_DIR" "$reap" 2>/dev/null || return 0
  if [ "$(cat "$reap/owner" 2>/dev/null)" = "$1" ]; then
    rm -rf "$reap"
    return 0
  fi
  if [ -e "$LOCK_DIR" ] || ! mv "$reap" "$LOCK_DIR" 2>/dev/null; then
    echo "pre-push: WARN a live vitest lock was taken while another lock was being removed; it is kept at $reap" >&2
  fi
  return 0
}

release_vitest_lock() {
  [ -n "$LOCK_OWNED" ] || return 0
  LOCK_OWNED=""
  mine=$(cat "$LOCK_DIR/owner" 2>/dev/null)
  case "$mine" in "$$ "*) ;; *) return 0 ;; esac
  # t/436 test hook (unset in production): pause after reading our owner line and before removing
  # the lock, and say so with a marker, so a test can replace the lock inside that window.
  if [ -n "${AITRIAD_TEST_RELEASE_PAUSE:-}" ]; then : >"$LOCK_DIR.releasing"; sleep "$AITRIAD_TEST_RELEASE_PAUSE"; fi
  remove_lock_if_owner "$mine"
}
trap release_vitest_lock EXIT
trap 'release_vitest_lock; exit 130' INT
trap 'release_vitest_lock; exit 143' TERM HUP

# t/436 (TL p/9#318): the lock is won by EXCLUSIVE creation of the owner file (set -C, O_EXCL), not by
# mkdir. mkdir let two concurrent callers both succeed on the same path here (WSL), so two pushes both
# acquired the lock and their vitest runs overlapped. The directory is only a container; whoever creates
# the owner file while it does not exist holds the lock.
lock_try() {
  mkdir -p "$LOCK_DIR" 2>/dev/null || return 1
  (set -C; echo "$$ $(date +%s) $ROOT" >"$LOCK_DIR/owner") 2>/dev/null
}

# Returns 0 holding the lock, 1 after the wait timed out (caller skips vitest with a WARN).
acquire_vitest_lock() {
  mkdir -p "$(dirname "$LOCK_DIR")" 2>/dev/null
  t0=$(date +%s); next_note=0
  while ! lock_try; do
    now=$(date +%s); waited=$(( now - t0 ))
    holder=$(cat "$LOCK_DIR/owner" 2>/dev/null); hpid=${holder%% *}
    born=$(stat -c %Y "$LOCK_DIR" 2>/dev/null || echo "$now")
    # t/436 test hook (unset in production): pause after reading the owner and before judging it
    # stale, and say so with a marker, so a test can replace the lock inside that window.
    if [ -n "${AITRIAD_TEST_STALE_PAUSE:-}" ]; then : >"$LOCK_DIR.paused"; sleep "$AITRIAD_TEST_STALE_PAUSE"; fi
    # Known limit (t/481, TL decision t/481#2): kill -0 sees only pids of THIS POSIX runtime. On
    # Windows, Git Bash sees other Git Bash pids but not a Windows pid, nor a pid from a second
    # MSYS or Cygwin install sharing this lock dir, so such a live holder reads as dead and its
    # lock is taken over. Not handled: the cost is one overlapping vitest run. WSL has its own
    # lock dir (LOCALAPPDATA is unset there).
    if { [ -n "$hpid" ] && ! kill -0 "$hpid" 2>/dev/null; } || [ $(( now - born )) -gt "$LOCK_STALE" ]; then
      echo "pre-push: WARN removing a stale vitest lock (holder: ${holder:-unknown}, age $(( now - born ))s): its process is gone or it outlived ${LOCK_STALE}s." >&2
      remove_lock_if_owner "$holder"
      continue
    fi
    if [ "$waited" -ge "$LOCK_WAIT" ]; then
      echo "pre-push: WARN waited ${waited}s for the machine-wide vitest lock (holder: ${holder:-unknown}); skipping vitest for this push so a busy lock never blocks it. CI runs the tests. Lock: $LOCK_DIR" >&2
      return 1
    fi
    if [ "$waited" -ge "$next_note" ]; then
      echo "pre-push: waiting for the machine-wide vitest lock (held by: ${holder:-starting}; waited ${waited}s, gives up at ${LOCK_WAIT}s)..." >&2
      next_note=$(( waited + 30 ))
    fi
    sleep 2
  done
  LOCK_OWNED=1
  waited=$(( $(date +%s) - t0 ))
  [ "$waited" -gt 0 ] && echo "pre-push: got the vitest lock after waiting ${waited}s." >&2
  return 0
}

# t/1545 (TL conditions, t/1545#3): a PASS MARKER makes a retry after a lost push race cheap. On a shared feat/* branch another
# push usually lands first, and the retry used to pay the full lock wait plus a full `vitest related` again. After a GREEN vitest
# step the hook writes a marker; the next push of the same branch in the same worktree runs `vitest related` on the DELTA only.
#   Bound to: the exact TREE hash that was tested, the hook's own version (hash of pre-push-checks.sh and .githooks/pre-push), and a
#   config hash (the blob ids of every package.json, lockfile, workspace file, tsconfig, vitest config and test-setup file at that
#   commit). A changed hook, config or lockfile makes the marker useless: FULL run, logged with a WARN.
#   The delta is EVERY file that differs between the tested tree and the pushed tree (git diff between the two trees), including other
#   owners' files that a rebase brought in; the files of it that the plan sends to vitest are what runs. A deleted file under
#   taxonomy-editor/ or lib/ forces a full run (a test may import it, and `vitest related` cannot name a deleted file).
#   The marker lives OUTSIDE the repo (never committed), per worktree + branch, and each use logs 'delta run: N files, M tests'.
#   It is used and written only when the working tree IS the pushed commit and has no tracked changes (the tests run on the working tree).
#   Off switch (visible in the command): AITRIAD_PREPUSH_MARKER=off.
MARKER_DIR=${AITRIAD_PREPUSH_MARKER_DIR:-${LOCALAPPDATA:-${XDG_CACHE_HOME:-$HOME/.cache}}/aitriad/prepush-pass}
MARKER_MAX_AGE=${AITRIAD_PREPUSH_MARKER_MAX_AGE:-86400}
MARKER_MODE=${AITRIAD_PREPUSH_MARKER:-on}
# Every input the hook's vitest run reads, taken from the real configs (not guessed): taxonomy-editor has NO vitest.config.ts; its test block,
# aliases, defines and setup live in taxonomy-editor/vite.config.ts, which imports scripts/vite-asset-inline.ts and reads ../CHANGELOG.md; its
# setupFiles are test-setup.ts, future-clock-setup.ts, lib-timeout-setup.ts (relative to src/renderer) and its globalSetup is
# lib/test-support/dataRootGuardGlobalSetup.ts. pre-push-marker.test.mjs parses vite.config.ts and fails when a setupFiles/globalSetup entry is not covered.
# Setup files are named exactly (a *setup*.test.ts is a test, not a config input). Alias targets are source files under taxonomy-editor/src and lib, which the delta covers.
MARKER_CONFIG_RE="${TAB}(.*/)?(package\\.json|pnpm-lock\\.yaml|pnpm-workspace\\.yaml|CHANGELOG\\.md|tsconfig[^/]*\\.json|vite(st)?\\.(config|workspace)\\.[cm]?[jt]s|vitest\\.setup[^/]*|vite-asset-inline\\.[cm]?[jt]s|(test|future-clock|lib-timeout)-setup\\.[cm]?[jt]s|dataRootGuardGlobalSetup\\.[cm]?[jt]s)\$"
DELTA_MODE=full
DELTA_LIST=""
VT_LOG=""

marker_hook_version() {
  { git hash-object "$ROOT/operations/devops/pre-push-checks.sh" 2>/dev/null
    [ -f "$ROOT/.githooks/pre-push" ] && git hash-object "$ROOT/.githooks/pre-push" 2>/dev/null; } | tr '\n' ' '
}
marker_config_hash() {
  git ls-tree -r "$HEAD" 2>/dev/null | grep -E "$MARKER_CONFIG_RE" | git hash-object --stdin 2>/dev/null
}
marker_file() {
  _mf_branch=$(git symbolic-ref --short -q HEAD 2>/dev/null || echo detached)
  _mf_key=$(printf '%s\n%s\n' "$ROOT" "$_mf_branch" | git hash-object --stdin 2>/dev/null)
  echo "$MARKER_DIR/$_mf_key"
}
# The tests run on the WORKING TREE, so a marker is only meaningful when that tree is exactly the pushed commit.
marker_tree_is_pushed() {
  [ "$(git rev-parse HEAD 2>/dev/null)" = "$(git rev-parse "$HEAD^{commit}" 2>/dev/null)" ] &&
    [ -z "$(git status --porcelain --untracked-files=no 2>/dev/null)" ]
}

# marker_prepare: sets DELTA_MODE (full|delta) and DELTA_LIST (TAB-separated absolute paths) for the vitest step.
marker_prepare() {
  DELTA_MODE=full; DELTA_LIST=""
  if [ "$MARKER_MODE" = off ]; then echo "pre-push: vitest: full run (the pass marker is off: AITRIAD_PREPUSH_MARKER=off)." >&2; return 0; fi
  if ! marker_tree_is_pushed; then echo "pre-push: vitest: full run (the working tree is not exactly the pushed commit, so no pass marker is used)." >&2; return 0; fi
  _mp_file=$(marker_file)
  if [ ! -f "$_mp_file" ]; then echo "pre-push: vitest: full run (no pass marker for this worktree and branch yet)." >&2; return 0; fi
  m_tree=""; m_hook=""; m_config=""; m_root=""; m_at=0
  while IFS== read -r _mp_k _mp_v; do
    case "$_mp_k" in tree) m_tree=$_mp_v ;; hook) m_hook=$_mp_v ;; config) m_config=$_mp_v ;; root) m_root=$_mp_v ;; at) m_at=$_mp_v ;; esac
  done <"$_mp_file"
  case "$m_at" in ''|*[!0-9]*) m_at=0 ;; esac
  _mp_now=$(date +%s)
  if [ "$m_root" != "$ROOT" ]; then echo "pre-push: WARN vitest: full run (the pass marker is from another worktree)." >&2; return 0; fi
  if [ $(( _mp_now - m_at )) -gt "$MARKER_MAX_AGE" ]; then echo "pre-push: WARN vitest: full run (the pass marker is older than ${MARKER_MAX_AGE}s)." >&2; return 0; fi
  if [ "$m_hook" != "$(marker_hook_version)" ]; then echo "pre-push: WARN vitest: full run (the pre-push hook changed since the marker was written)." >&2; return 0; fi
  if [ "$m_config" != "$(marker_config_hash)" ]; then echo "pre-push: WARN vitest: full run (a package.json, lockfile, tsconfig, vite/vitest config, vitest setup file or CHANGELOG.md changed since the marker was written)." >&2; return 0; fi
  if ! git cat-file -e "$m_tree^{tree}" 2>/dev/null; then echo "pre-push: WARN vitest: full run (the tested tree ${m_tree} is not in this repository any more)." >&2; return 0; fi
  _mp_head=$(git rev-parse "$HEAD^{tree}" 2>/dev/null)
  _mp_del=$(git diff --name-only --no-renames --diff-filter=D "$m_tree" "$_mp_head" -- taxonomy-editor lib 2>/dev/null | head -3)
  if [ -n "$_mp_del" ]; then echo "pre-push: WARN vitest: full run (a file under taxonomy-editor/ or lib/ was deleted or renamed since the marker, e.g. $(echo "$_mp_del" | head -1); tests may import it)." >&2; return 0; fi
  _mp_chg=$(mktemp) || { echo "pre-push: WARN vitest: full run (no temp file for the delta)." >&2; return 0; }
  if ! git diff --name-only --no-renames --diff-filter=d "$m_tree" "$_mp_head" >"$_mp_chg" 2>/dev/null; then
    rm -f "$_mp_chg"; echo "pre-push: WARN vitest: full run (could not diff the tested tree against the pushed tree)." >&2; return 0
  fi
  # EVERY differing TypeScript file the plan sends to vitest (taxonomy-editor/src and lib, the same filter plan_for uses), taken from the tree
  # diff and NOT intersected with the branch's own changes: a file a rebase brought in from main is in the diff but not in base..head, and a
  # branch test may import it (Lead, t/1545 review of 3e9e493e1).
  _mp_camp=0
  while IFS= read -r _mp_rel; do
    # t/2376 (TL p/143#507): the camp-literal baseline test is added in plan_for only to the FULL run's `related`; a delta run replaces that list, so a retry (marker present) never ran it and
    # only CI caught a stale baseline (#7754 slice 1, push logs c1/c2/c4: 'delta run ... DELTA only', no camp test). Any differing path that can change the baseline adds it here too.
    is_camp_input "$_mp_rel" && _mp_camp=1
    case "$_mp_rel" in
      taxonomy-editor/src/*|lib/*) is_ts "$_mp_rel" && DELTA_LIST="$DELTA_LIST$TAB$ROOT/$_mp_rel" ;;
    esac
  done <"$_mp_chg"
  rm -f "$_mp_chg"
  if [ "$_mp_camp" = 1 ] && [ -f "$ROOT/$CAMP_BASELINE_TEST" ]; then
    case "$DELTA_LIST" in *"$ROOT/$CAMP_BASELINE_TEST"*) ;; *) DELTA_LIST="$DELTA_LIST$TAB$ROOT/$CAMP_BASELINE_TEST" ;; esac
  fi
  DELTA_MODE=delta
  return 0
}

marker_write() {
  [ "$MARKER_MODE" = off ] && return 0
  marker_tree_is_pushed || return 0
  _mw_file=$(marker_file)
  mkdir -p "$MARKER_DIR" 2>/dev/null || return 0
  _mw_tmp="$_mw_file.$$.tmp"
  {
    echo "tree=$(git rev-parse "$HEAD^{tree}" 2>/dev/null)"
    echo "hook=$(marker_hook_version)"
    echo "config=$(marker_config_hash)"
    echo "root=$ROOT"
    echo "at=$(date +%s)"
    echo "head=$HEAD"
  } >"$_mw_tmp" 2>/dev/null && mv -f "$_mw_tmp" "$_mw_file" 2>/dev/null || rm -f "$_mw_tmp" 2>/dev/null
  find "$MARKER_DIR" -type f -mtime +7 -exec rm -f {} + 2>/dev/null
  return 0
}

# M in 'delta run: N files, M tests': vitest's own summary line ('Tests  12 passed (12)'), summed over the batches; 'unknown' when absent.
vitest_test_count() {
  [ -s "${VT_LOG:-}" ] || { echo unknown; return 0; }
  sed 's/\x1b\[[0-9;]*m//g' "$VT_LOG" | sed -n 's/^[[:space:]]*Tests[[:space:]].*(\([0-9][0-9]*\))[[:space:]]*$/\1/p' |
    awk '{ s += $1; n++ } END { if (n) print s; else print "unknown" }'
}

# t/1556 (1): the pre-push vitest run gets longer test and hook timeouts than vitest's 5 s / 10 s defaults: with other agents' runs and Azurite on the
# same box, 5 s server tests (adminHandlersAccess, opedHttpAnonKeyless) failed a push that passes alone. Start 30000 / 60000 ms (CI keeps its own settings).
# AITRIAD_PREPUSH_TEST_TIMEOUT_MS sets the test timeout (the hook timeout follows at twice that unless AITRIAD_PREPUSH_HOOK_TIMEOUT_MS is set).
# A value that is not a positive integer is ignored with a WARN. The values used are logged at the vitest step.
_pos_int() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; [ "$1" -gt 0 ] 2>/dev/null; }
TEST_TIMEOUT_MS=30000
HOOK_TIMEOUT_MS=60000
TIMEOUT_WARN=""
if [ -n "${AITRIAD_PREPUSH_TEST_TIMEOUT_MS:-}" ]; then
  if _pos_int "$AITRIAD_PREPUSH_TEST_TIMEOUT_MS"; then
    TEST_TIMEOUT_MS=$AITRIAD_PREPUSH_TEST_TIMEOUT_MS; HOOK_TIMEOUT_MS=$(( TEST_TIMEOUT_MS * 2 ))
  else
    TIMEOUT_WARN="AITRIAD_PREPUSH_TEST_TIMEOUT_MS='$AITRIAD_PREPUSH_TEST_TIMEOUT_MS' is not a positive integer; using the default ${TEST_TIMEOUT_MS} ms."
  fi
fi
if [ -n "${AITRIAD_PREPUSH_HOOK_TIMEOUT_MS:-}" ]; then
  if _pos_int "$AITRIAD_PREPUSH_HOOK_TIMEOUT_MS"; then HOOK_TIMEOUT_MS=$AITRIAD_PREPUSH_HOOK_TIMEOUT_MS
  else TIMEOUT_WARN="$TIMEOUT_WARN AITRIAD_PREPUSH_HOOK_TIMEOUT_MS='$AITRIAD_PREPUSH_HOOK_TIMEOUT_MS' is not a positive integer; using ${HOOK_TIMEOUT_MS} ms."; fi
fi
log_vitest_settings() {
  [ -n "$TIMEOUT_WARN" ] && echo "pre-push: WARN $TIMEOUT_WARN" >&2
  echo "pre-push: vitest timeouts: test ${TEST_TIMEOUT_MS} ms, hook ${HOOK_TIMEOUT_MS} ms (AITRIAD_PREPUSH_TEST_TIMEOUT_MS to change; CI keeps its own)." >&2
}

# t/1556 (2): from a .worktrees/<name> worktree with AI_TRIAD_DATA_ROOT unset, .aitriad.json's data_root ('../ai-triad-data') resolves relative to the
# WORKTREE (.worktrees/ai-triad-data), which does not exist, so tests that read the data (validation.data.test) failed the push. Resolve it from the MAIN
# checkout instead (git rev-parse --git-common-dir, then data_root from the main checkout's .aitriad.json, relative to that checkout), export it for the
# run and log it. If it cannot be resolved or the directory is missing, WARN naming the cause: never a silent pass. An AI_TRIAD_DATA_ROOT you set wins.
resolve_worktree_data_root() {
  if [ -n "${AI_TRIAD_DATA_ROOT:-}" ]; then return 0; fi
  _dr_git=$(git rev-parse --path-format=absolute --git-dir 2>/dev/null)
  _dr_common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
  if [ -z "$_dr_git" ] || [ -z "$_dr_common" ] || [ "$_dr_git" = "$_dr_common" ]; then return 0; fi   # the main checkout: .aitriad.json resolves as usual
  case "$_dr_common" in
    */.git) _dr_main=${_dr_common%/.git} ;;
    *) echo "pre-push: WARN this is a worktree of a repository whose common git dir ($_dr_common) is not a '.git' folder, so the main checkout cannot be found; AI_TRIAD_DATA_ROOT is unset and tests that read the data may fail. Set AI_TRIAD_DATA_ROOT." >&2; return 0 ;;
  esac
  _dr_cfg="$_dr_main/.aitriad.json"
  if [ ! -f "$_dr_cfg" ]; then
    echo "pre-push: WARN worktree with AI_TRIAD_DATA_ROOT unset, and the main checkout has no $_dr_cfg to read data_root from; tests that read the data may fail. Set AI_TRIAD_DATA_ROOT." >&2; return 0
  fi
  _dr_rel=$(sed -n 's/^[[:space:]]*"data_root"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$_dr_cfg" | head -1)
  if [ -z "$_dr_rel" ]; then
    echo "pre-push: WARN $_dr_cfg has no data_root; tests that read the data may fail in this worktree. Set AI_TRIAD_DATA_ROOT." >&2; return 0
  fi
  case "$_dr_rel" in /*|[A-Za-z]:*) _dr_abs=$_dr_rel ;; *) _dr_abs="$_dr_main/$_dr_rel" ;; esac
  if [ -d "$_dr_abs" ]; then
    # pwd -W: a Windows-style path where the shell has one (Git Bash); node (vitest) does not understand /c/Users/... and would not find the data
    AI_TRIAD_DATA_ROOT=$(cd "$_dr_abs" && { pwd -W 2>/dev/null || pwd; }); export AI_TRIAD_DATA_ROOT
    echo "pre-push: worktree: AI_TRIAD_DATA_ROOT unset, so the data root is taken from the main checkout: $AI_TRIAD_DATA_ROOT (data_root '$_dr_rel' in $_dr_cfg)." >&2
  else
    echo "pre-push: WARN worktree with AI_TRIAD_DATA_ROOT unset: the data root $_dr_abs (data_root '$_dr_rel' in $_dr_cfg, relative to the main checkout $_dr_main) does not exist, so tests that read the data (validation.data.test) will fail or skip. Clone ai-triad-data there or set AI_TRIAD_DATA_ROOT." >&2
  fi
  return 0
}

echo "pre-push: running CI's fast checks on changed files (AITRIAD_PREPUSH=skip to bypass)..."
FAILED=""
EXACT_FAILED=""
OLDIFS=$IFS
IFS='
'
for step in $PLAN; do
  IFS=$OLDIFS
  pkg=${step%%|*}; rest=${step#*|}; kind=${rest%%|*}; arg=${rest#*|}
  # File lists become positional args: split on TAB only, globbing off, then "$@" below.
  set -f; IFS=$TAB; set -- $arg; IFS=$OLDIFS; set +f
  start=$(date +%s)
  exact=""; tmp=""
  case "$kind" in
    eslint)         label="$pkg: eslint (changed files)"; for_batches eslint_batch "$@" ;;
    tsc)            label="$pkg: tsc -p $arg";            ( cd "$ROOT/$pkg" && run_clean pnpm exec tsc --noEmit -p "$arg" ) ;;
    script)         label="$pkg: pnpm run $arg";          ( cd "$ROOT/$pkg" && run_clean pnpm run --silent "$arg" ) ;;
    vitest-related)
      label="$pkg: vitest related (max ${VITEST_WORKERS} workers)"
      # t/1545: a pass marker from an earlier green run of this branch narrows a retry to the delta (see marker_prepare).
      log_vitest_settings
      resolve_worktree_data_root
      marker_prepare
      VT_LOG=$(mktemp)
      if [ "$DELTA_MODE" = delta ]; then
        if [ -z "$DELTA_LIST" ]; then
          echo "pre-push: delta run: 0 files, 0 tests (no vitest-related file differs from the tested tree)" >&2
          rc=0
        else
          set -f; IFS=$TAB; set -- $DELTA_LIST; IFS=$OLDIFS; set +f
          label="$pkg: vitest related, DELTA only (max ${VITEST_WORKERS} workers)"
          dn=$#
          if ! acquire_vitest_lock; then
            IFS='
'
            continue
          fi
          run_vitest_batches "$@"
          rc=$?
          release_vitest_lock
          [ $rc -eq 0 ] && echo "pre-push: delta run: $dn files, $(vitest_test_count) tests" >&2
        fi
      else
        if ! acquire_vitest_lock; then
          IFS='
'
          continue
        fi
        # t/1009: the machine-wide lock is held across ALL batches, released once after the last.
        run_vitest_batches "$@"
        rc=$?
        release_vitest_lock
      fi
      [ $rc -eq 0 ] && marker_write
      rm -f "$VT_LOG"; VT_LOG=""
      ( exit $rc ) ;;
    parse)
      label="PowerShell parse ($# file(s))"; exact=1
      if ! parse_pwsh=$(parse_check_pwsh); then
        echo "pre-push: WARN pwsh not found; skipping the PowerShell parse check (CI's Pester still loads these files)." >&2
        IFS='
'
        continue
      fi
      # t/614: the file list goes through a temp file, never the command line (as t/607's ps-lint step):
      # thousands of changed .ps1 files would pass Windows' ~32 K limit and block the push with an
      # unrelated error. printf is a builtin, so it has no such limit. Still the literal `pwsh` (t/289).
      tmp=$(mktemp -d) && extract_pushed "$tmp" "$@" && parselist=$(mktemp) && printf '%s\n' "$@" > "$parselist" &&
        ( cd "$tmp" && run_clean "$parse_pwsh" -NoProfile -NonInteractive -File "$ROOT/operations/devops/Test-PowerShellSyntax.ps1" -PathsFile "$parselist" ) >&2
      rc=$?
      rm -f "$parselist"
      ( exit $rc ) ;;
    ps-lint)
      # t/607: CI's repo-wide PowerShell lint suites, under CI's pinned Pester, for the suites whose
      # inputs changed. They scan the WORKING TREE, so they can only judge this push when the pushed sha
      # is the checked-out HEAD; with uncommitted lint inputs a failure warns (LINT_DIRTY), not blocks.
      label="PowerShell repo lints (Pester, CI's pin)"
      if ! command -v "$PWSH" >/dev/null 2>&1; then
        echo "pre-push: WARN pwsh not found; skipping the PowerShell repo lints (CI's test-powershell still runs them)." >&2
        IFS='
'
        continue
      fi
      if [ ! -f "$ROOT/operations/devops/Invoke-PrePushPsLint.ps1" ]; then
        echo "pre-push: WARN operations/devops/Invoke-PrePushPsLint.ps1 is missing; skipping the PowerShell repo lints (CI still runs them)." >&2
        IFS='
'
        continue
      fi
      if [ "$(git rev-parse HEAD 2>/dev/null)" != "$(git rev-parse "$HEAD" 2>/dev/null)" ]; then
        echo "pre-push: WARN skipping the PowerShell repo lints: the pushed commit ${HEAD} is not the checked-out HEAD, and these lints read the working tree. CI still runs them." >&2
        IFS='
'
        continue
      fi
      LINT_DIRTY=$(git status --porcelain --untracked-files=all -- $PSLINT_TRIGGERS 2>/dev/null | head -5)
      [ -n "$LINT_DIRTY" ] && echo "pre-push: WARN uncommitted changes to lint inputs, so a lint failure below will warn, not block:
$LINT_DIRTY" >&2
      # The changed paths go through a temp file, never the command line (Lead t/607#6): a train push
      # after a main merge can list thousands of paths and pass Windows' ~32 K command-line limit, which
      # would block the push with an unrelated error. printf is a shell builtin, so it has no such limit.
      lintlist=$(mktemp) && printf '%s\n' "$@" > "$lintlist"
      run_clean "$PWSH" -NoProfile -NonInteractive -File "$ROOT/operations/devops/Invoke-PrePushPsLint.ps1" -RepoRoot "$ROOT" -ChangedFilesPath "$lintlist" >&2
      rc=$?
      rm -f "$lintlist"
      if [ $rc -eq 3 ]; then
        echo "pre-push:   skip  $label (see the WARN above; not a pass)"
        IFS='
'
        continue
      fi
      if [ $rc -ne 0 ] && [ -n "$LINT_DIRTY" ]; then
        echo "pre-push:   WARN  $label failed, but lint inputs have uncommitted changes, so not blocking; CI judges the pushed commit."
        IFS='
'
        continue
      fi
      exact=1
      ( exit $rc ) ;;
    py_compile)
      label="Python py_compile ($# file(s))"; exact=1
      if ! pybin=$(find_python); then
        echo "pre-push: WARN python not found; skipping the Python compile check (CI still runs the Python tests)." >&2
        IFS='
'
        continue
      fi
      # Compiled inside the scratch dir, so no __pycache__ lands in the worktree. -I (isolated):
      # without it the scratch dir is sys.path[0], so a pushed top-level file named like a stdlib
      # module (py_compile.py, importlib/...) would run instead of it and could fake a pass.
      tmp=$(mktemp -d) && extract_pushed "$tmp" "$@" &&
        for_batches pycompile_batch "$@" ;;
    workflow-parse)
      # t/1003: the pushed workflow blobs must load as YAML and carry an `on:` trigger. A missing python, a missing
      # script or a missing PyYAML is a FAILURE here (the script exits 2 without PyYAML), never a skip.
      label="workflow YAML parse ($# file(s))"; exact=1
      CHECKYAML="$ROOT/.github/ci/check-workflow-yaml.py"
      if ! pybin=$(find_python); then
        echo "pre-push: BLOCKED python not found, so the workflow YAML parse (t/1003) cannot run; a workflow that does not parse is refused by GitHub. Install Python 3 with PyYAML, or ${BLOCK_HINT}" >&2
        ( exit 1 )
      elif [ ! -f "$CHECKYAML" ]; then
        echo "pre-push: BLOCKED $CHECKYAML is missing, so the workflow YAML parse (t/1003) cannot run. ${BLOCK_HINT}" >&2
        ( exit 1 )
      else
        # The pushed blobs go to a scratch dir; the script runs isolated (-I) so a pushed yaml.py cannot fake a pass.
        # One `git archive | tar` (two processes) instead of extract_pushed's one `git cat-file` per file: a push that
        # touches many workflows stayed under a second on Linux but took ~0.4s per file under Git for Windows.
        tmp=$(mktemp -d) && for_batches wfparse_batch "$@"
      fi ;;
  esac
  rc=$?
  [ -n "$exact" ] && [ -n "$tmp" ] && rm -rf "$tmp" && tmp=""
  secs=$(( $(date +%s) - start ))
  if [ $rc -eq 0 ]; then echo "pre-push:   ok    $label (${secs}s)"
  elif [ -n "$exact" ]; then echo "pre-push:   FAIL  $label (${secs}s)"; EXACT_FAILED="$EXACT_FAILED
  - $label"
  else echo "pre-push:   FAIL  $label (${secs}s)"; FAILED="$FAILED
  - $label"; fi
  IFS='
'
done
IFS=$OLDIFS

if [ -n "$FAILED" ] && [ -n "$DIRTY" ]; then
  echo "
pre-push: WARN these TypeScript checks failed, but uncommitted code in the tree means the failure
may not be this push's. Not blocking them; CI will judge the pushed commit:$FAILED" >&2
  FAILED=""
fi
if [ -n "$FAILED$EXACT_FAILED" ]; then
  echo "
pre-push: BLOCKED. These checks fail locally and would fail CI:$FAILED$EXACT_FAILED

  Fix them and push again. Override only if you must: AITRIAD_PREPUSH=skip git push" >&2
  exit 1
fi
exit 0
