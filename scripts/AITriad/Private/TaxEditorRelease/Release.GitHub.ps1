# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Deploy-TaxEditorRelease: GitHub and GHCR reads and the few writes (dispatch, cancel, re-run), all through
# Invoke-ReleaseCommand / Invoke-ReleaseHttp. Dot-sourced by AITriad.psm1.

$script:ReleaseBuiltShaParser = $null   # cached Get-BuiltShaFromRunName (see Get-ReleaseRunNameSha)

function Get-ReleaseRateLimit {
    # gh api rate_limit does not count against the limit. Returns $null when unreadable.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx)
    $r = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments @('api', 'rate_limit') -Idempotent `
        -Timeout ([timespan]::FromSeconds(30))
    if ($r.ExitCode -ne 0) { return $null }
    try { $body = $r.StdOut | ConvertFrom-Json -ErrorAction Stop } catch { return $null }
    $rl = Get-ReleaseRateLimitFromBody -Body $body
    if ($rl) { $Ctx.LastRateLimit = $rl }
    return $rl
}

function Invoke-ReleaseGhApi {
    <#
    .SYNOPSIS
        One GitHub REST call with classification, backoff and the rate-limit wait (G1, G4, G7).
    .DESCRIPTION
        Reads (GET) retry Transient failures 3 s, 6 s, 12 s with jitter, up to 4 tries. A RateLimited read
        waits for the reset once when it falls inside the step's rate-limit budget, otherwise stops with the
        reset time. Writes never retry here; the caller reads back the state (D5).
        Returns @{Status; Headers; Body; BodyText}. A 404 returns normally (Status 404) when -AllowNotFound.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Ctx,
        [Parameter(Mandatory)][string]$Path,
        [ValidateSet('GET', 'POST', 'PUT', 'PATCH', 'DELETE')][string]$Method = 'GET',
        [string[]]$Fields = @(),
        [switch]$AllowNotFound,
        [int]$TimeoutSec = 60,
        [string]$Goal = 'Read GitHub state'
    )
    $isRead = $Method -eq 'GET'
    $maxTries = if ($isRead) { [int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'transientMaxTries' -Default 4) } else { 1 }
    $backoff = @(Get-ReleasePolicyValue -Ctx $Ctx -Name 'transientBackoffSec' -Default @(3, 6, 12))
    $waitedForReset = $false
    for ($try = 1; ; $try++) {
        $ghArgs = @('api', '-i')
        if ($Method -ne 'GET') { $ghArgs += @('-X', $Method) }
        $ghArgs += $Path
        foreach ($f in $Fields) { $ghArgs += @('-f', $f) }
        $x = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments $ghArgs -Idempotent:$isRead -Mutating:(-not $isRead) `
            -Timeout ([timespan]::FromSeconds($TimeoutSec))
        $p = ConvertFrom-ReleaseGhApiOutput -Raw $x.StdOut
        if (-not $x.TimedOut -and $p.Status -ge 200 -and $p.Status -lt 300) { return $p }
        if ($AllowNotFound -and $p.Status -eq 404) { return $p }
        $msg = if ($p.Body -and $p.Body.PSObject.Properties['message']) { [string]$p.Body.message } else { $p.BodyText }
        $v = Get-ReleaseApiFailureClass -Status $p.Status -Headers $p.Headers -Message $msg -StdErr $x.StdErr -TimedOut:$x.TimedOut
        if ($v.NeedsProbe) {
            $probe = Get-ReleaseRateLimit -Ctx $Ctx
            $v = Get-ReleaseApiFailureClass -Status $p.Status -Headers $p.Headers -Message $msg -StdErr $x.StdErr -Probe $probe
        }
        Write-ReleaseLog -Ctx $Ctx -Event 'api-failure' -Detail "$Method $Path -> HTTP $($p.Status) classified $($v.Class): $($v.Reason)" -Attempt $try -Class $v.Class
        if (-not $isRead -and $x.TimedOut) {
            # D5 / lesson #185: a timed-out write may have landed. The caller must look before retrying.
            throw (New-ReleaseStop -Ctx $Ctx -Class Transient -Goal $Goal -Problem "The write '$Method $Path' timed out; it may have landed." `
                    -NextSteps @('Check the actual state before any retry (lesson #185)') -RowId 'D5')
        }
        switch ($v.Class) {
            'Transient' {
                if ($isRead -and $try -lt $maxTries) {
                    $base = [double]$backoff[[math]::Min($try - 1, $backoff.Count - 1)]
                    $delay = $base + (Get-Random -Minimum 0.0 -Maximum ($base / 2))
                    if ($v.Reset -and $v.Reset -gt (Get-ReleaseUtcNow)) { $delay = [math]::Max($delay, ($v.Reset - (Get-ReleaseUtcNow)).TotalSeconds) }
                    Write-ReleaseLog -Ctx $Ctx -Event 'retry' -Detail ("{0} {1}: {2}; retry {3}/{4} in {5:N1}s" -f $Method, $Path, $v.Reason, $try, ($maxTries - 1), $delay) -Attempt $try -Class 'Transient' -Warn
                    Start-ReleaseSleep -Seconds $delay
                    continue
                }
                throw (New-ReleaseStop -Ctx $Ctx -Class Transient -Goal $Goal -Problem "$Method $Path failed after $try attempt(s): $($v.Reason)" `
                        -NextSteps @('GitHub may be degraded: check https://www.githubstatus.com', 'Re-run with -Resume once it recovers') -RowId 'G4')
            }
            'RateLimited' {
                $maxWait = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'rateLimitMaxWaitSec' -Default 900)
                $reset = if ($v.Reset) { $v.Reset } else { (Get-ReleaseUtcNow).AddSeconds($maxWait + 1) }
                $wait = ($reset - (Get-ReleaseUtcNow)).TotalSeconds + 5
                if (-not $waitedForReset -and $wait -le $maxWait) {
                    Write-ReleaseLog -Ctx $Ctx -Event 'rate-limit-wait' -Detail ("403 classified RateLimited: {0}; reset {1:HH:mm}Z (in {2}) - waiting" -f $v.Reason, $reset, (Format-ReleaseDuration $wait)) -Class 'RateLimited' -Warn
                    Update-ReleaseProgress -Ctx $Ctx -Level 2 -Status ("Rate-limited: waiting for the {0} reset at {1:HH:mm}Z" -f $v.Resource, $reset)
                    Start-ReleaseSleep -Seconds ([math]::Max(0, $wait))
                    $waitedForReset = $true
                    continue
                }
                throw (New-ReleaseStop -Ctx $Ctx -Class RateLimited -Goal $Goal -Problem "GitHub's $($v.Resource) rate limit is exhausted ($($v.Reason))." `
                        -NextSteps @(("Re-run after {0:HH:mm}Z with -Resume" -f $reset), 'See deploy/azure/runbooks/rate-limit-exhaustion.md') -RetryAfter $reset -RowId 'G1')
            }
            'NotFound' {
                throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal $Goal -Problem "$Method $Path returned 404." `
                        -NextSteps @('Check the SHA, run ID or repo slug', 'Check gh auth status (a private resource reads as 404 without access)'))
            }
            default {
                $cls = if ($v.Class -in @('Precondition', 'Unknown')) { $v.Class } else { 'Unknown' }
                throw (New-ReleaseStop -Ctx $Ctx -Class $cls -Goal $Goal -Problem "$Method $Path failed: $($v.Reason)" `
                        -NextSteps @('Check gh auth status and its scopes (repo, workflow)', 'Raw evidence is in the run log') -Evidence @(Get-ReleaseRedactedText ($x.StdErr + ' ' + $p.BodyText).Trim())
                    )
            }
        }
    }
}

function Invoke-ReleaseGhApiPaged {
    # Follows the Link header (G5). Returns the concatenated array found under -ItemsProperty.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$ItemsProperty, [int]$MaxPages = 10, [string]$Goal = 'Read GitHub state')
    $items = [System.Collections.Generic.List[object]]::new()
    $next = $Path
    for ($page = 1; $next -and $page -le $MaxPages; $page++) {
        $r = Invoke-ReleaseGhApi -Ctx $Ctx -Path $next -Goal $Goal
        if ($r.Body -and $r.Body.PSObject.Properties[$ItemsProperty]) { foreach ($i in @($r.Body.$ItemsProperty)) { $items.Add($i) } }
        $next = $null
        if ($r.Headers.ContainsKey('link') -and $r.Headers['link'] -match '<https://api\.github\.com/([^>]+)>;\s*rel="next"') { $next = $Matches[1] }
    }
    return $items.ToArray()
}

function Resolve-ReleaseSha {
    # Resolves a 7-40 hex SHA (or a ref) to 40 characters through the API, as Invoke-ContainerBuild.ps1 does.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Ref)
    $r = Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/commits/$Ref" -AllowNotFound -Goal "Resolve '$Ref' to a commit"
    if ($r.Status -eq 404 -or -not $r.Body -or $r.Body.sha -notmatch '^[0-9a-f]{40}$') {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Resolve the target SHA' -Problem "'$Ref' does not resolve to a commit in $($Ctx.Repo)." `
                -NextSteps @('Check the SHA: git fetch origin; git log origin/main --oneline -5', 'Pass the full 40-character SHA'))
    }
    return $r.Body.sha
}

