# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Test-SharedCheckoutOnMain {
    <#
    .SYNOPSIS
        True when -Root is the primary working tree of a git repository with `main` checked out (t/1669).
    .DESCRIPTION
        Same rule as lib/eslint-rules/shared-checkout-guard.mjs (t/1668, Shared Lib) and the t/647 hook: the shared
        checkout stays on main and is changed only through a PR from a worktree. "Shared checkout" = the git dir equals
        the common dir (not a linked worktree) AND the checked-out branch is main. A linked worktree, another branch, or
        a directory that is not a git repository (or git missing) is allowed: nothing there to protect (fail open).
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Root)
    Set-StrictMode -Version Latest
    if (-not (Test-Path -LiteralPath $Root -PathType Container)) { return $false }
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { return $false }
    $gitDir = & git -C $Root rev-parse --absolute-git-dir 2>$null
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($gitDir)) { return $false }
    $commonDir = & git -C $Root rev-parse --path-format=absolute --git-common-dir 2>$null
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($commonDir)) { return $false }
    $norm = { param([string]$p) [System.IO.Path]::GetFullPath(([string]$p).Trim()).TrimEnd('\', '/') }
    if (-not [string]::Equals((& $norm $gitDir), (& $norm $commonDir), [System.StringComparison]::OrdinalIgnoreCase)) { return $false }  # a linked worktree
    $branch = & git -C $Root symbolic-ref --short -q HEAD 2>$null
    ($LASTEXITCODE -eq 0) -and ([string]$branch).Trim() -ceq 'main'
}

function Assert-BaselineWriteAllowed {
    <#
    .SYNOPSIS
        Refuses a complexity-baseline WRITE aimed at the shared checkout on main (t/1669, mirror of t/1668).
    .DESCRIPTION
        Incident 2026-12-08: a stray ratchet run wrote the baseline in the SHARED checkout on a stale main and blocked its
        fast-forward. Same text, rule and override as the TypeScript generator's guard so the two entry points match:
        throws an ActionableError (Goal / Problem / Location / Next steps) unless the repo is a linked worktree, another
        branch, or not a repo. The one visible override is $env:AITRIAD_BASELINE_ALLOW_SHARED = '1' (exactly 1), logged
        as a WARN. Call it only when about to write (not for -WhatIf or any read-only mode).
    .PARAMETER Root
        A directory inside the repository whose baseline is about to be written (the baseline file's directory).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Root)
    Set-StrictMode -Version Latest
    if (-not (Test-SharedCheckoutOnMain -Root $Root)) { return }
    if ($env:AITRIAD_BASELINE_ALLOW_SHARED -ceq '1') {
        Write-Warning "WARN: AITRIAD_BASELINE_ALLOW_SHARED=1: writing the complexity baseline in the shared checkout ($Root) on main; land it through a PR"
        return
    }
    throw (New-ActionableError -Goal 'Regenerate the complexity baseline.' `
            -Problem "$Root is the shared checkout (not a linked worktree) on main; a stray run there dirties the tree that every agent shares." `
            -Location 'scripts/AITriad/Private/Assert-BaselineWriteAllowed.ps1 (Assert-BaselineWriteAllowed), called by Update-ComplexityBaseline before it writes.' `
            -NextSteps @('Run it from a worktree (.worktrees/<slug>) on a branch and land the change through a PR.', 'A human who must write here sets AITRIAD_BASELINE_ALLOW_SHARED=1 (logged as a WARN).') `
            -AsErrorRecord)
}
