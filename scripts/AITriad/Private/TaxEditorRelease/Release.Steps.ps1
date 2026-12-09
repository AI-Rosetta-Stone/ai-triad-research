# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Deploy-TaxEditorRelease: the steps of prompt §4. Each has a precondition check, an action that is
# idempotent or protected by run adoption, a completion test that reads the artifact, a stall budget and
# the failure classes it raises. Dot-sourced by AITriad.psm1.

$script:ReleaseStepLabels = [ordered]@{
    preflight     = 'Preflight'
    prs           = 'Wait for pull requests'
    resolve       = 'Resolve and validate the SHA'
    ci            = 'Trusted, green CI'
    image         = 'Container image'
    staging       = 'Staging auto-deploy'
    verify        = 'Verify staging'
    prodpreflight = 'Production preflight'
    prod          = 'Production deploy'
    soak          = 'Soak, retire previous, tag known-good'
    after         = 'After the deploy'
}

function Get-ReleasePlanSteps {
    # Only the steps that apply to this run (prompt §7).
    [CmdletBinding()]
    param([bool]$HasPullRequests, [string]$Target, [bool]$Detach)
    $keys = @('preflight')
    if ($HasPullRequests) { $keys += 'prs' }
    $keys += @('resolve', 'ci', 'image', 'staging', 'verify')
    if ($Target -eq 'Production') {
        $keys += @('prodpreflight', 'prod')
        if (-not $Detach) { $keys += 'soak' }
        $keys += 'after'
    }
    return @($keys | ForEach-Object { [pscustomobject]@{ Key = $_; Label = $script:ReleaseStepLabels[$_] } })
}

function Invoke-ReleaseStep {
    <#
    .SYNOPSIS
        Runs one step: progress, state transitions, the milestone line, and skip-on-resume for steps that
        already completed (their recorded result is reused).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Key, [Parameter(Mandatory)][scriptblock]$Body, [switch]$AlwaysRun)
    $idx = 0; $i = 0
    foreach ($s in $Ctx.Plan) { $i++; if ($s.Key -eq $Key) { $idx = $i } }
    $Ctx.CurrentStep = $Key; $Ctx.CurrentStepIndex = $idx
    $st = Get-ReleaseStepState -Ctx $Ctx -Key $Key
    $label = $script:ReleaseStepLabels[$Key]
    if (-not $AlwaysRun -and $st['status'] -eq 'Completed') {
        Write-ReleaseLog -Ctx $Ctx -Event 'resume-skip' -Detail "step already completed in an earlier run ($($st['result'])); not repeating it"
        Add-ReleaseStepRecord -Ctx $Ctx -Key $Key -State $st
        return $st['data']
    }
    $st['status'] = 'Running'
    # A step re-entered while still 'Running' was interrupted (a crash, a closed laptop): bank the time up to
    # its last heartbeat and start a new active segment, so the duration is active time only.
    $nowUtc = Get-ReleaseUtcNow
    if (-not $st['activeSec']) { $st['activeSec'] = 0.0 }
    if ($st['status'] -eq 'Running' -and $st['segmentStart']) {
        $last = if ($st['lastActive']) { ConvertTo-ReleaseUtc $st['lastActive'] } else { ConvertTo-ReleaseUtc $st['segmentStart'] }
        $st['activeSec'] = [double]$st['activeSec'] + [math]::Max(0, ($last - (ConvertTo-ReleaseUtc $st['segmentStart'])).TotalSeconds)
    }
    $st['segmentStart'] = $nowUtc.ToString('o')
    if (-not $st['started']) { $st['started'] = $nowUtc.ToString('o') }
    Save-ReleaseState -Ctx $Ctx
    Update-ReleaseOverallProgress -Ctx $Ctx -CurrentElapsedSec 0
    Write-ReleaseLog -Ctx $Ctx -Event 'step-start' -Detail $label
    try {
        $data = & $Body $st
        $st['status'] = 'Completed'
        $st['ended'] = (Get-ReleaseUtcNow).ToString('o')
        $st['activeSec'] = [double]$st['activeSec'] + [math]::Max(0, ((ConvertTo-ReleaseUtc $st['ended']) - (ConvertTo-ReleaseUtc $st['segmentStart'])).TotalSeconds)
        if (-not $st['result']) { $st['result'] = 'ok' }
        $st['data'] = $data
        Save-ReleaseState -Ctx $Ctx
        Add-ReleaseStepRecord -Ctx $Ctx -Key $Key -State $st
        $dur = [double]$st['activeSec']
        Write-Information -MessageData ("[{0}/{1}] {2}: {3} ({4})" -f $idx, $Ctx.StepCount, $label, $st['result'], (Format-ReleaseDuration $dur)) -Tags 'Milestone'
        Update-ReleaseProgress -Ctx $Ctx -Level 2 -Completed
        return $data
    }
    catch {
        $info = Get-ReleaseStopInfo -ErrorRecord $_
        $st['status'] = 'Failed'
        $st['ended'] = (Get-ReleaseUtcNow).ToString('o')
        $st['activeSec'] = [double]$st['activeSec'] + [math]::Max(0, ((ConvertTo-ReleaseUtc $st['ended']) - (ConvertTo-ReleaseUtc $st['segmentStart'])).TotalSeconds)
        $st['result'] = if ($info) { "$($info.ReleaseClass): $($info.Problem)" } else { "error: $($_.Exception.Message)" }
        Save-ReleaseState -Ctx $Ctx
        Add-ReleaseStepRecord -Ctx $Ctx -Key $Key -State $st
        throw
    }
}

function Add-ReleaseStepRecord {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Key, [Parameter(Mandatory)]$State)
    $started = if ($State['started']) { (ConvertTo-ReleaseUtc $State['started']) } else { $null }
    $ended = if ($State['ended']) { (ConvertTo-ReleaseUtc $State['ended']) } else { $null }
    $existing = $Ctx.StepRecords | Where-Object Name -eq $script:ReleaseStepLabels[$Key]
    foreach ($e in @($existing)) { $null = $Ctx.StepRecords.Remove($e) }
    $Ctx.StepRecords.Add([pscustomobject]@{
            PSTypeName = 'TaxEditorReleaseStep'
            Name       = $script:ReleaseStepLabels[$Key]
            Started    = $started
            Ended      = $ended
            Duration   = if ($State['activeSec'] -and $ended) { [timespan]::FromSeconds([double]$State['activeSec']) } elseif ($started -and $ended) { $ended - $started } else { $null }
            Attempts   = [int]$State['attempts']
            RunId      = $State['runId']
            RunUrl     = $State['runUrl']
            Result     = $State['result']
        })
}

# ── Step 0 ─────────────────────────────────────────────────────────────────────────────────────────