function Get-ReleaseLocalDiffFile {
    # t/1687: the full list of files that differ between two commits, from local git in the tooling tree, because the compare API
    # caps its file list at 300 and a big release is then forced into every attestation. Fetches both commits by SHA first, then
    # `git diff --name-only --no-renames <base> <head>` (no rename detection, so a moved file lists both its old and new path, as
    # the API list does through previous_filename). Returns $null when any step fails or the list is empty: the caller then keeps the
    # API's incomplete list and fails closed. Read-only on the working tree (fetch writes only to .git).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Base, [Parameter(Mandatory)][string]$Head)
    $root = $Ctx.RepoRoot
    foreach ($sha in @($Base, $Head)) {
        if ($sha -notmatch '^[0-9a-f]{40}$') { return $null }
    }
    $f = Invoke-ReleaseCommand -Ctx $Ctx -Name git -Arguments @('-C', $root, 'fetch', 'origin', $Base, $Head, '--quiet') -Idempotent -Timeout ([timespan]::FromSeconds(180))
    if ($f.ExitCode -ne 0) { return $null }
    $d = Invoke-ReleaseCommand -Ctx $Ctx -Name git -Arguments @('-C', $root, 'diff', '--name-only', '--no-renames', $Base, $Head) -Idempotent -Timeout ([timespan]::FromSeconds(120))
    if ($d.ExitCode -ne 0) { return $null }
    $names = @(($d.StdOut -split "`n") | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($names.Count -eq 0) { return $null }
    return , $names
}

function Get-ReleaseCompare {
    # compare/<base>...<head>: status (ahead/identical/behind/diverged), files (capped at 300), commits (L3).
    # t/1687: when the API list is incomplete (the 300-file cap, or empty although the head is ahead) the full list comes from local git
    # (Get-ReleaseLocalDiffFile); only when that also fails does FilesIncomplete stay true (a WARN in the run log) and the safety checks
    # fail closed (the production preflight adds its own warning for that).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Base, [Parameter(Mandatory)][string]$Head)
    $r = Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/compare/$Base...$Head" -Goal "Compare $Base...$Head"
    $files = @()
    if ($r.Body.PSObject.Properties['files'] -and $r.Body.files) {
        $files = @(foreach ($f in @($r.Body.files)) { $f.filename; if ($f.PSObject.Properties['previous_filename'] -and $f.previous_filename) { $f.previous_filename } })
    }
    $commits = @()
    if ($r.Body.PSObject.Properties['commits'] -and $r.Body.commits) {
        $commits = @(foreach ($c in @($r.Body.commits)) { [pscustomobject]@{ Sha = $c.sha; Subject = (($c.commit.message -split "`n")[0]) } })
    }
    $apiCount = if ($r.Body.PSObject.Properties['files'] -and $r.Body.files) { @($r.Body.files).Count } else { 0 }
    $capped = ($apiCount -ge 300)
    # The file list is incomplete when GitHub capped it at 300, or when it is empty although the head is ahead
    # (a compare too large to list, or a field the API dropped). Safety checks that read the list must then
    # fail closed instead of reading "no files" as "no infra, env or serialize change".
    $incomplete = ($capped -or ([int]$r.Body.ahead_by -gt 0 -and $files.Count -eq 0))
    $source = 'api'
    if ($incomplete) {
        $local = Get-ReleaseLocalDiffFile -Ctx $Ctx -Base $Base -Head $Head
        if ($null -ne $local) {
            $files = @($local); $apiCount = $files.Count; $incomplete = $false; $source = 'git'
            Write-ReleaseLog -Ctx $Ctx -Event 'compare' -Detail "the compare API's file list was incomplete (cap 300 or empty); listed $($files.Count) files with local git diff $($Base.Substring(0, 7))..$($Head.Substring(0, 7))"
        }
        else {
            Write-ReleaseLog -Ctx $Ctx -Event 'compare' -Detail 'the compare API file list is incomplete and the local git listing failed; safety checks fail closed' -Warn
        }
    }
    [pscustomobject]@{
        Status       = [string]$r.Body.status
        AheadBy      = [int]$r.Body.ahead_by
        BehindBy     = [int]$r.Body.behind_by
        Files        = $files
        FileCount    = $apiCount
        Commits      = $commits
        FilesCapped  = $capped
        FilesSource  = $source
        FilesIncomplete = $incomplete
    }
}

function Get-ReleaseFileTextAtSha {
    # The text of one repo file at a commit, through the contents API (t/1179). Returns $null when the file does not exist there.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$Sha)
    $r = Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/contents/$($Path)?ref=$Sha" -AllowNotFound -Goal "Read $Path at $Sha"
    if ($r.Status -eq 404) { return $null }
    if (-not $r.Body.PSObject.Properties['content']) { return $null }
    if ($r.Body.PSObject.Properties['encoding'] -and [string]$r.Body.encoding -ne 'base64') { return $null }
    [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String((([string]$r.Body.content) -replace '\s', '')))
}

function Test-ReleaseIsAncestor {
    # Forward-deploy check through the compare API, so a shallow clone can't produce a false "not an ancestor" (L3).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Ancestor, [Parameter(Mandatory)][string]$Descendant)
    if ($Ancestor -eq $Descendant) { return $true }
    $c = Get-ReleaseCompare -Ctx $Ctx -Base $Ancestor -Head $Descendant
    return ($c.Status -in @('ahead', 'identical'))
}

function Get-ReleaseRun {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$RunId)
    (Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/actions/runs/$RunId" -Goal "Read run $RunId").Body
}

function Get-ReleaseRunJobs {
    # One --json jobs style call per poll (G7): all jobs with their steps.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$RunId)
    $body = (Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/actions/runs/$RunId/jobs?per_page=100" -Goal "Read the jobs of run $RunId").Body
    return @($body.jobs)
}

function Get-ReleasePendingApproval {
    # t/1549: the environment reviews a run is waiting on (GET actions/runs/<id>/pending_deployments). A prod deploy job is 'waiting'
    # while a person has not approved an environment with required reviewers (the PI for 'production' until D-92 removed them, D-75); that is a person, not a stall. FAIL CLOSED: a read that fails
    # returns Read=$false, and the caller keeps today's behaviour (it classifies the wait as before) and WARNs.
    # Returns { Read; Pending (environment names); Urls; Error }.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$RunId)
    try {
        $r = Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/actions/runs/$RunId/pending_deployments" -Goal "Read the pending approvals of run $RunId"
        $items = @(@($r.Body) | Where-Object { $_ -and $_.PSObject.Properties['environment'] -and $_.environment })
        $names = @($items | ForEach-Object { [string]$_.environment.name } | Where-Object { $_ })
        $urls = @($items | ForEach-Object { if ($_.environment.PSObject.Properties['html_url'] -and $_.environment.html_url) { [string]$_.environment.html_url } } | Where-Object { $_ })
        # Who can approve: the environment's required reviewers (users by login, teams by slug). Empty when GitHub does not list them.
        $who = @($items | ForEach-Object { foreach ($rv in @(if ($_.PSObject.Properties['reviewers']) { $_.reviewers })) { if ($rv -and $rv.PSObject.Properties['reviewer'] -and $rv.reviewer) { $n = if ($rv.reviewer.PSObject.Properties['login'] -and $rv.reviewer.login) { [string]$rv.reviewer.login } elseif ($rv.reviewer.PSObject.Properties['slug'] -and $rv.reviewer.slug) { "team $($rv.reviewer.slug)" } elseif ($rv.reviewer.PSObject.Properties['name']) { [string]$rv.reviewer.name } else { $null }; if ($n) { $n } } } } | Select-Object -Unique)
        return [pscustomobject]@{ Read = $true; Pending = $names; Urls = $urls; Reviewers = $who; Error = $null }
    }
    catch {
        return [pscustomobject]@{ Read = $false; Pending = @(); Urls = @(); Reviewers = @(); Error = (([string]$_.Exception.Message) -split "`n")[0] }
    }
}

function Get-ReleaseWorkflowRuns {
    # Recent runs of one workflow (newest first), optionally filtered by event and creation time.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Workflow, [Alias('Event')][string]$EventFilter, [Nullable[datetime]]$CreatedAfter, [string]$Status, [int]$PerPage = 50, [string]$HeadSha)
    $q = @("per_page=$PerPage")
    if ($EventFilter) { $q += "event=$EventFilter" }
    if ($Status) { $q += "status=$Status" }
    if ($HeadSha) { $q += "head_sha=$HeadSha" }
    if ($CreatedAfter) { $q += ('created=%3E%3D{0:yyyy-MM-ddTHH:mm:ssZ}' -f ((ConvertTo-ReleaseUtc $CreatedAfter)).ToUniversalTime()) }
    $body = (Invoke-ReleaseGhApi -Ctx $Ctx -Path ("repos/$($Ctx.Repo)/actions/workflows/$Workflow/runs?" + ($q -join '&')) -Goal "List $Workflow runs").Body
    return @($body.workflow_runs)
}

function Get-ReleaseRunNameSha {
    # The commit in a run name "...(sha-<hex>)..." via operations/devops/Get-BuiltShaFromRunName.ps1 (t/4129),
    # dot-sourced so the parser has one copy.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [AllowEmptyString()][string]$RunName)
    if (-not $script:ReleaseBuiltShaParser) {
        # Dot-source in a child scope: the script's own param($RunName) would otherwise overwrite ours.
        $path = Join-Path $Ctx.RepoRoot 'operations' 'devops' 'Get-BuiltShaFromRunName.ps1'
        $script:ReleaseBuiltShaParser = & { . $path; ${function:Get-BuiltShaFromRunName} }
    }
    $named = (& $script:ReleaseBuiltShaParser -RunName $RunName)
    if ($named) { return $named }
    # deploy-azure.yml names its runs 'Deploy to Azure (production, sha-<hex>)': the commit follows a comma, not an opening
    # parenthesis, so the shared parser (which wants '(sha-<hex>)', written for container.yml) never reads it. Without this the
    # name of a real prod run could never match, and Deploy H and Deploy I both stopped Unknown on a correct run (t/946).
    # Only that exact shape: anything else still returns nothing (fail closed).
    # Why this is not in the shared parser (DevOps Lead, p/98#53): Get-BuiltShaFromRunName.ps1 reads the commit a CONTAINER
    # IMAGE run built, and deploy-staging.yml gates on it. If it also accepted ', sha-<hex>)', a Deploy to Azure run name
    # could satisfy a gate that means 'Container Image built this', which weakens its fail-closed rule for no staging gain.
    # Its tests (tests/Get-BuiltShaFromRunName.Tests.ps1) stay as they are.
    $m = [regex]::Match([string]$RunName, '^Deploy to Azure \((?:production|staging), sha-([0-9a-fA-F]{7,40})\)$')
    if ($m.Success) { return $m.Groups[1].Value.ToLowerInvariant() }
    return $null
}

function Test-ReleaseRunNameMatches {
    # True when the run name carries this SHA (full, or a 7+ prefix of it) and, for container builds, push=true.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [string]$RunName, [Parameter(Mandatory)][string]$Sha, [string]$Workflow)
    $named = Get-ReleaseRunNameSha -Ctx $Ctx -RunName $RunName
    if (-not $named -or -not $Sha.StartsWith($named)) { return $false }
    if ($Workflow -eq 'container.yml' -and $RunName -notmatch '\(push=true\)') { return $false }
    if ($Workflow -eq 'deploy-azure.yml' -and $RunName -notmatch '^Deploy to Azure \(production,') { return $false }
    return $true
}

function Find-ReleaseExistingRun {
    <#
    .SYNOPSIS
        D1: before any dispatch, the runs of this workflow for this SHA (queued, in progress or successful),
        newest first. Also returns in-flight runs for OTHER SHAs, so the caller can wait for them.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Workflow, [Parameter(Mandatory)][string]$Sha, [int]$LookbackHours = 72)
    $since = (Get-ReleaseUtcNow).AddHours(-$LookbackHours)
    $runs = Get-ReleaseWorkflowRuns -Ctx $Ctx -Workflow $Workflow -CreatedAfter $since -PerPage 100
    $active = @('queued', 'in_progress', 'waiting', 'requested', 'pending')
    $mine = @($runs | Where-Object { (Test-ReleaseRunNameMatches -Ctx $Ctx -RunName $_.display_title -Sha $Sha -Workflow $Workflow) -and ($_.status -in $active -or $_.conclusion -eq 'success') })
    $others = @($runs | Where-Object { $_.status -in $active -and -not (Test-ReleaseRunNameMatches -Ctx $Ctx -RunName $_.display_title -Sha $Sha -Workflow $Workflow) })
    [pscustomobject]@{
        Adoptable = @($mine | Sort-Object { $_.status -in $active } -Descending)   # in-flight first, then the newest success
        OtherInFlight = $others
    }
}

function Test-ReleaseRunIsFreshDispatch {
    # True when a run was created at or after $After by a workflow_dispatch of this actor (a run read by id, or a list entry).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)]$Run, [Parameter(Mandatory)][datetime]$After)
    if ($Run.PSObject.Properties['event'] -and $Run.event -and $Run.event -ne 'workflow_dispatch') { return $false }
    if ($Run.PSObject.Properties['actor'] -and $Run.actor -and $Ctx.Login -and $Run.actor.login -ne $Ctx.Login) { return $false }
    if (-not $Run.PSObject.Properties['created_at'] -or -not $Run.created_at) { return $false }
    return ((ConvertTo-ReleaseUtc $Run.created_at) -ge (ConvertTo-ReleaseUtc $After))
}

function Find-ReleaseDispatchedRun {
    <#
    .SYNOPSIS
        D2: identifies the run a dispatch created, by creation time, event and run name, never by
        `runs?per_page=1`. Polls up to the policy window (2 minutes), then checks once more.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Workflow, [Parameter(Mandatory)][string]$Sha, [Parameter(Mandatory)][datetime]$DispatchedAt, [string]$RunIdHint)
    if ($RunIdHint) {
        # gh prints the run URL immediately, but the runs API can 404 it for a second or two (seen live:
        # eventual consistency). A 404 here is "not readable yet", never a failure: retry briefly, then fall
        # back to the name search below.
        $hintReadable = $false
        for ($i = 0; $i -lt 4; $i++) {
            $resp = Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/actions/runs/$RunIdHint" -AllowNotFound -Goal "Read run $RunIdHint"
            if ($resp.Status -ne 404) {
                $hintReadable = $true
                $hinted = $resp.Body
                if ($hinted -and (Test-ReleaseRunNameMatches -Ctx $Ctx -RunName $hinted.display_title -Sha $Sha -Workflow $Workflow)) { return $hinted }
                # Deploy H (t/946#36): GitHub shows a run as its bare workflow name ('Deploy to Azure') until the run-name
                # expression is evaluated, which can take minutes (a run queued behind an environment gate stays unnamed).
                # The run URL gh printed for THIS dispatch, created at or after the dispatch time by this actor, via
                # workflow_dispatch, whose name carries NO commit yet, is the run we dispatched. A name that carries a
                # DIFFERENT commit is not ours and falls through to the name search.
                if ($hinted -and (Test-ReleaseRunIsFreshDispatch -Ctx $Ctx -Run $hinted -After ($DispatchedAt.AddSeconds(-30))) -and -not (Get-ReleaseRunNameSha -Ctx $Ctx -RunName $hinted.display_title)) {
                    Write-ReleaseLog -Ctx $Ctx -Event 'identify' -Detail "run $RunIdHint (printed by gh for this dispatch, created $($hinted.created_at), still named '$($hinted.display_title)') is attached by dispatch time; its run-name has not settled yet" -Warn
                    return $hinted
                }
                Write-ReleaseLog -Ctx $Ctx -Event 'identify' -Detail "gh printed run $RunIdHint but its name '$($hinted.display_title)' does not carry sha-$Sha; searching by name instead" -Warn
                break
            }
            Start-ReleaseSleep -Seconds 3
        }
        if (-not $hintReadable) {
            Write-ReleaseLog -Ctx $Ctx -Event 'identify' -Detail "gh printed run $RunIdHint but the runs API still returned 404 after 4 reads; searching by name instead" -Warn
        }
    }
    $window = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'dispatchIdentifyWindowSec' -Default 120)
    $poll = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'dispatchIdentifyPollSec' -Default 10)
    $start = Get-ReleaseUtcNow
    $after = $DispatchedAt.AddSeconds(-30)   # clock skew between this machine and GitHub
    $final = $false
    while ($true) {
        $runs = Get-ReleaseWorkflowRuns -Ctx $Ctx -Workflow $Workflow -Event 'workflow_dispatch' -CreatedAfter $after -PerPage 50
        $hit = @($runs | Where-Object { Test-ReleaseRunNameMatches -Ctx $Ctx -RunName $_.display_title -Sha $Sha -Workflow $Workflow } |
                Where-Object { -not $Ctx.Login -or -not $_.PSObject.Properties['actor'] -or $_.actor.login -eq $Ctx.Login } |
                Sort-Object created_at) | Select-Object -First 1
        if ($hit) { return $hit }
        if ($final) {
            # No run carries the commit yet. When exactly one run was created by this actor via workflow_dispatch after the
            # dispatch and none of them has a commit in its name, that run is ours (an unsettled run-name, t/946#36).
            $fresh = @($runs | Where-Object { (Test-ReleaseRunIsFreshDispatch -Ctx $Ctx -Run $_ -After $after) -and -not (Get-ReleaseRunNameSha -Ctx $Ctx -RunName $_.display_title) })
            $other = @($runs | Where-Object { (Test-ReleaseRunIsFreshDispatch -Ctx $Ctx -Run $_ -After $after) -and (Get-ReleaseRunNameSha -Ctx $Ctx -RunName $_.display_title) })
            if ($fresh.Count -eq 1 -and $other.Count -eq 0) {
                Write-ReleaseLog -Ctx $Ctx -Event 'identify' -Detail "run $($fresh[0].id) is the only dispatch of $Workflow since $($after.ToString('o')) and its run-name has not settled ('$($fresh[0].display_title)'); attached by dispatch time" -Warn
                return $fresh[0]
            }
            return $null
        }
        if (((Get-ReleaseUtcNow) - $start).TotalSeconds -ge $window) { $final = $true; Start-ReleaseSleep -Seconds $poll; continue }
        Start-ReleaseSleep -Seconds $poll
    }
}

