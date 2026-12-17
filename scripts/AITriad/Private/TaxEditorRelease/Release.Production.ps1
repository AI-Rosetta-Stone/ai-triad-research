# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Deploy-TaxEditorRelease: production steps 7-10 of prompt §4, the go confirmation (§2.3), the separate
# -Rollback path, and the diagnosis report. Dot-sourced by AITriad.psm1.

$script:ReleaseGoRule = $null   # cached Test-DeployGoRef, dot-sourced from operations/devops/Get-DeployAgeVerdict.ps1 (t/949; see Test-ReleaseGoRef)

function Test-ReleaseInteractiveHost {
    # Mockable. Non-interactive: pwsh -NonInteractive, redirected stdin, a remote/server host, or CI.
    [CmdletBinding()]
    param()
    if ($env:CI -or $env:GITHUB_ACTIONS) { return $false }
    if (-not [Environment]::UserInteractive) { return $false }
    if ([Console]::IsInputRedirected) { return $false }
    if ($Host.Name -in @('ServerRemoteHost', 'Default Host')) { return $false }
    $nonInteractive = [Environment]::GetCommandLineArgs() | Where-Object { $_ -match '^-noni(nteractive)?$' }
    return -not $nonInteractive
}

function Test-ReleaseOrphanRun {
    # t/1543: the narrow, logged way past ONE orphaned prod run that holds D1 (a run GitHub left 'queued' with no jobs after an outage,
    # which no one can cancel). Never a general skip of D1: only the run NAMED by -IgnoreOrphanRun, and only when ALL of
    #   (c) it is a production deploy run ('Deploy to Azure (production, ...)'),
    #   (b) it was created MORE than 30 minutes ago (a fixed floor, not policy: a policy file must not shorten it),
    #   (a) it has 0 jobs (it never started anything), and
    #   (d) the tool's own cancel and force-cancel of it did not clear it (a run the tool cancels is simply gone, and nothing is ignored).
    # Each failed condition is a Stop that names the condition. Returns { Cleared } when the tool's cancel worked, else { Ignorable; Facts }.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)]$Run)
    $stop = { param($cond, $why) throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Ignore an orphaned prod run' -Problem "-IgnoreOrphanRun $($Run.id) refused, condition ($cond) not met: $why" `
                -NextSteps @("Watch or cancel it: $($Run.html_url)", 'Without -IgnoreOrphanRun, D1 keeps waiting for any prod run in flight') -RunId "$($Run.id)" -RowId 'D1') }
    if ([string]$Run.display_title -notmatch '^Deploy to Azure \(production,') { & $stop 'c: same environment' "run $($Run.id) is '$($Run.display_title)', not a production deploy" }
    $minAge = 30
    $ageMin = ((Get-ReleaseUtcNow) - (ConvertTo-ReleaseUtc $Run.created_at)).TotalMinutes
    if (-not ($ageMin -gt $minAge)) { & $stop 'b: older than 30 minutes' "it was created $([int]$ageMin) minutes ago" }
    $jobs = @(Get-ReleaseRunJobs -Ctx $Ctx -RunId "$($Run.id)")
    if ($jobs.Count -ne 0) { & $stop 'a: 0 jobs' "it has $($jobs.Count) job(s), so it is a real run, not an orphan" }
    # (d): the tool tries to cancel it itself, twice over (cancel, then force-cancel); every refusal is recorded.
    $attempts = [System.Collections.Generic.List[string]]::new()
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments @('run', 'cancel', "$($Run.id)", '--repo', $Ctx.Repo) -Mutating -Timeout ([timespan]::FromSeconds(60))
    $attempts.Add("cancel exit $($x.ExitCode)")
    if ($x.ExitCode -ne 0 -or (Get-ReleaseRun -Ctx $Ctx -RunId "$($Run.id)").status -ne 'completed') {
        $x = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments @('api', '-X', 'POST', "repos/$($Ctx.Repo)/actions/runs/$($Run.id)/force-cancel") -Mutating -Timeout ([timespan]::FromSeconds(60))
        $attempts.Add("force-cancel exit $($x.ExitCode)")
    }
    $deadline = (Get-ReleaseUtcNow).AddSeconds([double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'orphanCancelConfirmSec' -Default 30))
    while ($true) {
        $now = Get-ReleaseRun -Ctx $Ctx -RunId "$($Run.id)"
        if ($now.status -eq 'completed') {
            Write-ReleaseLog -Ctx $Ctx -Event 'D1-orphan' -Detail "the tool cancelled run $($Run.id) itself ($($attempts -join '; ')); it no longer holds D1, nothing is ignored" -RunId "$($Run.id)" -Warn
            return [pscustomobject]@{ Cleared = $true; Ignorable = $false; Facts = $null }
        }
        if ((Get-ReleaseUtcNow) -ge $deadline) { break }
        Start-ReleaseSleep -Seconds 10
    }
    $facts = [ordered]@{ runId = "$($Run.id)"; title = [string]$Run.display_title; createdAt = [string]$Run.created_at; ageMinutes = [int]$ageMin; jobs = 0; status = [string]$now.status; cancelAttempts = @($attempts); url = [string]$Run.html_url }
    return [pscustomobject]@{ Cleared = $false; Ignorable = $true; Facts = $facts }
}

function Wait-ReleaseOtherDeploys {
    # D1: a prod run for a DIFFERENT SHA is in flight: wait for it, then the caller re-checks forward-deploy.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [string]$IgnoreOrphanRun)
    $budget = Get-ReleaseBudget -Ctx $Ctx -StepKey 'prod'
    $start = Get-ReleaseUtcNow
    $waited = $false
    while ($true) {
        $ex = Find-ReleaseExistingRun -Ctx $Ctx -Workflow 'deploy-azure.yml' -Sha $Sha
        $others = @($ex.OtherInFlight)
        if ($IgnoreOrphanRun) {
            # t/1543: ONLY the named run may be set aside, and only when Test-ReleaseOrphanRun passes every condition. Any other run still blocks.
            $named = @($others | Where-Object { "$($_.id)" -eq $IgnoreOrphanRun })
            $already = $Ctx.State.ContainsKey('orphanIgnored') -and ("$($Ctx.State['orphanIgnored']['runId'])" -eq $IgnoreOrphanRun)
            if ($already) { $named = @() }   # checked and logged on an earlier pass of this wait: do not cancel or log again
            elseif ($named.Count -eq 0) {
                throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Ignore an orphaned prod run' -Problem "-IgnoreOrphanRun $IgnoreOrphanRun names no in-flight prod deploy for another commit (nothing to ignore)." `
                        -NextSteps @('Drop -IgnoreOrphanRun, or name the run that D1 reports') -RunId $IgnoreOrphanRun -RowId 'D1')
            }
            $chk = if ($already) { $null } else { Test-ReleaseOrphanRun -Ctx $Ctx -Run $named[0] }
            if ($chk -and $chk.Ignorable) {
                $Ctx.State['orphanIgnored'] = $chk.Facts
                Save-ReleaseState -Ctx $Ctx
                Write-ReleaseLog -Ctx $Ctx -Event 'D1-orphan' -Detail "IGNORING orphaned prod run $IgnoreOrphanRun (-IgnoreOrphanRun): $($chk.Facts.title), created $($chk.Facts.createdAt) ($($chk.Facts.ageMinutes) min ago), 0 jobs, status $($chk.Facts.status); the tool's cancel attempts did not clear it ($($chk.Facts.cancelAttempts -join '; ')). Every other in-flight prod run still blocks D1." -RunId $IgnoreOrphanRun -Class 'Conflict' -Warn
            }
            $others = @($others | Where-Object { "$($_.id)" -ne $IgnoreOrphanRun })
        }
        if ($others.Count -eq 0) { return [pscustomobject]@{ Waited = $waited; Adoptable = $ex.Adoptable } }
        $o = $others[0]
        if (((Get-ReleaseUtcNow) - $start).TotalSeconds -gt $budget.HardSec) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Conflict -Goal 'Production preflight' -Problem "Another prod deploy ($($o.display_title), run $($o.id)) is still in flight after $(Format-ReleaseDuration $budget.HardSec)." `
                    -NextSteps @("Watch it: $($o.html_url)", 'Re-run with -Resume when it finishes') -RunId "$($o.id)" -RowId 'D1')
        }
        if (-not $waited) { Write-ReleaseLog -Ctx $Ctx -Event 'D1' -Detail "another prod deploy is in flight ($($o.display_title), $($o.html_url)); waiting for it, then re-checking the forward-deploy condition" -Class 'Conflict' -Warn }
        $waited = $true
        Update-ReleaseProgress -Ctx $Ctx -Level 2 -Activity 'Waiting for another prod deploy' -Status "$($o.display_title): $($o.status)" -CurrentOperation $o.html_url
        Start-ReleaseSleep -Seconds ([double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'pollLongWaitSec' -Default 60))
    }
}

function Test-ReleaseTransientText {
    <#
    .SYNOPSIS
        True when a failure's text is a transport or GitHub-side fault rather than a verdict: an HTTP 5xx, Bad
        Gateway, Service Unavailable, Gateway Timeout, a timeout or a connection reset. Used on the route check's
        UNKNOWN reason (t/984 item 2). Auth failures, 4xx and anything unrecognised are NOT transient: fail closed
        as a precondition.
    #>
    [CmdletBinding()]
    param([string]$Text)
    return [bool]($Text -match '(?i)\bHTTP[ :/]*5\d\d\b|\bbad gateway\b|\bservice unavailable\b|\bgateway time-?out\b|\btimed out\b|\btimeout\b|connection (reset|refused|closed)|temporarily unavailable|unexpected EOF')
}

function Invoke-ReleaseRouteCheck {
    <#
    .SYNOPSIS
        Runs deploy/azure/Test-DeployRoute.ps1 -Ref main -Sha <sha> -SkipWhatIf as a child pwsh with a timeout.
        The checks it does beyond the what-if are branch policy (the ref may deploy to production) and trusted
        CI on the SHA. The what-if is NOT run here: the infrastructure gate reads DeployAzure's verdict file
        (Invoke-ReleaseInfraGate), the one source of truth for it. The script exits 1 under -SkipWhatIf because
        its what-if row is UNKNOWN, so Passed is judged from the branch-policy and ci rows alone, and both rows
        must be present and PASS (fail closed on anything unparsed).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha)
    $script = Join-Path $Ctx.RepoRoot 'deploy' 'azure' 'Test-DeployRoute.ps1'
    $a = @('-NoProfile', '-NonInteractive', '-File', $script, '-Ref', 'main', '-Sha', $Sha, '-Repo', $Ctx.Repo, '-SkipWhatIf')
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name pwsh -Arguments $a -Idempotent -Timeout ([timespan]::FromSeconds([double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'routeCheckTimeoutSec' -Default 300)))
    $report = ($x.StdOut + "`n" + $x.StdErr).Trim()
    # A row's detail can span lines (an UNKNOWN reason with a newline in it), so a row runs from its `| <check> | **STATUS** |`
    # start to the next row start or the end of the table, and its detail is those lines joined (t/974 B). The old
    # one-line pattern, which needed ` |` at the end of the same line, dropped such rows, and the stop then said
    # 'without both rows' instead of showing the UNKNOWN status and its reason.
    $starts = @([regex]::Matches($report, '(?m)^\| (branch-policy|ci|what-if) \| \*\*(PASS|FAIL|UNKNOWN)\*\* \|'))
    $rows = @(for ($si = 0; $si -lt $starts.Count; $si++) {
            $m = $starts[$si]
            $from = $m.Index + $m.Length
            $end = if ($si + 1 -lt $starts.Count) { $starts[$si + 1].Index } else { $report.Length }
            $tail = ($report.Substring($from, $end - $from) -split '(?m)^\s*$', 2)[0]
            $detail = (@($tail -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ }) -join ' ') -replace '\s*\|\s*$', ''
            [pscustomobject]@{ Check = $m.Groups[1].Value; Status = $m.Groups[2].Value; Detail = $detail.Trim() }
        })
    $flags = @([regex]::Matches($report, '- \*\*FLAG\*\* [^\n]+') | ForEach-Object { $_.Value })
    $judged = @($rows | Where-Object { $_.Check -in @('branch-policy', 'ci') })
    $both = (@($judged | Where-Object Check -eq 'branch-policy').Count -eq 1) -and (@($judged | Where-Object Check -eq 'ci').Count -eq 1)
    $allPass = $both -and (@($judged | Where-Object Status -ne 'PASS').Count -eq 0)
    [pscustomobject]@{ Passed = ($allPass -and -not $x.TimedOut); ExitCode = $x.ExitCode; Rows = $rows; Flags = $flags; Report = $report }
}

