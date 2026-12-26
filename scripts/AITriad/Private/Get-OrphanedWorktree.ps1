# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-OrphanedWorktree {
    <#
    .SYNOPSIS
        List directories under <RepoRoot>/.worktrees that are NOT registered git
        worktrees (orphans).
    .DESCRIPTION
        A leftover directory in `.worktrees/` that `git worktree list` no longer knows
        about (e.g. removed without `git worktree remove`, or pruned metadata) still
        sits on disk and can pollute node_modules resolution for `npm run dev`, surfacing
        as TS errors that look like source bugs (t/2768/t/2769). This returns the full
        paths of such orphans so callers can warn (non-blocking).

        Registered-worktree paths come from `git worktree list --porcelain`; both sides
        are normalized via [IO.Path]::GetFullPath and compared case-insensitively so
        the forward-slash paths git emits match the on-disk entries.
    .PARAMETER RepoRoot
        Repository root containing the `.worktrees/` directory.
    .OUTPUTS
        [string[]] full paths of orphaned worktree directories (empty when none / no
        .worktrees dir / git unavailable).
    #>
    [CmdletBinding()]
    [OutputType([string[]])]
    param(
        [Parameter(Mandatory)]
        [string]$RepoRoot
    )

    Set-StrictMode -Version Latest

    $wtDir = Join-Path $RepoRoot '.worktrees'
    if (-not (Test-Path $wtDir)) { return @() }
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { return @() }

    $norm = { param([string]$p) if ([string]::IsNullOrWhiteSpace($p)) { '' } else { ([System.IO.Path]::GetFullPath($p)).TrimEnd('\', '/') } }

    $registered = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $listOut = & git -C $RepoRoot worktree list --porcelain 2>$null
    foreach ($line in @($listOut)) {
        if ("$line" -match '^worktree\s+(.+)$') {
            [void]$registered.Add((& $norm $Matches[1]))
        }
    }

    $orphans = [System.Collections.Generic.List[string]]::new()
    foreach ($dir in @(Get-ChildItem -Path $wtDir -Directory -ErrorAction SilentlyContinue)) {
        $here = & $norm $dir.FullName
        # A folder holding a registered worktree (feat/t1515) is not a leftover, nor is a worktree of another repository (t/3400).
        $holdsOne = @($registered | Where-Object { $_.StartsWith("$here$([System.IO.Path]::DirectorySeparatorChar)", [System.StringComparison]::OrdinalIgnoreCase) }).Count -gt 0
        if (-not $registered.Contains($here) -and -not $holdsOne -and -not (Test-ForeignWorktree -Path $dir.FullName)) {
            $orphans.Add($dir.FullName)
        }
    }

    return $orphans.ToArray()
}

function Test-ForeignWorktree {
    # True when the folder's .git file points at a repository that still lists this folder as one of its worktrees: the data and sources
    # repositories have worktrees under the code repository's .worktrees/ (t/3400). Reads two small files; runs no git.
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Path)

    $marker = Join-Path $Path '.git'
    if (-not (Test-Path -LiteralPath $marker -PathType Leaf)) { return $false }
    if ((Get-Content -LiteralPath $marker -TotalCount 1) -notmatch '^gitdir:\s*(?<dir>.+?)\s*$') { return $false }
    $gitDir = $Matches.dir
    if (-not [System.IO.Path]::IsPathRooted($gitDir)) { $gitDir = Join-Path $Path $gitDir }
    $back = Join-Path $gitDir 'gitdir'
    if (-not (Test-Path -LiteralPath $back -PathType Leaf)) { return $false }
    $listed = [string](Get-Content -LiteralPath $back -TotalCount 1)
    if (-not $listed) { return $false }
    if (-not [System.IO.Path]::IsPathRooted($listed)) { $listed = Join-Path $gitDir $listed }
    [string]::Equals([System.IO.Path]::GetFullPath($listed), [System.IO.Path]::GetFullPath($marker), [System.StringComparison]::OrdinalIgnoreCase)
}

function Invoke-OrphanedWorktreeReport {
    # At app start: removes the residue that is safe to remove, and names the rest in one line. A person starting the app can't act on them;
    # the agents who made them can (t/3400).
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$RepoRoot)

    $kept = [System.Collections.Generic.List[string]]::new()
    foreach ($OrphanPath in @(Get-OrphanedWorktree -RepoRoot $RepoRoot)) {
        $OrphanRel = [System.IO.Path]::GetRelativePath($RepoRoot, $OrphanPath)
        $Safety = Test-OrphanedWorktreeSafeToDelete -Path $OrphanPath
        if (-not $Safety.SafeToDelete) { $kept.Add($OrphanRel); Write-Verbose "$OrphanRel is not removed: $($Safety.Reason)"; continue }
        if (Remove-OrphanedWorktree -Path $OrphanPath) {
            Write-Info "Removing orphaned worktree residue in background: $OrphanRel ($($Safety.Reason))"
        }
    }
    if ($kept.Count) {
        Write-Warn "$($kept.Count) leftover folder(s) that are no git worktree were left in place (for the agents who made them): $($kept -join ', ')"
    }
}