function Wait-ReleaseRunNameSettled {
    <#
    .SYNOPSIS
        A run attached by dispatch time (t/946#36) can still carry its bare workflow name ('Deploy to Azure'): the run-name
        expression is evaluated later, sometimes minutes later. Deploy I exited Unknown on exactly that, with the right
        run attached. Returns the run as read now: unchanged when its name already carries a commit (the caller compares
        it), re-read until the name carries one when it does not, bounded by policy runNameSettleWindowSec (default 300).
        A name that settles to a DIFFERENT commit is returned for the caller to refuse; a name that never settles within the
        window is returned unsettled, and the caller refuses it.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)]$Run, [Parameter(Mandatory)][string]$Sha, [string]$Workflow)
    if (Get-ReleaseRunNameSha -Ctx $Ctx -RunName $Run.display_title) { return $Run }
    $window = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'runNameSettleWindowSec' -Default 300)
    $poll = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'runNameSettlePollSec' -Default 10)
    $start = Get-ReleaseUtcNow
    Write-ReleaseLog -Ctx $Ctx -Event 'identify' -Detail "run $($Run.id) is still named '$($Run.display_title)'; waiting up to $(Format-ReleaseDuration $window) for its run-name to carry a commit" -RunId "$($Run.id)" -Warn
    while ($true) {
        $fresh = Get-ReleaseRun -Ctx $Ctx -RunId "$($Run.id)"
        if ($fresh -and (Get-ReleaseRunNameSha -Ctx $Ctx -RunName $fresh.display_title)) { return $fresh }
        if (((Get-ReleaseUtcNow) - $start).TotalSeconds -ge $window) {
            Write-ReleaseLog -Ctx $Ctx -Event 'identify' -Detail "run $($Run.id)'s name did not settle within $(Format-ReleaseDuration $window)" -RunId "$($Run.id)" -Warn
            return $(if ($fresh) { $fresh } else { $Run })
        }
        Start-ReleaseSleep -Seconds $poll
    }
}

