# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1784 (TL decision t/1726#11): the sanctioned route for a production infra apply (deploy-infra.yml with apply=true). Security's hook blocks every
# agent dispatch of that workflow with apply=true, so the dispatch happens here, from inside the module, after two checks that are read, not trusted by name:
#   - the Tech Lead's go, as the ticket's LAST write, reading 'infra go <full sha>' (the same go check as the production release, #6499 / t/1727);
#   - a PASS what-if verdict file from DeployAzure for that exact sha (deploy-verdicts/whatif-<sha>.json).
# Every stop is an ActionableError; there is no -Force.

function Confirm-InfraGoComment {
    <#
    .SYNOPSIS
        Reads the comment -GoRef names (t/N#M) through the tickets app and requires: it exists; the Tech Lead wrote it (release-policy.json goAuthorCollaboratorIds);
        it is the ticket's LAST write, by a go author; its text says 'infra go <sha>' with the full 40-hex sha and names no other full sha; it is at most -MaxAgeHours old.
        A missing or failing tickets app is a refusal, never a skip.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [string]$GoRef, [double]$MaxAgeHours = 24)
    $shaL = $Sha.ToLowerInvariant()
    $fix = @("Have the Tech Lead write the go as a ticket comment on this exact sha: 't/N#M infra go $shaL' (as the ticket's last write), then run: Invoke-TaxEditorInfraApply -Sha $shaL -Go 't/N#M'")
    $stop = { param($problem) throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Verify the infra go comment' -Problem $problem -Location 'Confirm-InfraGoComment (t/1784)' -NextSteps $fix) }
    if ($MaxAgeHours -gt 24) { & $stop "-GoMaxAgeHours $MaxAgeHours is above the 24 h ceiling; it can only lower the age limit." }
    if ($GoRef -notmatch '^\s*(t/[0-9]+)#([0-9]+)(?![0-9])') { & $stop "The go '$GoRef' does not start with the ticket comment that records it (t/N#M)." }
    $ticketId = $Matches[1]; $commentId = "$($Matches[1])#$($Matches[2])"
    $named = @([regex]::Matches($GoRef, '(?i)(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])') | ForEach-Object { $_.Value.ToLowerInvariant() })
    if ($named | Where-Object { $_ -ne $shaL }) { & $stop "The go '$GoRef' names a full sha other than $shaL." }
    $authors = @(Get-ReleasePolicyRequired -Ctx $Ctx -Name 'goAuthorCollaboratorIds')
    if ($authors.Count -eq 0) { & $stop 'release-policy.json goAuthorCollaboratorIds is empty, so no author can be accepted for an infra go.' }
    try { $ticket = Invoke-ReleaseTicketsApp -Command 'get' -Arguments @{ id = $ticketId } }
    catch { & $stop "The tickets app could not be read ($($_.Exception.Message)). An unverified go is never accepted (no skip, no override)." }
    if (-not $ticket -or -not $ticket.PSObject.Properties['thread']) { & $stop "The tickets app answered for $ticketId without a thread, so the go cannot be read." }
    $c = @(@($ticket.thread) | Where-Object { $_ -and $_.PSObject.Properties['id'] -and [string]$_.id -eq $commentId }) | Select-Object -First 1
    if (-not $c) { & $stop "Comment $commentId does not exist on $ticketId." }
    $authorId = if ($c.PSObject.Properties['author'] -and $c.author -and $c.author.PSObject.Properties['id']) { [string]$c.author.id } else { '' }
    if ($authorId -notin $authors) { & $stop "Comment $commentId was written by '$authorId', not by the Tech Lead; only the Tech Lead's comment is an infra go." }
    $lcKind = ''; $lcRef = ''; $ubId = ''
    if ($ticket.PSObject.Properties['lastChange'] -and $ticket.lastChange) {
        if ($ticket.lastChange.PSObject.Properties['kind']) { $lcKind = [string]$ticket.lastChange.kind }
        if ($ticket.lastChange.PSObject.Properties['ref']) { $lcRef = [string]$ticket.lastChange.ref }
    }
    if ($ticket.PSObject.Properties['updatedBy'] -and $ticket.updatedBy -and $ticket.updatedBy.PSObject.Properties['id']) { $ubId = [string]$ticket.updatedBy.id }
    if ($lcKind -ne 'comment' -or $lcRef -ne $commentId -or $ubId -notin $authors) {
        & $stop "Comment $commentId is not the latest write on $ticketId by the Tech Lead's session (last change: '$lcKind $lcRef' by '$ubId'). Re-post the go, then dispatch at once."
    }
    if (-not $c.PSObject.Properties['body']) { & $stop "Comment $commentId has no body, so it cannot be read as a go." }
    $body = [string]$c.body
    $bodySha = @([regex]::Matches($body, '(?i)(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])') | ForEach-Object { $_.Value.ToLowerInvariant() } | Select-Object -Unique)
    if ($bodySha -notcontains $shaL) { & $stop "Comment $commentId does not name the sha $shaL." }
    if ($bodySha | Where-Object { $_ -ne $shaL }) { & $stop "Comment $commentId names another full sha besides $shaL; a go is per sha." }
    if ($body -notmatch "(?i)\binfra go\s+$shaL") { & $stop "Comment $commentId does not say 'infra go $shaL'." }
    if ($body -match "(?i)\b(no[- ]go|do not (deploy|apply)|don't (deploy|apply)|on hold|hold off|not approved)\b") { & $stop "Comment $commentId withholds the go ('no-go' / 'on hold' wording)." }
    $at = $null; $atErr = 'no createdAt'
    if ($c.PSObject.Properties['createdAt'] -and $c.createdAt) { try { $at = ConvertTo-ReleaseUtc $c.createdAt } catch { $atErr = $_.Exception.Message } }
    if (-not $at) { & $stop "Comment $commentId has no readable time ($atErr), so its freshness cannot be judged." }
    $age = (Get-ReleaseUtcNow) - $at
    if ($age.TotalMinutes -lt -5) { & $stop "Comment $commentId is dated in the future ($($at.ToString('o')))." }
    if ($age.TotalHours -gt $MaxAgeHours) { & $stop "Comment $commentId is $([Math]::Round($age.TotalHours, 1)) h old; an infra go must be at most $MaxAgeHours h old." }
    Write-ReleaseLog -Ctx $Ctx -EventName 'infra-go-verified' -Detail "infra go verified: comment $commentId by $authorId names sha-$shaL, $([Math]::Round($age.TotalHours, 1)) h old"
    $commentId
}

function Read-InfraWhatIfVerdict {
    <#
    .SYNOPSIS
        Reads deploy-verdicts/whatif-<sha>.json and requires, from its CONTENT: kind bicep-whatif-verdict, its own sha equals -Sha, verdict PASS, no unintended
        change, no delete, the key vault untouched, and generatedAt at most -MaxAgeHours old (24 h: a what-if compares the template with LIVE Azure state, which drifts). The file name is never trusted alone.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [Parameter(Mandatory)][string]$Directory, [double]$MaxAgeHours = 24)
    $shaL = $Sha.ToLowerInvariant()
    $path = Join-Path $Directory "whatif-$shaL.json"
    $fix = @("Ask DeployAzure for a PASS what-if verdict for sha $shaL (deploy-verdicts/whatif-$shaL.json), then run this command again")
    $stop = { param($problem) throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Read the what-if verdict' -Problem $problem -Location 'Read-InfraWhatIfVerdict (t/1784)' -NextSteps $fix) }
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { & $stop "No what-if verdict file at $path." }
    try { $v = [System.IO.File]::ReadAllText($path) | ConvertFrom-Json -ErrorAction Stop } catch { & $stop "The verdict file $path is not valid JSON ($($_.Exception.Message))." }
    $prop = { param($o, $n) if ($o.PSObject.Properties[$n]) { $o.$n } else { $null } }
    if ((& $prop $v 'kind') -ne 'bicep-whatif-verdict') { & $stop "$path is not a bicep-whatif-verdict (kind '$(& $prop $v 'kind')')." }
    if (([string](& $prop $v 'sha')).ToLowerInvariant() -ne $shaL) { & $stop "$path is for sha '$(& $prop $v 'sha')', not $shaL." }
    if ((& $prop $v 'verdict') -ne 'PASS') { & $stop "The what-if verdict for $shaL is '$(& $prop $v 'verdict')', not PASS." }
    if (-not $v.PSObject.Properties['unintended'] -or @($v.unintended).Count -ne 0) { & $stop "The what-if verdict for $shaL lists unintended changes (or does not record them)." }
    if (-not $v.PSObject.Properties['deletes'] -or @($v.deletes).Count -ne 0) { & $stop "The what-if verdict for $shaL lists deletes (or does not record them)." }
    if ((& $prop $v 'keyVaultTouched') -ne $false) { & $stop "The what-if verdict for $shaL does not say the key vault is untouched (keyVaultTouched is '$(& $prop $v 'keyVaultTouched')')." }
    $at = $null; $atErr = 'no generatedAt'; try { $at = ConvertTo-ReleaseUtc (& $prop $v 'generatedAt') } catch { $atErr = $_.Exception.Message }
    if (-not $at) { & $stop "The verdict for $shaL has no readable generatedAt ($atErr)." }
    if (((Get-ReleaseUtcNow) - $at).TotalHours -gt $MaxAgeHours) { & $stop "The what-if verdict for $shaL is older than $MaxAgeHours h ($($at.ToString('o')))." }
    Write-ReleaseLog -Ctx $Ctx -EventName 'infra-verdict-read' -Detail "what-if verdict for sha-${shaL}: PASS, 0 unintended, 0 deletes, key vault untouched, generated $($at.ToString('o'))"
    [pscustomobject]@{ Path = $path; GeneratedAt = $at; Ticket = [string](& $prop $v 'ticket') }
}

function Get-InfraServerNow {
    # The GitHub API's own clock (the Date response header), so a run's created_at is compared with a time from the same source, not the local clock (t/1784#4).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx)
    $r = Invoke-ReleaseGhApi -Ctx $Ctx -Path 'rate_limit' -Goal 'Read the GitHub server time'
    $d = $null
    if ($r.PSObject.Properties['Headers'] -and $r.Headers) { foreach ($k in @($r.Headers.Keys)) { if ([string]$k -ieq 'date') { $d = [string]$r.Headers[$k] } } }
    $t = [DateTimeOffset]::MinValue
    if (-not $d -or -not [DateTimeOffset]::TryParse($d, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::AssumeUniversal, [ref]$t)) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Dispatch deploy-infra.yml' -Problem "The GitHub API gave no readable Date header ('$d'), so the dispatch time cannot be taken from the API's clock and the run cannot be identified safely." `
                -Location 'Get-InfraServerNow (t/1784)' -NextSteps @('Check gh auth status and the network, then run the command again (nothing was dispatched)'))
    }
    $t.UtcDateTime
}

