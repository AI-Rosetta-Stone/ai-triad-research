# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Deploy-TaxEditorRelease: the result object, the final report and the -WhatIf plan. Dot-sourced by AITriad.psm1.

function New-ReleaseResult {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Outcome, $StopInfo, $RetryAfter, [datetime]$Started)
    $resume = $null
    if ($Outcome -ne 'Succeeded' -and $Ctx.Sha) {
        $resume = "Deploy-TaxEditorRelease -Sha $($Ctx.Sha) -Target $($Ctx.Target) -Resume$(if ($Ctx.Target -eq 'Production') { ' -Go <ref> sha <sha> -ApprovedBy <name>' })"
    }
    [pscustomobject]@{
        PSTypeName         = 'TaxEditorReleaseResult'
        Sha                = $Ctx.Sha
        Target             = $Ctx.Target
        Outcome            = $Outcome
        ExitCode           = if ($script:ReleaseExitCodes.ContainsKey($Outcome)) { $script:ReleaseExitCodes[$Outcome] } else { 1 }
        FailureClass       = if ($StopInfo) { $StopInfo.ReleaseClass } else { $null }
        Problem            = if ($StopInfo) { $StopInfo.Problem } else { $null }
        Steps              = @($Ctx.StepRecords)
        DeployedRevision   = $Ctx.DeployedRevision
        RollbackTarget     = $Ctx.RollbackTarget
        StagingSmoke       = if ($Ctx.StagingEvidence) { $Ctx.StagingEvidence.Smoke } else { $null }
        StagingRunId       = if ($Ctx.StagingEvidence) { $Ctx.StagingEvidence.RunId } else { $null }
        ApprovedBy         = if ($Ctx.Go) { $Ctx.Go.ApprovedBy } else { $null }
        GoRef              = if ($Ctx.Go) { $Ctx.Go.Ref } else { $null }
        InfraGate          = $Ctx.InfraGate
        IgnoredOrphanRun   = if ($Ctx.State.ContainsKey('orphanIgnored')) { $Ctx.State['orphanIgnored'] } else { $null }
        Attestations       = @($Ctx.Attestations)
        RetryAfter         = $RetryAfter
        Warnings           = @($Ctx.Warnings)
        ResumeCommand      = $resume
        LogPath            = $Ctx.LogPath
        StatePath          = $Ctx.StatePath
        ExternalCalls      = $Ctx.ExternalCallCount
        Duration           = (Get-ReleaseUtcNow) - $Started
    }
}