function Invoke-ReleaseDispatch {
    <#
    .SYNOPSIS
        Dispatches a workflow once (D1-D5) and returns the identified run. Records the dispatch in the
        state file BEFORE the call, so an interrupted cmdlet re-identifies instead of dispatching again.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Ctx,
        [Parameter(Mandatory)][string]$Workflow,
        [Parameter(Mandatory)][string]$Sha,
        [Parameter(Mandatory)][string[]]$Inputs,
        [Parameter(Mandatory)]$StepState
    )
    if ($Sha -notmatch '^[0-9a-f]{40}$') {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal "Dispatch $Workflow" -Problem "Refusing to dispatch without a full 40-character SHA (got '$Sha')." `
                -NextSteps @('This is a bug in Deploy-TaxEditorRelease (D3)') -RowId 'D3')
    }
    $now = Get-ReleaseUtcNow
    $StepState['dispatchedAt'] = $now.ToString('o')
    $StepState['attempts'] = [int]$StepState['attempts'] + 1
    Save-ReleaseState -Ctx $Ctx
    # D4: always --ref main. The SHA travels in -f sha=.
    $ghArgs = @('workflow', 'run', $Workflow, '--repo', $Ctx.Repo, '--ref', 'main')
    foreach ($i in $Inputs) { $ghArgs += @('-f', $i) }
    Write-ReleaseLog -Ctx $Ctx -Event 'dispatch' -Detail "dispatching $Workflow for sha-$Sha ($($Inputs -join ', '))"
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments $ghArgs -Mutating -Timeout ([timespan]::FromSeconds(60))
    $hint = $null
    if ($x.StdOut -match 'actions/runs/(\d+)') { $hint = $Matches[1] }
    if ($x.ExitCode -ne 0 -and -not $x.TimedOut) {
        # A refused dispatch did not land, but read back anyway: exit codes are never trusted alone (§5.4).
        $found = Find-ReleaseDispatchedRun -Ctx $Ctx -Workflow $Workflow -Sha $Sha -DispatchedAt $now
        if ($found) { return $found }
        $cls = if ($x.StdErr -match '(?i)rate limit') { 'RateLimited' } elseif ($x.StdErr -match '(?i)HTTP 5\d\d|timeout|connection') { 'Transient' } else { 'Precondition' }
        throw (New-ReleaseStop -Ctx $Ctx -Class $cls -Goal "Dispatch $Workflow" -Problem "gh workflow run exited $($x.ExitCode): $(Get-ReleaseRedactedText $x.StdErr.Trim())" `
                -NextSteps @('Check gh auth status (the token needs the workflow scope)', 'Re-run with -Resume; no run was created')
        )
    }
    if ($x.TimedOut) { Write-ReleaseLog -Ctx $Ctx -Event 'dispatch-timeout' -Detail "the dispatch call timed out; looking for the run before anything else (D5, lesson #185)" -Warn }
    $run = Find-ReleaseDispatchedRun -Ctx $Ctx -Workflow $Workflow -Sha $Sha -DispatchedAt $now -RunIdHint $hint
    if (-not $run) {
        # The dispatch is confirmed (gh exited 0 or the call timed out and is recorded), so a miss here is "not named yet",
        # never "no run". Re-attach the way -Resume does, within a longer bounded window: adopt a run of this commit, or
        # identify by dispatch time again. Only then stop, and as Transient: -Resume re-attaches, never dispatches again
        # (t/946#36; Deploy H exited Unknown on a run that was deploying).
        $rounds = [int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'dispatchReattachRounds' -Default 3)
        for ($r = 1; $r -le $rounds -and -not $run; $r++) {
            Write-ReleaseLog -Ctx $Ctx -Event 'identify' -Detail "no run identified after the dispatch of $Workflow for sha-$Sha; re-attaching (round $r of $rounds), as -Resume would" -Warn
            $adopt = @((Find-ReleaseExistingRun -Ctx $Ctx -Workflow $Workflow -Sha $Sha -LookbackHours 1).Adoptable | Where-Object { (ConvertTo-ReleaseUtc $_.created_at) -ge (ConvertTo-ReleaseUtc $now.AddSeconds(-30)) }) | Select-Object -First 1
            if ($adopt) { $run = $adopt; break }
            $run = Find-ReleaseDispatchedRun -Ctx $Ctx -Workflow $Workflow -Sha $Sha -DispatchedAt $now -RunIdHint $hint
        }
    }
    if (-not $run) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Transient -Goal "Identify the $Workflow run" `
                -Problem "The dispatch of $Workflow for sha-$Sha succeeded but no run could be attached to it after $([int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'dispatchReattachRounds' -Default 3)) re-attach rounds$(if ($x.TimedOut) { ' (the dispatch call timed out)' })." `
                -NextSteps @("Look by hand: gh run list -R $($Ctx.Repo) --workflow $Workflow --limit 5", 'Re-run with -Resume: the recorded dispatch is re-attached, never dispatched again', 'Do not dispatch by hand: a second dispatch is a second deploy (D1)') -RowId 'D2')
    }
    return $run
}