function Select-InfraRun {
    # The runs that can be the one just dispatched: deploy-infra.yml, workflow_dispatch, run-name 'Deploy infra (apply=<x>)', created at or after the dispatch time (no grace).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [object[]]$Runs = @(), [Parameter(Mandatory)][string]$Apply, [Parameter(Mandatory)][datetime]$DispatchedAt)
    $title = "Deploy infra (apply=$Apply)"
    @($Runs | Where-Object {
            $_ -and $_.PSObject.Properties['display_title'] -and [string]$_.display_title -ceq $title -and
            $_.PSObject.Properties['path'] -and ([string]$_.path) -like '*deploy-infra.yml*' -and
            $_.PSObject.Properties['created_at'] -and (ConvertTo-ReleaseUtc $_.created_at) -ge $DispatchedAt })
}

function Read-InfraRunAfterDispatch {
    # t/2945: a GitHub read that fails AFTER the dispatch must say a run was started, or the caller takes it for "nothing happened" and dispatches again.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Path, [switch]$AllowNotFound, [Parameter(Mandatory)][string]$Apply,
        [Parameter(Mandatory)][string]$Actions, [string]$Goal = 'Read the infra run')
    try { Invoke-ReleaseGhApi -Ctx $Ctx -Path $Path -AllowNotFound:$AllowNotFound -Goal $Goal }
    catch {
        $done = if ($Apply -eq 'true') { 'An APPLY was dispatched and may be live: it may have changed production.' } else { 'The what-if run was dispatched and may be live.' }
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Identify the infra run' -Problem "$done The GitHub read of $Path failed: $(Get-ReleaseRedactedText $_.Exception.Message)" `
                -Location 'Read-InfraRunAfterDispatch (t/2945)' -NextSteps @("Read $Actions", 'Do not dispatch again while a run is live'))
    }
}

