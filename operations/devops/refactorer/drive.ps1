# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Drive one refactor packet (t/1070, t/1064 step 3): worktree, model session, time cap, verify, commit or discard, one results line.
.DESCRIPTION
    Takes the path of a packet written by packets.mjs and runs it end to end:

      1. Worktree. `.worktrees/refactor-<id>` under the repo root, created DETACHED at the tip of -Branch (default feat/t1031, TL
         p/233#534; created from origin/main when it does not exist yet). It is detached, not "on" the branch, because git lets one
         branch be checked out in ONE worktree only and every packet needs its own: a PASS commits in the detached worktree and then
         moves -Branch to that commit with a compare-and-swap `update-ref`, so packets accumulate on the branch, one after another,
         and a branch that moved meanwhile is an ERROR, never overwritten. The worktree path is asserted to be
         <repo>/.worktrees/refactor-*; the shared checkout is never used. A reused worktree must be clean, or the run refuses.
      1c. Mutation gate (t/1095). `node verify.mjs <packet> --repo <worktree> --mutation` (Quality's fault set, t/1067#23) runs the packet's tests
         against faults injected into the ORIGINAL function. Under 80% killed (or under 5 valid mutants, or a characterization test that does not
         exist yet) the result is UNDEFENDED: no session, no commit, the surviving mutants in logs/<id>.mutation.log. The way past it is a test
         written by the owner or the Tech Lead and a regenerated packet, never by the model that is then judged by it. TS/JS packets only.
      1b. Baseline (t/1081). `node verify.mjs <packet> --repo <worktree> --baseline` judges the tests and lint of the UNTOUCHED worktree
         before the model runs. A failure is an ERROR ('environment broken: ...'), no session, no commit; detail in logs/<id>.baseline.log.
      1d. Routing (t/1125). After the mutation gate and before any session, from measured facts only (never the model's own view): the route is
         `local` only when the packet cc <= -LocalMaxCc (15), the packet file is <= -LocalMaxLines (600) lines, and results.jsonl holds no earlier
         TIMEOUT or FAIL for this packet id. Otherwise it is `complex` (RefactorerComplex, 74fecdc3-2583-4d60-8a58-1fa7c5599cd7), with a
         routeReason naming the first rule that fired. A complex route starts NO local session: the result is ROUTED, exit 0, no commit, the
         worktree is untouched. An UNDEFENDED packet never reaches this step and never starts a session (its line says route complex, the
         mutation gate as the reason). Every results line carries route and routeReason (null / 'not reached' when the run ended before this step).
      2. Model session. -ModelCommand (or $env:REFACTOR_MODEL_COMMAND; absent is an error) is a command line run by `pwsh -Command`
         in the worktree. Its ONLY task is the packet: it gets $env:REFACTOR_PACKET (the path of a read-only private COPY of the packet, never the queue file; t/1095) and $env:REFACTOR_WORKTREE.
         The real local-model launcher is wired by the TL / Refactorer; tests use a stub.
      2b. Tripwire (t/1110). Just before and just after the session the driver snapshots (read-only) the repo's `git worktree list`, the names
         under .worktrees/, each OTHER worktree's HEAD and whether its .git exists, and the shared checkout's tracked status and HEAD. A worktree
         or folder that existed before and is gone or different after, a shared checkout HEAD that moved other than by fast-forward, or any change in its tracked status, is ERROR 'outside-touch' (report only: no
         commit, nothing restored or deleted, exit 2). A NEW sibling worktree is not a touch, and neither is a fast-forward of the shared HEAD. A
         legitimate concurrent change by another agent (uncommitted edits in the shared checkout, a worktree removed by its owner) can false-trip it; run the packet again.
      3. Cap. -CapMinutes (default 60). Past it the session's whole process tree is killed and the result is TIMEOUT.
      4. Verify. `node verify.mjs <packet> --repo <worktree>` runs when the session ends or is killed; its first line is recorded.
      5. PASS: commit with a PATHSPEC (the packet's file, plus its characterization test when it has one; never -a, never add -A),
         message `<ticket>: <function> CC <before>-><after>` (plus a Co-Authored-By trailer only when -CoAuthor is given). FAIL, TIMEOUT or ERROR: discard, with `git restore` and `git clean`
         limited to those same paths, after confirming the worktree is the expected one. TIMEOUT always discards (the session did not
         finish), whatever verify says. Changes OUTSIDE the packet's paths are never committed and never discarded: they are WARNed.
      6. One JSON line is appended to <repo>/.refactor-queue/results.jsonl:
         { id, result: PASS|FAIL|TIMEOUT|ERROR|UNDEFENDED|ROUTED, minutes, ccBefore, ccAfter, verify, route: local|complex|null, routeReason }.

    It NEVER pushes, opens PRs, comments on tickets or sends chat. Every failure is an ActionableError; every fallback is a WARN.
    Exit code: 0 PASS or ROUTED, 1 FAIL, TIMEOUT or UNDEFENDED, 2 ERROR or refused.
.PARAMETER Packet
    Path of the packet JSON.
.PARAMETER Branch
    The refactor branch the commits accumulate on. Default feat/t1031.
.PARAMETER ModelCommand
    The command line of the model session. Default $env:REFACTOR_MODEL_COMMAND.
.PARAMETER CapMinutes
    The session cap in minutes (fractions allowed). Default 60.
.PARAMETER RepoRoot
    The repository root. Default: the repo this script lives in.
.PARAMETER WorktreePath
    Override of the worktree path; it must still be <repo>/.worktrees/refactor-<something>, or the run is refused.
.PARAMETER VerifyScript
    The verify command. Default operations/devops/refactorer/verify.mjs next to this script.
.PARAMETER ToolsRoot
    A tree whose taxonomy-editor/node_modules holds ESLint, passed to verify as REFACTOR_TOOLS_ROOT. Default: the repo root.
.PARAMETER CoAuthor
    The Co-Authored-By trailer value (e.g. 'Name <email>') for the commit. Default: none, and then the commit has NO trailer: the model is
    the local one, not Claude, so a trailer naming an author is something the caller asks for, never a default (t/1074 S4).
.PARAMETER LocalMaxCc
    Routing (t/1125): the largest packet cc the LOCAL model is given. Above it the packet routes to RefactorerComplex. Default 15.
    Starting value (TL p/9#1279, t/1125), to be recalibrated from t/1124 timeout-by-size data; CC 15 is the pilot threshold.
.PARAMETER LocalMaxLines
    Routing (t/1125): the largest packet file (in lines, in the worktree) the local model is given. Above it: RefactorerComplex. Default 600.
    Starting value (TL p/9#1279, t/1125), to be recalibrated from t/1124 timeout-by-size data.
.PARAMETER SkipMutation
    Do not run the pre-session mutation gate (tests, or a deliberate override). Default: the gate runs for TS/JS packets.
.PARAMETER MutationCapMinutes
    The bound on the mutation run (verify.mjs --mutation). Past it the gate cannot decide and the result is ERROR. Default 10.
.PARAMETER SkipInstall
    Do not install taxonomy-editor's dependencies in a fresh worktree (tests, or a tree that already has them).
.PARAMETER InstallCommand
    The install command line, run at the worktree root. Default: pnpm install --frozen-lockfile (the WHOLE workspace: a --filter taxonomy-editor install
    skips lib's dependencies, so server suites that import lib cannot load on unchanged code; t/1081).
.PARAMETER InstallTimeoutMinutes
    The bound on each install attempt. Default 10. The install is OUTSIDE the model session's -CapMinutes.
.PARAMETER BaseRef
    What -Branch is created from when it does not exist. Default origin/main (WARN and HEAD when that ref is missing).
.EXAMPLE
    ./operations/devops/refactorer/drive.ps1 .refactor-queue/9b18718e5d4b.json
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)][string]$Packet,
    [string]$Branch = 'feat/t1031',
    [string]$ModelCommand = $env:REFACTOR_MODEL_COMMAND,
    [double]$CapMinutes = 60,
    [string]$RepoRoot,
    [string]$WorktreePath,
    [string]$VerifyScript,
    [string]$ToolsRoot,
    [string]$BaseRef = 'origin/main',
    [string]$CoAuthor = '',
    [switch]$SkipInstall,
    [switch]$SkipMutation,
    [double]$MutationCapMinutes = 10,
    # Routing limits: starting values (TL p/9#1279, t/1125), to be recalibrated from t/1124 timeout-by-size data; CC 15 is the pilot threshold.
    [int]$LocalMaxCc = 15,
    [int]$LocalMaxLines = 600,
    [string]$InstallCommand = 'pnpm install --frozen-lockfile',
    [double]$InstallTimeoutMinutes = 10
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot '..' '..' '..' 'scripts' 'AITriad' 'Private' 'New-ActionableError.ps1')

function Stop-Drive {
    param([string]$Goal, [string]$Problem, [string]$Location, [string[]]$NextSteps)
    $script:DriveExit = 2
    New-ActionableError -Goal $Goal -Problem $Problem -Location $Location -NextSteps $NextSteps -Throw
}

function Invoke-DriveGit {
    # Runs git in $Dir and returns { Out; Code }. Never throws: the caller decides.
    param([string]$Dir, [string[]]$Arguments)
    $clean = @{}
    foreach ($v in @(Get-ChildItem Env: | Where-Object { $_.Name -like 'GIT_*' })) { $clean[$v.Name] = $v.Value; Remove-Item "Env:$($v.Name)" }
    try {
        $out = & git -C $Dir @Arguments 2>&1
        [pscustomobject]@{ Out = (@($out) -join "`n"); Code = $LASTEXITCODE }
    }
    finally { foreach ($k in $clean.Keys) { Set-Item "Env:$k" $clean[$k] } }
}

function Invoke-DriveGitChecked {
    # Like Invoke-DriveGit, but a non-zero exit is an ActionableError naming the command and git's own output (t/1074 B3).
    param([string]$Dir, [string[]]$Arguments)
    $r = Invoke-DriveGit -Dir $Dir -Arguments $Arguments
    if ($r.Code -ne 0) {
        $script:DriveGitError = "git $($Arguments -join ' ') exited $($r.Code): $(($r.Out -split "`n")[0])"   # the results line says which command failed
        Stop-Drive -Goal "Run git $($Arguments[0]) in the worktree" -Problem "``git $($Arguments -join ' ')`` exited $($r.Code): $($r.Out)" -Location $Dir -NextSteps @('Look at the worktree by hand; the packet result is ERROR, not a verdict on the refactor')
    }
    $r
}

function Assert-DriveLinkedWorktree {
    # t/2089: before the driver changes files in $Dir (checkout --detach, and later restore, reset, clean, switch), the same guard verify.mjs
    # --mutation calls (worktree-guard.mjs, t/2078) must accept it: a LINKED worktree under .worktrees/. The path check above cannot see a nested
    # main repository sitting at .worktrees/refactor-*; the guard can. A refusal stops the run before anything is changed. It runs on the REUSE path
    # only: a worktree the driver has just made with `git worktree add` is linked by construction, and every later step runs in that same $wt.
    param([string]$Dir, [string]$Step)
    $guard = Join-Path $PSScriptRoot 'worktree-guard.mjs'
    $clean = @{}
    foreach ($v in @(Get-ChildItem Env: | Where-Object { $_.Name -like 'GIT_*' })) { $clean[$v.Name] = $v.Value; Remove-Item "Env:$($v.Name)" }
    try {
        $out = @(& node $guard $Dir 2>&1)
        $code = $LASTEXITCODE
    }
    finally { foreach ($k in $clean.Keys) { Set-Item "Env:$k" $clean[$k] } }
    if ($code -ne 0) {
        Stop-Drive -Goal "$Step in worktree $Dir" -Problem "the worktree guard refused it (exit $code): $($out -join "`n")" -Location 'drive.ps1 Assert-DriveLinkedWorktree (worktree-guard.mjs)' -NextSteps @('Remove the folder so the driver creates a linked worktree there, or pass -WorktreePath with one')
    }
}

function Get-DriveChangedPaths {
    # Every path `git status` reports in $Dir (modified, added, deleted, untracked files; a rename gives both names), '/'-separated.
    param([string]$Dir)
    $raw = (Invoke-DriveGitChecked -Dir $Dir -Arguments @('status', '--porcelain=v1', '-z', '-uall')).Out
    $parts = @($raw -split "`0" | Where-Object { $_ })
    $paths = [System.Collections.Generic.List[string]]::new()
    for ($i = 0; $i -lt $parts.Count; $i++) {
        $entry = $parts[$i]
        if ($entry.Length -lt 4) { continue }
        $paths.Add($entry.Substring(3).Replace('\', '/'))
        if ($entry[0] -in 'R', 'C' -or $entry[1] -in 'R', 'C') { $i++; if ($i -lt $parts.Count) { $paths.Add($parts[$i].Replace('\', '/')) } }
    }
    @($paths)
}

function Get-DriveOutsideSnapshot {
    # t/1110 tripwire: what lives OUTSIDE the packet's own worktree, read-only and cheap: the repo's worktree list (path, HEAD, branch, locked, whether
    # .git exists), the names under <repo>/.worktrees, and the shared checkout's tracked status and HEAD. Returns an ordered key -> value table.
    param([string]$RepoRoot, [string]$OwnLeaf)
    $snap = [ordered]@{}
    $listing = (Invoke-DriveGitChecked -Dir $RepoRoot -Arguments @('worktree', 'list', '--porcelain')).Out
    $first = $true
    foreach ($block in @($listing -split "(?:\r?\n){2,}")) {
        $isMain = $first; $first = $false   # the first entry is the shared checkout: its HEAD and status are the 'shared' keys below (a fast-forward is allowed there)
        if ($isMain) { continue }
        $lines = @($block -split "\r?\n" | Where-Object { $_ })
        $pathLine = $lines | Where-Object { $_ -like 'worktree *' } | Select-Object -First 1
        if (-not $pathLine) { continue }
        $path = $pathLine.Substring(9).Replace('\', '/').TrimEnd('/')
        if ($path -like "*/.worktrees/$OwnLeaf") { continue }   # the packet's own worktree changes by design
        # Siblings are compared on registered + .git present only: their HEAD, branch and locked lines change with every commit or checkout there.
        $hasGit = Test-Path -LiteralPath (Join-Path $path '.git')
        $snap["worktree $path"] = "registered git=$hasGit"
    }
    $wtRoot = Join-Path $RepoRoot '.worktrees'
    if (Test-Path -LiteralPath $wtRoot) {
        foreach ($d in @(Get-ChildItem -LiteralPath $wtRoot -Force -ErrorAction SilentlyContinue | Sort-Object Name)) {
            if ($d.Name -ne $OwnLeaf) { $snap["folder .worktrees/$($d.Name)"] = 'present' }
        }
    }
    $snap['shared HEAD'] = (Invoke-DriveGitChecked -Dir $RepoRoot -Arguments @('rev-parse', 'HEAD')).Out.Trim()
    $snap['shared status'] = (Invoke-DriveGitChecked -Dir $RepoRoot -Arguments @('status', '--porcelain', '--untracked-files=no')).Out.Trim()
    $snap
}

function Compare-DriveOutsideSnapshot {
    # Items that existed BEFORE and are gone or different now. A NEW worktree or folder is not a touch; any change of the shared status is.
    param($Before, $After, [string]$RepoRoot)
    $found = [System.Collections.Generic.List[string]]::new()
    foreach ($k in $Before.Keys) {
        if ($k -eq 'shared status') {
            if ($Before[$k] -ne $After[$k]) {
                $diff = @(Compare-Object -ReferenceObject @($Before[$k] -split "\r?\n" | Where-Object { $_ }) -DifferenceObject @($After[$k] -split "\r?\n" | Where-Object { $_ }) | ForEach-Object { "$($_.SideIndicator -eq '<=' ? 'was' : 'now'): $($_.InputObject)" })
                $found.Add("the shared checkout's status changed ($($diff -join '; '))")
            }
        }
        elseif ($k -eq 'shared HEAD') {
            # The shared checkout is fast-forwarded routinely (sync, every merge) during a 60 minute session: a fast-forward is not a touch.
            if ($Before[$k] -ne $After[$k]) {
                $ff = Invoke-DriveGit -Dir $RepoRoot -Arguments @('merge-base', '--is-ancestor', $Before[$k], $After[$k])
                if ($ff.Code -ne 0) { $found.Add("the shared checkout's HEAD moved from $($Before[$k]) to $($After[$k]), which is not a fast-forward") }
            }
        }
        elseif (-not $After.Contains($k)) { $found.Add("removed: $k") }
        elseif ($Before[$k] -ne $After[$k]) { $found.Add("changed: $k (was $($Before[$k]); now $($After[$k]))") }
    }
    @($found)
}

function Get-DrivePacket {
    param([string]$Path)
    try { $p = Get-Content -LiteralPath $Path -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop }
    catch { Stop-Drive -Goal 'Read the work packet' -Problem "it is not readable JSON ($($_.Exception.Message))" -Location $Path -NextSteps @('Pass the path of a packet written by packets.mjs') }
    $missing = @('id', 'file', 'function', 'cc', 'ticket') | Where-Object { -not $p.PSObject.Properties[$_] -or [string]::IsNullOrWhiteSpace([string]$p.$_) }
    if (@($missing).Count -gt 0) {
        Stop-Drive -Goal 'Read the work packet' -Problem "it lacks $(@($missing) -join ', ')" -Location $Path -NextSteps @('Regenerate it with packets.mjs')
    }
    if ([string]$p.id -notmatch '^[0-9a-f]{6,40}$') {
        Stop-Drive -Goal 'Read the work packet' -Problem "its id '$($p.id)' is not a hex packet id" -Location $Path -NextSteps @('Regenerate it with packets.mjs')
    }
    $p
}

function Stop-DriveTree {
    # Kills a process and everything it started.
    param([int]$ProcessId)
    if ($IsWindows) { $null = & taskkill.exe /PID $ProcessId /T /F 2>&1; return }
    # t/1078 item 6: a process started through setsid (Invoke-DriveProcess) leads its own process group, so one signal to the negative
    # pid reaches every descendant, including ones that detached from their parent. The walk below is the fallback (and a second pass).
    $null = & kill -KILL -- "-$ProcessId" 2>&1
    $kids = @(& pgrep -P $ProcessId 2>$null)
    foreach ($k in $kids) { Stop-DriveTree -ProcessId ([int]$k) }
    $null = & kill -KILL $ProcessId 2>&1
}

function Test-WorkspaceInstalled {
    # t/1081: the workspace is installed only when the root AND the two packages verify's tests load from have a node_modules; a partial
    # install (taxonomy-editor only, say) is NOT installed, so the install runs.
    param([string]$Root)
    foreach ($rel in @('node_modules', 'taxonomy-editor/node_modules', 'lib/node_modules')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Root $rel))) { return $false }
    }
    $true
}

function Invoke-DriveProcess {
    # Runs a command line with `pwsh -Command` in $Dir, output to $LogPath, bounded; past the bound its whole tree is killed.
    param([string]$CommandLine, [string]$Dir, [string]$LogPath, [double]$TimeoutMinutes)
    $file = (Get-Process -Id $PID).Path
    $psArgs = @('-NoProfile', '-NonInteractive', '-Command', $CommandLine)
    if (-not $IsWindows) {
        # t/1078 item 6: setsid makes the child a process-group leader (its pgid is its pid), so Stop-DriveTree can signal the whole group.
        $setsid = Get-Command setsid -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($setsid) { $psArgs = @($file) + $psArgs; $file = [string]$setsid.Source }
        else { Write-Warning 'drive.ps1: setsid is not available; a timed-out session is stopped by walking its child processes (descendants that detached may survive)' }
    }
    $p = Start-Process -FilePath $file -ArgumentList $psArgs -WorkingDirectory $Dir `
        -PassThru -NoNewWindow -RedirectStandardOutput $LogPath -RedirectStandardError "$LogPath.err"
    $timed = $false
    if (-not $p.WaitForExit([int][math]::Ceiling($TimeoutMinutes * 60000))) {
        $timed = $true
        Stop-DriveTree -ProcessId $p.Id
        $null = $p.WaitForExit(10000)
    }
    [pscustomobject]@{ TimedOut = $timed; ExitCode = $(if ($timed) { $null } else { $p.ExitCode }); ProcessId = $p.Id }
}

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$script:DriveExit = 2
$script:DriveGitError = $null
$result = 'ERROR'; $ccBefore = $null; $ccAfter = $null; $verifyLine = ''; $id = ''
$route = $null; $routeReason = 'not reached: the run ended before the routing step'
$queueDir = $null; $resultsPath = $null; $packetCopy = $null; $sessionDir = $null; $sessionPacket = $null

try {
    # --- Refuse before touching anything ---------------------------------------------------------------------------------------
    $pkt = Get-DrivePacket -Path $Packet
    $id = [string]$pkt.id
    $ccBefore = [int]$pkt.cc
    if ([string]::IsNullOrWhiteSpace($ModelCommand)) {
        Stop-Drive -Goal "Run the model session for packet $id" -Problem 'no model command: -ModelCommand is empty and $env:REFACTOR_MODEL_COMMAND is not set' -Location 'drive.ps1 -ModelCommand' -NextSteps @('Pass -ModelCommand "<command line>" (a stub in tests, the local-model launcher in real runs)', 'Or set $env:REFACTOR_MODEL_COMMAND')
    }
    if ($CapMinutes -le 0) {
        Stop-Drive -Goal "Run the model session for packet $id" -Problem "-CapMinutes $CapMinutes is not positive" -Location 'drive.ps1 -CapMinutes' -NextSteps @('Pass a number of minutes such as 60')
    }
    if (-not $RepoRoot) { $RepoRoot = (Invoke-DriveGitChecked -Dir $PSScriptRoot -Arguments @('rev-parse', '--show-toplevel')).Out.Trim() }
    $RepoRoot = [System.IO.Path]::GetFullPath($RepoRoot)
    if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot '.git'))) {
        Stop-Drive -Goal "Drive packet $id" -Problem "$RepoRoot is not a git repository root" -Location 'drive.ps1 -RepoRoot' -NextSteps @('Pass the repository root')
    }
    $worktrees = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot '.worktrees'))
    if (-not $WorktreePath) { $WorktreePath = Join-Path $worktrees "refactor-$id" }
    $wt = [System.IO.Path]::GetFullPath($WorktreePath)
    $sep = [System.IO.Path]::DirectorySeparatorChar
    $leaf = Split-Path -Leaf $wt
    $cmp = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
    if (-not ((Split-Path -Parent $wt).TrimEnd($sep).Equals($worktrees.TrimEnd($sep), $cmp) -and $leaf.StartsWith('refactor-', [StringComparison]::Ordinal))) {
        Stop-Drive -Goal "Drive packet $id" -Problem "the worktree path $wt is not $worktrees$($sep)refactor-*; the shared checkout and other folders are never used" -Location 'drive.ps1 -WorktreePath' -NextSteps @("Leave -WorktreePath out, or use $worktrees$($sep)refactor-<name>")
    }
    $verify = if ($VerifyScript) { $VerifyScript } else { Join-Path $PSScriptRoot 'verify.mjs' }
    if (-not (Test-Path -LiteralPath $verify)) {
        Stop-Drive -Goal "Drive packet $id" -Problem "the verify script $verify does not exist" -Location 'drive.ps1 -VerifyScript' -NextSteps @('Check that operations/devops/refactorer/verify.mjs is in this checkout')
    }
    $queueDir = Join-Path $RepoRoot '.refactor-queue'
    New-Item -ItemType Directory -Force -Path $queueDir | Out-Null

    # --- Branch tip, and the branch must not be checked out anywhere -----------------------------------------------------------
    $ref = "refs/heads/$Branch"
    $tip = Invoke-DriveGit -Dir $RepoRoot -Arguments @('rev-parse', '--verify', '--quiet', $ref)
    if ($tip.Code -ne 0) {
        $base = Invoke-DriveGit -Dir $RepoRoot -Arguments @('rev-parse', '--verify', '--quiet', $BaseRef)
        $from = $BaseRef
        if ($base.Code -ne 0) {
            Write-Warning "drive.ps1: $BaseRef does not exist; creating $Branch from HEAD instead."
            $base = Invoke-DriveGit -Dir $RepoRoot -Arguments @('rev-parse', '--verify', 'HEAD'); $from = 'HEAD'
        }
        if ($base.Code -ne 0) { Stop-Drive -Goal "Create branch $Branch" -Problem "neither $BaseRef nor HEAD resolves: $($base.Out)" -Location $RepoRoot -NextSteps @('Make a first commit, or fetch origin') }
        $made = Invoke-DriveGit -Dir $RepoRoot -Arguments @('update-ref', $ref, $base.Out.Trim())
        if ($made.Code -ne 0) { Stop-Drive -Goal "Create branch $Branch" -Problem $made.Out -Location $RepoRoot -NextSteps @('Check the branch name') }
        Write-Warning "drive.ps1: branch $Branch did not exist; created it at $from."
        $tip = Invoke-DriveGitChecked -Dir $RepoRoot -Arguments @('rev-parse', $ref)
    }
    $tipSha = $tip.Out.Trim()
    $listing = (Invoke-DriveGitChecked -Dir $RepoRoot -Arguments @('worktree', 'list', '--porcelain')).Out
    if ($listing -match "(?m)^branch $([regex]::Escape($ref))\s*$") {
        Stop-Drive -Goal "Drive packet $id" -Problem "branch $Branch is checked out in a worktree, so the driver cannot move it safely. A Refactorer worktree that has $Branch checked out will cause exactly this: the driver makes its own detached worktree per packet and advances the branch itself." -Location $RepoRoot -NextSteps @("Switch that worktree off $Branch (check out another branch or detach it), then run again", "Or pass -Branch with a branch that no worktree has")
    }

    # --- Worktree: create detached at the tip, or reuse a clean one ------------------------------------------------------------
    if (Test-Path -LiteralPath $wt) {
        $top = (Invoke-DriveGitChecked -Dir $wt -Arguments @('rev-parse', '--show-toplevel')).Out.Trim()
        if ([System.IO.Path]::GetFullPath($top) -ne $wt) {
            Stop-Drive -Goal "Reuse worktree $wt" -Problem "it exists but is not a git worktree root (git says $top)" -Location $wt -NextSteps @('Remove the folder, or pick another -WorktreePath')
        }
        $dirty = (Invoke-DriveGitChecked -Dir $wt -Arguments @('status', '--porcelain')).Out
        if ($dirty.Trim()) {
            Stop-Drive -Goal "Reuse worktree $wt" -Problem "it has uncommitted changes, which the driver will not discard because it did not make them:`n$dirty" -Location $wt -NextSteps @('Commit or discard them by hand, then run again')
        }
        Assert-DriveLinkedWorktree -Dir $wt -Step "Reuse"
        $moved = Invoke-DriveGit -Dir $wt -Arguments @('checkout', '--detach', '--quiet', $tipSha)
        if ($moved.Code -ne 0) { Stop-Drive -Goal "Reuse worktree $wt" -Problem $moved.Out -Location $wt -NextSteps @('Remove the worktree and run again') }
    }
    else {
        $added = Invoke-DriveGit -Dir $RepoRoot -Arguments @('worktree', 'add', '--detach', '--quiet', $wt, $tipSha)
        if ($added.Code -ne 0) { Stop-Drive -Goal "Create worktree $wt" -Problem $added.Out -Location $RepoRoot -NextSteps @('Check that the path is free and git is healthy') }
    }

    # From here on this is a RUN: whatever happens is recorded in results.jsonl. A refusal above is not a run and writes no line.
    $resultsPath = Join-Path $queueDir 'results.jsonl'

    $logDir = Join-Path $queueDir 'logs'
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
    $log = Join-Path $logDir "$id.log"

    # --- Dependencies: TS packets in a worktree missing any workspace node_modules (verify's lint and Vitest need them) -----------
    # Outside the model session's cap. A failed install is an ERROR, never a FAIL: the model has not been given a fair run yet.
    $isTs = ([string]$pkt.file) -match '\.(ts|tsx|js|jsx|mjs|cjs)$'
    if (-not $SkipInstall -and $isTs -and -not (Test-WorkspaceInstalled -Root $wt)) {
        $why = ''
        $installed = $false
        for ($attempt = 1; $attempt -le 2 -and -not $installed; $attempt++) {
            $r = Invoke-DriveProcess -CommandLine $InstallCommand -Dir $wt -LogPath (Join-Path $logDir "$id.install.log") -TimeoutMinutes $InstallTimeoutMinutes
            if (-not $r.TimedOut -and $r.ExitCode -eq 0) { $installed = $true; break }
            $why = if ($r.TimedOut) { "it ran past the $InstallTimeoutMinutes minute bound and was killed" } else { "it exited $($r.ExitCode)" }
            if ($attempt -lt 2) { Write-Warning "drive.ps1: dependency install attempt $attempt failed ($why); retrying once." }
        }
        if (-not $installed) {
            $verifyLine = "install failed after 2 attempts: $why"
            Stop-Drive -Goal "Install taxonomy-editor's dependencies for packet $id" -Problem "install failed after 2 attempts ($why); the model session was not started and the result is ERROR, not FAIL" -Location "$wt (log: $(Join-Path $logDir "$id.install.log"))" -NextSteps @("Run it by hand in the worktree: $InstallCommand", 'Then run the packet again (or pass -SkipInstall when the tree already has its dependencies)')
        }
    }

    # t/1074 B1: verify judges a PRIVATE COPY of the packet, made before the session. The model's task includes the packet file, so a
    # session that edited targetCc, testCommand or file in the live packet would otherwise change what verify checks. The live packet is
    # hashed too: if it differs after the session the run is an ERROR.
    $packetFull = [System.IO.Path]::GetFullPath($Packet)
    $packetCopy = Join-Path ([System.IO.Path]::GetTempPath()) "refactor-packet-$id-$([guid]::NewGuid().ToString('N')).json"
    Copy-Item -LiteralPath $packetFull -Destination $packetCopy
    $packetHash = (Get-FileHash -LiteralPath $packetCopy -Algorithm SHA256).Hash

    # t/1081 change 6: the per-packet commit branch. A leftover from an earlier run is refused, never overwritten.
    $tmpBranch = "refactor/$id"
    if ((Invoke-DriveGit -Dir $RepoRoot -Arguments @('rev-parse', '--verify', '--quiet', "refs/heads/$tmpBranch")).Code -eq 0) {
        $verifyLine = "a branch $tmpBranch from an earlier run still exists; delete it (git branch -D $tmpBranch) and run again"
        Stop-Drive -Goal "Drive packet $id" -Problem "the temp branch $tmpBranch already exists, so a leftover of an earlier run could be overwritten" -Location $RepoRoot -NextSteps @("Look at it: git log $tmpBranch", "Then delete it: git branch -D $tmpBranch")
    }

    # --- Baseline (t/1081): the tests and lint of the UNTOUCHED worktree, before the model is given a turn --------------------------
    # Tests or lint that fail on unchanged code mean the environment is broken (a missing dependency, say), and a session run on it could
    # only end in a FAIL that blames the model. That is an ERROR: no session, no commit. verify.mjs --baseline is the one implementation.
    $env:REFACTOR_TOOLS_ROOT = if ($ToolsRoot) { $ToolsRoot } else { $RepoRoot }
    $bOut = @(& node $verify $packetCopy --repo $wt --baseline 2>&1)
    $bCode = $LASTEXITCODE
    Remove-Item Env:REFACTOR_TOOLS_ROOT -ErrorAction SilentlyContinue
    $bFirst = if ($bOut.Count -gt 0) { [string]$bOut[0] } else { '' }
    if ($bCode -ne 0 -or $bFirst -notmatch '^PASS ') {
        $baselineLog = Join-Path $logDir "$id.baseline.log"
        Set-Content -LiteralPath $baselineLog -Value (@($bOut | ForEach-Object { [string]$_ }) -join "`n") -Encoding utf8
        $verifyLine = "environment broken: $(if ($bFirst) { $bFirst } else { "verify --baseline exited $bCode with no output" })"
        Stop-Drive -Goal "Baseline packet $id" -Problem "the tests or lint fail on the UNTOUCHED worktree, so the environment is broken, not the refactor: $bFirst" -Location "$wt (detail: $baselineLog)" -NextSteps @('Fix the environment (dependencies, a broken test), then run the packet again', 'The model session was not started and nothing was committed')
    }

    # --- Mutation gate (t/1095 part 3): do the packet's tests DEFEND the function? ----------------------------------------------------
    # verify.mjs --mutation injects Quality's fault set (t/1067#23) into the ORIGINAL function and runs the packet's testCommand per mutant. Under
    # 80% (or under 5 valid mutants, or a characterization test that does not exist yet) the result is UNDEFENDED: no session, no commit. A packet
    # whose characterizationTest is still to be written is UNDEFENDED by design, and gets past it only when the owner or the Tech Lead writes
    # that test and regenerates the packet: the driver never lets the model both write the test and be judged by it. TS/JS packets only.
    if (-not $SkipMutation -and $isTs) {
        $env:REFACTOR_TOOLS_ROOT = if ($ToolsRoot) { $ToolsRoot } else { $RepoRoot }
        $mOut = @(& node $verify $packetCopy --repo $wt --mutation --mutation-cap-min $MutationCapMinutes 2>&1)
        $mCode = $LASTEXITCODE
        Remove-Item Env:REFACTOR_TOOLS_ROOT -ErrorAction SilentlyContinue
        $mFirst = if ($mOut.Count -gt 0) { [string]$mOut[0] } else { '' }
        $mutationLog = Join-Path $logDir "$id.mutation.log"
        Set-Content -LiteralPath $mutationLog -Value (@($mOut | ForEach-Object { [string]$_ }) -join "`n") -Encoding utf8
        # t/1095 (TL gate read, p/9#1220): whatever verify --mutation said (a verdict, UNKNOWN, a crash), the worktree must be CLEAN before the
        # model starts. If node died mid-mutant (crash, OOM, kill) mutation.mjs's restore never ran and the model would refactor a MUTATED function,
        # and the mutation could be committed as the refactor. Dirty = ERROR 'mutation-dirty': no session, no commit, and the worktree and the
        # mutated file are LEFT as they are (not restored) so a person sees them.
        $mDirty = @(Get-DriveChangedPaths -Dir $wt)
        $mFileDiff = Invoke-DriveGit -Dir $wt -Arguments @('diff', '--quiet', 'HEAD', '--', [string]$pkt.file)
        if ($mDirty.Count -gt 0 -or $mFileDiff.Code -ne 0) {
            $named = if ($mDirty.Count -gt 0) { $mDirty -join ', ' } else { [string]$pkt.file }
            $verifyLine = "mutation-dirty: mutation left the worktree modified: $named (verify --mutation said: $(if ($mFirst) { $mFirst } else { "exit $mCode, no output" }))"
            Stop-Drive -Goal "Mutation-check packet $id" -Problem "mutation left the worktree modified: $named. The mutation run did not put the file back (a killed or crashed process never reaches its restore), so the session was not started and nothing was committed or restored." -Location "$wt (detail: $mutationLog)" -NextSteps @("Look at the worktree: git -C $wt status; git -C $wt diff", "Put it back by hand (git -C $wt checkout HEAD -- $($pkt.file)) once you have seen it, then run the packet again")
        }
        if ($mCode -eq 1 -and $mFirst -match '^FAIL mutation=') {
            $result = 'UNDEFENDED'
            $route = 'complex'; $routeReason = "mutation gate UNDEFENDED ($mFirst): no local session; the tests must be written first"
            $verifyLine = $mFirst
            $script:DriveExit = 1
            Write-Warning "drive.ps1: packet $id is UNDEFENDED: the packet's tests do not defend the function ($mFirst). Surviving mutants: $mutationLog"
            throw 'UNDEFENDED'   # caught below: the results line is written, no session, no commit
        }
        elseif ($mCode -ne 0 -or $mFirst -notmatch '^PASS mutation=') {
            $verifyLine = "mutation check could not run: $(if ($mFirst) { $mFirst } else { "verify --mutation exited $mCode with no output" })"
            Stop-Drive -Goal "Mutation-check packet $id" -Problem "verify.mjs --mutation did not return a verdict (exit $mCode): $mFirst" -Location "$wt (detail: $mutationLog)" -NextSteps @('Fix what it reports (or raise -MutationCapMinutes when it ran out of time), then run the packet again', 'The model session was not started and nothing was committed')
        }
    }
    elseif (-not $SkipMutation) {
        Write-Warning "drive.ps1: the mutation gate applies to TypeScript/JavaScript packets only; packet $id ($($pkt.file)) is not gated."
    }

    # --- Routing (t/1125): local model or RefactorerComplex, from measured facts, before any session -----------------------------------
    # The first rule that fires names the reason. A complex route starts no session and changes nothing: result ROUTED, exit 0.
    $fileLines = $null; $fileReadError = $null
    $fileAbs = Join-Path $wt ([string]$pkt.file)
    try { $fileLines = @([System.IO.File]::ReadAllLines($fileAbs)).Count }
    catch { $fileReadError = $_.Exception.Message.Split("`n")[0]; Write-Warning "drive.ps1: routing could not read $($pkt.file) to count its lines ($fileReadError); the packet routes complex, never local on a guess." }
    $priorBad = @(); $resultsReadError = $null
    if (Test-Path -LiteralPath $resultsPath) {
        try {
            $priorBad = @(Get-Content -LiteralPath $resultsPath -ErrorAction Stop | Where-Object { $_ } | ForEach-Object {
                    $obj = $null
                    try { $obj = $_ | ConvertFrom-Json -ErrorAction Stop } catch { Write-Warning "drive.ps1: routing skipped an unreadable (truncated or malformed) line in $resultsPath."; return }
                    # A valid JSON line need not be a result line (`{}`, `42`, `"x"`): under StrictMode reading `.id` on it would throw and ERROR every later packet.
                    if ($obj -isnot [pscustomobject] -or -not $obj.PSObject.Properties['id'] -or -not $obj.PSObject.Properties['result']) {
                        Write-Warning "drive.ps1: routing skipped a line in $resultsPath that is not a result line (no id or result)."; return
                    }
                    $obj
                } | Where-Object { [string]$_.id -eq $id -and [string]$_.result -in 'TIMEOUT', 'FAIL' })
        }
        catch { $resultsReadError = $_.Exception.Message.Split("`n")[0]; Write-Warning "drive.ps1: routing could not read $resultsPath ($resultsReadError); the packet routes complex." }
    }
    $routeReason = $null
    if ($ccBefore -gt $LocalMaxCc) { $routeReason = "cc $ccBefore is over the local limit $LocalMaxCc" }
    elseif ($fileReadError) { $routeReason = "could not read the file $($pkt.file) ($fileReadError)" }
    elseif ($fileLines -gt $LocalMaxLines) { $routeReason = "the file has $fileLines lines, over the local limit $LocalMaxLines" }
    elseif ($resultsReadError) { $routeReason = "could not read results.jsonl ($resultsReadError)" }
    elseif ($priorBad.Count -gt 0) { $routeReason = "an earlier local run of this packet ended $(($priorBad | ForEach-Object { $_.result } | Select-Object -Last 1)) (results.jsonl)" }
    if ($routeReason) {
        $route = 'complex'
        $result = 'ROUTED'
        $verifyLine = "routed to RefactorerComplex (74fecdc3-2583-4d60-8a58-1fa7c5599cd7): $routeReason; no local session"
        throw 'ROUTED'   # caught below: the results line is written, no session, no commit, the worktree untouched
    }
    $route = 'local'; $routeReason = "cc $ccBefore <= $LocalMaxCc, $fileLines lines <= $LocalMaxLines, no earlier TIMEOUT or FAIL for this packet"

    # t/1095 (1): the session gets its OWN read-only COPY of the packet in a private directory, and REFACTOR_PACKET points at that copy: the
    # queue path never reaches the session (neither the env var nor, through the launcher, the prompt). A packet rewritten by a session used to
    # corrupt the queue file (pilot packet 2). The copy is hashed too: if the session got past the read-only mark and edited it, the run is an ERROR.
    $sessionDir = Join-Path ([System.IO.Path]::GetTempPath()) "refactor-session-$id-$([guid]::NewGuid().ToString('N'))"
    $null = New-Item -ItemType Directory -Path $sessionDir
    if (-not $IsWindows) { & chmod 700 $sessionDir }
    $sessionPacket = Join-Path $sessionDir "$id.json"
    Copy-Item -LiteralPath $packetCopy -Destination $sessionPacket
    Set-ItemProperty -LiteralPath $sessionPacket -Name IsReadOnly -Value $true
    if (-not $IsWindows) { & chmod 444 $sessionPacket; & chmod 500 $sessionDir }
    $sessionHash = (Get-FileHash -LiteralPath $sessionPacket -Algorithm SHA256).Hash

    # --- Model session, capped -------------------------------------------------------------------------------------------------
    $outsideBefore = Get-DriveOutsideSnapshot -RepoRoot $RepoRoot -OwnLeaf $leaf   # t/1110
    $env:REFACTOR_PACKET = $sessionPacket   # the private read-only copy, never the queue path (t/1095)
    $env:REFACTOR_WORKTREE = $wt
    $session = Invoke-DriveProcess -CommandLine $ModelCommand -Dir $wt -LogPath $log -TimeoutMinutes $CapMinutes
    $timedOut = $session.TimedOut
    if ($timedOut) { Write-Warning "drive.ps1: the model session ran past the $CapMinutes minute cap; killed its process tree (pid $($session.ProcessId))." }
    Remove-Item Env:REFACTOR_PACKET, Env:REFACTOR_WORKTREE -ErrorAction SilentlyContinue

    # t/1110 tripwire (TL p/9#1230): report-only detection that the session touched anything outside its own worktree. Nothing is restored or deleted.
    $touched = @(Compare-DriveOutsideSnapshot -Before $outsideBefore -After (Get-DriveOutsideSnapshot -RepoRoot $RepoRoot -OwnLeaf $leaf) -RepoRoot $RepoRoot)
    if ($touched.Count -gt 0) {
        $shown = @($touched | Select-Object -First 10)
        $more = if ($touched.Count -gt 10) { " (+$($touched.Count - 10) more)" } else { '' }
        $verifyLine = "outside-touch: session touched paths outside its worktree: $($shown -join '; ')$more"
        Stop-Drive -Goal "Check that the session for packet $id stayed in its worktree" -Problem "session touched paths outside its worktree: $($shown -join '; ')$more. Nothing was committed, restored or deleted by the driver." -Location $RepoRoot -NextSteps @('Look at what changed, and at the session log', 'A legitimate change by someone else at the same time (another agent creating or removing a worktree, committing in the shared checkout) can trip this; if so, run the packet again')
    }

    # t/1074 B1: the live packet must be what it was. (A packet that vanished or cannot be read counts as changed.)
    $liveHash = try { (Get-FileHash -LiteralPath $packetFull -Algorithm SHA256 -ErrorAction Stop).Hash } catch { '' }
    $copyHash = try { (Get-FileHash -LiteralPath $sessionPacket -Algorithm SHA256 -ErrorAction Stop).Hash } catch { '' }
    if ($liveHash -ne $packetHash -or $copyHash -ne $sessionHash) {
        $verifyLine = 'the model changed or removed the packet file; its work was not verified or committed'
        Stop-Drive -Goal "Verify packet $id" -Problem "the packet file $packetFull changed during the model session (sha256 $packetHash before, '$liveHash' after), so the session may have tried to change what verify checks" -Location $packetFull -NextSteps @("Look at what the session did in $wt (nothing was committed or discarded)", 'Regenerate the packet with packets.mjs, and run it again')
    }

    # t/1074 B4: the session must leave HEAD exactly where it started. A commit (or a reset, or a checkout) made by the model is not the
    # driver's commit: it is never published, the worktree is kept as it is, and the line names the extra commits.
    $headNow = (Invoke-DriveGitChecked -Dir $wt -Arguments @('rev-parse', 'HEAD')).Out.Trim()
    if ($headNow -ne $tipSha) {
        $extra = @((Invoke-DriveGitChecked -Dir $wt -Arguments @('log', '--oneline', "$tipSha..HEAD")).Out -split "`n" | Where-Object { $_.Trim() })
        $what = if ($extra.Count -gt 0) { "the model made $($extra.Count) commit(s) in the worktree: $($extra -join '; ')" } else { "the model moved HEAD from $tipSha to $headNow" }
        $verifyLine = "$what (not published; the worktree is kept)"
        Stop-Drive -Goal "Verify packet $id" -Problem "HEAD is no longer the commit the worktree started at ($tipSha): $what" -Location $wt -NextSteps @("Look at the worktree: $wt (nothing was committed to $Branch, nothing was discarded)", 'Only the driver commits, after verify passes; run the packet again once the worktree is reset by hand')
    }

    # --- Verify ----------------------------------------------------------------------------------------------------------------
    $env:REFACTOR_TOOLS_ROOT = if ($ToolsRoot) { $ToolsRoot } else { $RepoRoot }
    $vOut = @(& node $verify $packetCopy --repo $wt 2>&1)
    $vCode = $LASTEXITCODE
    Remove-Item Env:REFACTOR_TOOLS_ROOT -ErrorAction SilentlyContinue
    $verifyLine = if ($vOut.Count -gt 0) { [string]$vOut[0] } else { '' }
    if ($verifyLine -match '^(PASS|FAIL) cc=(\d+)/') { $ccAfter = [int]$Matches[2] }
    $verdictPass = ($vCode -eq 0 -and $verifyLine -match '^PASS ')
    # t/1078 item 4: only exit 0 (PASS) and 1 (FAIL) with a PASS/FAIL first line are verdicts. A verify that crashed (exit 2, an
    # ActionableError, no PASS/FAIL line) is an ERROR: the refactor was never judged, so its changes are kept, not discarded as a FAIL.
    if (-not $timedOut -and ($vCode -notin 0, 1 -or $verifyLine -notmatch '^(PASS|FAIL) ')) {
        if (-not $verifyLine) { $verifyLine = "verify exited $vCode with no output" }
        Stop-Drive -Goal "Verify packet $id" -Problem "verify.mjs did not return a verdict (exit $vCode): $verifyLine" -Location $wt -NextSteps @("The packet's changes are kept in $wt (not committed, not discarded)", 'Fix what verify reports, then run the packet again')
    }

    # --- Commit or discard, inside the worktree only ---------------------------------------------------------------------------
    $paths = @([string]$pkt.file)
    if ($pkt.PSObject.Properties['characterizationTest'] -and $pkt.characterizationTest -and $pkt.characterizationTest.PSObject.Properties['path']) {
        $paths += [string]$pkt.characterizationTest.path
    }
    $top = (Invoke-DriveGitChecked -Dir $wt -Arguments @('rev-parse', '--show-toplevel')).Out.Trim()
    if ([System.IO.Path]::GetFullPath($top) -ne $wt) {
        Stop-Drive -Goal "Finish packet $id" -Problem "the worktree is not where it should be (git says $top, expected $wt); nothing was committed or discarded" -Location $wt -NextSteps @('Look at the worktree by hand')
    }
    # t/1074 B2: ANY change outside the packet's paths (the file, plus its characterization test) is a FAIL, whatever verify said: the
    # session touched something it was not given. Only the packet paths are discarded below; what the model made elsewhere is never deleted.
    $packetSet = @($paths | ForEach-Object { $_.Replace('\', '/') })
    $stray = @(Get-DriveChangedPaths -Dir $wt | Where-Object { $_ -notin $packetSet })
    if ($timedOut) {
        $result = 'TIMEOUT'
    }
    elseif ($stray.Count -gt 0) {
        $result = 'FAIL'
        $verifyLine = "stray changes outside the packet's paths: $($stray -join ', ') (verify said: $verifyLine)"
    }
    elseif ($verdictPass) {
        $result = 'PASS'
    }
    else {
        $result = 'FAIL'
    }

    if ($result -eq 'PASS') {
        $existing = @($paths | Where-Object { Test-Path -LiteralPath (Join-Path $wt $_) })
        if ($existing.Count -eq 0) {
            $verifyLine = 'verify passed but none of the packet paths exists in the worktree, so there is nothing to commit'
            Stop-Drive -Goal "Commit packet $id" -Problem $verifyLine -Location $wt -NextSteps @('Look at the worktree by hand')
        }
        # t/1081 change 6: the commit is made on a per-packet BRANCH, not on the detached HEAD: the repo's commit hooks refuse a commit on a
        # detached HEAD inside a worktree (t/2009), and the driver's commits go through them like any other. Plumbing (commit-tree) would
        # bypass a guard that was added on purpose. A stale refactor/<id> was refused before the session; after the commit it is the
        # compare-and-swap onto -Branch, then back to detached at the new commit, and the temp branch is deleted. On ANY failure from the
        # switch on, the worktree and the temp branch are left exactly as they are and the results line names both.
        $swBranch = Invoke-DriveGit -Dir $wt -Arguments @('switch', '-c', $tmpBranch)
        if ($swBranch.Code -ne 0) {
            $result = 'ERROR'
            $verifyLine = "could not create the temp branch ${tmpBranch}: $($swBranch.Out.Split("`n")[0]) (worktree $wt unchanged)"
            Stop-Drive -Goal "Commit packet $id" -Problem $swBranch.Out -Location $wt -NextSteps @('Look at the worktree by hand')
        }
        $null = Invoke-DriveGitChecked -Dir $wt -Arguments (@('add', '--') + $existing)   # t/1074 B3: no exit code is swallowed
        $msg = "$($pkt.ticket): $($pkt.function) CC $ccBefore->$ccAfter"
        if ($CoAuthor.Trim()) { $msg += "`n`nCo-Authored-By: $($CoAuthor.Trim())" }   # t/1074 S4: only when the caller names one
        $c = Invoke-DriveGit -Dir $wt -Arguments (@('commit', '-q', '-m', $msg, '--') + $existing)
        if ($c.Code -ne 0) {
            $result = 'ERROR'
            $verifyLine = "commit failed: $($c.Out.Split("`n")[0]) (worktree $wt and temp branch $tmpBranch kept; $Branch not moved)"
            Stop-Drive -Goal "Commit packet $id" -Problem $c.Out -Location $wt -NextSteps @("The verify line was PASS but git (or a hook) refused the commit; the worktree is on $tmpBranch, as it was left", "Fix the cause, then delete $tmpBranch and run the packet again")
        }
        $newSha = (Invoke-DriveGitChecked -Dir $wt -Arguments @('rev-parse', 'HEAD')).Out.Trim()
        $cas = Invoke-DriveGit -Dir $RepoRoot -Arguments @('update-ref', $ref, $newSha, $tipSha)
        if ($cas.Code -ne 0) {
            $result = 'ERROR'
            $verifyLine = "branch $Branch moved while the packet ran; the commit $newSha is kept in the worktree only (temp branch $tmpBranch kept)"
            Stop-Drive -Goal "Record packet $id on $Branch" -Problem "$Branch is no longer at $tipSha ($($cas.Out))" -Location $RepoRoot -NextSteps @("The commit is $newSha in $wt; cherry-pick it onto $Branch by hand, or run the packet again")
        }
        $back = Invoke-DriveGit -Dir $wt -Arguments @('switch', '--detach', $newSha)
        $del = if ($back.Code -eq 0) { Invoke-DriveGit -Dir $wt -Arguments @('branch', '-D', $tmpBranch) } else { $back }
        if ($back.Code -ne 0 -or $del.Code -ne 0) {
            $result = 'ERROR'
            $verifyLine = "the commit $newSha is on $Branch, but cleaning up failed: $((@($back, $del) | Where-Object { $_.Code -ne 0 } | Select-Object -First 1).Out.Split("`n")[0]) (worktree $wt and temp branch $tmpBranch kept)"
            Stop-Drive -Goal "Finish packet $id" -Problem $verifyLine -Location $wt -NextSteps @("The commit is recorded on $Branch; in $wt run: git switch --detach $newSha; git branch -D $tmpBranch")
        }
    }
    else {
        # t/1074 B3: `git restore` takes ONLY paths tracked at HEAD (one untracked path in its pathspec fails the WHOLE command, and the broken
        # packet file used to stay), `git clean` ONLY the others, and every exit code is checked: a failed discard is an ERROR that names the
        # command and git's own message, never a quiet leftover.
        $trackedPaths = [System.Collections.Generic.List[string]]::new()
        $untrackedPaths = [System.Collections.Generic.List[string]]::new()
        foreach ($p in $paths) {
            $atHead = (Invoke-DriveGitChecked -Dir $wt -Arguments @('ls-tree', '--name-only', 'HEAD', '--', $p)).Out.Trim()
            if ($atHead) { $trackedPaths.Add($p) } else { $untrackedPaths.Add($p) }
        }
        if ($trackedPaths.Count -gt 0) {
            $null = Invoke-DriveGitChecked -Dir $wt -Arguments (@('restore', '--source=HEAD', '--staged', '--worktree', '--') + @($trackedPaths))
        }
        if ($untrackedPaths.Count -gt 0) {
            $null = Invoke-DriveGitChecked -Dir $wt -Arguments (@('reset', '-q', '--') + @($untrackedPaths))   # unstage a file the model added
            $null = Invoke-DriveGitChecked -Dir $wt -Arguments (@('clean', '-fd', '--') + @($untrackedPaths))
        }
    }
    if ($stray.Count -gt 0) { Write-Warning "drive.ps1: the session changed paths outside the packet's (left in the worktree, not committed, not discarded): $($stray -join ', ')" }
    $script:DriveExit = switch ($result) { 'PASS' { 0 } default { 1 } }
}
catch {
    if ($result -eq 'UNDEFENDED') { $script:DriveExit = 1 }
    elseif ($result -eq 'ROUTED') { $script:DriveExit = 0 }
    else {
    if ($result -ne 'TIMEOUT') { $result = 'ERROR' }
    if ($script:DriveGitError) { $verifyLine = "$($script:DriveGitError) (verify said: $verifyLine)" }
    elseif (-not $verifyLine) { $verifyLine = $_.Exception.Message.Split("`n")[0] }
    $script:DriveExit = 2
    Write-Error -ErrorAction Continue $_
    }
}
finally {
    $sw.Stop()
    Remove-Item Env:REFACTOR_PACKET, Env:REFACTOR_WORKTREE, Env:REFACTOR_TOOLS_ROOT -ErrorAction SilentlyContinue
    if ($packetCopy) { Remove-Item -LiteralPath $packetCopy -Force -ErrorAction SilentlyContinue }
    if ($sessionDir -and (Test-Path -LiteralPath $sessionDir)) {   # t/1095: the read-only copy and its 0500 directory go away
        if (-not $IsWindows) { & chmod 700 $sessionDir }
        Get-ChildItem -LiteralPath $sessionDir -Force -ErrorAction SilentlyContinue | ForEach-Object { try { Set-ItemProperty -LiteralPath $_.FullName -Name IsReadOnly -Value $false } catch { $null = $_ } }
        Remove-Item -LiteralPath $sessionDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    # A run that was refused before it started (no queue folder, no id) writes no results line: it was never a run.
    if ($resultsPath -and $id) {
        $line = [ordered]@{ id = $id; result = $result; minutes = [math]::Round($sw.Elapsed.TotalMinutes, 2); ccBefore = $ccBefore; ccAfter = $ccAfter; verify = $verifyLine; route = $route; routeReason = $routeReason }
        Add-Content -LiteralPath $resultsPath -Value ($line | ConvertTo-Json -Compress) -Encoding utf8
        Write-Output "$result $id $($pkt.function) cc=$ccBefore->$ccAfter ($([math]::Round($sw.Elapsed.TotalMinutes, 2)) min) $verifyLine"
    }
}
exit $script:DriveExit
