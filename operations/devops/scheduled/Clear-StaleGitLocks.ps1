# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2118 (Lead p/233#1257, #1259): a git killed at its time bound leaves its lock files behind. 2026-12-12 12:03:05Z: the drift tick's `git checkout --detach origin/main` was killed at 9 s and left
# .git/worktrees/budget-report/AUTO_MERGE.lock, and the shared repo's .git/packed-refs.lock appeared the same minute; the t/2043 heal knew only index.lock, so its own `checkout -f` failed on AUTO_MERGE.lock
# and every ref-updating git failed for everyone until a person removed packed-refs.lock.
#
# Clear-StaleGitLocks removes, from the git directories of ONE linked worktree (the task's own), every file that looks like a killed git's leftover and nothing else:
#   - the name ends in .lock, the file is ZERO bytes (a real lock being written is not empty for long; a non-empty one is never touched);
#   - it was last written at least MinAgeMinutes (10) ago;
#   - NO git process is alive that STARTED BEFORE it was last written (such a process could still own it; one started later cannot have created it). If the git processes cannot be listed, or a
#     start time is unknown, NOTHING is removed (fail closed);
#   - it sits in the worktree's own git directory (top level) or in the COMMON git directory: top level, refs\**, and other worktrees' git directories (worktrees\<name>\ top level). objects\ and logs\ are never entered.
# Only a LINKED worktree (a .git FILE naming its git directory, which has a commondir) is ever the anchor: a directory .git, as the shared checkout has, is refused. Every removal is logged with its path, size and time.
# This file is installed next to the wrappers (Install-ScheduledTaskScripts.ps1) and dot-sourced by their Invoke-StaleLockSweep.

function Get-GitProcessStarts {
    # { Start = <utc datetime>; Line = <command line> } per live git process, or $null when they cannot be listed (non-Windows included: a process start time is not read there, so nothing is removed).
    try {
        if (-not $IsWindows) { return $null }
        return ,@(Get-CimInstance -ClassName Win32_Process -Filter "Name LIKE 'git%'" -ErrorAction Stop | ForEach-Object { [pscustomobject]@{ Start = $_.CreationDate.ToUniversalTime(); Line = [string]$_.CommandLine } })
    } catch { return $null }
}

function Get-StaleLockGitDirs {
    param([string]$Dir)
    $dotGit = [IO.Path]::Combine($Dir, '.git')
    if (-not (Test-Path -LiteralPath $dotGit -PathType Leaf)) { return $null }
    $first = Get-Content -LiteralPath $dotGit -TotalCount 1 -ErrorAction SilentlyContinue
    if ($first -notmatch '^gitdir:\s*(.+?)\s*$') { return $null }
    $p = $Matches[1]
    $gitDir = [IO.Path]::GetFullPath($(if ([IO.Path]::IsPathRooted($p)) { $p } else { [IO.Path]::Combine($Dir, $p) })).TrimEnd('\', '/')
    if (-not (Test-Path -LiteralPath $gitDir -PathType Container)) { return $null }
    $cdFile = Join-Path $gitDir 'commondir'
    if (-not (Test-Path -LiteralPath $cdFile -PathType Leaf)) { return $null }
    $c = (Get-Content -LiteralPath $cdFile -TotalCount 1 -ErrorAction SilentlyContinue)
    if (-not $c) { return $null }
    $common = [IO.Path]::GetFullPath($(if ([IO.Path]::IsPathRooted($c)) { $c } else { [IO.Path]::Combine($gitDir, $c) })).TrimEnd('\', '/')
    if (-not (Test-Path -LiteralPath $common -PathType Container)) { return $null }
    [pscustomobject]@{ GitDir = $gitDir; Common = $common }
}

function Get-StaleLockCandidates {
    # Every *.lock file in the places a killed git leaves one. Never objects\ or logs\.
    param([string]$GitDir, [string]$Common)
    $found = [System.Collections.Generic.List[IO.FileInfo]]::new()
    foreach ($d in @($GitDir, $Common) | Select-Object -Unique) { foreach ($f in @(Get-ChildItem -LiteralPath $d -Filter '*.lock' -File -Force -ErrorAction SilentlyContinue)) { $found.Add($f) } }
    $refs = Join-Path $Common 'refs'
    if (Test-Path -LiteralPath $refs -PathType Container) { foreach ($f in @(Get-ChildItem -LiteralPath $refs -Filter '*.lock' -File -Force -Recurse -ErrorAction SilentlyContinue)) { $found.Add($f) } }
    $wts = Join-Path $Common 'worktrees'
    if (Test-Path -LiteralPath $wts -PathType Container) {
        foreach ($w in @(Get-ChildItem -LiteralPath $wts -Directory -Force -ErrorAction SilentlyContinue)) { foreach ($f in @(Get-ChildItem -LiteralPath $w.FullName -Filter '*.lock' -File -Force -ErrorAction SilentlyContinue)) { $found.Add($f) } }
    }
    @($found | Sort-Object FullName -Unique)
}

function Clear-StaleGitLocks {
    param(
        [string]$Dir,
        [int]$MinAgeMinutes = 10,
        [datetime]$Now = [datetime]::UtcNow,
        [scriptblock]$GitProcesses = { Get-GitProcessStarts },
        [scriptblock]$Log = { param($m) Write-Host $m }
    )
    $dirs = Get-StaleLockGitDirs $Dir
    if (-not $dirs) { & $Log ('WARN: not sweeping stale git locks: {0} is not a linked worktree with a readable git directory and common directory' -f $Dir); return @() }
    $cands = @(Get-StaleLockCandidates -GitDir $dirs.GitDir -Common $dirs.Common)
    if ($cands.Count -eq 0) { return @() }
    $procs = & $GitProcesses
    if ($null -eq $procs) { & $Log ('WARN: not sweeping {0} lock file(s) under {1}: the git processes (and their start times) could not be listed, so a live git cannot be ruled out' -f $cands.Count, $dirs.Common); return @() }
    $starts = @(@($procs) | ForEach-Object { $_.Start })
    if (@($starts | Where-Object { $null -eq $_ }).Count) { & $Log 'WARN: not sweeping stale git locks: a git process has no readable start time'; return @() }
    $removed = [System.Collections.Generic.List[string]]::new()
    foreach ($f in $cands) {
        $mt = $f.LastWriteTimeUtc
        if ($f.Length -ne 0) { & $Log ('WARN: left {0} alone: it is {1} bytes, not empty' -f $f.FullName, $f.Length); continue }
        $ageMin = ($Now.ToUniversalTime() - $mt).TotalMinutes
        if ($ageMin -lt $MinAgeMinutes) { & $Log ('WARN: left {0} alone: written {1:0.#} min ago (under {2} min)' -f $f.FullName, $ageMin, $MinAgeMinutes); continue }
        $owner = @($starts | Where-Object { $_ -le $mt })
        if ($owner.Count) { & $Log ('WARN: left {0} alone: {1} git process(es) started before it was last written ({2:o}) and may still own it' -f $f.FullName, $owner.Count, $mt); continue }
        try {
            Remove-Item -LiteralPath $f.FullName -Force -ErrorAction Stop
            $removed.Add($f.FullName)
            & $Log ('WARN: removed the stale git lock {0} (0 bytes, last written {1:o}, {2:0} min old; no git process started before it)' -f $f.FullName, $mt, $ageMin)
        } catch { & $Log ('WARN: could not remove {0}: {1}' -f $f.FullName, (($_.Exception.Message -split "`n")[0])) }
    }
    return @($removed)
}