function Resolve-ReleaseLogFailure {
    <#
    .SYNOPSIS
        A log that could not be read is never evidence of anything. It always WARNs. A caller that is about to
        CLASSIFY from the log passes -Required, and then the run stops as Transient (a read failed, retry), not as
        a stall, C7, GateRefused or any verdict that an empty log would have produced. Diagnostics-only callers get
        an empty string.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$What, [int]$Exit, [switch]$Required)
    Write-ReleaseLog -Ctx $Ctx -Event 'log-unavailable' -Detail "$What could not be read (exit $Exit)$(if ($Required) { '; it is needed to classify, so the run stops as Transient' } else { '; diagnostics will be thinner' })" -Warn
    if ($Required) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Transient -Goal 'Read a workflow log' -Problem "$What could not be read (exit $Exit), so the failure cannot be classified. This is a read failure, not a verdict on the run." `
                -NextSteps @('Re-run with -Resume: the same run is re-attached and its log is read again', 'If it keeps failing: gh auth status; gh run view <run id> --log-failed') -RowId 'G4')
    }
    return ''
}

function Get-ReleaseJobLog {
    # The plain-text log of one job (only available once the job completes). Bounded by policy.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$JobId, [switch]$Required)
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments @('api', "repos/$($Ctx.Repo)/actions/jobs/$JobId/logs") -Idempotent -Timeout ([timespan]::FromSeconds(90))
    if ($x.ExitCode -ne 0) { return (Resolve-ReleaseLogFailure -Ctx $Ctx -What "job $JobId log" -Exit $x.ExitCode -Required:$Required) }
    return $x.StdOut
}

function Get-ReleaseFailedLog {
    # `gh run view --log-failed`, tail-limited: lines are "job<TAB>step<TAB>text".
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$RunId, [int]$TailLines = 400, [switch]$Required)
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments @('run', 'view', $RunId, '--repo', $Ctx.Repo, '--log-failed') -Idempotent -Timeout ([timespan]::FromSeconds(120))
    if ($x.ExitCode -ne 0) { return (Resolve-ReleaseLogFailure -Ctx $Ctx -What "run $RunId failed-step log" -Exit $x.ExitCode -Required:$Required) }
    $lines = @($x.StdOut -split "`n")
    return (($lines | Select-Object -Last $TailLines) -join "`n")
}