function Test-ReleaseToolingTree {
    <#
    .SYNOPSIS
        The cmdlet, the scripts it runs and the deployment facts it reads must be exactly origin/main's tip
        (t/946 TL decision 3): a stale module is the cmdlet itself, so comparing one script is not enough.
        Refuses unless the tooling tree is clean and its HEAD equals the freshly fetched origin/main tip.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx)
    $fix = @('Use the clean tooling worktree: cd .worktrees/main-tools; git fetch origin main; git checkout --detach origin/main', 'Then import the module from that tree and re-run')
    $root = $Ctx.RepoRoot
    # The tree that matters is the one THIS module was loaded from. Get-CodeRoot (AI_TRIAD_CODE_ROOT, then a walk up
    # from the current directory) can name a different, clean tree, so a stale or dirty module run from a clean
    # working directory would pass the checks below. Compare the module's own tree with RepoRoot first (SO t/948#8).
    $moduleTree = [System.IO.Path]::GetFullPath((Join-Path $script:ModuleRoot '..' '..')).TrimEnd([char]92, '/')
    $repoTree = [System.IO.Path]::GetFullPath($root).TrimEnd([char]92, '/')
    $cmp = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
    if (-not $moduleTree.Equals($repoTree, $cmp)) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Preflight: tooling tree' -Problem "This module was loaded from $moduleTree, but the tooling tree being checked is $repoTree. A stale or dirty module run from a clean directory would pass the checks, so the module's own tree must be the tree that is verified." -NextSteps @($fix + @('Import the module from the clean tooling worktree itself, and run from it')))
    }
    $f = Invoke-ReleaseCommand -Ctx $Ctx -Name git -Arguments @('-C', $root, 'fetch', 'origin', 'main', '--quiet') -Idempotent -Timeout ([timespan]::FromSeconds(120))
    if ($f.NotFound -or $f.ExitCode -ne 0) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Preflight: tooling tree' -Problem "git fetch origin main failed in $root (exit $($f.ExitCode)): $(($f.StdErr).Trim())." -NextSteps $fix)
    }
    $head = (Invoke-ReleaseCommand -Ctx $Ctx -Name git -Arguments @('-C', $root, 'rev-parse', 'HEAD') -Idempotent -Timeout ([timespan]::FromSeconds(30))).StdOut.Trim()
    $tip = (Invoke-ReleaseCommand -Ctx $Ctx -Name git -Arguments @('-C', $root, 'rev-parse', 'origin/main') -Idempotent -Timeout ([timespan]::FromSeconds(30))).StdOut.Trim()
    $dirty = (Invoke-ReleaseCommand -Ctx $Ctx -Name git -Arguments @('-C', $root, 'status', '--porcelain') -Idempotent -Timeout ([timespan]::FromSeconds(60))).StdOut.Trim()
    if ($head -notmatch '^[0-9a-f]{40}$' -or $tip -notmatch '^[0-9a-f]{40}$') {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Preflight: tooling tree' -Problem "Could not read HEAD ('$head') and origin/main ('$tip') of $root." -NextSteps $fix)
    }
    if ($head -ne $tip) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Preflight: tooling tree' -Problem "The tooling tree $root is at $head, not at origin/main's tip $tip, so this module and its scripts may be stale." -NextSteps $fix)
    }
    if ($dirty) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Preflight: tooling tree' -Problem "The tooling tree $root has uncommitted changes, so it is not what origin/main holds: $((($dirty -split "`n") | Select-Object -First 3) -join '; ')." -NextSteps $fix)
    }
    $Ctx.ToolingSha = $tip
    Write-ReleaseLog -Ctx $Ctx -Event 'preflight' -Detail "tooling tree is clean and at origin/main $tip"
}