function Write-ReleaseReport {
    # The final report: outcome, runs still going, the -Resume command, the diagnosis and the log path.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)]$Result, $StopInfo)
    $lines = @('', "Deploy-TaxEditorRelease: $($Result.Outcome) (sha $($Result.Sha), target $($Result.Target), exit $($Result.ExitCode))")
    foreach ($s in $Result.Steps) {
        $d = if ($s.Duration) { Format-ReleaseDuration $s.Duration.TotalSeconds } else { '-' }
        $lines += ("  {0,-40} {1,8}  {2}{3}" -f $s.Name, $d, $s.Result, $(if ($s.RunUrl) { "  $($s.RunUrl)" } else { '' }))
    }
    if ($Result.DeployedRevision) { $lines += "  Serving revision: $($Result.DeployedRevision)" }
    if ($Result.RollbackTarget) { $lines += "  Rollback target : $($Result.RollbackTarget)  (Deploy-TaxEditorRelease -Rollback -RevisionName $($Result.RollbackTarget))" }
    if ($Result.StagingSmoke) { $lines += "  Staging smoke   : $($Result.StagingSmoke) (run $($Result.StagingRunId))" }
    if ($Result.InfraGate) { $lines += "  Infra gate      : $($Result.InfraGate.Result)$(if ($Result.InfraGate.GeneratedAt) { " (what-if verdict generated $($Result.InfraGate.GeneratedAt), author $($Result.InfraGate.Author))" })" }
    if ($Result.GoRef) { $lines += "  Production go   : '$($Result.GoRef)', approved by $($Result.ApprovedBy)" }
    if ($Result.IgnoredOrphanRun) { $o = $Result.IgnoredOrphanRun; $lines += "  WARN: D1 set aside orphaned prod run $($o.runId) ($($o.title); created $($o.createdAt), $($o.ageMinutes) min old, 0 jobs, still $($o.status) after the tool's cancel attempts: $($o.cancelAttempts -join '; ')) because of -IgnoreOrphanRun" }
    foreach ($a in $Result.Attestations) { $lines += "  Attested        : $a" }
    foreach ($w in $Result.Warnings) { $lines += "  WARN: $w" }
    if ($Result.Outcome -ne 'Succeeded') {
        $live = @()
        if ($Ctx.State.ContainsKey('steps')) {
            foreach ($k in $Ctx.State['steps'].Keys) {
                $st = $Ctx.State['steps'][$k]
                if ($st['runId'] -and $st['status'] -ne 'Completed') { $live += "    $k`: https://github.com/$($Ctx.Repo)/actions/runs/$($st['runId']) (may still be running; this cmdlet never cancels it on exit)" }
            }
        }
        if ($live) { $lines += '  Remote runs:'; $lines += $live }
        if ($Result.RetryAfter) { $lines += ("  Retry after: {0:HH:mm}Z" -f $Result.RetryAfter) }
        if ($Result.ResumeCommand) { $lines += "  Resume: $($Result.ResumeCommand)" }
    }
    Write-Host ($lines -join "`n")
    if ($StopInfo) {
        if ($StopInfo.ReleaseClass -eq 'Incident') {
            Write-Host ''
            Write-Host '!!!!!!!!!!!!!!!!!!!!  INCIDENT: PRODUCTION MAY NOT BE SERVING  !!!!!!!!!!!!!!!!!!!!' -ForegroundColor Red
            Write-Host 'docs/incident-response.md: the Tech Lead coordinates. Ping the TL, DevOps and the PI now.' -ForegroundColor Red
        }
        $diag = Get-ReleaseRedactedText (Format-ReleaseDiagnosis -Ctx $Ctx -Info $StopInfo)   # the Unknown fallback carries a raw exception message
        Write-Host ''
        Write-Host $diag
        if ($Ctx.LogPath) {
            $diagPath = [System.IO.Path]::ChangeExtension($Ctx.LogPath, '.diagnosis.md')
            try { Set-Content -LiteralPath $diagPath -Value $diag -Encoding utf8; Write-Host "Diagnosis: $diagPath" }
            catch { Write-Warning "WARN Deploy-TaxEditorRelease: could not write the diagnosis file ($($_.Exception.Message))." }
        }
    }
    if ($Ctx.Ticket -and $Ctx.LogPath) {
        # There is no ticket CLI a cmdlet can call (the Orca tools are MCP-only), so the comment is written
        # to a file for the operator to post. Said loudly, never silently skipped.
        $body = @("Deploy-TaxEditorRelease $($Result.Outcome): sha $($Result.Sha) -> $($Result.Target).")
        if ($Ctx.Go) { $body += "Production go: '$($Ctx.Go.Ref)', approved by $($Ctx.Go.ApprovedBy) at $($Ctx.Go.At) on sha $($Ctx.Go.Sha)." }
        $body += @($Result.Steps | ForEach-Object { "- $($_.Name): $($_.Result)$(if ($_.RunUrl) { " ($($_.RunUrl))" })" })
        if ($Ctx.State.ContainsKey('orphanIgnored')) { $o = $Ctx.State['orphanIgnored']; $body += "WARN: D1 was set aside for orphaned prod run $($o.runId) ($($o.url)): created $($o.createdAt), $($o.ageMinutes) min old, 0 jobs, still $($o.status) after cancel attempts ($($o.cancelAttempts -join '; '))." }
        foreach ($a in @($Ctx.Attestations)) { $body += "Attested: $a." }
        if ($Result.DeployedRevision) { $body += "Revision: $($Result.DeployedRevision); rollback target: $($Result.RollbackTarget)." }
        $tp = [System.IO.Path]::ChangeExtension($Ctx.LogPath, '.ticket-comment.md')
        try {
            Set-Content -LiteralPath $tp -Value ($body -join "`n") -Encoding utf8
            Write-Warning "WARN Deploy-TaxEditorRelease: no ticket CLI is available to a cmdlet; post $tp on $($Ctx.Ticket) yourself."
        }
        catch { Write-Warning "WARN Deploy-TaxEditorRelease: could not write the ticket comment ($($_.Exception.Message))." }
    }
    if ($Ctx.LogPath) { Write-Host "Run log: $($Ctx.LogPath)" }
}

