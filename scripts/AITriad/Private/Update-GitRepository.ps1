# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Update-GitRepository {
    <#
    .SYNOPSIS
        Fast-forward a local git clone to its GitHub origin; never blocks the caller.
    .DESCRIPTION
        Launch-path repo sync used by Show-TaxonomyEditor (t/2478). Fetches origin
        and applies a fast-forward-only pull. Designed to degrade, not fail: a
        missing git, unreachable GitHub, or diverged local history produces a
        warning and $false — the caller launches with the local copy. Returns
        $true only when the repo is up to date or was fast-forwarded.

        A guarded checkout (t/3045: the main checkout, with a reference-transaction
        hook) is never pulled: git rewrites its files before the hook refuses the
        ref move, which leaves it half-updated. It is fetched and reported only.
    .PARAMETER Path
        Root of the local clone (the directory containing .git).
    .PARAMETER Label
        Human-readable name used in status messages (e.g. 'data repository').
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param(
        [Parameter(Mandatory)]
        [string]$Path,

        [string]$Label = 'repository'
    )

    if (-not (Test-Path (Join-Path $Path '.git'))) {
        Write-Verbose "Update-GitRepository: $Path is not a git repository — skipping"
        return $false
    }
    if (Get-AITTopicRepository -Directory $Path) {
        Write-Warn "The $Label is a topic pack, which is not updated automatically"
        return $false
    }
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        Write-Warn "git is not available — using the local copy of the $Label as-is"
        return $false
    }

    Push-Location $Path
    try {
        $FetchOutput = git fetch origin 2>&1
        if ($LASTEXITCODE -ne 0) {
            Write-Warn "Could not fetch the $Label from GitHub — continuing with the local copy"
            Write-Verbose ('git fetch: ' + (($FetchOutput | Out-String).Trim()))
            return $false
        }

        if (Test-GuardedCheckout) {
            return Write-GuardedCheckoutState -Path $Path -Label $Label
        }

        $PullOutput = git pull --ff-only 2>&1
        if ($LASTEXITCODE -ne 0) {
            # t/3999: the reader may have unpublished edits, so no git command is suggested; one run on them can lose them.
            Write-Warn "The $Label could not be updated. Your local edits are safe: nothing in your files was changed."
            Write-Info "The app is running on the older copy in $Path. Ask DevOps to bring it up to date."
            Write-Verbose ('git pull --ff-only: ' + (($PullOutput | Out-String).Trim()))
            return $false
        }

        if ((($PullOutput | Out-String)) -match 'Already up to date') {
            Write-OK "The $Label is up to date with GitHub"
        }
        else {
            Write-OK "The $Label was updated from GitHub"
        }
        return $true
    }
    finally {
        Pop-Location
    }
}

function Test-GuardedCheckout {
    # Run at the repo root. True when a pull here would be refused after rewriting the files (t/3045): the main checkout (git dir equals
    # common dir; a linked worktree's own HEAD moves freely) whose active hooks folder holds reference-transaction.
    $dirs = @(git rev-parse --path-format=absolute --git-dir --git-common-dir --git-path hooks 2>$null)
    if ($LASTEXITCODE -ne 0 -or $dirs.Count -ne 3) {
        # Unknown is treated as guarded: not pulling is the harmless mistake.
        Write-Warn 'Could not read the git folders, so the checkout is treated as guarded and not pulled'
        return $true
    }
    return ($dirs[0] -eq $dirs[1]) -and (Test-Path -LiteralPath (Join-Path $dirs[2] 'reference-transaction'))
}

function Write-GuardedCheckoutState {
    # Run at the repo root, after the fetch. Reads only: index, files and refs stay as they are (--no-optional-locks stops an index refresh).
    # $true when the checkout is current. Never advises commit, stash, reset or restore: on a shared tree each can destroy work.
    param([string]$Path, [string]$Label)
    $behind = git rev-list --count HEAD..origin/main 2>$null
    if ($LASTEXITCODE -ne 0) {
        Write-Warn "The $Label is a guarded checkout and origin/main could not be read, so how far behind it is is unknown; it was not changed"
        return $false
    }
    $next = "It was not pulled. To update it, run Show-TaxonomyEditor -Dev -UpdateCode (it runs operations/devops/shared-checkout-ff.mjs, which warns the agents first); the launch continues with the files in $Path."
    if (Test-HalfUpdatedCheckout) {
        Write-Warn "The $Label is half-updated: its files and index hold a newer commit than main points to, as a refused pull leaves it"
        Write-Info $next
        return $false
    }
    # t/3400: "not behind" is not "up to date": a folder on a side branch, or with commits GitHub's main lacks, has diverged.
    $branch = git symbolic-ref --short -q HEAD 2>$null
    $ahead = git rev-list --count origin/main..HEAD 2>$null
    $apart = @(
        if ($branch -ne 'main') { if ($branch) { "is on branch '$branch', not main" } else { 'is not on a branch' } }
        if ([int]$ahead -gt 0) { "has $ahead commit(s) that GitHub's main does not have" }
        if ([int]$behind -gt 0) { "is $behind commit(s) behind GitHub" }
    )
    if ($apart.Count -eq 0) {
        Write-OK "The $Label is up to date with GitHub"
        return $true
    }
    Write-Warn "The $Label $($apart -join ', and ')"
    Write-Info $next
    return $false
}

function Test-HalfUpdatedCheckout {
    # Tracked files equal the index, the index differs from HEAD, and it equals a commit origin/main holds beyond HEAD.
    git --no-optional-locks diff --quiet 2>$null
    if ($LASTEXITCODE -ne 0) { return $false }
    git --no-optional-locks diff --cached --quiet HEAD 2>$null
    if ($LASTEXITCODE -eq 0) { return $false }
    foreach ($commit in @(git rev-list HEAD..origin/main 2>$null)) {
        git --no-optional-locks diff --cached --quiet $commit 2>$null
        if ($LASTEXITCODE -eq 0) { return $true }
    }
    return $false
}