function Invoke-ReleasePreflightStep {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [switch]$NeedAzure)
    # Tools and minimum versions.
    if ($PSVersionTable.PSVersion.Major -lt 7) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Preflight: tools' -Problem "PowerShell $($PSVersionTable.PSVersion) is too old." -NextSteps @('Run under pwsh 7+'))
    }
    $minGh = [version](Get-ReleasePolicyValue -Ctx $Ctx -Name 'minGhVersion' -Default '2.40.0')
    $g = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments @('--version') -Idempotent -Timeout ([timespan]::FromSeconds(20))
    if ($g.NotFound -or $g.ExitCode -ne 0 -or $g.StdOut -notmatch 'gh version (\d+\.\d+\.\d+)' -or [version]$Matches[1] -lt $minGh) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Preflight: tools' -Problem "gh $minGh or newer is required (found: $(($g.StdOut + $g.StdErr).Trim() -replace '\s+', ' '))." `
                -NextSteps @('Install or update the GitHub CLI: https://cli.github.com'))
    }
    $git = Invoke-ReleaseCommand -Ctx $Ctx -Name git -Arguments @('--version') -Idempotent -Timeout ([timespan]::FromSeconds(20))
    if ($git.NotFound -or $git.ExitCode -ne 0) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Preflight: tools' -Problem 'git is not on PATH.' -NextSteps @('Install git'))
    }
    $az = Invoke-ReleaseCommand -Ctx $Ctx -Name az -Arguments @('version', '-o', 'json', '--only-show-errors') -Idempotent -Timeout ([timespan]::FromSeconds(60))
    if ($az.NotFound -or $az.ExitCode -ne 0) {
        if ($NeedAzure) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Preflight: tools' -Problem 'The Azure CLI (az) is required for a production run and was not found or failed.' -NextSteps @('Install the Azure CLI and run az login'))
        }
        Write-ReleaseLog -Ctx $Ctx -Event 'preflight' -Detail 'az not available: staging is verified over HTTP only; revision-state details in stall messages are skipped' -Warn
        $Ctx.AzAvailable = $false
    }

    # gh auth and scopes: one REST call whose headers carry the token's scopes.
    $u = Invoke-ReleaseGhApi -Ctx $Ctx -Path 'user' -Goal 'Preflight: gh auth'
    $Ctx.Login = [string]$u.Body.login
    if ($u.Headers.ContainsKey('x-oauth-scopes')) {
        $scopes = @($u.Headers['x-oauth-scopes'] -split ',\s*')
        $missing = @('repo', 'workflow') | Where-Object { $_ -notin $scopes }
        if ($missing) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Preflight: gh auth' -Problem "The gh token lacks scope(s): $($missing -join ', ') (has: $($scopes -join ', '))." `
                    -NextSteps @("Run: gh auth refresh -s $($missing -join ',')"))
        }
    }
    else { Write-ReleaseLog -Ctx $Ctx -Event 'preflight' -Detail 'the gh token reports no OAuth scopes (fine-grained token?); dispatch permission will be proven by the first dispatch' -Warn }

    # Canonical repo slug (jpsnover/... redirects).
    $repo = Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)" -Goal 'Preflight: repo slug'
    if ($repo.Body.full_name -and $repo.Body.full_name -ne $Ctx.Repo) {
        Write-ReleaseLog -Ctx $Ctx -Event 'preflight' -Detail "repo '$($Ctx.Repo)' resolves to '$($repo.Body.full_name)'; using the canonical slug"
        $Ctx.Repo = $repo.Body.full_name
    }

    # Azure subscription: the right one is the one that can see the prod app.
    if ($NeedAzure -and $Ctx.AzAvailable) {
        $acct = Invoke-ReleaseAzJson -Ctx $Ctx -Arguments @('account', 'show') -Goal 'Preflight: az account'
        $null = Invoke-ReleaseAzJson -Ctx $Ctx -Arguments @('containerapp', 'show', '-n', $Ctx.Facts.ProdApp, '-g', $Ctx.Facts.ResourceGroup, '--query', 'name') -Goal "Preflight: find $($Ctx.Facts.ProdApp) in subscription '$($acct.name)'"
        Write-ReleaseLog -Ctx $Ctx -Event 'preflight' -Detail "az subscription '$($acct.name)' can see $($Ctx.Facts.ProdApp)"
    }

    # Rate-limit budget (G2, G3).
    $rl = Get-ReleaseRateLimit -Ctx $Ctx
    if (-not $rl) {
        Write-ReleaseLog -Ctx $Ctx -Event 'preflight' -Detail 'gh api rate_limit was unreadable; continuing, every call still classifies its own failures' -Warn
    }
    else {
        $need = [int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'minCoreBudget' -Default 300)
        $needGql = [int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'graphqlReserve' -Default 200)
        Write-ReleaseLog -Ctx $Ctx -Event 'preflight' -Detail ("rate limit: core {0}/{1} (reset {2:HH:mm}Z), graphql {3}/{4}" -f $rl.Core.Remaining, $rl.Core.Limit, $rl.Core.Reset, $rl.GraphQL.Remaining, $rl.GraphQL.Limit)
        if ($rl.Core.Remaining -lt $need) {
            $wait = ($rl.Core.Reset - (Get-ReleaseUtcNow)).TotalSeconds + 5
            $maxWait = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'rateLimitMaxWaitSec' -Default 900)
            if ($wait -le $maxWait) {
                Write-ReleaseLog -Ctx $Ctx -Event 'preflight' -Detail ("core budget {0} is under {1}; waiting {2} for the reset" -f $rl.Core.Remaining, $need, (Format-ReleaseDuration $wait)) -Class 'RateLimited' -Warn
                if (-not $Ctx.WhatIfMode) { Start-ReleaseSleep -Seconds $wait }
            }
            else {
                throw (New-ReleaseStop -Ctx $Ctx -Class RateLimited -Goal 'Preflight: rate-limit budget' -Problem "Only $($rl.Core.Remaining) core API calls are left; a release needs about $need." `
                        -NextSteps @(("Re-run after {0:HH:mm}Z" -f $rl.Core.Reset)) -RetryAfter $rl.Core.Reset -RowId 'G2')
            }
        }
        if ($rl.GraphQL -and $rl.GraphQL.Remaining -lt $needGql) {
            Write-ReleaseLog -Ctx $Ctx -Event 'preflight' -Detail "GraphQL pool is low ($($rl.GraphQL.Remaining)); PR waits will read REST only (G2)" -Warn
        }
    }

    Test-ReleaseToolingTree -Ctx $Ctx

    Enter-ReleaseLock -Ctx $Ctx

    # In-flight runs, and B6: the last build on main.
    $inflight = @()
    foreach ($wf in @('deploy-azure.yml', 'deploy-staging.yml', 'container.yml')) {
        foreach ($s in @('in_progress', 'queued')) {
            foreach ($r in (Get-ReleaseWorkflowRuns -Ctx $Ctx -Workflow $wf -Status $s -PerPage 10)) { $inflight += "$wf run $($r.id) $($r.status): $($r.display_title)" }
        }
    }
    foreach ($l in $inflight) { Write-ReleaseLog -Ctx $Ctx -Event 'in-flight' -Detail $l }
    $lastBuild = @(Get-ReleaseWorkflowRuns -Ctx $Ctx -Workflow 'container.yml' -Status 'completed' -PerPage 1) | Select-Object -First 1
    if ($lastBuild -and $lastBuild.conclusion -ne 'success') {
        $Ctx.Warnings.Add("The most recent container build ($($lastBuild.display_title)) concluded '$($lastBuild.conclusion)': $($lastBuild.html_url) (B6)")
        Write-ReleaseLog -Ctx $Ctx -Event 'B6' -Detail "the most recent container build concluded '$($lastBuild.conclusion)': $($lastBuild.html_url); the pipeline may already be red" -Warn
    }
    (Get-ReleaseStepState -Ctx $Ctx -Key 'preflight')['result'] = "gh $($Ctx.Login), $($inflight.Count) run(s) in flight"
    return @{ InFlight = $inflight }
}

# ── Step 1 ─────────────────────────────────────────────────────────────────────────────────────────

function Invoke-ReleasePullRequestStep {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][int[]]$Numbers, [Parameter(Mandatory)][timespan]$Timeout, [switch]$AllowClosedUnmerged, [switch]$Once)
    $start = Get-ReleaseUtcNow
    $seenInQueue = @{}; $warned = @{}
    $lastChange = @{}; $lastState = @{}
    $armedLimit = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'prArmedNotQueuedSec' -Default 7200)
    $awaitWarn = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'prAwaitingChecksWarnSec' -Default 3600)
    $stallSec = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'prStallSec' -Default 10800) * $Ctx.BudgetScale
    $poll = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'pollPullRequestSec' -Default 60)
    while ($true) {
        $now = Get-ReleaseUtcNow
        $merged = @{}; $open = @(); $states = @()
        foreach ($n in $Numbers) {
            $pr = Get-ReleasePullRequestState -Ctx $Ctx -Number $n
            $states += $pr
            $sig = "$($pr.State)|$($pr.QueueState)|$($pr.QueuePosition)|$($pr.InQueue)"
            if (-not $lastState.ContainsKey($n) -or $lastState[$n] -ne $sig) {
                Write-ReleaseLog -Ctx $Ctx -Event 'pr' -Detail "PR #$n`: $($pr.State)$(if ($pr.InQueue) { ", in merge queue ($($pr.QueueState)), position $($pr.QueuePosition)" })"
                $lastState[$n] = $sig; $lastChange[$n] = $now
            }
            if ($pr.Merged -or $pr.State -eq 'MERGED') { $merged[$n] = $pr.MergeCommit; continue }
            if ($pr.State -eq 'CLOSED') {
                if ($AllowClosedUnmerged) {
                    if (-not $warned.ContainsKey("closed$n")) { Write-ReleaseLog -Ctx $Ctx -Event 'pr' -Detail "PR #$n closed without merging; ignored (-AllowClosedUnmerged)" -Warn; $warned["closed$n"] = $true }
                    continue
                }
                throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal "Wait for PR #$n" -Problem "PR #$n was closed without merging." `
                        -NextSteps @('Re-open and land it, drop it from -WaitForPullRequest, or pass -AllowClosedUnmerged'))
            }
            $open += $pr
            if ($pr.InQueue) { $seenInQueue[$n] = $true }
            elseif ($seenInQueue.ContainsKey($n) -and -not $warned.ContainsKey("ejected$n")) {
                $Ctx.Warnings.Add("PR #$n left the merge queue without merging (ejected or dequeued, t/422)")
                Write-ReleaseLog -Ctx $Ctx -Event 'pr' -Detail "PR #$n left the merge queue without merging (ejected or dequeued, t/422). Not re-enqueuing: that is the PR owner's call. Still waiting." -Warn
                $warned["ejected$n"] = $true
            }
            if (-not $pr.InQueue -and $pr.AutoMergeArmedAt -and ($now - (ConvertTo-ReleaseUtc $pr.AutoMergeArmedAt)).TotalSeconds -gt $armedLimit -and -not $warned.ContainsKey("armed$n")) {
                Write-ReleaseLog -Ctx $Ctx -Event 'pr' -Detail "PR #$n has been armed but not queued for over $(Format-ReleaseDuration $armedLimit) (t/4730)" -Warn
                $warned["armed$n"] = $true
            }
            if ($pr.QueueState -eq 'AWAITING_CHECKS' -and $pr.EnqueuedAt -and ($now - (ConvertTo-ReleaseUtc $pr.EnqueuedAt)).TotalSeconds -gt $awaitWarn -and -not $warned.ContainsKey("await$n")) {
                Write-ReleaseLog -Ctx $Ctx -Event 'pr' -Detail "PR #$n has been AWAITING_CHECKS in the merge queue for over $(Format-ReleaseDuration $awaitWarn) (lesson #388, S6)" -Warn
                $warned["await$n"] = $true
            }
        }
        if ($Once) { return [pscustomobject]@{ MergeCommits = @($merged.Values); States = $states } }
        if ($open.Count -eq 0) {
            (Get-ReleaseStepState -Ctx $Ctx -Key 'prs')['result'] = "merged: $(@($merged.Keys | ForEach-Object { "#$_" }) -join ', ')"
            return [pscustomobject]@{ MergeCommits = @($merged.Values | Where-Object { $_ }); States = $states }
        }
        $first = $open[0]
        $desc = if ($first.InQueue) { "PR #$($first.Number): in merge queue, position $($first.QueuePosition) ($($first.QueueState))" } else { "PR #$($first.Number): $($first.State), not in the merge queue" }
        Update-ReleaseProgress -Ctx $Ctx -Level 2 -Activity 'Pull requests' -Status $desc
        Update-ReleaseOverallProgress -Ctx $Ctx -CurrentElapsedSec ($now - $start).TotalSeconds
        if (($now - $start) -gt $Timeout) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Stalled -Goal 'Wait for pull requests' -Problem "PR(s) $(@($open | ForEach-Object { "#$($_.Number) ($($_.State)/$($_.QueueState))" }) -join ', ') still open after -PullRequestTimeout $Timeout." `
                    -NextSteps @('Check the merge queue: gh pr view <N> --json mergeStateStatus', 'Re-run with -Resume once they land') -RowId 'S6')
        }
        foreach ($pr in $open) {
            if (($now - $lastChange[$pr.Number]).TotalSeconds -gt $stallSec) {
                $org = Get-ReleaseOrgRunningCount -Ctx $Ctx
                $rl = Get-ReleaseRateLimit -Ctx $Ctx
                $ev = @("org running runs: $($org.Total) ($($org.PerRepo -join ', '))", "queue state: $($pr.QueueState) position $($pr.QueuePosition)")
                if ($rl) { $ev += ("rate limit: core {0}, graphql {1}" -f $rl.Core.Remaining, $rl.GraphQL.Remaining) }
                throw (New-ReleaseStop -Ctx $Ctx -Class Stalled -Goal 'Wait for pull requests' -Problem "PR #$($pr.Number) made no queue progress for $(Format-ReleaseDuration $stallSec) (S6)." `
                        -NextSteps @('Read the evidence before naming a cause (lesson #388)', 'Never re-enqueue, merge or push to the PR from here', 'Re-run with -Resume when the queue moves') -Evidence $ev -RowId 'S6')
            }
        }
        Start-ReleaseSleep -Seconds $poll
    }
}

# ── Step 2 ─────────────────────────────────────────────────────────────────────────────────────────

function Find-ReleaseLastGreenCommit {
    <#
    .SYNOPSIS
        t/946 decision 4 (docs-only tip): when no -Sha was given, walk back from main's tip to the newest commit
        whose trusted ci-gate check-run concluded success, and say why each skipped commit was skipped. Data
        driven on purpose: a copied paths-ignore list drifts, and the trap is that ci-gate is not green on the
        tip (no ci.yml run, or test-container skipped), whatever the reason. A commit whose ci-gate is still
        running is NOT skipped: it is selected, and the CI step waits for it. An explicit -Sha never comes
        through here. Bounded by policy.ciWalkbackLimit (default 25 commits). Returns @{Sha; Skipped=@(...)} or throws.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Tip)
    $limit = [int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'ciWalkbackLimit' -Default 25)
    $commits = @((Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/commits?sha=$Tip&per_page=$limit" -Goal 'List main''s recent commits').Body | ForEach-Object { $_.sha })
    $skipped = @()
    foreach ($c in $commits) {
        $runs = @((Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/actions/workflows/ci.yml/runs?head_sha=$c&per_page=100" -Goal 'List CI runs').Body.workflow_runs)
        $byId = @{}
        foreach ($r in $runs) { $byId["$($r.id)"] = $r }
        $checks = @(Invoke-ReleaseGhApiPaged -Ctx $Ctx -Path "repos/$($Ctx.Repo)/commits/$c/check-runs?check_name=ci-gate&per_page=100" -ItemsProperty 'check_runs' -Goal 'Read the ci-gate check-run')
        $trusted = @()
        foreach ($cr in $checks) {
            if ($cr.name -ne 'ci-gate') { continue }
            $rid = $null
            if ($cr.PSObject.Properties['details_url'] -and $cr.details_url -match '/actions/runs/(\d+)') { $rid = $Matches[1] }
            if (-not $rid -or -not $byId.ContainsKey($rid)) { continue }
            if (-not (Test-ReleaseTrustedEvent -Event $byId[$rid].event -HeadBranch $byId[$rid].head_branch)) { continue }
            $trusted += $cr
        }
        $ok = @($trusted | Where-Object { $_.status -eq 'completed' -and $_.conclusion -eq 'success' })
        $pending = @($trusted | Where-Object { $_.status -ne 'completed' })
        if ($ok.Count -gt 0 -or $pending.Count -gt 0) { return [pscustomobject]@{ Sha = $c; Skipped = $skipped } }
        $why = if ($trusted.Count -eq 0) { 'no trusted ci-gate check-run (ci.yml did not run for it)' }
        else {
            $t = $trusted | Sort-Object { $_.started_at } -Descending | Select-Object -First 1
            $title = if ($t.PSObject.Properties['output'] -and $t.output -and $t.output.PSObject.Properties['title'] -and $t.output.title) { ": $($t.output.title)" } else { '' }
            "ci-gate concluded '$($t.conclusion)'$title"
        }
        $skipped += "$($c.Substring(0, 9)) $why"
    }
    throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Resolve the target SHA' -Problem "None of main's newest $($commits.Count) commits has a trusted, successful ci-gate (skipped: $(($skipped | Select-Object -First 5) -join '; '))." `
            -NextSteps @('Look at CI on main: gh run list -R ' + $Ctx.Repo + ' --workflow ci.yml --branch main --limit 10', 'Or pass an explicit -Sha whose CI you have checked') -RowId 'C3')
}

function Invoke-ReleaseResolveStep {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [string]$RequestedSha, [string[]]$MergeCommits = @(), [string]$Target, [switch]$Force)
    if ($RequestedSha) { $sha = Resolve-ReleaseSha -Ctx $Ctx -Ref $RequestedSha }
    else {
        $tip = Resolve-ReleaseSha -Ctx $Ctx -Ref 'main'
        $pick = Find-ReleaseLastGreenCommit -Ctx $Ctx -Tip $tip
        $sha = $pick.Sha
        if ($sha -ne $tip) {
            $msg = "main's tip $($tip.Substring(0, 9)) has no successful ci-gate, so the newest commit that has one is selected instead: $($sha.Substring(0, 9)). Skipped: $(($pick.Skipped | Select-Object -First 5) -join '; ')."
            $Ctx.Warnings.Add($msg)
            Write-ReleaseLog -Ctx $Ctx -Event 'resolve' -Detail $msg -Warn
        }
    }
    if ($RequestedSha -and $RequestedSha -ne $sha) { Write-ReleaseLog -Ctx $Ctx -Event 'resolve' -Detail "resolved '$RequestedSha' to $sha" }
    foreach ($mc in $MergeCommits) {
        if (-not (Test-ReleaseIsAncestor -Ctx $Ctx -Ancestor $mc -Descendant $sha)) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Resolve the target SHA' -Problem "Awaited merge commit $mc is not an ancestor of $sha." `
                    -NextSteps @('Pass -Sha with a commit that contains every awaited PR, or omit -Sha to use the main tip'))
        }
    }
    $onMain = Test-ReleaseIsAncestor -Ctx $Ctx -Ancestor $sha -Descendant 'main'
    if (-not $onMain) {
        $msg = "$sha is not on main (a hotfix or non-main SHA, P11). Read guide §5.5: build from an epic/ ref with trusted CI on epic/**, and pass the route check."
        if (-not $Force) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Resolve the target SHA' -Problem $msg `
                    -NextSteps @('deploy/azure/runbooks/azure-build-and-deploy-guide.md §5.5', 'Re-run with -Force once Test-DeployRoute.ps1 passes for this SHA (production also requires the route check)') -RowId 'P11')
        }
        $Ctx.Warnings.Add($msg)
        Write-ReleaseLog -Ctx $Ctx -Event 'P11' -Detail "$msg Proceeding because -Force; production still requires a passing route check." -Warn
    }
    $Ctx.OnMain = $onMain
    $stg = Get-ReleaseHealth -Ctx $Ctx -BaseUrl $Ctx.Facts.StagingUrl
    $prd = Get-ReleaseHealth -Ctx $Ctx -BaseUrl $Ctx.Facts.ProdUrl
    $Ctx.StagingShaBefore = $stg.BuildSha
    $Ctx.ProdShaBefore = $prd.BuildSha
    Write-ReleaseLog -Ctx $Ctx -Event 'resolve' -Detail "target $sha; staging serves $($stg.BuildSha); prod serves $($prd.BuildSha) (from /health buildSha)"
    $envSha = if ($Target -eq 'Production') { $prd.BuildSha } else { $stg.BuildSha }
    if (-not $envSha) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Read the deployed SHA' -Problem "$Target /health returned no buildSha (HTTP $(if ($Target -eq 'Production') { $prd.StatusCode } else { $stg.StatusCode }))." `
                -NextSteps @('Check the app is up: Test-TaxEditorHealth -BaseUrl <url>', 'If it is down, this is an incident: docs/incident-response.md'))
    }
    if ($envSha -eq $sha) {
        $Ctx.AlreadyServing = $true
        (Get-ReleaseStepState -Ctx $Ctx -Key 'resolve')['result'] = "$Target already serves $sha"
        return @{ Sha = $sha; AlreadyServing = $true; StagingSha = $stg.BuildSha; ProdSha = $prd.BuildSha }
    }
    $forward = Test-ReleaseIsAncestor -Ctx $Ctx -Ancestor $envSha -Descendant $sha
    if (-not $forward) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Forward-deploy check' -Problem "$Target serves $envSha, which is not an ancestor of ${sha}: this would move $Target backward (or across a fork)." `
                -NextSteps @('Deploy a newer commit that contains what is serving', 'For prod, roll back instead (Deploy-TaxEditorRelease -Rollback)') -RowId 'P5')
    }
    (Get-ReleaseStepState -Ctx $Ctx -Key 'resolve')['result'] = "$sha (forward from $($envSha.Substring(0,7)))"
    return @{ Sha = $sha; AlreadyServing = $false; StagingSha = $stg.BuildSha; ProdSha = $prd.BuildSha }
}