function Get-ReleaseWhatIfPlan {
    <#
    .SYNOPSIS
        -WhatIf: every read-only check, nothing dispatched (prompt §3). A failing check is reported in the
        plan rather than thrown, so the whole picture prints.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [int[]]$WaitForPullRequest, [switch]$Force)
    $plan = [ordered]@{ PSTypeName = 'TaxEditorReleasePlan'; Target = $Ctx.Target; Problems = [System.Collections.Generic.List[string]]::new() }
    $try = { param([string]$What, [scriptblock]$Do)
        try { & $Do }
        catch {
            $i = Get-ReleaseStopInfo -ErrorRecord $_
            $plan.Problems.Add("$What`: $(if ($i) { "$($i.ReleaseClass): $($i.Problem)" } else { "$($_.Exception.Message) at $((($_.ScriptStackTrace -split "`n") | Select-Object -First 1))" })")
            $null
        } }
    $Ctx.CurrentStep = 'preflight'; $Ctx.CurrentStepIndex = 1
    $pf = & $try 'Preflight' { Invoke-ReleasePreflightStep -Ctx $Ctx -NeedAzure:($Ctx.Target -eq 'Production') }
    $plan.InFlight = if ($pf) { @($pf['InFlight']) } else { @() }
    $merge = @()
    if ($WaitForPullRequest) {
        $prs = & $try 'Pull requests' { Invoke-ReleasePullRequestStep -Ctx $Ctx -Numbers $WaitForPullRequest -Timeout ([timespan]::FromDays(1)) -AllowClosedUnmerged -Once }
        $plan.PullRequests = if ($prs) { @($prs.States | ForEach-Object { "#$($_.Number): $($_.State)$(if ($_.InQueue) { " (queue $($_.QueueState), position $($_.QueuePosition))" })" }) } else { @() }
        if ($prs) { $merge = @($prs.MergeCommits | Where-Object { $_ }) }
    }
    $Ctx.State['steps']['resolve'] = @{ status = 'Running'; attempts = 0 }
    $res = & $try 'Resolve' { Invoke-ReleaseResolveStep -Ctx $Ctx -RequestedSha $Ctx.Sha -MergeCommits $merge -Target $Ctx.Target -Force:$Force }
    $plan.Sha = if ($res) { $res['Sha'] } else { $Ctx.Sha }
    $plan.StagingSha = $Ctx.StagingShaBefore
    $plan.ProdSha = $Ctx.ProdShaBefore
    $plan.OnMain = $Ctx.OnMain
    $plan.AlreadyServing = if ($res) { [bool]$res['AlreadyServing'] } else { $false }
    $plan.ForwardDeploy = [bool]$res
    if ($plan.Sha -match '^[0-9a-f]{40}$') {
        $ci = & $try 'CI' { Get-ReleaseCiState -Ctx $Ctx -Sha $plan.Sha }
        $plan.CI = if ($ci) { "$($ci.Verdict): $($ci.Reason)" } else { 'unknown' }
        $dg = & $try 'Image' { Get-ReleaseImageDigest -Ctx $Ctx -Tag "sha-$($plan.Sha)" }
        $plan.Image = if ($dg) { "exists ($dg): build would be skipped" } else { 'absent: container.yml would be dispatched' }
        $plan.ExistingBuildRuns = @(& $try 'Adoption' { (Find-ReleaseExistingRun -Ctx $Ctx -Workflow 'container.yml' -Sha $plan.Sha).Adoptable } | Where-Object { $_ } | ForEach-Object { "run $($_.id) $($_.status)/$($_.conclusion)" })
        if ($Ctx.Target -eq 'Production') {
            $kg = & $try 'known-good' { Get-ReleaseImageDigest -Ctx $Ctx -Tag 'known-good' }
            $plan.KnownGood = if ($kg) { $kg } else { 'MISSING (P13: production would be refused)' }
        }
    }
    $plan.Steps = @(foreach ($s in $Ctx.Plan) {
            $b = Get-ReleaseBudget -Ctx $Ctx -StepKey $s.Key
            [pscustomobject]@{ Step = $s.Label; UsualSec = [int]$b.P50Sec; HardBudget = (Format-ReleaseDuration $b.HardSec); NoProgress = (Format-ReleaseDuration $b.NoProgressSec) }
        })
    $plan.WouldDispatch = @()
    if (-not $plan.AlreadyServing) {
        if ($plan.Contains('Image') -and $plan.Image -like 'absent*' -and -not $plan.ExistingBuildRuns) { $plan.WouldDispatch += "gh workflow run container.yml --ref main -f sha=$($plan.Sha) -f push=true" }
        if ($Ctx.Target -eq 'Production') { $plan.WouldDispatch += "gh workflow run deploy-azure.yml --ref main -f environment=production -f auth_mode=optional -f sha=$($plan.Sha) -f go_ref='t/N#M <the ticket comment that records the go> $($plan.Sha)' (after the go; deploy-azure.yml refuses a production dispatch without go_ref, t/949)" }
    }
    $plan.ExternalCalls = $Ctx.ExternalCallCount
    return [pscustomobject]$plan
}