function Test-ReleaseGoRef {
    <#
    .SYNOPSIS
        A production dispatch needs a go that NAMES the exact 40-hex SHA (t/946 decision 2): `-Go <ref>`, where the
        ref STARTS with the ticket comment that records the production go (t/N#M) and contains the full SHA being
        deployed (the go itself is the TL's, PI delegation D-92; this ref is a RECORD of it, and its checks are unchanged), e.g. 't/946#9 go sha 8545f57e...'. A go for another SHA, an abbreviated SHA, no SHA, an upper-case
        SHA or text that does not start with t/N#M is refused. This is the SAME rule deploy-azure.yml's production
        preflight enforces (t/949: Test-DeployGoRef in operations/devops/Get-DeployAgeVerdict.ps1, used here, never
        copied), so the cmdlet cannot accept a go the workflow then refuses. The go is per deploy: it is sent to the
        workflow as go_ref, recorded in the result and the report, and never persisted for a later run.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [string]$GoRef)
    $fix = @("Get the TL's go (PI delegation D-92) on this exact SHA, then: Deploy-TaxEditorRelease -Target Production -Sha $Sha -Go 't/N#M <the ticket comment that records the go> sha $Sha'")
    if (-not $GoRef) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Get the production go' -Problem "Production needs -Go <ref> naming the exact 40-character SHA ($Sha); none was given." -NextSteps $fix)
    }
    $named = @([regex]::Matches($GoRef, '(?i)(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])') | ForEach-Object { $_.Value.ToLowerInvariant() })
    if ($named.Count -eq 0) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Get the production go' -Problem "The go '$GoRef' does not name a full 40-character SHA, so it does not say which commit the go was given for." -NextSteps $fix)
    }
    if ($named | Where-Object { $_ -ne $Sha.ToLowerInvariant() }) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Get the production go' -Problem "The go '$GoRef' names $($named -join ', '), but this release deploys $Sha. A go is per deploy and never carries over." -NextSteps $fix)
    }
    # t/949: the rule deploy-azure.yml's production preflight enforces, from the one function (never a second copy): the go must START with
    # the ticket comment that records it (t/N#M) and contain the full lower-case SHA. Fail closed if the rule file cannot be read.
    if (-not $script:ReleaseGoRule) {
        $rulePath = Join-Path $Ctx.RepoRoot 'operations' 'devops' 'Get-DeployAgeVerdict.ps1'
        if (-not (Test-Path -LiteralPath $rulePath)) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Get the production go' -Problem "The go rule ($rulePath) is not in the checked tree, so the go cannot be judged the way the workflow will judge it." -NextSteps @('Run from a full checkout of the repo (or set AI_TRIAD_CODE_ROOT)'))
        }
        $script:ReleaseGoRule = & { . $rulePath; ${function:Test-DeployGoRef} }
    }
    $rule = & $script:ReleaseGoRule -GoRef $GoRef -RequestedSha $Sha.ToLowerInvariant()
    if (-not $rule.Valid) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Get the production go' -Problem "The go '$GoRef' would be refused by the deploy workflow: $($rule.Reason)." -NextSteps $fix)
    }
}

# Security (t/1727): the most hours old a production go may be. -GoMaxAgeHours can only LOWER this; raising it would be an age override in the dispatcher's hands.
$script:ReleaseGoMaxAgeHoursCeiling = 24

function Assert-ReleaseLoopbackDaemonUrl {
    # Security (t/1727): ticket ids and the answer go to the local daemon only; a non-loopback INTERWEAVE_DAEMON_URL is refused, so a fake remote answer is never trusted
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Url)
    $u = $null
    if (-not [uri]::TryCreate($Url, [System.UriKind]::Absolute, [ref]$u) -or $u.Scheme -ne 'http' -or $u.Host -notin @('127.0.0.1', 'localhost', '[::1]', '::1')) {
        throw "INTERWEAVE_DAEMON_URL '$Url' is not a loopback http URL (127.0.0.1, localhost or [::1]); the production go is read from the local daemon only."
    }
}

function Invoke-ReleaseTicketsApp {
    <#
    .SYNOPSIS
        The seam to the Interweave tickets app (t/1727): runs one tickets command through the local daemon and returns its parsed JSON answer.
        Any failure (daemon not running, HTTP error, a non-zero command code, an {error} answer, unparsable output) THROWS: the caller refuses on it,
        a missing tickets app is never a skip. Read-only commands only; tests mock this function.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Command, [Parameter(Mandatory)][hashtable]$Arguments, [int]$TimeoutSec = 30)
    $base = if ($env:INTERWEAVE_DAEMON_URL) { $env:INTERWEAVE_DAEMON_URL.TrimEnd('/') } else { 'http://127.0.0.1:7420' }
    Assert-ReleaseLoopbackDaemonUrl -Url $base
    $body = @{ args = @(($Arguments | ConvertTo-Json -Compress -Depth 5)); timeoutMs = ($TimeoutSec * 1000) } | ConvertTo-Json -Compress
    # fetch-allowlist: POST to the local Interweave daemon's tickets app (127.0.0.1:7420 or INTERWEAVE_DAEMON_URL), reading one ticket; not external content (t/1727, t/3314)
    $resp = Invoke-RestMethod -Uri "$base/api/apps/tickets/commands/$Command" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec ($TimeoutSec + 5) -ErrorAction Stop
    if ($resp.code -ne 0) { throw "the tickets app answered code $($resp.code): $(([string]$resp.stdout).Substring(0, [Math]::Min(200, ([string]$resp.stdout).Length)))" }
    $out = [string]$resp.stdout | ConvertFrom-Json
    if ($out.PSObject.Properties['error'] -and $out.error) { throw "the tickets app refused: $($out.error.code) $($out.error.message)" }
    $out
}