# ── Step 3 ─────────────────────────────────────────────────────────────────────────────────────────

function Get-ReleaseCiState {
    <#
    .SYNOPSIS
        Read-only CI verdict for a SHA: judges the ci-gate check-run of TRUSTED runs (t/78, t/591, t/4796),
        with the docs-only ancestor walk (C3) and the test-container rule the gates apply (t/599).
        Returns @{Verdict = Pass|Pending|Fail|None; RunId; JudgedSha; Reason; FailedJobs}.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha)
    $commits = @((Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/commits?sha=$Sha&per_page=10" -Goal 'List recent commits').Body | ForEach-Object { $_.sha })
    $judged = $null; $runs = @()
    foreach ($c in $commits) {
        $runs = @((Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/actions/workflows/ci.yml/runs?head_sha=$c&per_page=100" -Goal 'List CI runs').Body.workflow_runs)
        if ($runs.Count -gt 0) { $judged = $c; break }
    }
    if (-not $judged) {
        return [pscustomobject]@{ Verdict = 'None'; RunId = $null; JudgedSha = $Sha; Reason = "no CI run on $Sha or its 9 nearest ancestors"; FailedJobs = @() }
    }
    if ($judged -ne $Sha) {
        $cmp = Get-ReleaseCompare -Ctx $Ctx -Base $judged -Head $Sha
        # t/1687: capped at the API's 300 files AND the local git listing failed; a capped list that git completed is a full list
        # t/1738: an incomplete list that was not capped (empty although the head is ahead, git also failed) fails closed too: an empty list must not read as docs-only
        if ($cmp.FilesIncomplete) {
            $why = if ($cmp.FilesCapped) { "lists 300 files (GitHub's cap)" } else { 'has no readable file list' }
            return [pscustomobject]@{ Verdict = 'None'; RunId = $null; JudgedSha = $judged; Reason = "the compare $judged...$Sha $why, so it cannot prove a docs-only change"; FailedJobs = @() }
        }
        $ignore = Get-ReleaseCiPathsIgnore -ScriptPath (Join-Path $Ctx.RepoRoot 'operations' 'devops' 'verify-deploy-ci.sh')
        $docs = Test-ReleaseDocsOnlyChange -Files $cmp.Files -PathsIgnore $ignore
        if (-not $docs.DocsOnly) {
            return [pscustomobject]@{ Verdict = 'None'; RunId = $null; JudgedSha = $judged; Reason = "no CI on $Sha, and the commits since $judged change files CI does not ignore: $(($docs.CodeFiles | Select-Object -First 5) -join ', ')"; FailedJobs = @() }
        }
        Write-ReleaseLog -Ctx $Ctx -Event 'ci' -Detail "$Sha has no CI run; the $($cmp.FileCount) file(s) since $judged are docs-only (ci.yml paths-ignore), judging $judged (C3)" -Warn
    }
    $byId = @{}
    foreach ($r in $runs) { $byId["$($r.id)"] = $r }
    $checks = Invoke-ReleaseGhApiPaged -Ctx $Ctx -Path "repos/$($Ctx.Repo)/commits/$judged/check-runs?check_name=ci-gate&per_page=100" -ItemsProperty 'check_runs' -Goal 'Read the ci-gate check-run'
    $trusted = @()
    foreach ($cr in @($checks)) {
        if ($cr.name -ne 'ci-gate') { continue }
        $rid = $null
        if ($cr.PSObject.Properties['details_url'] -and $cr.details_url -match '/actions/runs/(\d+)') { $rid = $Matches[1] }
        if (-not $rid -or -not $byId.ContainsKey($rid)) { continue }
        $run = $byId[$rid]
        if (-not (Test-ReleaseTrustedEvent -Event $run.event -HeadBranch $run.head_branch)) {
            Write-ReleaseLog -Ctx $Ctx -Event 'ci' -Detail "ignoring ci-gate from run $rid ($($run.event) on $($run.head_branch)): not a trusted event (t/591, C2)" -Quiet
            continue
        }
        $trusted += [pscustomobject]@{ Check = $cr; Run = $run }
    }
    if ($trusted.Count -eq 0) {
        $seen = @($runs | ForEach-Object { "$($_.id):$($_.event):$($_.status)" }) -join ' '
        return [pscustomobject]@{ Verdict = 'None'; RunId = $null; JudgedSha = $judged; Reason = "no ci-gate from a trusted event (push to main or epic/**, merge_group, workflow_dispatch). Runs seen: $seen"; FailedJobs = @() }
    }
    $green = @($trusted | Where-Object { $_.Check.status -eq 'completed' -and $_.Check.conclusion -eq 'success' })
    foreach ($t in $green) {
        $jobs = Get-ReleaseRunJobs -Ctx $Ctx -RunId $t.Run.id
        $tc = $jobs | Where-Object { Test-ReleaseJobName -Actual $_.name -Expected 'test-container' } | Select-Object -First 1
        $tcResult = if ($tc) { if ($tc.conclusion) { $tc.conclusion } else { $tc.status } } else { 'not found' }
        if (Test-ReleaseTestContainerCountsGreen -Result $tcResult -Event $t.Run.event -HeadBranch $t.Run.head_branch) {
            return [pscustomobject]@{ Verdict = 'Pass'; RunId = "$($t.Run.id)"; JudgedSha = $judged; Reason = "ci-gate success in run $($t.Run.id) ($($t.Run.event) on $($t.Run.head_branch)); test-container $tcResult"; FailedJobs = @() }
        }
        Write-ReleaseLog -Ctx $Ctx -Event 'ci' -Detail "run $($t.Run.id): ci-gate is green but test-container is '$tcResult', which the deploy gates do not count from $($t.Run.event) on $($t.Run.head_branch) (t/599)" -Warn
    }
    $pending = @($trusted | Where-Object { $_.Check.status -ne 'completed' } | Sort-Object { $_.Check.started_at } -Descending)
    if ($pending.Count -gt 0) {
        return [pscustomobject]@{ Verdict = 'Pending'; RunId = "$($pending[0].Run.id)"; JudgedSha = $judged; Reason = "ci-gate $($pending[0].Check.status) in run $($pending[0].Run.id)"; FailedJobs = @() }
    }
    $latest = $trusted | Sort-Object { $_.Check.started_at } -Descending | Select-Object -First 1
    if ($green.Count -gt 0) {
        return [pscustomobject]@{ Verdict = 'Fail'; RunId = "$($latest.Run.id)"; JudgedSha = $judged; Reason = 'ci-gate is green, but no trusted run has a test-container result the deploy gates accept (t/599)'; FailedJobs = @() }
    }
    $jobs = Get-ReleaseRunJobs -Ctx $Ctx -RunId $latest.Run.id
    $failed = @($jobs | Where-Object { $_.conclusion -in @('failure', 'timed_out', 'cancelled') } | ForEach-Object { $_.name })
    return [pscustomobject]@{ Verdict = 'Fail'; RunId = "$($latest.Run.id)"; JudgedSha = $judged; Reason = "ci-gate concluded '$($latest.Check.conclusion)' in run $($latest.Run.id)"; FailedJobs = $failed }
}

function Invoke-ReleaseCiStep {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [Parameter(Mandatory)]$StepState, [switch]$Force)
    $flakyRerun = [bool]$StepState['flakyRerun']
    while ($true) {
        $ci = Get-ReleaseCiState -Ctx $Ctx -Sha $Sha
        Write-ReleaseLog -Ctx $Ctx -Event 'ci' -Detail "CI verdict $($ci.Verdict): $($ci.Reason)" -RunId $ci.RunId
        switch ($ci.Verdict) {
            'Pass' {
                $StepState['runId'] = $ci.RunId; $StepState['runUrl'] = "https://github.com/$($Ctx.Repo)/actions/runs/$($ci.RunId)"
                $StepState['result'] = "ci-gate green (run $($ci.RunId))"
                return @{ RunId = $ci.RunId; JudgedSha = $ci.JudgedSha }
            }
            'Pending' {
                $StepState['runId'] = $ci.RunId; $StepState['runUrl'] = "https://github.com/$($Ctx.Repo)/actions/runs/$($ci.RunId)"
                Save-ReleaseState -Ctx $Ctx
                $null = Wait-ReleaseRun -Ctx $Ctx -RunId $ci.RunId -Workflow 'ci.yml' -StepKey 'ci' -Policy Idempotent -UntilJob 'ci-gate' -StepState $StepState
                continue
            }
            'Fail' {
                if ($ci.FailedJobs.Count -gt 0 -and -not $flakyRerun) {
                    $log = Get-ReleaseFailedLog -Ctx $Ctx -RunId $ci.RunId -Required
                    $jobs = Get-ReleaseRunJobs -Ctx $Ctx -RunId $ci.RunId
                    $f = Get-ReleaseFailedStep -Jobs $jobs
                    $flaky = Test-ReleaseKnownFlaky -Entries $Ctx.KnownFlaky -Job $f.Job -Step $f.Step -Log $log
                    if ($flaky.Flaky) {
                        Write-ReleaseLog -Ctx $Ctx -Event 'C7' -Detail "CI failed at '$($f.Job)' / '$($f.Step)', which matches known-flaky signature '$($flaky.Id)'; re-running the failed jobs once" -RunId $ci.RunId -Warn
                        $flakyRerun = $true; $StepState['flakyRerun'] = $true; Save-ReleaseState -Ctx $Ctx
                        $null = Invoke-ReleaseRerunFailed -Ctx $Ctx -RunId $ci.RunId
                        continue
                    }
                }
                throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Wait for trusted, green CI' -Problem "$($ci.Reason). Failed jobs: $(if ($ci.FailedJobs) { $ci.FailedJobs -join ', ' } else { 'n/a' })." `
                        -NextSteps @("Read it: gh run view $($ci.RunId) -R $($Ctx.Repo) --log-failed", 'Fix CI and deploy the fixed SHA; a real failure is never re-run automatically (C7)') -RunId $ci.RunId -RowId 'C7')
            }
            'None' {
                $mainTip = Resolve-ReleaseSha -Ctx $Ctx -Ref 'main'
                $cmd = "gh workflow run ci.yml -R $($Ctx.Repo) --ref main"
                if ($Sha -ne $mainTip) {
                    throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Wait for trusted, green CI' -Problem "$($ci.Reason). $Sha is not main's tip, so dispatching ci.yml on main would test a different commit." `
                            -NextSteps @("Dispatch ci.yml on a branch whose head is $Sha (guide §5.5): gh workflow run ci.yml -R $($Ctx.Repo) --ref <branch>", 'Then re-run with -Resume') -RowId 'C3')
                }
                if (-not $Force) {
                    throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Wait for trusted, green CI' -Problem "$($ci.Reason)." `
                            -NextSteps @("Dispatch CI (cheap and safe): $cmd", 'Or re-run with -Force to dispatch it automatically') -RowId 'C3')
                }
                if ($StepState['ciDispatched']) {
                    $found = Find-ReleaseDispatchedRun -Ctx $Ctx -Workflow 'ci.yml' -Sha $Sha -DispatchedAt ((ConvertTo-ReleaseUtc $StepState['ciDispatched']))
                    if (-not $found) { Start-ReleaseSleep -Seconds 30 }
                    continue
                }
                Write-ReleaseLog -Ctx $Ctx -Event 'ci' -Detail "no trusted CI run; dispatching ci.yml on main (-Force)" -Warn
                $StepState['ciDispatched'] = (Get-ReleaseUtcNow).ToString('o'); Save-ReleaseState -Ctx $Ctx
                $disp = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments @('workflow', 'run', 'ci.yml', '--repo', $Ctx.Repo, '--ref', 'main') -Mutating -Timeout ([timespan]::FromSeconds(60))
                if ($disp.TimedOut -or $disp.ExitCode -ne 0) {
                    # P2: a failed dispatch used to loop here for ever, waiting for a run that was never created.
                    $StepState.Remove('ciDispatched'); Save-ReleaseState -Ctx $Ctx
                    throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Wait for trusted, green CI' -Problem "Dispatching ci.yml on main failed (exit $($disp.ExitCode)$(if ($disp.TimedOut) { ', timed out' })): $(($disp.StdErr + $disp.StdOut).Trim())" `
                            -NextSteps @("Check the token's workflow scope and the workflow: gh workflow run ci.yml -R $($Ctx.Repo) --ref main", 'Then re-run (nothing was dispatched, so there is no run to adopt)') -RowId 'C3')
                }
                Start-ReleaseSleep -Seconds 30
                continue
            }
        }
    }
}