function Write-ReleasePlan {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Plan)
    $l = @("What if: Deploy-TaxEditorRelease to $($Plan.Target)", "  SHA            : $($Plan.Sha)$(if (-not $Plan.OnMain) { '  (NOT on main: hotfix route, P11)' })",
        "  Staging serves : $($Plan.StagingSha)", "  Prod serves    : $($Plan.ProdSha)",
        "  Already serving: $($Plan.AlreadyServing)", "  Forward deploy : $($Plan.ForwardDeploy)")
    if ($Plan.PSObject.Properties['PullRequests']) { $l += "  Pull requests  : $($Plan.PullRequests -join '; ')" }
    if ($Plan.PSObject.Properties['CI']) { $l += "  CI             : $($Plan.CI)"; $l += "  Image          : $($Plan.Image)" }
    if ($Plan.PSObject.Properties['ExistingBuildRuns'] -and $Plan.ExistingBuildRuns) { $l += "  Adoptable build: $($Plan.ExistingBuildRuns -join '; ')" }
    if ($Plan.PSObject.Properties['KnownGood']) { $l += "  known-good     : $($Plan.KnownGood)" }
    $l += "  In flight      : $(if ($Plan.InFlight) { $Plan.InFlight -join '; ' } else { 'none' })"
    $l += '  Steps (usual / hard budget / no-progress timeout):'
    foreach ($s in $Plan.Steps) { $l += ("    {0,-40} {1,6}s  {2,8}  {3,8}" -f $s.Step, $s.UsualSec, $s.HardBudget, $s.NoProgress) }
    if ($Plan.WouldDispatch) { $l += '  Would dispatch:'; $l += @($Plan.WouldDispatch | ForEach-Object { "    $_" }) } else { $l += '  Would dispatch: nothing' }
    foreach ($p in $Plan.Problems) { $l += "  PROBLEM: $p" }
    Write-Host ($l -join "`n")
}