function Confirm-ReleaseGoComment {
    <#
    .SYNOPSIS
        Production go verification (t/1727, D-92 control): before a production dispatch, reads the comment the go_ref names (t/N#M) through the tickets
        app and requires that it exists, was written by the Tech Lead (collaborator ids from release-policy.json goAuthorCollaboratorIds, never a literal here),
        names the SAME full 40-hex sha as go_ref and as the release being dispatched (and no other full sha), is for production ('production'/'prod' or the
        release id sha-<sha>), and is fresh (written at most -MaxAgeHours before now, default 24). Throws a Precondition stop on ANY miss. A missing,
        unreachable or erroring tickets app is a refusal, never a skip. No override switch. Logs ids only (comment id, author id, sha), no ticket text.
        Also requires that the go was the ticket's LAST write when read (ticket lastChange is this comment and updatedBy, which a writer cannot set, is a go
        author): a go that is not the last write is refused with 're-post the go, then dispatch at once'. -MaxAgeHours may only lower the 24 h ceiling.
        Honest limit: the comment is an audit trail, not a signature; the real control is who can dispatch. This stops honest mistakes, a naive direct dispatch and
        a comment written for the Tech Lead by another session through the MCP route; a deliberate bypass (another client, the human) is not stopped by it.
        Author and updatedBy are set from the caller's session only on the MCP route; a plain HTTP write to the daemon (the route this cmdlet reads through) can set them, so this is an audit trail.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [string]$GoRef, [double]$MaxAgeHours = 24)
    $shaL = $Sha.ToLowerInvariant()
    $fix = @("Have the Tech Lead write the production go as a ticket comment on this exact sha: 't/N#M production go $shaL', then run: Deploy-TaxEditorRelease -Target Production -Sha $Sha -Go 't/N#M $shaL'")
    $stop = { param($problem) throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Verify the production go comment' -Problem $problem -Location 'Confirm-ReleaseGoComment (t/1727)' -NextSteps $fix) }
    if ($MaxAgeHours -gt $script:ReleaseGoMaxAgeHoursCeiling) { & $stop "-GoMaxAgeHours $MaxAgeHours is above the $($script:ReleaseGoMaxAgeHoursCeiling) h ceiling; it can only lower the age limit, never raise it." }
    if ($GoRef -notmatch '^\s*(t/[0-9]+)#([0-9]+)(?![0-9])') { & $stop "The go '$GoRef' does not start with the ticket comment that records it (t/N#M), so there is no comment to verify." }
    $ticketId = $Matches[1]; $commentId = "$($Matches[1])#$($Matches[2])"
    $named = @([regex]::Matches($GoRef, '(?i)(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])') | ForEach-Object { $_.Value.ToLowerInvariant() })
    if ($named.Count -eq 0 -or ($named | Where-Object { $_ -ne $shaL })) { & $stop "The go '$GoRef' does not name exactly the release sha $shaL." }
    $authors = @(Get-ReleasePolicyRequired -Ctx $Ctx -Name 'goAuthorCollaboratorIds')
    if ($authors.Count -eq 0) { & $stop 'release-policy.json goAuthorCollaboratorIds is empty, so no author can be accepted for a production go.' }
    try { $ticket = Invoke-ReleaseTicketsApp -Command 'get' -Arguments @{ id = $ticketId } }
    catch { & $stop "The tickets app could not be read ($($_.Exception.Message)). The production go cannot be verified, and an unverified go is never accepted (no skip, no override)." }
    $c = @(@($ticket.thread) | Where-Object { $_ -and $_.PSObject.Properties['id'] -and [string]$_.id -eq $commentId }) | Select-Object -First 1
    if (-not $c) { & $stop "Comment $commentId does not exist on $ticketId." }
    $authorId = if ($c.PSObject.Properties['author'] -and $c.author -and $c.author.PSObject.Properties['id']) { [string]$c.author.id } else { '' }
    if ($authorId -notin $authors) { & $stop "Comment $commentId was written by '$authorId', not by the Tech Lead; only the Tech Lead's comment is a production go." }
    # the ticket's updatedBy/lastChange describe its LAST write and cannot be set by the writer: the go must be that write, by a go author (the author field alone is given by the writer)
    $lcKind = ''; $lcRef = ''; $ubId = ''
    if ($ticket.PSObject.Properties['lastChange'] -and $ticket.lastChange) {
        if ($ticket.lastChange.PSObject.Properties['kind']) { $lcKind = [string]$ticket.lastChange.kind }
        if ($ticket.lastChange.PSObject.Properties['ref']) { $lcRef = [string]$ticket.lastChange.ref }
    }
    if ($ticket.PSObject.Properties['updatedBy'] -and $ticket.updatedBy -and $ticket.updatedBy.PSObject.Properties['id']) { $ubId = [string]$ticket.updatedBy.id }
    if ($lcKind -ne 'comment' -or $lcRef -ne $commentId -or $ubId -notin $authors) {
        & $stop "Comment $commentId is not the latest write on $ticketId by the Tech Lead's session (last change: '$lcKind $lcRef' by '$ubId'), so it cannot be accepted as the go. Re-post the go, then dispatch at once."
    }
    $body = [string]$c.body
    $bodySha = @([regex]::Matches($body, '(?i)(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])') | ForEach-Object { $_.Value.ToLowerInvariant() } | Select-Object -Unique)
    if ($bodySha -notcontains $shaL) { & $stop "Comment $commentId does not name the release sha $shaL, so it is not a go for this release." }
    if ($bodySha | Where-Object { $_ -ne $shaL }) { & $stop "Comment $commentId names another full sha besides $shaL; a go is per release and must name only this one." }
    if ($body -notmatch '(?i)\b(production go|go production)\b' -or $body -match "(?i)\b(no[- ]go|do not deploy|don't deploy|on hold|hold off|not approved)\b") { & $stop "Comment $commentId is not a go for production (it must say 'production go' or 'go production', and must not say no-go, do not deploy, on hold or not approved)." }
    $at = $null
    if ($c.PSObject.Properties['createdAt'] -and $c.createdAt) { try { $at = ConvertTo-ReleaseUtc $c.createdAt } catch { $at = $null } }
    if (-not $at) { & $stop "Comment $commentId has no readable time, so its freshness cannot be judged." }
    $age = (Get-ReleaseUtcNow) - $at
    if ($age.TotalMinutes -lt -5) { & $stop "Comment $commentId is dated in the future ($($at.ToString('o'))); its freshness cannot be trusted." }
    if ($age.TotalHours -gt $MaxAgeHours) { & $stop "Comment $commentId is $([Math]::Round($age.TotalHours, 1)) h old; a production go must be at most $MaxAgeHours h old (-GoMaxAgeHours)." }
    Write-ReleaseLog -Ctx $Ctx -Event 'go-verified' -Detail "production go verified through the tickets app: comment $commentId by $authorId names sha-$shaL, $([Math]::Round($age.TotalHours, 1)) h old"
    Write-Host "Production go verified: $commentId (author $authorId, sha $shaL)."
}

function Assert-ReleaseResumeNotFinishedFailed {
    <#
    .SYNOPSIS
        -Resume over a prod run that already FINISHED without success: stop and say so (t/2393).
    .DESCRIPTION
        -Resume re-attaches to the prod run recorded in the state file and never dispatches a second time (D1). When that run has finished and failed
        (a GateRefused refusal, a rollback), re-attaching only re-judges the same finished run: it can never recover, whatever -Go names, and the go is
        not even read. So this refuses up front with a Precondition naming the run, its conclusion, the go it was dispatched with (the one recorded in
        the state) and the go -Go names now, and says how to dispatch again on purpose: a fresh -StatePath. A run still in progress, or no recorded run,
        passes. Nothing is ever dispatched here.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [Parameter(Mandatory)]$StepState, [string]$GoRef)
    $runId = if ($StepState['runId']) { "$($StepState['runId'])" } else { '' }
    if (-not $runId) { return }
    $run = Get-ReleaseRun -Ctx $Ctx -RunId $runId
    $conclusion = if ($run.PSObject.Properties['conclusion'] -and $run.conclusion) { [string]$run.conclusion } else { '' }
    if ($run.status -ne 'completed' -or $conclusion -eq 'success') { return }
    $sent = if ($Ctx.State.ContainsKey('go') -and $Ctx.State['go'] -and $Ctx.State['go']['ref']) { [string]$Ctx.State['go']['ref'] } else { '(none recorded)' }
    $now = if ($GoRef) { $GoRef } else { '(no -Go given)' }
    throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Resume the production deploy' `
            -Problem "The recorded prod run $runId for sha-$Sha already finished '$conclusion' (go it was dispatched with: '$sent'; -Go now names: '$now'). -Resume re-attaches to that finished run and never dispatches a second time, so it cannot recover from it, and it does not read -Go." `
            -NextSteps @("Read why it failed: gh run view $runId -R $($Ctx.Repo) --log-failed", "Once that is fixed, start a fresh state to dispatch again on purpose: Deploy-TaxEditorRelease -Target Production -Sha $Sha -Go '<t/N#M go on this sha>' -StatePath <a new path> (never -Resume)", 'A second dispatch is a second deploy (D1): it is never done automatically') -RunId $runId -RowId 'D1')
}

function Confirm-ReleaseProductionGo {
    <#
    .SYNOPSIS
        Prompt §2.3: production needs the TL's go (PI delegation D-92) on the exact SHA. Interactive: a High-impact confirmation
        showing the SHA, prod's SHA, the staging evidence and the commits between. Non-interactive: refused
        unless -Confirm:$false AND -ApprovedBy. Returns the recorded go, or throws.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [string]$ProdSha, [object[]]$Commits = @(), [string]$ApprovedBy, [string]$GoRef, [switch]$Force)
    Test-ReleaseGoRef -Ctx $Ctx -Sha $Sha -GoRef $GoRef
    Confirm-ReleaseGoComment -Ctx $Ctx -Sha $Sha -GoRef $GoRef -MaxAgeHours $Ctx.GoMaxAgeHours      # t/1727: the go comment is read from the tickets app before any prompt
    $ev = $Ctx.StagingEvidence
    $lines = @(
        "Deploy taxonomy-editor sha-$Sha to PRODUCTION.",
        "  Prod now serves : $ProdSha",
        "  Staging evidence: run $($ev.RunId), smoke $($ev.Smoke), buildSha $($ev.BuildSha), readyz $($ev.ReadyZ)",
        "  Commits ($($Commits.Count)):"
    )
    $lines += @($Commits | Select-Object -Last 30 | ForEach-Object { "    $($_.Sha.Substring(0,9)) $($_.Subject)" })
    if ($Commits.Count -gt 30) { $lines += "    ... and $($Commits.Count - 30) earlier" }
    $text = $lines -join "`n"
    $interactive = Test-ReleaseInteractiveHost
    $confirmFalse = $Ctx.BoundConfirm -eq $false
    if (-not $interactive -and -not ($confirmFalse -and $ApprovedBy)) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Get the production go' `
                -Problem 'This host is non-interactive, and production needs the TL''s go (PI delegation D-92) on the exact SHA: pass -Confirm:$false together with -ApprovedBy <name of whoever gave the go: the TL>.' `
                -NextSteps @("Get the TL's go (PI delegation D-92) on sha-$Sha, then: Deploy-TaxEditorRelease -Target Production -Sha $Sha -ApprovedBy '<name of whoever gave the go: the TL>' -Confirm:`$false"))
    }
    if ($confirmFalse -and -not $ApprovedBy) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Get the production go' -Problem '-Confirm:$false skips the go prompt, so -ApprovedBy <name> must record who gave the go.' `
                -NextSteps @('Add -ApprovedBy <name of whoever gave the go: the TL (PI delegation D-92)>'))
    }
    $who = $ApprovedBy
    $skipPrompt = $confirmFalse -or ($Force -and $ApprovedBy)
    if (-not $skipPrompt) {
        Write-Host $text
        if (-not $Ctx.Cmdlet.ShouldContinue("Deploy sha-$Sha to production? This needs the TL's go (PI delegation D-92) on this exact SHA.", 'Production go')) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Cancelled -Goal 'Get the production go' -Problem 'The production go was declined at the prompt.' -NextSteps @('Nothing was dispatched'))
        }
        if (-not $who) { $who = "$([Environment]::UserName) (interactive confirmation)" }
    }
    $go = [pscustomobject]@{ ApprovedBy = $who; At = (Get-ReleaseUtcNow).ToString('o'); Sha = $Sha; Ref = $GoRef; ProdShaBefore = $ProdSha; Ticket = $Ctx.Ticket }
    $Ctx.State['go'] = @{ approvedBy = $go.ApprovedBy; at = $go.At; sha = $Sha; ref = $GoRef }
    Save-ReleaseState -Ctx $Ctx
    Write-ReleaseLog -Ctx $Ctx -Event 'prod-go' -Detail "production go for sha-$Sha recorded: approved by $who at $($go.At), go ref '$GoRef'"
    return $go
}