# ── Step 4 ─────────────────────────────────────────────────────────────────────────────────────────

function Wait-ReleaseImageTag {
    # B3: after a green build, retry the registry with backoff (propagation) before calling it a WorkflowBug.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [string]$RunId)
    $window = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'registryPropagationSec' -Default 120)
    $start = Get-ReleaseUtcNow; $delay = 5.0
    while ($true) {
        $d = Get-ReleaseImageDigest -Ctx $Ctx -Tag "sha-$Sha"
        if ($d) { return $d }
        if (((Get-ReleaseUtcNow) - $start).TotalSeconds -ge $window) {
            throw (New-ReleaseStop -Ctx $Ctx -Class WorkflowBug -Goal 'Verify the image tag' -Problem "The build succeeded but ghcr.io tag sha-$Sha is still 404 after $(Format-ReleaseDuration $window)." `
                    -NextSteps @("Read the build's 'Verify per-SHA tag exists in GHCR' step: gh run view $RunId -R $($Ctx.Repo) --log", 'Route to DevOps/Docker (container.yml owner)') -RunId $RunId -RowId 'B3' -OwningAgent 'DevOps (Docker)')
        }
        Write-ReleaseLog -Ctx $Ctx -Event 'B3' -Detail "tag sha-$Sha not visible yet; retrying in $delay s (registry propagation)" -Warn
        Start-ReleaseSleep -Seconds $delay
        $delay = [math]::Min(30, $delay * 2)
    }
}

function Invoke-ReleaseImageStep {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [Parameter(Mandatory)]$StepState)
    $digest = Get-ReleaseImageDigest -Ctx $Ctx -Tag "sha-$Sha"
    if ($digest -and -not $StepState['runId']) {
        Write-ReleaseLog -Ctx $Ctx -Event 'decision' -Detail "image sha-$($Sha.Substring(0,12))... exists (digest $digest) - skipping build"
        $StepState['result'] = "exists ($($digest.Substring(0, [math]::Min(19, $digest.Length)))...), build skipped"
        return @{ Digest = $digest; BuildRunId = $null; BuildCompletedAt = $null; Skipped = $true }
    }
    $run = $null
    if ($StepState['runId']) {
        Write-ReleaseLog -Ctx $Ctx -Event 'resume' -Detail "re-attaching to build run $($StepState['runId']) from the state file"
        $run = Get-ReleaseRun -Ctx $Ctx -RunId $StepState['runId']
    }
    elseif ($StepState['dispatchedAt']) {
        Write-ReleaseLog -Ctx $Ctx -Event 'resume' -Detail "a dispatch was recorded at $($StepState['dispatchedAt']) without a run ID; identifying it instead of dispatching again (D5)"
        $run = Find-ReleaseDispatchedRun -Ctx $Ctx -Workflow 'container.yml' -Sha $Sha -DispatchedAt ((ConvertTo-ReleaseUtc $StepState['dispatchedAt']))
    }
    if (-not $run) {
        $existing = Find-ReleaseExistingRun -Ctx $Ctx -Workflow 'container.yml' -Sha $Sha
        $run = $existing.Adoptable | Select-Object -First 1
        if ($run) { Write-ReleaseLog -Ctx $Ctx -Event 'D1' -Detail "adopting existing build run $($run.id) ($($run.status)) for sha-$Sha instead of dispatching" -RunId "$($run.id)" -Class 'Conflict' }
    }
    if (-not $run) {
        if (-not (Test-ReleaseShouldDispatch -Ctx $Ctx -Target "container.yml for sha-$Sha (push=true)" -Action 'Dispatch the container image build')) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Cancelled -Goal 'Dispatch the container build' -Problem 'The build dispatch was declined.' -NextSteps @('Re-run when ready'))
        }
        $run = Invoke-ReleaseDispatch -Ctx $Ctx -Workflow 'container.yml' -Sha $Sha -Inputs @("sha=$Sha", 'push=true') -StepState $StepState
    }
    $StepState['runId'] = "$($run.id)"; $StepState['runUrl'] = $run.html_url
    Save-ReleaseState -Ctx $Ctx
    $retried = [bool]$StepState['failureRerun']
    while ($true) {
        $w = Wait-ReleaseRun -Ctx $Ctx -RunId "$($run.id)" -Workflow 'container.yml' -StepKey 'image' -Policy Idempotent -UntilJob 'build-and-push' -IgnoreJobs @('smoke-published') -StepState $StepState
        $bp = $w.Jobs | Where-Object { Test-ReleaseJobName -Actual $_.name -Expected 'build-and-push' } | Select-Object -First 1
        if ($bp -and $bp.conclusion -eq 'success') {
            $digest = Wait-ReleaseImageTag -Ctx $Ctx -Sha $Sha -RunId "$($run.id)"
            $allJobs = Get-ReleaseRunJobs -Ctx $Ctx -RunId "$($run.id)"
            $sp = $allJobs | Where-Object { Test-ReleaseJobName -Actual $_.name -Expected 'smoke-published' } | Select-Object -First 1
            if ($sp -and $sp.conclusion -eq 'skipped') {
                $Ctx.Warnings.Add('smoke-published was skipped (known bug, guide §8); staging smoke is the effective image check (B2)')
                Write-ReleaseLog -Ctx $Ctx -Event 'B2' -Detail 'smoke-published skipped on a dispatched build (known bug, guide §8): expected, not waited for' -Warn
            }
            $StepState['result'] = "built in run $($run.id), digest $($digest.Substring(0, [math]::Min(19, $digest.Length)))..."
            return @{ Digest = $digest; BuildRunId = "$($run.id)"; BuildCompletedAt = $bp.completed_at; Skipped = $false }
        }
        $log = Get-ReleaseFailedLog -Ctx $Ctx -RunId "$($run.id)" -Required
        $v = Get-ReleaseContainerFailureVerdict -Jobs $w.Jobs -Log $log
        Write-ReleaseLog -Ctx $Ctx -Event 'build-failed' -Detail "build run $($run.id) failed: $($v.Reason) -> $($v.Class)" -RunId "$($run.id)" -Class $v.Class
        if ($v.Rerun -and -not $retried) {
            if ($v.Class -eq 'RateLimited') {
                $rl = Get-ReleaseRateLimit -Ctx $Ctx
                if ($rl -and $rl.Core.Remaining -lt 100) {
                    $wait = ($rl.Core.Reset - (Get-ReleaseUtcNow)).TotalSeconds + 10
                    $maxWait = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'rateLimitMaxWaitSec' -Default 900)
                    if ($wait -gt $maxWait) {
                        throw (New-ReleaseStop -Ctx $Ctx -Class RateLimited -Goal 'Build the container image' -Problem "$($v.Reason); the reset is $(Format-ReleaseDuration $wait) away." `
                                -NextSteps @(("Re-run with -Resume after {0:HH:mm}Z: it re-runs the failed jobs of run {1}" -f $rl.Core.Reset, $run.id)) -RetryAfter $rl.Core.Reset -RunId "$($run.id)" -RowId $v.RowId)
                    }
                    Write-ReleaseLog -Ctx $Ctx -Event $v.RowId -Detail ("waiting {0} for the GitHub quota reset, then re-running the failed jobs" -f (Format-ReleaseDuration $wait)) -Warn
                    Start-ReleaseSleep -Seconds $wait
                }
            }
            $retried = $true; $StepState['failureRerun'] = $true; Save-ReleaseState -Ctx $Ctx
            $null = Invoke-ReleaseRerunFailed -Ctx $Ctx -RunId "$($run.id)"
            continue
        }
        $cls = if ($v.Class -in @('GateRefused', 'RateLimited', 'Precondition', 'WorkflowBug', 'Transient')) { $v.Class } else { 'Unknown' }
        $next = switch ($v.RowId) {
            'B1' { @('Never touch .trivyignore from here; a time-boxed ignore is a reviewed change', 'Usually a stale base-image pin: route to DevOps/Docker', "CVE lines: gh run view $($run.id) -R $($Ctx.Repo) --log-failed") }
            default { @("Read it: gh run view $($run.id) -R $($Ctx.Repo) --log-failed", 'Fix the cause, then re-run with -Resume (the same run is re-attached)') }
        }
        throw (New-ReleaseStop -Ctx $Ctx -Class $cls -Goal 'Build the container image' -Problem $v.Reason -NextSteps $next -Evidence $v.Evidence -RunId "$($run.id)" -RowId $v.RowId -OwningAgent 'DevOps (Docker)')
    }
}