function Wait-InfraRunName {
    # t/2929: the run gh printed can still carry its bare workflow name, because GitHub sets 'run-name' a moment after the run is created. It is waited for only when the run is
    # otherwise the one just dispatched (deploy-infra.yml, workflow_dispatch, this commit, created at or after the dispatch). A settled name that says the other apply value,
    # another commit, or a name that never settles stops; the last says the run may be live.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)]$Run, [Parameter(Mandatory)][string]$RunId, [Parameter(Mandatory)][string]$Apply,
        [Parameter(Mandatory)][datetime]$DispatchedAt, [Parameter(Mandatory)][string]$Actions)
    $read = { param($o, $n) if ($o.PSObject.Properties[$n]) { [string]$o.$n } else { '' } }
    $settled = '^Deploy infra \(apply=(true|false)\)$'
    for ($i = 0; ; $i++) {
        $title = & $read $Run 'display_title'
        $seen = "name '$title', path '$(& $read $Run 'path')', event '$(& $read $Run 'event')', commit $(& $read $Run 'head_sha'), created $(& $read $Run 'created_at')"
        $ours = (& $read $Run 'path') -like '*deploy-infra.yml*' -and (& $read $Run 'event') -ceq 'workflow_dispatch' -and (& $read $Run 'head_sha') -eq $Ctx.Sha -and
            $Run.PSObject.Properties['created_at'] -and (ConvertTo-ReleaseUtc $Run.created_at) -ge $DispatchedAt
        if (-not $ours -or $title -cmatch $settled) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Identify the infra run' -Problem "Run $RunId, whose URL gh printed, is not deploy-infra.yml named 'Deploy infra (apply=$Apply)' created at or after the dispatch ($seen)." -NextSteps @("Read $Actions", 'Do not dispatch again before reading it'))
        }
        if ($i -ge 12) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Identify the infra run' -Problem "Run $RunId is still not named 'Deploy infra (apply=$Apply)' after 2 minutes ($seen). The run may be live." -NextSteps @("Read $Actions", 'Do not dispatch again while a run is live'))
        }
        if ($i -eq 0) { Write-ReleaseLog -Ctx $Ctx -EventName 'infra-run-name-unsettled' -Detail "run $RunId is not named yet ($seen); waiting up to 2 minutes for the run name" -Warn }
        Start-ReleaseSleep -Seconds 10
        $r = Read-InfraRunAfterDispatch -Ctx $Ctx -Path "repos/$($Ctx.Repo)/actions/runs/$RunId" -AllowNotFound -Apply $Apply -Actions $Actions
        if ($r.Status -ne 404 -and $r.Body) {
            $Run = $r.Body
            $hit = @(Select-InfraRun -Ctx $Ctx -Runs @($Run) -Apply $Apply -DispatchedAt $DispatchedAt)
            if ($hit.Count -gt 0 -and (& $read $Run 'head_sha') -eq $Ctx.Sha) { return $hit[0] }
        }
    }
}