function Invoke-ReleaseProdPreflightStep {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [string]$VerdictPath, [string]$GoRef, [string]$ApprovedBy, [switch]$EnvBaselineTaken, [switch]$SerializeCanaryPassed, [switch]$Force, [string]$IgnoreOrphanRun)
    # D1: other prod runs in flight -> wait, then re-check. A run for THIS SHA is adopted later (no dispatch).
    $o = Wait-ReleaseOtherDeploys -Ctx $Ctx -Sha $Sha -IgnoreOrphanRun $IgnoreOrphanRun
    $prd = Get-ReleaseHealth -Ctx $Ctx -BaseUrl $Ctx.Facts.ProdUrl
    if (-not $prd.BuildSha) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Incident -Goal 'Production preflight' -Problem "Prod /health returned no buildSha (HTTP $($prd.StatusCode))." `
                -NextSteps @('Prod may be down: docs/incident-response.md', 'Ping the TL, DevOps and the PI'))
    }
    if ($prd.BuildSha -eq $Sha) { $Ctx.AlreadyServing = $true; return @{ AlreadyServing = $true } }
    if (-not (Test-ReleaseIsAncestor -Ctx $Ctx -Ancestor $prd.BuildSha -Descendant $Sha)) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Production preflight' -Problem "Prod now serves $($prd.BuildSha), which is not an ancestor of $Sha$(if ($o.Waited) { ' (someone deployed while we waited)' })." `
                -NextSteps @('Deploy a commit that contains what prod serves') -RowId 'P5')
    }
    $adopt = @($o.Adoptable | Where-Object { $_.status -ne 'completed' }) | Select-Object -First 1

    # P13: a rollback target must exist (known-good tag, and a serving revision to return to).
    $kg = Get-ReleaseImageDigest -Ctx $Ctx -Tag 'known-good'
    if (-not $kg) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Production preflight' -Problem "The GHCR 'known-good' tag does not exist, so the rollback target may have been garbage-collected (lesson #119)." `
                -NextSteps @('Have DevOps restore a known-good tag (Set-TaxEditorKnownGood) before any prod deploy') -RowId 'P13')
    }
    $revs = Get-ReleaseRevisions -Ctx $Ctx -App $Ctx.Facts.ProdApp
    $serving = $revs | Where-Object { $_.TrafficWeight -eq 100 } | Select-Object -First 1
    if (-not $serving) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Production preflight' -Problem 'No prod revision carries 100% traffic, so there is no clear rollback target.' `
                -NextSteps @("Inspect: az containerapp revision list -n $($Ctx.Facts.ProdApp) -g $($Ctx.Facts.ResourceGroup) -o table") -RowId 'P13')
    }
    $Ctx.RollbackTarget = $serving.Name
    Write-ReleaseLog -Ctx $Ctx -Event 'rollback-target' -Detail "rollback target before dispatch: $($serving.Name) (known-good $kg)"

    # The route check: branch policy and trusted CI (Test-DeployRoute.ps1 -SkipWhatIf). The what-if is the
    # infrastructure gate below, read from DeployAzure's verdict file, never computed here.
    # An UNKNOWN row whose reason is a GitHub 5xx or a timeout is not a verdict: retry the (read-only) check a bounded
    # number of times with a WARN, and if it is still UNKNOWN stop as Transient (t/984 item 2), never as a precondition.
    $routeMax = [int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'routeCheckTransientAttempts' -Default 3)
    $routeBackoff = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'routeCheckTransientBackoffSec' -Default 10)
    $routeTry = 0
    while ($true) {
        $routeTry++
        $route = Invoke-ReleaseRouteCheck -Ctx $Ctx -Sha $Sha
        foreach ($r in $route.Rows) { Write-ReleaseLog -Ctx $Ctx -Event 'route-check' -Detail "$($r.Check): $($r.Status) - $($r.Detail)" }
        $routeTransient = @($route.Rows | Where-Object { $_.Check -in @('branch-policy', 'ci') -and $_.Status -eq 'UNKNOWN' -and (Test-ReleaseTransientText -Text $_.Detail) })
        if ($route.Passed -or $routeTransient.Count -eq 0) { break }
        $tr = $routeTransient[0]
        if ($routeTry -ge $routeMax) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Transient -Goal 'Production preflight' -Problem "$($tr.Check) UNKNOWN: $(Get-ReleaseRedactedText $tr.Detail) (after $routeTry tries). A GitHub-side read failed; this is not a verdict on the release." `
                    -NextSteps @('Re-run with -Resume once GitHub recovers (https://www.githubstatus.com)', "Or re-check by hand: ./deploy/azure/Test-DeployRoute.ps1 -Ref main -Sha $Sha -SkipWhatIf") -RowId 'G4')
        }
        Write-ReleaseLog -Ctx $Ctx -Event 'G4' -Detail "route check: $($tr.Check) UNKNOWN ($($tr.Detail)); try $routeTry/$routeMax, retrying in $(Format-ReleaseDuration ($routeBackoff * $routeTry))" -Class 'Transient' -Warn
        Start-ReleaseSleep -Seconds ($routeBackoff * $routeTry)
    }
    if (-not $route.Passed) {
        $why = @($route.Rows | Where-Object { $_.Check -in @('branch-policy', 'ci') -and $_.Status -ne 'PASS' } | ForEach-Object { "$($_.Check) $($_.Status): $(Get-ReleaseRedactedText $_.Detail)" }) -join '; '
        if (-not $why) {
            $seen = @($route.Rows | ForEach-Object { "$($_.Check) $($_.Status)" }) -join ', '
            $why = "Test-DeployRoute.ps1 exited $($route.ExitCode) without both a branch-policy and a ci row (rows seen: $(if ($seen) { $seen } else { 'none' })): $($route.Report.Substring(0, [math]::Min(400, $route.Report.Length)))"
        }
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Production preflight' -Problem "The deploy route check did not pass: $why" `
                -NextSteps @("Re-check by hand: ./deploy/azure/Test-DeployRoute.ps1 -Ref main -Sha $Sha -SkipWhatIf") -RowId 'P6')
    }

    # Infrastructure gate (t/946 step 3): prod's buildSha is re-read HERE so the verdict's controlSha is
    # compared with what prod serves now.
    $prdNow = Get-ReleaseHealth -Ctx $Ctx -BaseUrl $Ctx.Facts.ProdUrl
    if (-not $prdNow.BuildSha) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Incident -Goal 'Infrastructure gate' -Problem "Prod /health returned no buildSha at the infrastructure gate (HTTP $($prdNow.StatusCode))." -NextSteps @('Prod may be down: docs/incident-response.md'))
    }
    $null = Invoke-ReleaseInfraGate -Ctx $Ctx -Sha $Sha -ProdSha $prdNow.BuildSha -VerdictPath $VerdictPath

    # The guide §5.1 checklists for bicep/env and serialize-path releases.
    $cmp = Get-ReleaseCompare -Ctx $Ctx -Base $prd.BuildSha -Head $Sha
    # @() on both: a function that returns nothing or one string yields $null or a scalar, and .Count on that throws under StrictMode (P6)
    $bicepHits = @(Test-ReleaseTouchesPaths -Files $cmp.Files -Globs @(Get-ReleasePolicyRequired -Ctx $Ctx -Name 'envWiringGlobs'))
    $serialHits = @(Test-ReleaseTouchesPaths -Files $cmp.Files -Globs @(Get-ReleasePolicyRequired -Ctx $Ctx -Name 'serializePathGlobs'))
    if ($cmp.FilesIncomplete) {
        # Fail closed: an incomplete file list cannot show that deploy wiring or the serialize path were untouched, so
        # BOTH attestations are required, as if they had been touched.
        $why = '(the compare''s file list is incomplete: 300-file cap, or empty although the head is ahead)'
        $bicepHits = @($bicepHits) + @($why); $serialHits = @($serialHits) + @($why)
        $Ctx.Warnings.Add('The prod...target compare listed an incomplete set of files, so the env-baseline and serialize-canary attestations are required (fail closed).')
        Write-ReleaseLog -Ctx $Ctx -Event 'checklist' -Detail 'the prod...target compare file list is incomplete (300-file cap or empty although ahead); requiring both attestations' -Warn
    }
    if ($bicepHits.Count -gt 0) {
        Write-Host ("This release touches deploy/env wiring ({0}). Guide §5.1: the Azure owner takes a container env baseline first (operations/devops/azure/Invoke-ContainerEnvSnapshot.ps1) and compares after the deploy (ContainerEnvSnapshotVerdict.ps1 against container-env-expected-changes.json). The workflow's own env diff is warn-only." -f (($bicepHits | Select-Object -First 5) -join ', '))
        if (-not $EnvBaselineTaken -and -not ((Test-ReleaseInteractiveHost) -and $Ctx.Cmdlet.ShouldContinue('Was the container env baseline taken for both apps?', 'Env baseline'))) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Production preflight' -Problem 'The release touches deploy/env wiring and the env baseline was not confirmed.' `
                    -NextSteps @('Have the Azure owner take the baseline, then re-run with -EnvBaselineTaken'))
        }
        $Ctx.Attestations.Add('env-baseline: the Azure owner took the container env baseline for both apps before this deploy (guide §5.1)')
        Write-ReleaseLog -Ctx $Ctx -Event 'checklist' -Detail "env baseline confirmed for a release touching: $(($bicepHits | Select-Object -First 5) -join ', ')"
    }
    # t/1179: a serializePathGlobs file hit only needs the canary when a guarded function changed (serialize-canary.md scope note).
    # Fail closed: an incomplete compare, an unreadable or missing function, or a changed body keeps the canary required.
    $serialNa = $null
    if ($serialHits.Count -gt 0 -and -not $cmp.FilesIncomplete) {
        $serialNa = Test-ReleaseSerializeGuardedUnchanged -Ctx $Ctx -BaseSha $prd.BuildSha -HeadSha $Sha -Specs @(Get-ReleasePolicyRequired -Ctx $Ctx -Name 'serializeGuardedFunctions')
        if (-not $serialNa.Unchanged) {
            Write-ReleaseLog -Ctx $Ctx -Event 'checklist' -Detail "serialize canary stays required: $($serialNa.Reason)" -Warn
        }
    }
    if ($serialHits.Count -gt 0 -and $serialNa -and $serialNa.Unchanged) {
        $na = "serialize-canary: N/A, guarded functions byte-identical ($($serialNa.Hashes -join ', '))"
        $Ctx.Attestations.Add($na)
        $Ctx.Warnings.Add("The release touches the serialize path files ($(($serialHits | Select-Object -First 5) -join ', ')) but the guarded functions are byte-identical at prod and the target, so the serialize canary is N/A (serialize-canary.md scope note, t/1179).")
        Write-ReleaseLog -Ctx $Ctx -Event 'checklist' -Detail $na -Warn
    }
    elseif ($serialHits.Count -gt 0) {
        Write-Host ("This release touches the serialize path ({0}). Run the serialize canary on staging first (deploy/azure/runbooks/serialize-canary.md)." -f (($serialHits | Select-Object -First 5) -join ', '))
        if (-not $SerializeCanaryPassed -and -not ((Test-ReleaseInteractiveHost) -and $Ctx.Cmdlet.ShouldContinue('Did the serialize canary pass on staging?', 'Serialize canary'))) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Production preflight' -Problem 'The release touches the serialize path and the serialize canary was not confirmed.' `
                    -NextSteps @('Run deploy/azure/runbooks/serialize-canary.md on staging, then re-run with -SerializeCanaryPassed'))
        }
        $Ctx.Attestations.Add('serialize-canary: the serialize canary passed on staging for this SHA (serialize-canary.md)')
    }

    # P12 baseline: staging's template before the prod apply.
    $Ctx.StagingTemplateBefore = Get-ReleaseAppTemplateSummary -Ctx $Ctx -App $Ctx.Facts.StagingApp

    if ($adopt) {
        Write-ReleaseLog -Ctx $Ctx -Event 'D1' -Detail "a prod deploy for sha-$Sha is already in flight (run $($adopt.id)); adopting it, nothing will be dispatched" -RunId "$($adopt.id)" -Class 'Conflict' -Warn
        $Ctx.Warnings.Add("Adopted prod run $($adopt.id) that someone else dispatched for this SHA.")
        return @{ AlreadyServing = $false; Adopt = "$($adopt.id)"; ProdSha = $prd.BuildSha; Commits = @($cmp.Commits) }
    }
    $go = Confirm-ReleaseProductionGo -Ctx $Ctx -Sha $Sha -ProdSha $prd.BuildSha -Commits $cmp.Commits -ApprovedBy $ApprovedBy -GoRef $GoRef -Force:$Force
    $Ctx.Go = $go
    return @{ AlreadyServing = $false; Adopt = $null; ProdSha = $prd.BuildSha; ApprovedBy = $go.ApprovedBy }
}