# ── Step 5 ─────────────────────────────────────────────────────────────────────────────────────────

function Find-ReleaseStagingRun {
    <#
    .SYNOPSIS
        T1: the staging run that belongs to this build: event=workflow_run, created at or after the build
        finished, whose gate log names the built SHA. Never matched on head_sha (t/4129).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [Parameter(Mandatory)][datetime]$After, [switch]$Once)
    $window = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'stagingDiscoverySec' -Default 900) * $Ctx.BudgetScale
    $start = Get-ReleaseUtcNow
    $checked = @{}
    while ($true) {
        $runs = @(Get-ReleaseWorkflowRuns -Ctx $Ctx -Workflow 'deploy-staging.yml' -Event 'workflow_run' -CreatedAfter $After.AddSeconds(-60) -PerPage 30 | Sort-Object created_at)
        foreach ($r in $runs) {
            if ($checked.ContainsKey("$($r.id)")) { continue }
            $jobs = Get-ReleaseRunJobs -Ctx $Ctx -RunId $r.id
            $gate = $jobs | Where-Object { $_.name -eq 'gate' } | Select-Object -First 1
            if (-not $gate) {
                if ($r.status -eq 'completed') { $checked["$($r.id)"] = $true }   # the gate was skipped: the build did not succeed
                continue
            }
            if ($gate.status -ne 'completed') { continue }   # its log is readable only once it completes
            # P3: an unreadable gate log must not mark the run checked (it would never be looked at again, and the
            # staging run would look like it never started). WARN, leave it unchecked, and read it on the next poll.
            try { $log = Get-ReleaseJobLog -Ctx $Ctx -JobId $gate.id -Required }
            catch {
                $info = Get-ReleaseStopInfo -ErrorRecord $_
                if ($info -and $info.ReleaseClass -eq 'Transient') { continue }
                throw
            }
            $v = Get-ReleaseStagingGateVerdict -Log $log
            $checked["$($r.id)"] = $true
            if ($v.BuiltSha -and $Sha.StartsWith($v.BuiltSha)) {
                return [pscustomobject]@{ Run = $r; Gate = $gate; Verdict = $v; Log = $log; Jobs = $jobs }
            }
            Write-ReleaseLog -Ctx $Ctx -Event 'T1' -Detail "staging run $($r.id) gates built SHA '$($v.BuiltSha)', not ours; skipping it" -Quiet
        }
        if ($Once) { return $null }
        $el = ((Get-ReleaseUtcNow) - $start).TotalSeconds
        if ($el -ge $window) { return $null }
        Update-ReleaseProgress -Ctx $Ctx -Level 2 -Activity 'Auto-Deploy to Staging' -Status "waiting for the workflow_run-triggered staging run ($(Format-ReleaseDuration $el))"
        Start-ReleaseSleep -Seconds ([double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'pollActiveSec' -Default 15))
    }
}