function Invoke-InfraWorkflowRun {
    <#
    .SYNOPSIS
        Dispatches deploy-infra.yml on main once with -Apply true|false (and -GoRef when true), identifies the run it created, waits for it and returns
        { RunId; Url; Conclusion; HeadSha }. A run is "ours" only if it is deploy-infra.yml, named 'Deploy infra (apply=<Apply>)', created at or after the dispatch time
        read from the GitHub API's Date header, and it is the only such run (two are an 'ambiguous run' stop). main is re-resolved right before the dispatch: if it moved, nothing
        is dispatched; if the found run is for another head, the stop says main moved. A non-zero gh exit with no run URL is final; a gh timeout says the dispatch may have landed.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][ValidateSet('true', 'false')][string]$Apply, [string]$GoRef = '', [double]$TimeoutMinutes = 40)
    $actions = "https://github.com/$($Ctx.Repo)/actions/workflows/deploy-infra.yml"
    $head = Resolve-ReleaseSha -Ctx $Ctx -Ref 'main'
    if ($head -ne $Ctx.Sha) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Dispatch deploy-infra.yml' -Problem "main moved to $head before the dispatch (the go and the verdict are for $($Ctx.Sha)). Nothing was dispatched." `
                -NextSteps @('Re-post the go for the new head and have DeployAzure make a what-if verdict for it, then run the command again'))
    }
    $now = Get-InfraServerNow -Ctx $Ctx
    $gh = @('workflow', 'run', 'deploy-infra.yml', '--repo', $Ctx.Repo, '--ref', 'main', '-f', "apply=$Apply")
    if ($Apply -eq 'true') { $gh += @('-f', "go_ref=$GoRef") }
    Write-ReleaseLog -Ctx $Ctx -EventName 'infra-dispatch' -Detail "dispatching deploy-infra.yml apply=$Apply for sha-$($Ctx.Sha) (server time $($now.ToString('o')))"
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments $gh -Mutating -Timeout ([timespan]::FromSeconds(60))
    $hint = if ($x.StdOut -match 'actions/runs/(\d+)') { $Matches[1] } else { $null }
    if ($x.ExitCode -ne 0 -and -not $x.TimedOut -and -not $hint) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Dispatch deploy-infra.yml' -Problem "gh workflow run exited $($x.ExitCode) and printed no run URL, so the dispatch did not land: $(Get-ReleaseRedactedText ([string]$x.StdErr).Trim())" `
                -NextSteps @('Check gh auth status (the token needs the workflow scope), then run the command again', "Read $actions first if in doubt"))
    }
    $lost = "The dispatch of deploy-infra.yml apply=$Apply may have landed but no run could be identified. Read $actions before anything else; do NOT dispatch again while a run is live."
    $matched = @()
    if ($hint) {
        $r = Read-InfraRunAfterDispatch -Ctx $Ctx -Path "repos/$($Ctx.Repo)/actions/runs/$hint" -AllowNotFound -Apply $Apply -Actions $actions
        if ($r.Status -ne 404 -and $r.Body) {
            $matched = @(Select-InfraRun -Ctx $Ctx -Runs @($r.Body) -Apply $Apply -DispatchedAt $now)
            if ($matched.Count -eq 0) { $matched = @(Wait-InfraRunName -Ctx $Ctx -Run $r.Body -RunId $hint -Apply $Apply -DispatchedAt $now -Actions $actions) }
        }
        else { Write-ReleaseLog -Ctx $Ctx -EventName 'infra-run-fallback' -Detail "run $hint was not readable by id; falling back to the run list" -Warn }
    }
    for ($i = 0; $i -lt 12 -and $matched.Count -eq 0; $i++) {
        $l = Read-InfraRunAfterDispatch -Ctx $Ctx -Path "repos/$($Ctx.Repo)/actions/workflows/deploy-infra.yml/runs?event=workflow_dispatch&per_page=20" -Apply $Apply -Actions $actions -Goal 'List the infra runs'
        $matched = @(Select-InfraRun -Ctx $Ctx -Runs @($l.Body.workflow_runs) -Apply $Apply -DispatchedAt $now)
        if ($matched.Count -eq 0) { Start-ReleaseSleep -Seconds 10 }
    }
    if ($matched.Count -eq 0) {
        $why = if ($x.TimedOut) { "The gh call timed out; $lost" } else { "No matching run appeared (gh exit code $($x.ExitCode)). $lost" }
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Identify the infra run' -Problem $why -NextSteps @("Read $actions", 'Do not dispatch again before reading it'))
    }
    if ($matched.Count -gt 1) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Identify the infra run' -Problem "Ambiguous run: $($matched.Count) runs of deploy-infra.yml named 'Deploy infra (apply=$Apply)' were created at or after the dispatch ($(@($matched | ForEach-Object { $_.html_url }) -join ', ')); which one is ours cannot be told." `
                -NextSteps @("Read $actions and the runs above", 'Do not dispatch again; check which run applied what'))
    }
    $run = $matched[0]
    if ([string]$run.head_sha -ne $Ctx.Sha) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Identify the infra run' -Problem "The run ($($run.html_url)) is for $($run.head_sha), not $($Ctx.Sha): main moved between the check and the dispatch. The workflow refuses an apply whose go_ref does not name its own sha, so it should fail without applying; read it." `
                -NextSteps @("Read the run: $($run.html_url)", 'Re-post the go for the new head, have DeployAzure make a verdict for it, then run the command again'))
    }
    $deadline = (Get-ReleaseUtcNow).AddMinutes($TimeoutMinutes)
    $done = $(if ($Apply -eq 'true') { 'An APPLY was dispatched and may have changed production: do not dispatch again; read the run.' } else { 'The what-if run was dispatched; read it before dispatching again.' })
    while ($run.status -ne 'completed') {
        if ((Get-ReleaseUtcNow) -gt $deadline) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Stalled -Goal 'Wait for the infra run' -Problem "Run $($run.id) ($($run.html_url)) was still '$($run.status)' after $TimeoutMinutes minutes. $done" -NextSteps @("Read the run: $($run.html_url)", 'Do not dispatch again while it is live'))
        }
        Start-ReleaseSleep -Seconds 20
        try { $run = Get-ReleaseRun -Ctx $Ctx -RunId ([string]$run.id) }
        catch {
            throw (New-ReleaseStop -Ctx $Ctx -Class Transient -Goal 'Wait for the infra run' -Problem "The state of run $($run.id) ($($run.html_url)) could not be read: $($_.Exception.Message -replace '\s+', ' '). $done" `
                    -NextSteps @("Read the run: $($run.html_url)", 'Do not dispatch again'))
        }
    }
    Write-ReleaseLog -Ctx $Ctx -EventName 'infra-run-done' -Detail "run $($run.id) concluded '$($run.conclusion)' ($($run.html_url))" -RunId ([string]$run.id)
    [pscustomobject]@{ RunId = [string]$run.id; Url = [string]$run.html_url; Conclusion = [string]$run.conclusion; HeadSha = [string]$run.head_sha }
}