function Get-ReleaseProdFailureDiagnostics {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$RunId, [object[]]$Jobs = @())
    $failed = Get-ReleaseFailedLog -Ctx $Ctx -RunId $RunId -TailLines 200
    $deploy = $Jobs | Where-Object { Test-ReleaseJobName -Actual $_.name -Expected 'deploy' } | Select-Object -First 1
    $diag = if ($deploy) { Get-ReleaseStepLog -Ctx $Ctx -RunId $RunId -JobId "$($deploy.id)" -StepPrefix 'Collect failure diagnostics' -TailLines 120 } else { '' }
    $prev = if ($deploy) { Get-ReleaseStepLog -Ctx $Ctx -RunId $RunId -JobId "$($deploy.id)" -StepPrefix 'Capture current active revisions' -TailLines 40 } else { '' }
    [pscustomobject]@{ FailedLog = $failed; Diagnostics = $diag; CaptureLog = $prev }
}

function Invoke-ReleaseProdStep {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, $PreflightData, [Parameter(Mandatory)]$StepState, [switch]$DetachAfterTrafficShift, [string]$GoRef)
    $run = $null
    if ($StepState['runId']) {
        Write-ReleaseLog -Ctx $Ctx -Event 'resume' -Detail "re-attaching to prod run $($StepState['runId']) from the state file"
        $run = Get-ReleaseRun -Ctx $Ctx -RunId $StepState['runId']
    }
    elseif ($StepState['dispatchedAt']) {
        $run = Find-ReleaseDispatchedRun -Ctx $Ctx -Workflow 'deploy-azure.yml' -Sha $Sha -DispatchedAt ((ConvertTo-ReleaseUtc $StepState['dispatchedAt']))
        if (-not $run) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Unknown -Goal 'Production deploy' -Problem "A prod dispatch was recorded at $($StepState['dispatchedAt']) but no run named for sha-$Sha can be found." `
                    -NextSteps @("Look by hand: gh run list -R $($Ctx.Repo) --workflow deploy-azure.yml --limit 5", 'Never dispatch again blind: a second dispatch is a second deploy (D1)') -RowId 'D2')
        }
    }
    elseif ($PreflightData -and $PreflightData['Adopt']) { $run = Get-ReleaseRun -Ctx $Ctx -RunId $PreflightData['Adopt'] }
    if (-not $run) {
        $ex = Find-ReleaseExistingRun -Ctx $Ctx -Workflow 'deploy-azure.yml' -Sha $Sha
        $run = @($ex.Adoptable | Where-Object { $_.status -ne 'completed' }) | Select-Object -First 1
    }
    if (-not $run) {
        # t/949: the workflow refuses a production dispatch without go_ref. The recorded go (Ctx.Go.Ref, set by the production preflight and
        # already judged by Test-ReleaseGoRef) goes with it. No go, no dispatch: never send a production dispatch the workflow would refuse.
        $goSent = if ($GoRef) { $GoRef } elseif ($Ctx.Go -and $Ctx.Go.PSObject.Properties['Ref']) { [string]$Ctx.Go.Ref } else { '' }
        if (-not $GoRef -and $goSent) {
            Write-ReleaseLog -Ctx $Ctx -Event 'go-ref-fallback' -Detail 'WARN: no -GoRef was passed to the production step, so the go recorded by the production preflight (Ctx.Go.Ref) is sent as go_ref. Taken because the caller did not hand the go in directly; it already passed Test-ReleaseGoRef.' -Class 'Precondition' -Warn
        }
        if (-not $goSent) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Production deploy' -Problem 'There is no recorded go (go_ref) to send with the production dispatch, and deploy-azure.yml refuses a production dispatch without one.' -NextSteps @("Pass -Go 't/N#M <the ticket comment that records the go> sha $Sha'", 'Nothing was dispatched'))
        }
        Confirm-ReleaseGoComment -Ctx $Ctx -Sha $Sha -GoRef $goSent -MaxAgeHours $Ctx.GoMaxAgeHours      # t/1727: verified again at the dispatch itself, the last gate: a throw here is a refusal, never a skip
        if (-not (Test-ReleaseShouldDispatch -Ctx $Ctx -Target "deploy-azure.yml production sha-$Sha" -Action 'Dispatch the PRODUCTION deploy' -Production)) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Cancelled -Goal 'Production deploy' -Problem 'The production dispatch was declined.' -NextSteps @('Nothing was dispatched'))
        }
        $run = Invoke-ReleaseDispatch -Ctx $Ctx -Workflow 'deploy-azure.yml' -Sha $Sha -Inputs @('environment=production', 'auth_mode=optional', "sha=$Sha", "go_ref=$goSent") -StepState $StepState
    }
    # The run may have been attached by dispatch time while still unnamed: wait for its name before judging it (Deploy H, Deploy I).
    $run = Wait-ReleaseRunNameSettled -Ctx $Ctx -Run $run -Sha $Sha -Workflow 'deploy-azure.yml'
    if (-not (Test-ReleaseRunNameMatches -Ctx $Ctx -RunName $run.display_title -Sha $Sha -Workflow 'deploy-azure.yml')) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Unknown -Goal 'Production deploy' -Problem "Run $($run.id) is named '$($run.display_title)', which does not show sha-$Sha." -NextSteps @("Inspect: $($run.html_url)") -RunId "$($run.id)" -RowId 'D2')
    }
    $StepState['runId'] = "$($run.id)"; $StepState['runUrl'] = $run.html_url
    $Ctx.ProdRunStarted = (ConvertTo-ReleaseUtc $run.created_at)
    Save-ReleaseState -Ctx $Ctx

    $w = Wait-ReleaseRun -Ctx $Ctx -RunId "$($run.id)" -Workflow 'deploy-azure.yml' -StepKey 'prod' -Policy Production -UntilJob 'deploy' -StepState $StepState
    $deploy = $w.Jobs | Where-Object { Test-ReleaseJobName -Actual $_.name -Expected 'deploy' } | Select-Object -First 1
    $deployOk = $deploy -and $deploy.conclusion -eq 'success'
    $runConclusion = if ($deployOk) { 'success' } else { if ($w.Run.conclusion) { $w.Run.conclusion } else { 'failure' } }
    $log = ''
    if (-not $deployOk) {
        # Mined: the root cause sits in a green gate step before the failed rollback step, so read the whole
        # deploy job log (and the failed-step log, which covers a failed preflight).
        $log = Get-ReleaseFailedLog -Ctx $Ctx -RunId "$($run.id)" -Required
        if ($deploy -and $deploy.conclusion -notin @('skipped', $null)) { $log = (Get-ReleaseJobLog -Ctx $Ctx -JobId "$($deploy.id)" -Required) + "`n" + $log }
    }
    $v = Get-ReleaseProdRunVerdict -Jobs $w.Jobs -Log $log -RunConclusion $runConclusion
    Write-ReleaseLog -Ctx $Ctx -Event 'prod-verdict' -Detail "prod run $($run.id): $($v.Class) $($v.RowId) - $($v.Reason)" -RunId "$($run.id)" -Class $v.Class
    if ($v.PSObject.Properties['VerifyServing'] -and $v.VerifyServing) {
        $hv = Get-ReleaseHealth -Ctx $Ctx -BaseUrl $Ctx.Facts.ProdUrl
        if ($hv.StatusCode -ne 200 -or -not $hv.BuildSha) {
            $v = [pscustomobject]@{ Class = 'Incident'; RowId = 'P8'; Reason = "$($v.Reason) Prod /health now returns $($hv.StatusCode): treating the Sev-1 as real."; RolledBack = $true }
        }
        else { Write-ReleaseLog -Ctx $Ctx -Event 'A8' -Detail "prod /health is 200 serving $($hv.BuildSha): the Sev-1 raised after the P5 refusal looks false (A8); still reporting it" -Warn; $Ctx.Warnings.Add("The run raised a Sev-1 after a P5 refusal, but prod /health is 200 serving $($hv.BuildSha) (A8, likely false). Confirm with DevOps.") }
    }
    switch ($v.Class) {
        'Succeeded' { }
        'Incident' {
            $d = Get-ReleaseProdFailureDiagnostics -Ctx $Ctx -RunId "$($run.id)" -Jobs $w.Jobs
            $Ctx.Diagnostics = $d
            throw (New-ReleaseStop -Ctx $Ctx -Class Incident -Goal 'Production deploy' -Problem "SEV-1: $($v.Reason). Prod may not be serving." `
                    -NextSteps @('THIS IS AN INCIDENT (docs/incident-response.md): ping the Tech Lead, DevOps and the PI now', "Run: $($run.html_url)", "Rollback target recorded before dispatch: $($Ctx.RollbackTarget)") -RunId "$($run.id)" -RowId 'P8' -OwningAgent 'DeployAzure')
        }
        'RolledBack' {
            $d = Get-ReleaseProdFailureDiagnostics -Ctx $Ctx -RunId "$($run.id)" -Jobs $w.Jobs
            $Ctx.Diagnostics = $d
            throw (New-ReleaseStop -Ctx $Ctx -Class RolledBack -Goal 'Production deploy' -Problem "$($v.Reason). Prod is back on the previous revision; do not redeploy this SHA." `
                    -NextSteps @("Read 'Collect failure diagnostics': gh run view $($run.id) -R $($Ctx.Repo) --log-failed", 'Report to the owning role in the docs/error-diagnosis-format.md shape (written below)', 'Deploy a fixed SHA as a normal forward deploy') -RunId "$($run.id)" -RowId 'P7' -OwningAgent 'DeployAzure')
        }
        'RateLimited' {
            # P2: the ONLY automatic prod re-dispatch, once, after confirming the run failed in preflight
            # (before any Azure change) and waiting for the reset.
            $pre = $w.Jobs | Where-Object { Test-ReleaseJobName -Actual $_.name -Expected 'preflight' } | Select-Object -First 1
            $deployRan = $deploy -and $deploy.conclusion -notin @('skipped', $null)
            if ($pre -and $pre.conclusion -eq 'failure' -and -not $deployRan -and -not $StepState['p2Redispatched']) {
                $rl = Get-ReleaseRateLimit -Ctx $Ctx
                $wait = if ($rl -and $rl.Core.Remaining -lt 100) { ($rl.Core.Reset - (Get-ReleaseUtcNow)).TotalSeconds + 10 } else { 0 }
                $maxWait = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'rateLimitMaxWaitSec' -Default 900)
                if ($wait -gt $maxWait) {
                    throw (New-ReleaseStop -Ctx $Ctx -Class RateLimited -Goal 'Production deploy' -Problem "$($v.Reason); the reset is $(Format-ReleaseDuration $wait) away." `
                            -NextSteps @(("Re-run with -Resume after {0:HH:mm}Z (it re-dispatches once, P2)" -f $rl.Core.Reset)) -RetryAfter $rl.Core.Reset -RunId "$($run.id)" -RowId 'P2')
                }
                if ($wait -gt 0) { Start-ReleaseSleep -Seconds $wait }
                Write-ReleaseLog -Ctx $Ctx -Event 'P2' -Detail "preflight failed with 'cannot verify CI' before any Azure change; re-dispatching once (guide §6.1)" -RunId "$($run.id)" -Warn
                $StepState['p2Redispatched'] = $true; $StepState['runId'] = $null; $StepState['dispatchedAt'] = $null; Save-ReleaseState -Ctx $Ctx
                return (Invoke-ReleaseProdStep -Ctx $Ctx -Sha $Sha -PreflightData $null -StepState $StepState -DetachAfterTrafficShift:$DetachAfterTrafficShift)
            }
            throw (New-ReleaseStop -Ctx $Ctx -Class RateLimited -Goal 'Production deploy' -Problem $v.Reason -NextSteps @('Wait for the reset, then re-run with -Resume') -RunId "$($run.id)" -RowId 'P2')
        }
        default {
            $cls = if ($v.Class -in @('GateRefused', 'Precondition', 'WorkflowBug')) { $v.Class } else { 'Unknown' }
            $extra = if ($v.RowId -eq 'P5') { (Get-ReleaseHealth -Ctx $Ctx -BaseUrl $Ctx.Facts.ProdUrl).BuildSha } else { $null }
            $problem = if ($extra) { "$($v.Reason). Prod now serves ${extra}: someone deployed between our check and the run (a race)." } else { $v.Reason }
            $owner = if ($v.RowId -in @('P4')) { 'DevOps' } elseif ($v.RowId -in @('P6')) { 'DeployAzure' } else { 'DeployAzure' }
            throw (New-ReleaseStop -Ctx $Ctx -Class $cls -Goal 'Production deploy' -Problem $problem `
                    -NextSteps @("Read it: gh run view $($run.id) -R $($Ctx.Repo) --log-failed", 'A refused gate is never retried or worked around') -RunId "$($run.id)" -RowId $v.RowId -OwningAgent $owner)
        }
    }
    # The run going green is not enough: read the artifacts.
    $h = Get-ReleaseHealth -Ctx $Ctx -BaseUrl $Ctx.Facts.ProdUrl
    $hz = Invoke-ReleaseHttp -Uri "$($Ctx.Facts.ProdUrl)/healthz" -TimeoutSec 30
    $revs = Get-ReleaseRevisions -Ctx $Ctx -App $Ctx.Facts.ProdApp
    $serving = $revs | Where-Object { $_.TrafficWeight -eq 100 } | Select-Object -First 1
    $problems = @()
    if ($h.BuildSha -ne $Sha) { $problems += "prod /health buildSha is '$($h.BuildSha)'" }
    if ($hz.StatusCode -ne 200) { $problems += "prod /healthz returned $($hz.StatusCode)" }
    if (-not $serving -or $serving.Name -notmatch [regex]::Escape($Sha.Substring(0, 7))) { $problems += "the 100%-traffic revision is '$(if ($serving) { $serving.Name })', not a deploy-$($Sha.Substring(0,7)) revision" }
    if ($problems) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Unknown -Goal 'Verify production' -Problem "The deploy job is green but: $($problems -join '; ')." `
                -NextSteps @("Inspect: $($run.html_url)", 'Do not redeploy; check whether a rollback or another deploy ran') -RunId "$($run.id)")
    }
    $cap = Get-ReleaseStepLog -Ctx $Ctx -RunId "$($run.id)" -JobId "$($deploy.id)" -StepPrefix 'Capture current active revisions' -TailLines 40
    # Mined: the job summary is not readable through the API; the log carries "Prod pin / rollback target: '<rev>'".
    if ($cap -match "rollback target:\s*'([A-Za-z0-9-]+)'") { if ($Matches[1] -ne $serving.Name) { $Ctx.RollbackTarget = $Matches[1] } }
    $Ctx.DeployedRevision = $serving.Name
    $StepState['result'] = "serving $($serving.Name) (run $($run.id)); rollback target $($Ctx.RollbackTarget)"
    return @{ RunId = "$($run.id)"; Revision = $serving.Name; RollbackTarget = $Ctx.RollbackTarget; RunCreated = $run.created_at }
}

# The name of the soak step in the retire-previous-revision job of .github/workflows/deploy-azure.yml (step id `soak`).
# One definition: Invoke-ReleaseSoakStep matches job steps with it, and tests/Deploy-TaxEditorRelease.Soak.Tests.ps1 reads the
# workflow and asserts the step exists under this pattern with id soak (t/974 item 1).
$script:ReleaseSoakStepNamePattern = 'Soak*15 minutes*'
# The soak step always exits 0 and only writes the output passed=true|false. The step below runs (conclusion success) ONLY
# when passed == 'true' (its `if:` is steps.soak.outputs.passed == 'true'), so it is the positive pass signal. Defined once;
# the Soak tests read the workflow and assert the step and its `if:` exist (t/974 item 1).
$script:ReleaseSoakPassedStepName = 'Re-authenticate after the soak'

function Get-ReleaseRetireSkipCause {
    <#
    .SYNOPSIS
        Why did retire-previous-revision not run? deploy-azure.yml runs it only when needs.deploy.outputs.ac2_failed is
        'false', earlier_rollback is 'false' and previous_revision is non-empty. Job outputs are not in the jobs API, so
        the cause is read from the deploy job's step conclusions (AC2 rollback verdict ran = AC2 failed; the gate
        rollback or its restored-revision check ran = an earlier rollback fired) and from the revision known before
        the run ($Ctx.RollbackTarget). Returns a sentence that names the cause, or says which causes are excluded
        or that it cannot tell.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [object[]]$Jobs)
    $deploy = @($Jobs | Where-Object { $_ }) | Where-Object { $_ -and (Test-ReleaseJobName -Actual $_.name -Expected 'deploy') } | Select-Object -First 1
    $steps = @()
    if ($deploy -and $deploy.PSObject.Properties['steps'] -and $deploy.steps) { $steps = @($deploy.steps) }
    $all = 'AC2 failed, an earlier gate rollback fired, or no previous revision existed'
    if ($steps.Count -eq 0) { return "The cmdlet cannot tell which of three causes it was ($all): the deploy job's steps were not in the data." }
    $ran = { param($Pattern) [bool]($steps | Where-Object { $_.name -like $Pattern -and $_.PSObject.Properties['conclusion'] -and $_.conclusion -in @('success', 'failure') }) }
    $ac2 = & $ran 'AC2 rollback verdict*'
    $early = (& $ran 'Rollback on failure*') -or (& $ran 'Verify the restored revision after a gate rollback*')
    $found = @()
    if ($ac2) { $found += "AC2 failed (the 'AC2 rollback verdict' step ran)" }
    if ($early) { $found += 'an earlier gate rollback fired (the rollback or its restored-revision check ran)' }
    if ($found.Count -gt 0) { return "Cause: $($found -join ' and ')." }
    if (-not $Ctx.RollbackTarget) { return "Cause: most likely no previous revision existed (no AC2 rollback verdict step and no gate rollback step ran, and no revision other than the serving one was known before the run); this is inferred, since job outputs are not readable." }
    return "The cmdlet cannot tell the cause from the jobs API: it was NOT AC2 failed and NOT an earlier gate rollback (neither set of steps ran), and a previous revision ($($Ctx.RollbackTarget)) was known before the run, so check the job outputs in the run summary."
}

function Invoke-ReleaseSoakStep {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$RunId, [Parameter(Mandatory)][datetime]$DeployStarted, [Parameter(Mandatory)]$StepState)
    $StepState['runId'] = $RunId; $StepState['runUrl'] = "https://github.com/$($Ctx.Repo)/actions/runs/$RunId"
    $w = Wait-ReleaseRun -Ctx $Ctx -RunId $RunId -Workflow 'deploy-azure.yml' -StepKey 'soak' -Policy Production -StepState $StepState
    $retire = $w.Jobs | Where-Object { Test-ReleaseJobName -Actual $_.name -Expected 'retire-previous-revision' } | Select-Object -First 1
    $alertRan = $false
    if ($retire -and $retire.PSObject.Properties['steps'] -and $retire.steps) {
        $alertRan = [bool](@($retire.steps) | Where-Object { $_.name -like 'Ops-alert*soak did not pass*' -and $_.conclusion -in @('success', 'failure') })
    }
    $issue = Get-ReleaseSoakAlert -Ctx $Ctx -Since $DeployStarted
    if ($alertRan -or $issue) {
        $where = if ($issue) { "prod-soak-alert $($issue.Kind) #$($issue.Number): $($issue.Url)" } else { "the soak alert step ran in run $RunId" }
        throw (New-ReleaseStop -Ctx $Ctx -Class GateRefused -Goal 'Soak' -Problem "The 15-minute soak failed although the run is green ($where). The previous revision $($Ctx.RollbackTarget) is still active." `
                -NextSteps @('Decide with DevOps whether to roll back', "Roll back: Deploy-TaxEditorRelease -Rollback -RevisionName $($Ctx.RollbackTarget)") -RunId $RunId -RowId 'P9' -OwningAgent 'DevOps')
    }
    $tag = $w.Jobs | Where-Object { Test-ReleaseJobName -Actual $_.name -Expected 'tag-known-good' } | Select-Object -First 1
    if (-not $tag -or $tag.conclusion -ne 'success') {
        $Ctx.Warnings.Add("tag-known-good did not succeed ($(if ($tag) { $tag.conclusion } else { 'absent' })); the known-good rollback target was not moved to this deploy.")
        Write-ReleaseLog -Ctx $Ctx -Event 'known-good' -Detail "tag-known-good: $(if ($tag) { $tag.conclusion } else { 'absent' })" -Warn
    }
    if ($w.Run.conclusion -ne 'success') {
        throw (New-ReleaseStop -Ctx $Ctx -Class Unknown -Goal 'Soak' -Problem "The prod run concluded '$($w.Run.conclusion)' after the traffic shift." `
                -NextSteps @("Inspect: https://github.com/$($Ctx.Repo)/actions/runs/$RunId") -RunId $RunId)
    }
    # retire-previous-revision is skipped on a first deploy or after an earlier rollback (its `if:`). Fail closed, but say so.
    if (-not $retire -or $retire.conclusion -eq 'skipped') {
        $cause = Get-ReleaseRetireSkipCause -Ctx $Ctx -Jobs @($w.Jobs)
        throw (New-ReleaseStop -Ctx $Ctx -Class GateRefused -Goal 'Soak' `
                -Problem "The retire-previous-revision job did not run ($(if ($retire) { 'skipped' } else { 'absent from the run' }); the workflow skips it when AC2 failed, when an earlier rollback fired, or when there is no previous revision), so the soak was not confirmed in run $RunId ($($StepState['runUrl'])). $cause" `
                -NextSteps @("Open the run summary: $($StepState['runUrl'])",
                    "Confirm which revision serves prod and that /health and the smoke are green (the production-release runbook, 'When the soak fails')",
                    "To restore the previous revision: Deploy-TaxEditorRelease -Rollback -RevisionName $($Ctx.RollbackTarget)",
                    'The cmdlet has no accept-without-soak switch today: DevOps decides whether to accept this deploy without a soak, and the later steps (tag known-good, retire the previous revision) are then manual (deploy/azure/runbooks/azure-build-and-deploy-guide.md, steps 4 and 5)') -RunId $RunId -RowId 'P9' -OwningAgent 'DevOps')
    }
    # t/974 item 1: no alert is not proof. The soak step itself (workflow step id `soak`) must have concluded success.
    $soakStep = $null
    if ($retire -and $retire.PSObject.Properties['steps'] -and $retire.steps) {
        $soakStep = @($retire.steps) | Where-Object { $_.name -like $script:ReleaseSoakStepNamePattern } | Select-Object -First 1
    }
    $soakConclusion = if ($soakStep -and $soakStep.PSObject.Properties['conclusion'] -and $soakStep.conclusion) { "$($soakStep.conclusion)" } elseif ($soakStep) { 'no conclusion' } else { 'step not found' }
    if ($soakConclusion -ne 'success') {
        throw (New-ReleaseStop -Ctx $Ctx -Class GateRefused -Goal 'Soak' `
                -Problem "The soak result is not positively confirmed: the 'Soak - 15 minutes of health + full smoke' step of the retire-previous-revision job in run $RunId is '$soakConclusion' (expected 'success'), although no soak alert was seen. Not reporting the soak as passed." `
                -NextSteps @("Inspect the retire-previous-revision job: $($StepState['runUrl'])", 'If the soak did run and pass, confirm it in the job log, then resume; otherwise decide with DevOps whether to roll back', "Roll back: Deploy-TaxEditorRelease -Rollback -RevisionName $($Ctx.RollbackTarget)") -RunId $RunId -RowId 'P9' -OwningAgent 'DevOps')
    }
    # The soak step ran, but it always exits 0: its verdict is the output passed. The re-auth step runs only when passed == 'true'.
    $passedStep = @($retire.steps) | Where-Object { $_.name -eq $script:ReleaseSoakPassedStepName } | Select-Object -First 1
    $passedConclusion = if ($passedStep -and $passedStep.PSObject.Properties['conclusion'] -and $passedStep.conclusion) { "$($passedStep.conclusion)" } elseif ($passedStep) { 'no conclusion' } else { 'step not found' }
    if ($passedConclusion -ne 'success') {
        throw (New-ReleaseStop -Ctx $Ctx -Class GateRefused -Goal 'Soak' `
                -Problem "The soak step did not report passed=true: the '$($script:ReleaseSoakPassedStepName)' step of the retire-previous-revision job in run $RunId is '$passedConclusion' (it runs only when the soak output passed is true). The soak step ran, but its verdict output was false or missing. Not reporting the soak as passed." `
                -NextSteps @("Inspect the soak step output of the retire-previous-revision job: $($StepState['runUrl'])", 'Decide with DevOps whether to roll back', "Roll back: Deploy-TaxEditorRelease -Rollback -RevisionName $($Ctx.RollbackTarget)") -RunId $RunId -RowId 'P9' -OwningAgent 'DevOps')
    }
    $StepState['result'] = 'soak passed, previous revision retired, known-good tagged'
    return @{ SoakPassed = $true }
}

function Invoke-ReleaseAfterStep {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx)
    if ($Ctx.StagingTemplateBefore) {
        $after = Get-ReleaseAppTemplateSummary -Ctx $Ctx -App $Ctx.Facts.StagingApp
        $b = $Ctx.StagingTemplateBefore
        $diff = @()
        foreach ($p in @('Image', 'Cpu', 'Memory')) { if ("$($b.$p)" -ne "$($after.$p)") { $diff += "$p $($b.$p) -> $($after.$p)" } }
        if ($diff) {
            $msg = "The prod apply changed staging's template ($($diff -join '; ')) (guide §5.5.4, P12). The next staging auto-deploy restores the image, never cpu or memory: tell the Azure owner."
            $Ctx.Warnings.Add($msg)
            Write-ReleaseLog -Ctx $Ctx -Event 'P12' -Detail $msg -Warn
        }
    }
    return @{ }
}

function Format-ReleaseDiagnosis {
    <#
    .SYNOPSIS
        The docs/error-diagnosis-format.md report for a failed release.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)]$Info)
    $runUrl = if ($Info.RunId) { "https://github.com/$($Ctx.Repo)/actions/runs/$($Info.RunId)" } else { 'n/a' }
    $fix = @($Info.NextSteps)
    $lines = @(
        "**Error:** $($Info.Problem)",
        "**Job:** Deploy-TaxEditorRelease step '$($Info.Step)' (sha $($Ctx.Sha); run $runUrl)",
        "**Root Cause:** $($Info.ReleaseClass)$(if ($Info.RowId) { " (catalog row $($Info.RowId))" }): $($Info.Problem)",
        "**Location:** $($Info.Location)",
        "**Blast Radius:** $(switch ($Info.ReleaseClass) { 'Incident' { 'PRODUCTION may not be serving.' } 'RolledBack' { 'Prod is back on the previous revision; this SHA did not ship.' } default { "The release of sha $($Ctx.Sha) to $($Ctx.Target) stopped; serving revisions are unchanged by this cmdlet." } })",
        "**Introduced By:** see the run and the commit range; the cmdlet does not infer authorship",
        "**Fix:**"
    )
    $n = 0
    foreach ($s in $fix) { $n++; $lines += "$n. $s" }
    $lines += "**Owning Agent:** $(if ($Info.OwningAgent) { $Info.OwningAgent } else { 'DevOps (deploy pipeline)' })"
    if ($Info.Evidence -and @($Info.Evidence).Count -gt 0) { $lines += '', 'Evidence:'; $lines += @($Info.Evidence | ForEach-Object { "- $_" }) }
    if ($Ctx.Diagnostics) {
        $lines += '', '<details><summary>Collect failure diagnostics</summary>', '', '```', ($Ctx.Diagnostics.Diagnostics | Out-String).Trim(), '```', '</details>'
    }
    return ($lines -join "`n")
}

function Invoke-ReleaseRollback {
    <#
    .SYNOPSIS
        The separate -Rollback command: preflight, the go, Invoke-GatedRollback.ps1 as a child process with a
        timeout, then a read-back of traffic and health (P14: never trust the script's exit code alone).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$RevisionName, [string]$ApprovedBy)
    if ($RevisionName -notmatch '^[A-Za-z0-9][A-Za-z0-9-]{2,62}$') {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Roll back prod' -Problem "'$RevisionName' is not a revision name." -NextSteps @('Copy the name from the deploy run''s job summary under "Rollback target"'))
    }
    $null = Invoke-ReleasePreflightStep -Ctx $Ctx -NeedAzure
    $revs = Get-ReleaseRevisions -Ctx $Ctx -App $Ctx.Facts.ProdApp
    $target = $revs | Where-Object Name -eq $RevisionName | Select-Object -First 1   # inactive is fine (t/1780): the gated script reactivates it; only a name absent from the full list stops here
    if (-not $target) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Roll back prod' -Problem "Revision '$RevisionName' does not exist on $($Ctx.Facts.ProdApp) (garbage-collected? P13)." `
                -NextSteps @("List them: az containerapp revision list -n $($Ctx.Facts.ProdApp) -g $($Ctx.Facts.ResourceGroup) -o table") -RowId 'P13')
    }
    $ex = Find-ReleaseExistingRun -Ctx $Ctx -Workflow 'deploy-azure.yml' -Sha ('0' * 40)
    if ($ex.OtherInFlight.Count -gt 0) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Conflict -Goal 'Roll back prod' -Problem "A prod deploy is in flight ($($ex.OtherInFlight[0].html_url)); a traffic change now races it (t/4242)." `
                -NextSteps @('Wait for it to finish, then re-run the rollback'))
    }
    $interactive = Test-ReleaseInteractiveHost
    if (-not $interactive -and -not ($Ctx.BoundConfirm -eq $false -and $ApprovedBy)) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Roll back prod' -Problem 'Non-interactive host: a rollback changes prod, so pass -Confirm:$false with -ApprovedBy <name>.' -NextSteps @('Tell the PI first'))
    }
    if (-not $Ctx.Cmdlet.ShouldProcess("$($Ctx.Facts.ProdApp) -> $RevisionName", 'Gated rollback (shifts 100% prod traffic)')) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Cancelled -Goal 'Roll back prod' -Problem 'The rollback was declined.' -NextSteps @('Nothing changed'))
    }
    Write-ReleaseLog -Ctx $Ctx -Event 'rollback' -Detail "gated rollback to $RevisionName approved by $(if ($ApprovedBy) { $ApprovedBy } else { "$([Environment]::UserName) (interactive)" })"
    $script = Join-Path $Ctx.RepoRoot 'operations' 'devops' 'Invoke-GatedRollback.ps1'
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name pwsh -Arguments @('-NoProfile', '-NonInteractive', '-File', $script, '-RevisionName', $RevisionName, '-AppName', $Ctx.Facts.ProdApp, '-ResourceGroup', $Ctx.Facts.ResourceGroup) `
        -Mutating -Timeout ([timespan]::FromSeconds([double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'rollbackTimeoutSec' -Default 900)))
    Write-ReleaseLog -Ctx $Ctx -Event 'rollback' -Detail "Invoke-GatedRollback.ps1 exit $($x.ExitCode)$(if ($x.TimedOut) { ' (TIMED OUT)' }): $((($x.StdOut -split "`n") | Where-Object { $_ -match 'Gated rollback' }) -join ' ')"
    # P14: read back the real state after the step.
    $after = Get-ReleaseRevisions -Ctx $Ctx -App $Ctx.Facts.ProdApp
    $now = $after | Where-Object Name -eq $RevisionName | Select-Object -First 1
    $h = Get-ReleaseHealth -Ctx $Ctx -BaseUrl $Ctx.Facts.ProdUrl
    if ($now -and $now.TrafficWeight -eq 100 -and $h.StatusCode -eq 200) {
        return [pscustomobject]@{ Revision = $RevisionName; Serving = $true; BuildSha = $h.BuildSha; ScriptExit = $x.ExitCode }
    }
    $cls = if ($x.ExitCode -ne 0 -and $now -and $now.TrafficWeight -ne 100) { 'GateRefused' } else { 'Incident' }
    throw (New-ReleaseStop -Ctx $Ctx -Class $cls -Goal 'Roll back prod' `
            -Problem "After the rollback, '$RevisionName' carries $(if ($now) { $now.TrafficWeight } else { '?' })% traffic and prod /health is $($h.StatusCode) (script exit $($x.ExitCode))." `
            -NextSteps @('If the script refused, nothing shifted: read its output in the run log', 'If prod is not serving: docs/incident-response.md, ping the TL, DevOps and the PI') -RowId 'P14')
}