function Invoke-ReleaseStagingStep {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, $Image, [Parameter(Mandatory)]$StepState)
    $found = $null
    if ($StepState['runId']) {
        $r = Get-ReleaseRun -Ctx $Ctx -RunId $StepState['runId']
        $jobs = Get-ReleaseRunJobs -Ctx $Ctx -RunId $r.id
        $gate = $jobs | Where-Object { $_.name -eq 'gate' } | Select-Object -First 1
        $log = if ($gate -and $gate.status -eq 'completed') { Get-ReleaseJobLog -Ctx $Ctx -JobId $gate.id -Required } else { '' }
        $found = [pscustomobject]@{ Run = $r; Gate = $gate; Verdict = (Get-ReleaseStagingGateVerdict -Log $log); Log = $log; Jobs = $jobs }
    }
    else {
        $after = if ($Image -and $Image['BuildCompletedAt']) { (ConvertTo-ReleaseUtc $Image['BuildCompletedAt']) } else { $null }
        if (-not $after) {
            # No build this run (image already existed): staging may already serve it, or a staging run for
            # an earlier build of this SHA may exist. Look back over the policy window; never dispatch staging.
            $stg = Get-ReleaseHealth -Ctx $Ctx -BaseUrl $Ctx.Facts.StagingUrl
            if ($stg.BuildSha -eq $Sha) {
                $StepState['result'] = 'staging already serves this SHA'
                return @{ RunId = $null; Decision = 'AlreadyDeployed' }
            }
            $after = (Get-ReleaseUtcNow).AddHours(-[double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'stagingLookbackHours' -Default 72))
            $found = Find-ReleaseStagingRun -Ctx $Ctx -Sha $Sha -After $after -Once
            if (-not $found) {
                throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Staging auto-deploy' `
                        -Problem "The image sha-$Sha already existed, so no build ran, and no staging run for it was found; staging serves $($stg.BuildSha). Staging deploys only on a Container Image build completing." `
                        -NextSteps @("Rebuild the image to trigger staging: ./operations/devops/Invoke-ContainerBuild.ps1 -Sha $Sha", 'Then re-run with -Resume') -RowId 'T1')
            }
        }
        else { $found = Find-ReleaseStagingRun -Ctx $Ctx -Sha $Sha -After $after }
        if (-not $found) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Stalled -Goal 'Staging auto-deploy' -Problem "No deploy-staging.yml run naming sha-$Sha appeared after the build finished." `
                    -NextSteps @("Check: gh run list -R $($Ctx.Repo) --workflow deploy-staging.yml --limit 5", 'Re-run with -Resume once it appears (never dispatch staging by hand)') -RowId 'T1')
        }
    }
    $StepState['runId'] = "$($found.Run.id)"; $StepState['runUrl'] = $found.Run.html_url
    Save-ReleaseState -Ctx $Ctx
    $v = $found.Verdict
    Write-ReleaseLog -Ctx $Ctx -Event 'staging-gate' -Detail "staging gate: $($v.Decision) - $($v.Reason)" -RunId "$($found.Run.id)"
    switch -Regex ($v.Decision) {
        '^AlreadyDeployed$' {
            Write-ReleaseLog -Ctx $Ctx -Event 'decision' -Detail 'staging gate: Skip (already deployed) - treating as success'
            $StepState['result'] = 'gate: already deployed'
            return @{ RunId = "$($found.Run.id)"; Decision = 'AlreadyDeployed' }
        }
        '^Skip' {
            throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Staging auto-deploy' -Problem "The staging gate skipped the deploy: $($v.Reason)" `
                    -NextSteps @('Read the reason above; a downgrade needs a newer SHA, push=false needs a push=true build', "Run: $($found.Run.html_url)") -RunId "$($found.Run.id)" -RowId 'T2')
        }
        '^Unknown$' {
            if ($found.Gate -and $found.Gate.conclusion -ne 'success') {
                $sv = Get-ReleaseStagingFailureVerdict -Jobs $found.Jobs -Log $found.Log
                throw (New-ReleaseStop -Ctx $Ctx -Class $sv.Class -Goal 'Staging auto-deploy' -Problem $sv.Reason `
                        -NextSteps @('Report with the diagnosis format and route to DeployAzure', "Run: $($found.Run.html_url)", 'Do not retry: every staging deploy fails the same way until the script is fixed') -RunId "$($found.Run.id)" -RowId $sv.RowId -OwningAgent 'DeployAzure')
            }
            throw (New-ReleaseStop -Ctx $Ctx -Class Unknown -Goal 'Staging auto-deploy' -Problem "The staging gate's decision could not be read from its log (gate job $(if ($found.Gate) { $found.Gate.conclusion } else { 'absent' }))." `
                    -NextSteps @("Read it: $($found.Run.html_url)") -RunId "$($found.Run.id)")
        }
    }
    if ($v.Decision -eq 'ProceedWithGap') { $Ctx.Warnings.Add("Staging gate proceeded with a gap: $($v.Reason)") }
    $w = Wait-ReleaseRun -Ctx $Ctx -RunId "$($found.Run.id)" -Workflow 'deploy-staging.yml' -StepKey 'staging' -Policy Staging -StepState $StepState
    if ($w.Run.conclusion -eq 'success') {
        $StepState['result'] = "deployed (run $($found.Run.id))"
        return @{ RunId = "$($found.Run.id)"; Decision = $v.Decision }
    }
    $log = Get-ReleaseFailedLog -Ctx $Ctx -RunId "$($found.Run.id)" -Required
    $sv = Get-ReleaseStagingFailureVerdict -Jobs $w.Jobs -Log $log
    $ev = @()
    if ($sv.RowId -eq 'T4') {
        $prev = @(Get-ReleaseWorkflowRuns -Ctx $Ctx -Workflow 'deploy-staging.yml' -Status 'completed' -PerPage 5 | Where-Object { "$($_.id)" -ne "$($found.Run.id)" }) | Select-Object -First 1
        if ($prev -and $prev.conclusion -eq 'failure') { $ev += "previous staging run $($prev.id) also failed: $($prev.html_url)" }
    }
    $next = if ($sv.Class -eq 'WorkflowBug') { @('Route to DeployAzure with the diagnosis below', 'Do not retry') } else { @("Read it: gh run view $($found.Run.id) -R $($Ctx.Repo) --log-failed", 'Fix the cause and deploy a new SHA; a refused gate is never retried') }
    throw (New-ReleaseStop -Ctx $Ctx -Class $sv.Class -Goal 'Staging auto-deploy' -Problem $sv.Reason -NextSteps $next -Evidence $ev -RunId "$($found.Run.id)" -RowId $sv.RowId -OwningAgent 'DeployAzure')
}

