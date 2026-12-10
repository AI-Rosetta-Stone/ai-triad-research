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
    $body = [string]$c.body
    $bodySha = @([regex]::Matches($body, '(?i)(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])') | ForEach-Object { $_.Value.ToLowerInvariant() } | Select-Object -Unique)
    if ($bodySha -notcontains $shaL) { & $stop "Comment $commentId does not name the sha $shaL." }
    if ($bodySha | Where-Object { $_ -ne $shaL }) { & $stop "Comment $commentId names another full sha besides $shaL; a go is per sha." }
    if ($body -notmatch "(?i)\binfra go\s+$shaL") { & $stop "Comment $commentId does not say 'infra go $shaL'." }
    if ($body -match "(?i)\b(no[- ]go|do not (deploy|apply)|don't (deploy|apply)|on hold|hold off|not approved)\b") { & $stop "Comment $commentId withholds the go ('no-go' / 'on hold' wording)." }
    $at = $null
    if ($c.PSObject.Properties['createdAt'] -and $c.createdAt) { try { $at = ConvertTo-ReleaseUtc $c.createdAt } catch { $at = $null } }
    if (-not $at) { & $stop "Comment $commentId has no readable time, so its freshness cannot be judged." }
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
        change, no delete, the key vault untouched, and generatedAt at most -MaxAgeHours old. The file name is never trusted alone.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [Parameter(Mandatory)][string]$Directory, [double]$MaxAgeHours = 72)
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
    $at = $null; try { $at = ConvertTo-ReleaseUtc (& $prop $v 'generatedAt') } catch { $at = $null }
    if (-not $at) { & $stop "The verdict for $shaL has no readable generatedAt." }
    if (((Get-ReleaseUtcNow) - $at).TotalHours -gt $MaxAgeHours) { & $stop "The what-if verdict for $shaL is older than $MaxAgeHours h ($($at.ToString('o')))." }
    Write-ReleaseLog -Ctx $Ctx -EventName 'infra-verdict-read' -Detail "what-if verdict for sha-${shaL}: PASS, 0 unintended, 0 deletes, key vault untouched, generated $($at.ToString('o'))"
    [pscustomobject]@{ Path = $path; GeneratedAt = $at; Ticket = [string](& $prop $v 'ticket') }
}

function Invoke-InfraWorkflowRun {
    <#
    .SYNOPSIS
        Dispatches deploy-infra.yml on main once with -Apply true|false (and -GoRef when true), finds the run it created (a fresh workflow_dispatch run after the dispatch
        time), waits for it to finish and returns { RunId; Url; Conclusion }. The dispatch is recorded in the log BEFORE the call; a dispatch that errors is read back
        before it is reported as not made. No retry of the dispatch itself.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][ValidateSet('true', 'false')][string]$Apply, [string]$GoRef = '', [double]$TimeoutMinutes = 40)
    $now = Get-ReleaseUtcNow
    $gh = @('workflow', 'run', 'deploy-infra.yml', '--repo', $Ctx.Repo, '--ref', 'main', '-f', "apply=$Apply")
    if ($Apply -eq 'true') { $gh += @('-f', "go_ref=$GoRef") }
    Write-ReleaseLog -Ctx $Ctx -EventName 'infra-dispatch' -Detail "dispatching deploy-infra.yml apply=$Apply for sha-$($Ctx.Sha)"
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name gh -Arguments $gh -Mutating -Timeout ([timespan]::FromSeconds(60))
    $hint = if ($x.StdOut -match 'actions/runs/(\d+)') { $Matches[1] } else { $null }
    $find = {
        if ($hint) { $r = Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/actions/runs/$hint" -AllowNotFound -Goal 'Read the infra run'; if ($r.Status -ne 404 -and $r.Body) { return $r.Body } }
        $l = Invoke-ReleaseGhApi -Ctx $Ctx -Path "repos/$($Ctx.Repo)/actions/workflows/deploy-infra.yml/runs?event=workflow_dispatch&per_page=10" -Goal 'List the infra runs'
        @($l.Body.workflow_runs | Where-Object { (ConvertTo-ReleaseUtc $_.created_at) -ge $now.AddSeconds(-30) } | Sort-Object { $_.created_at }) | Select-Object -First 1
    }
    $run = $null
    for ($i = 0; $i -lt 12 -and -not $run; $i++) { $run = & $find; if (-not $run) { Start-ReleaseSleep -Seconds 10 } }
    if (-not $run) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Dispatch deploy-infra.yml' -Problem "No run of deploy-infra.yml appeared after the dispatch (gh exit code $($x.ExitCode): $(Get-ReleaseRedactedText ([string]$x.StdErr).Trim())). Nothing is known to have started." `
                -NextSteps @('Check gh auth status (the token needs the workflow scope) and the Actions tab of the repo', 'Do not dispatch again before reading the Actions tab: a run may still appear'))
    }
    $deadline = $now.AddMinutes($TimeoutMinutes)
    while ($run.status -ne 'completed') {
        if ((Get-ReleaseUtcNow) -gt $deadline) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Stalled -Goal 'Wait for the infra run' -Problem "Run $($run.id) ($($run.html_url)) was still '$($run.status)' after $TimeoutMinutes minutes." -NextSteps @("Read the run: $($run.html_url)", 'Do not dispatch again while it is live'))
        }
        Start-ReleaseSleep -Seconds 20
        $run = Get-ReleaseRun -Ctx $Ctx -RunId ([string]$run.id)
    }
    Write-ReleaseLog -Ctx $Ctx -EventName 'infra-run-done' -Detail "run $($run.id) concluded '$($run.conclusion)' ($($run.html_url))" -RunId ([string]$run.id)
    [pscustomobject]@{ RunId = [string]$run.id; Url = [string]$run.html_url; Conclusion = [string]$run.conclusion }
}