function Get-ReleaseStepLog {
    # The lines of one step from `gh run view --log --job`, whose lines are "job<TAB>step<TAB>text".
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$RunId, [Parameter(Mandatory)][string]$JobId, [Parameter(Mandatory)][string]$StepPrefix, [int]$TailLines = 200, [switch]$Required)
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments @('run', 'view', $RunId, '--repo', $Ctx.Repo, '--log', '--job', $JobId) -Idempotent -Timeout ([timespan]::FromSeconds(120))
    if ($x.ExitCode -ne 0) { return (Resolve-ReleaseLogFailure -Ctx $Ctx -What "run $RunId job $JobId step '$StepPrefix' log" -Exit $x.ExitCode -Required:$Required) }
    $sel = @(foreach ($l in ($x.StdOut -split "`n")) { $parts = $l -split "`t", 3; if ($parts.Count -eq 3 -and $parts[1].StartsWith($StepPrefix)) { $parts[2] } })
    return (($sel | Select-Object -Last $TailLines) -join "`n")
}

function Stop-ReleaseRun {
    # S2: cancel, then confirm the run reached `cancelled` (or completed) before anything else.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$RunId)
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments @('run', 'cancel', $RunId, '--repo', $Ctx.Repo) -Mutating -Timeout ([timespan]::FromSeconds(60))
    Write-ReleaseLog -Ctx $Ctx -Event 'cancel' -Detail "cancel requested for run $RunId (exit $($x.ExitCode)); confirming" -RunId $RunId -Warn
    $deadline = (Get-ReleaseUtcNow).AddSeconds([double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'cancelConfirmSec' -Default 180))
    while ((Get-ReleaseUtcNow) -lt $deadline) {
        $run = Get-ReleaseRun -Ctx $Ctx -RunId $RunId
        if ($run.status -eq 'completed') { return $run }
        Start-ReleaseSleep -Seconds 10
    }
    throw (New-ReleaseStop -Ctx $Ctx -Class Stalled -Goal "Cancel hung run $RunId" -Problem "Run $RunId did not reach 'cancelled' after the cancel request." `
            -NextSteps @("Check it: gh run view $RunId -R $($Ctx.Repo)", 'Force-cancel from the Actions UI if it is stuck, then -Resume') -RunId $RunId)
}

function Invoke-ReleaseRerunFailed {
    # Re-runs the failed (and cancelled) jobs of a run: same run ID, next attempt. Read back afterwards.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$RunId)
    $before = Get-ReleaseRun -Ctx $Ctx -RunId $RunId
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments @('run', 'rerun', $RunId, '--failed', '--repo', $Ctx.Repo) -Mutating -Timeout ([timespan]::FromSeconds(60))
    Start-ReleaseSleep -Seconds 5
    $after = Get-ReleaseRun -Ctx $Ctx -RunId $RunId
    if ([int]$after.run_attempt -le [int]$before.run_attempt -and $after.status -eq 'completed') {
        throw (New-ReleaseStop -Ctx $Ctx -Class Unknown -Goal "Re-run the failed jobs of run $RunId" `
                -Problem "gh run rerun exited $($x.ExitCode) and the run is still on attempt $($after.run_attempt): $(Get-ReleaseRedactedText $x.StdErr.Trim())" `
                -NextSteps @("Re-run it from the Actions UI, then -Resume") -RunId $RunId)
    }
    Write-ReleaseLog -Ctx $Ctx -Event 'rerun' -Detail "run $RunId re-run (attempt $($after.run_attempt))" -RunId $RunId -Warn
    return $after
}

function Get-ReleaseOrgRunningCount {
    # S1 / lesson #388: count in-progress runs across the org's repos before naming a cause.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx)
    # Cached per invocation for a few minutes: every S1 stall used to list every org repo again. A short TTL
    # (not forever) because a stale 0 would misname the stall as a platform outage.
    $ttl = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'orgRunCountTtlSec' -Default 300)
    $cache = $Ctx.OrgRunningCache
    if ($cache -and (((Get-ReleaseUtcNow) - $cache.At).TotalSeconds -lt $ttl)) { return $cache.Value }
    $org = ($Ctx.Repo -split '/')[0]
    $total = 0; $per = @()
    $list = (Invoke-ReleaseGhApi -Ctx $Ctx -Path "orgs/$org/repos?per_page=100&sort=pushed" -Goal 'List org repos').Body
    foreach ($r in @($list)) {
        $b = (Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($r.full_name)/actions/runs?status=in_progress&per_page=1" -Goal 'Count running jobs').Body
        $n = [int]$b.total_count
        $total += $n
        if ($n -gt 0) { $per += "$($r.name)=$n" }
    }
    $value = [pscustomobject]@{ Total = $total; PerRepo = $per }
    $Ctx.OrgRunningCache = @{ At = (Get-ReleaseUtcNow); Value = $value }
    return $value
}

function Get-ReleasePullRequestState {
    <#
    .SYNOPSIS
        One GraphQL read per PR: state, merge commit and merge-queue entry. GraphQL is budgeted (G2): the
        caller polls slowly and skips when the GraphQL pool is low, falling back to REST for state.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][int]$Number)
    $owner, $name = $Ctx.Repo -split '/'
    $gqlLow = [int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'graphqlReserve' -Default 200)
    if ($Ctx.LastRateLimit -and $Ctx.LastRateLimit.GraphQL -and $Ctx.LastRateLimit.GraphQL.Remaining -lt $gqlLow) {
        $b = (Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/pulls/$Number" -Goal "Read PR #$Number").Body
        return [pscustomobject]@{
            Number = $Number; State = ([string]$b.state).ToUpperInvariant(); Merged = [bool]$b.merged; MergedAt = $b.merged_at
            MergeCommit = $b.merge_commit_sha; InQueue = $null; QueueState = $null; QueuePosition = $null; EnqueuedAt = $null; AutoMergeArmedAt = $null
            Source = 'rest (GraphQL pool low)'
        }
    }
    $query = 'query($o:String!,$n:String!,$p:Int!){repository(owner:$o,name:$n){pullRequest(number:$p){state merged mergedAt mergeCommit{oid} isInMergeQueue mergeQueueEntry{state position enqueuedAt} autoMergeRequest{enabledAt}}}}'
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments @('api', 'graphql', '-f', "query=$query", '-F', "o=$owner", '-F', "n=$name", '-F', "p=$Number") -Idempotent -Timeout ([timespan]::FromSeconds(60))
    if ($x.ExitCode -ne 0) {
        $v = Get-ReleaseApiFailureClass -Status 0 -Message $x.StdOut -StdErr $x.StdErr -TimedOut:$x.TimedOut
        throw (New-ReleaseStop -Ctx $Ctx -Class $(if ($x.StdErr -match '(?i)rate limit') { 'RateLimited' } elseif ($v.Class -eq 'Transient') { 'Transient' } else { 'Unknown' }) `
                -Goal "Read PR #$Number" -Problem "GraphQL read failed: $(Get-ReleaseRedactedText $x.StdErr.Trim())" -NextSteps @('Check gh auth status and gh api rate_limit (resources.graphql)', 'Re-run with -Resume'))
    }
    $pr = ($x.StdOut | ConvertFrom-Json).data.repository.pullRequest
    [pscustomobject]@{
        Number = $Number; State = $pr.state; Merged = [bool]$pr.merged; MergedAt = $pr.mergedAt
        MergeCommit = if ($pr.mergeCommit) { $pr.mergeCommit.oid } else { $null }
        InQueue = [bool]$pr.isInMergeQueue
        QueueState = if ($pr.mergeQueueEntry) { $pr.mergeQueueEntry.state } else { $null }
        QueuePosition = if ($pr.mergeQueueEntry) { $pr.mergeQueueEntry.position } else { $null }
        EnqueuedAt = if ($pr.mergeQueueEntry) { $pr.mergeQueueEntry.enqueuedAt } else { $null }
        AutoMergeArmedAt = if ($pr.autoMergeRequest) { $pr.autoMergeRequest.enabledAt } else { $null }
        Source = 'graphql'
    }
}