# ── Step 6 ─────────────────────────────────────────────────────────────────────────────────────────

function Invoke-ReleaseVerifyStagingStep {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, $StagingRunId)
    $h = Get-ReleaseHealth -Ctx $Ctx -BaseUrl $Ctx.Facts.StagingUrl
    if ($h.BuildSha -ne $Sha) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Unknown -Goal 'Verify staging' -Problem "Staging /health reports buildSha '$($h.BuildSha)', not $Sha, after the staging run finished." `
                -NextSteps @('Check whether another build deployed over it: gh run list --workflow deploy-staging.yml --limit 3', 'Re-run with -Resume'))
    }
    $rz = Get-ReleaseReadyz -Ctx $Ctx -BaseUrl $Ctx.Facts.StagingUrl
    if ($rz.StatusCode -ne 200 -or $rz.Status -ne 'ready') {
        throw (New-ReleaseStop -Ctx $Ctx -Class Stalled -Goal 'Verify staging' -Problem "Staging /readyz is $($rz.StatusCode) '$($rz.Status)' after $($rz.Attempts) attempts (S5)." `
                -NextSteps @('The workflow warm gate passed, so this is a regression after promotion: check az containerapp logs show -n taxonomy-editor-staging', 'Re-run with -Resume to re-verify'))
    }
    $advisory = @(Get-ReleasePolicyValue -Ctx $Ctx -Name 'smokeAdvisoryCategories' -Default @())
    $smoke = Invoke-ReleaseSmoke -Ctx $Ctx -BaseUrl $Ctx.Facts.StagingUrl
    $v = Get-ReleaseSmokeVerdict -Result $smoke -AdvisoryCategories $advisory
    if (-not $v.Pass -and -not $smoke.HealthOk) {
        # T5: one retry after a cold start, once /readyz is warm.
        Write-ReleaseLog -Ctx $Ctx -Event 'T5' -Detail 'smoke health phase failed (cold start?); re-running the smoke once after /readyz' -Warn
        $null = Get-ReleaseReadyz -Ctx $Ctx -BaseUrl $Ctx.Facts.StagingUrl
        $smoke = Invoke-ReleaseSmoke -Ctx $Ctx -BaseUrl $Ctx.Facts.StagingUrl
        $v = Get-ReleaseSmokeVerdict -Result $smoke -AdvisoryCategories $advisory
    }
    foreach ($a in $v.Advisory) { $Ctx.Warnings.Add("staging smoke: $a") }
    if (-not $v.Pass) {
        throw (New-ReleaseStop -Ctx $Ctx -Class GateRefused -Goal 'Verify staging' -Problem "Staging smoke failed per category: $($v.Reasons -join '; ')." `
                -NextSteps @("Re-run by hand for detail: Invoke-TaxEditorSmokeTest -BaseUrl $($Ctx.Facts.StagingUrl) -AssertDataPresence -Detailed", 'Do not ask for a prod go on this SHA') -RowId 'T6')
    }
    $Ctx.StagingEvidence = [pscustomobject]@{ RunId = $StagingRunId; Smoke = $v.Summary; BuildSha = $h.BuildSha; ReadyZ = "$($rz.StatusCode) $($rz.Status)" }
    (Get-ReleaseStepState -Ctx $Ctx -Key 'verify')['result'] = "buildSha ok, readyz ready, smoke $($v.Summary)"
    return @{ Smoke = $v.Summary; BuildSha = $h.BuildSha; RunId = $StagingRunId }
}