function Get-ReleaseSoakAlert {
    <#
    .SYNOPSIS
        P9: a failed soak leaves the run green; the signal is a prod-soak-alert issue. The workflow COMMENTS
        on an open one instead of opening a new one, so both new issues and new comments count.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][datetime]$Since)
    $iso = '{0:yyyy-MM-ddTHH:mm:ssZ}' -f $Since.ToUniversalTime()
    $issues = (Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/issues?labels=prod-soak-alert&state=all&since=$iso&per_page=20" -Goal 'Read prod-soak-alert issues').Body
    foreach ($i in @($issues)) {
        if (-not $i) { continue }
        if ((ConvertTo-ReleaseUtc $i.created_at) -ge $Since) { return [pscustomobject]@{ Number = $i.number; Url = $i.html_url; Title = $i.title; Kind = 'new issue' } }
        $comments = (Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/issues/$($i.number)/comments?since=$iso&per_page=20" -Goal 'Read prod-soak-alert comments').Body
        $c = @($comments) | Where-Object { $_ -and (ConvertTo-ReleaseUtc $_.created_at) -ge $Since } | Select-Object -First 1
        if ($c) { return [pscustomobject]@{ Number = $i.number; Url = $c.html_url; Title = $i.title; Kind = 'new comment' } }
    }
    return $null
}

function Invoke-ReleaseHttpRetry {
    <#
    .SYNOPSIS
        GET or HEAD with a bounded retry for transient transport failures (t/974 A): no response at all (a timeout,
        a reset, DNS: StatusCode 0) and a 5xx are retried with a growing back-off and a WARN per retry. Any other
        status is returned at once for the caller to judge. After the bound the last response is returned, and the
        caller stops as Transient (never a precondition). Attempts come from policy.httpTransientAttempts (default 4).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Uri, [ValidateSet('GET', 'HEAD')][string]$Method = 'GET', [hashtable]$Headers = @{}, [int]$TimeoutSec = 20, [string]$What = 'request')
    $max = [int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'httpTransientAttempts' -Default 4)
    $backoff = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'httpTransientBackoffSec' -Default 3)
    $r = $null
    for ($i = 1; $i -le $max; $i++) {
        $r = Invoke-ReleaseHttp -Uri $Uri -Method $Method -Headers $Headers -TimeoutSec $TimeoutSec
        $Ctx.ExternalCallCount++
        if ($r.StatusCode -ne 0 -and $r.StatusCode -lt 500) { return $r }
        if ($i -lt $max) {
            Write-ReleaseLog -Ctx $Ctx -Event 'G4' -Detail "$What got $(if ($r.StatusCode -eq 0) { 'no response' } else { "HTTP $($r.StatusCode)" }) ($($r.Error)); retry $i/$($max - 1) in $(Format-ReleaseDuration ($backoff * $i))" -Class 'Transient' -Warn
            Start-ReleaseSleep -Seconds ($backoff * $i)
        }
    }
    return $r
}

function Get-ReleaseImageDigest {
    <#
    .SYNOPSIS
        Anonymous GHCR manifest check (G6, step 4): an anonymous pull token, then HEAD on the manifest.
        Never the packages API, which 403s without read:packages (#287, #341). Returns the digest or $null.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Tag)
    $repoPath = ($Ctx.Facts.ImageRepository -replace '^ghcr\.io/', '')
    $tok = Invoke-ReleaseHttpRetry -Ctx $Ctx -Uri "https://ghcr.io/token?scope=repository:${repoPath}:pull" -TimeoutSec 20 -What 'GHCR anonymous token request'
    if ($tok.StatusCode -ne 200) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Transient -Goal 'Read the image tag from GHCR' -Problem "GHCR anonymous token request returned $($tok.StatusCode) $($tok.Error) after retries. This is a network read failure, not a verdict on the image." `
                -NextSteps @('Check network access to ghcr.io', 'Re-run with -Resume') -RowId 'G4')
    }
    $token = ($tok.Content | ConvertFrom-Json).token
    $accept = 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json'
    $h = Invoke-ReleaseHttpRetry -Ctx $Ctx -Uri "https://ghcr.io/v2/$repoPath/manifests/$Tag" -Method HEAD -Headers @{ Authorization = "Bearer $token"; Accept = $accept } -TimeoutSec 20 -What 'GHCR manifest HEAD'
    Write-ReleaseLog -Ctx $Ctx -Event 'registry' -Detail "HEAD ghcr.io/$repoPath`:$Tag -> $($h.StatusCode)" -Quiet
    if ($h.StatusCode -eq 200) { return $h.Headers['docker-content-digest'] }
    if ($h.StatusCode -eq 404) { return $null }
    throw (New-ReleaseStop -Ctx $Ctx -Class Transient -Goal 'Read the image tag from GHCR' -Problem "GHCR manifest HEAD for '$Tag' returned $($h.StatusCode) $($h.Error) after retries. This is a network read failure, not a verdict on the image." `
            -NextSteps @('Re-run with -Resume') -RowId 'G4')
}
