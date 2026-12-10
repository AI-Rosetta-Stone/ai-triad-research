# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Deploy-TaxEditorRelease: watching a workflow run with two clocks (prompt §5.1), progress signals (§5.2),
# and stall classification and mitigation (§5.3). Dot-sourced by AITriad.psm1.

function Get-ReleaseRunSignature {
    # A string that changes whenever any progress signal of strength 1-2 changes (§5.2).
    [CmdletBinding()]
    param($Run, [object[]]$Jobs = @())
    $parts = @("$($Run.status)|$($Run.conclusion)|$($Run.run_attempt)")
    foreach ($j in $Jobs) {
        $steps = @(if ($j.PSObject.Properties['steps'] -and $j.steps) { $j.steps })
        $done = @($steps | Where-Object { $_.status -eq 'completed' }).Count
        $parts += "$($j.name)=$($j.status)/$($j.conclusion)/$done"
    }
    return ($parts -join ';')
}

function Get-ReleaseCurrentStep {
    # The job and step that are running now: the first in-progress job and its first non-completed step.
    [CmdletBinding()]
    param([object[]]$Jobs = @())
    $j = $Jobs | Where-Object { $_.status -eq 'in_progress' } | Select-Object -First 1
    if (-not $j) { $j = $Jobs | Where-Object { $_.status -in @('queued', 'waiting', 'pending') } | Select-Object -First 1 }
    if (-not $j) { return $null }
    $steps = @(if ($j.PSObject.Properties['steps'] -and $j.steps) { $j.steps })
    $s = $steps | Where-Object { $_.status -ne 'completed' } | Select-Object -First 1
    $idx = if ($s) { [array]::IndexOf($steps, $s) } else { -1 }
    $done = @($steps | Where-Object { $_.status -eq 'completed' }).Count
    [pscustomobject]@{
        Job = $j; JobName = $j.name; JobStatus = $j.status
        StepName = if ($s) { $s.name } else { $null }
        StepStarted = if ($s -and $s.PSObject.Properties['started_at'] -and $s.started_at) { (ConvertTo-ReleaseUtc $s.started_at) } else { $null }
        StepIndex = $idx; StepNames = @($steps | ForEach-Object { $_.name }); Done = $done; Total = $steps.Count
        JobStarted = if ($j.PSObject.Properties['started_at'] -and $j.started_at) { (ConvertTo-ReleaseUtc $j.started_at) } else { $null }
    }
}

function Get-ReleaseStallClass {
    <#
    .SYNOPSIS
        Pure: which §5.3 stall class applies, from the run's state and the watch policy.
    .PARAMETER Policy
        Idempotent (ci.yml, container.yml), Staging (deploy-staging.yml) or Production (deploy-azure.yml).
    #>
    [CmdletBinding()]
    param($Run, $Current, [ValidateSet('Idempotent', 'Staging', 'Production')][string]$Policy)
    if ($Run.status -in @('queued', 'waiting', 'requested', 'pending') -or ($Current -and $Current.JobStatus -ne 'in_progress')) { return 'S1' }
    if ($Current -and $Current.StepName -match '(?i)warm-gate|readyz|Health check new revision|Mount readiness') { return 'S5' }
    switch ($Policy) {
        'Idempotent' { return 'S2' }
        'Staging' { return 'S3' }
        'Production' { return 'S4' }
    }
}

function Test-ReleaseStagingCancelAllowed {
    # S3: cancelling a staging deploy is allowed only BEFORE the traffic steps ("Promote traffic ...").
    [CmdletBinding()]
    param($Current, [string]$PromoteStepPrefix = 'Promote traffic')
    if (-not $Current -or $Current.StepIndex -lt 0) { return $false }
    $promoteIdx = -1
    for ($i = 0; $i -lt $Current.StepNames.Count; $i++) { if ($Current.StepNames[$i].StartsWith($PromoteStepPrefix)) { $promoteIdx = $i; break } }
    if ($promoteIdx -lt 0) { return $false }   # cannot locate the traffic step: fail safe, don't cancel
    return ($Current.StepIndex -lt $promoteIdx)
}

function Get-ReleaseQueuedBlocker {
    # S1: names the run holding the concurrency group (same deploy-* group, or staging waiting for prod).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Workflow, [string]$RunId)
    $names = @($Workflow)
    if ($Workflow -eq 'deploy-staging.yml') { $names += 'deploy-azure.yml' }
    if ($Workflow -eq 'deploy-azure.yml') { $names += 'deploy-staging.yml' }
    foreach ($wf in $names) {
        $runs = Get-ReleaseWorkflowRuns -Ctx $Ctx -Workflow $wf -Status 'in_progress' -PerPage 5
        $b = @($runs | Where-Object { "$($_.id)" -ne $RunId }) | Select-Object -First 1
        if ($b) { return "$wf run $($b.id) ($($b.display_title)) $($b.html_url)" }
    }
    return $null
}

function Wait-ReleaseRun {
    <#
    .SYNOPSIS
        Watches one workflow run to completion (or until -UntilJob completes), with the hard budget and the
        no-progress timeout, level-2 progress, sleep/wake gap handling (L5), and stall mitigation by class.
        Returns @{Run; Jobs}.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Ctx,
        [Parameter(Mandatory)][string]$RunId,
        [Parameter(Mandatory)][string]$Workflow,
        [Parameter(Mandatory)][string]$StepKey,
        [Parameter(Mandatory)][ValidateSet('Idempotent', 'Staging', 'Production')][string]$Policy,
        [string]$UntilJob,
        [string[]]$IgnoreJobs = @(),
        $StepState
    )
    $budget = Get-ReleaseBudget -Ctx $Ctx -StepKey $StepKey
    $start = Get-ReleaseUtcNow
    $lastProgress = $start
    $lastPoll = $null
    $lastSig = $null
    $warned = $false
    $s1Extended = $false
    $s4Alerted = $false
    $s3Logged = $false
    $approvalSince = $null       # t/1549: when the run began waiting on an environment approval (its own clock, not the stall clock)
    $approvalReadWarned = $false
    $prevPoll = $null
    $stallAttempts = if ($StepState -and $StepState.ContainsKey('stallAttempts')) { [int]$StepState['stallAttempts'] } else { 0 }
    $maxStall = if ($Policy -eq 'Idempotent') { [int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'maxStallRestarts' -Default 2) } else { 1 }
    $hardSec = $budget.HardSec
    $runUrl = "https://github.com/$($Ctx.Repo)/actions/runs/$RunId"

    while ($true) {
        $now = Get-ReleaseUtcNow
        $active = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'pollActiveSec' -Default 15)
        if ($lastPoll -and ($now - $lastPoll).TotalSeconds -gt [math]::Max(300, 4 * $active + 120)) {
            # L5: a long gap between polls is a sleeping laptop or a dropped network, not a stall. Re-read and
            # restart the no-progress clock, and leave the gap out of the hard budget too.
            $gap = ($now - $lastPoll)
            Write-ReleaseLog -Ctx $Ctx -Event 'wake' -Detail ("{0} gap since the last poll (sleep or network drop); re-reading the run, not counting it as no progress" -f (Format-ReleaseDuration $gap.TotalSeconds)) -RunId $RunId -Warn
            $lastProgress = $now
            $start = $start + $gap
        }
        $prevPoll = $lastPoll
        $lastPoll = $now
        $run = Get-ReleaseRun -Ctx $Ctx -RunId $RunId
        $jobs = @(Get-ReleaseRunJobs -Ctx $Ctx -RunId $RunId | Where-Object { $j = $_; -not ($IgnoreJobs | Where-Object { Test-ReleaseJobName -Actual $j.name -Expected $_ }) })
        $sig = Get-ReleaseRunSignature -Run $run -Jobs $jobs
        if ($sig -ne $lastSig) {
            if ($null -ne $lastSig) { Write-ReleaseLog -Ctx $Ctx -Event 'progress' -Detail "run $RunId`: $sig" -RunId $RunId }
            $lastSig = $sig; $lastProgress = $now; $warned = $false
        }
        $cur = Get-ReleaseCurrentStep -Jobs $jobs
        $elapsed = ($now - $start).TotalSeconds
        $idle = ($now - $lastProgress).TotalSeconds

        if ($run.status -eq 'completed') {
            Update-ReleaseProgress -Ctx $Ctx -Level 2 -Completed
            return [pscustomobject]@{ Run = $run; Jobs = $jobs }
        }
        if ($UntilJob) {
            $uj = $jobs | Where-Object { Test-ReleaseJobName -Actual $_.name -Expected $UntilJob } | Select-Object -First 1
            if ($uj -and $uj.status -eq 'completed') {
                Update-ReleaseProgress -Ctx $Ctx -Level 2 -Completed
                return [pscustomobject]@{ Run = $run; Jobs = $jobs }
            }
        }

        # t/1549: a run or job 'waiting' may be waiting for a PERSON (an environment's required reviewer: the PI for 'production' until D-92, D-75), which is not an S1 stall.
        # While an environment review is pending: say so, keep the stall clock and the hard budget out of it, and run a separate approval clock.
        # An unreadable pending_deployments is today's behaviour plus a WARN (fail closed).
        $apv = $null
        if ($run.status -eq 'waiting' -or @($jobs | Where-Object { $_.status -eq 'waiting' }).Count -gt 0) {
            $apv = Get-ReleasePendingApproval -Ctx $Ctx -RunId $RunId
            if (-not $apv.Read -and -not $approvalReadWarned) {
                Write-ReleaseLog -Ctx $Ctx -Event 'approval' -Detail "run $RunId is waiting but its pending approvals could not be read ($($apv.Error)); classifying the wait as before" -RunId $RunId -Warn
                $approvalReadWarned = $true
            }
        }
        if ($apv -and $apv.Read -and @($apv.Pending).Count -gt 0) {
            $envName = @($apv.Pending) -join ', '
            $review = if (@($apv.Urls).Count -gt 0) { @($apv.Urls)[0] } else { $runUrl }
            # The run's identity, so whoever clicks Approve can tell the release they started from a stale or orphaned run (t/1543, run 47900394278):
            # run id, the commit it deploys (from the run name 'Deploy to Azure (production, sha-<hex>)') and its dispatch time.
            $runSha = Get-ReleaseRunNameSha -Ctx $Ctx -RunName ([string]$run.display_title)
            $runWhen = if ($run.PSObject.Properties['created_at'] -and $run.created_at) { (ConvertTo-ReleaseUtc $run.created_at).ToString('yyyy-MM-dd HH:mm') + 'Z' } else { 'unknown time' }
            $runId8 = "run $RunId, $(if ($runSha) { 'sha-' + $runSha.Substring(0, [math]::Min(7, $runSha.Length)) } else { 'sha unknown' }), dispatched $runWhen"
            $approvers = if (@($apv.Reviewers).Count -gt 0) { "who can approve: $(@($apv.Reviewers) -join ', ')" } else { 'the environment reviewers can approve (GitHub did not list them)' }
            if (-not $approvalSince) {
                $approvalSince = $now
                Write-ReleaseLog -Ctx $Ctx -Event 'approval' -Detail "$runId8 is awaiting approval by the environment's reviewer(s) (environment $envName; $approvers): $review. Not a stall; the approval clock is separate." -RunId $RunId
            }
            elseif ($prevPoll) { $start = $start.AddSeconds(($now - $prevPoll).TotalSeconds) }   # the time spent awaiting a person does not count against the hard budget
            $warned = $false   # the stall clock is not consulted while a person is the one being waited on (the loop continues below)
            $apprSec = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'approvalWaitSec' -Default 3600)
            $apprElapsed = ($now - $approvalSince).TotalSeconds
            Update-ReleaseProgress -Ctx $Ctx -Level 2 -Activity $Workflow -Status "Awaiting approval by the environment's reviewer(s) (environment $envName), $(Format-ReleaseDuration $apprElapsed) of $(Format-ReleaseDuration $apprSec)" -CurrentOperation $review
            if ($apprElapsed -gt $apprSec) {
                throw (New-ReleaseStop -Ctx $Ctx -Class Stalled -Goal "Watch $Workflow run $RunId" -Problem "$runId8 is still awaiting approval by the environment's reviewer(s) (environment $envName; $approvers) after $(Format-ReleaseDuration $apprSec). The run is fine: it is waiting for a person." -NextSteps @("Approve it ONLY if this is the release you started ($runId8): $review", 'Reject it if it is not', 'The run keeps waiting; re-attach with -Resume, which never dispatches again') -Evidence @("pending approval: $envName", $review) -RunId $RunId)
            }
            Start-ReleaseSleep -Seconds ([double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'pollQueuedSec' -Default 120))
            continue
        }
        elseif ($approvalSince) {
            Write-ReleaseLog -Ctx $Ctx -Event 'approval' -Detail "run $RunId is no longer awaiting approval after $(Format-ReleaseDuration (($now - $approvalSince).TotalSeconds))" -RunId $RunId
            $approvalSince = $null; $lastProgress = $now
        }

        # Stall thresholds: queued uses its own timeout; a running step uses its own p95-derived one.
        $np = if ($run.status -ne 'in_progress' -or -not $cur -or $cur.JobStatus -ne 'in_progress') {
            [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'queuedNoProgressSec' -Default 900) * $Ctx.BudgetScale
        }
        else { Get-ReleaseStepNoProgressSec -Ctx $Ctx -Workflow $Workflow -Job $cur.JobName -StepName $cur.StepName -DefaultSec $budget.NoProgressSec }

        # Level-2 progress.
        if ($Ctx.ProgressEnabled) {
            if ($cur -and $cur.StepName) {
                $stepElapsed = if ($cur.StepStarted) { ($now - $cur.StepStarted).TotalSeconds } else { 0 }
                $st = Get-ReleaseStat -Ctx $Ctx -Workflow $Workflow -Job $cur.JobName -Step $cur.StepName
                $usual = if ($st -and $st.ContainsKey('p50')) { " (usual $(Format-ReleaseDuration $st['p50']))" } else { '' }
                $status = "$($cur.StepName) - $(Format-ReleaseDuration $stepElapsed)$usual"
                if ($idle -gt 0.75 * $np) { $status = "$([char]0x26A0) no progress for $(Format-ReleaseDuration $idle) (threshold $(Format-ReleaseDuration $np))" }
                $pct = if ($cur.Total -gt 0) { [int](100 * $cur.Done / $cur.Total) } else { 0 }
                Update-ReleaseProgress -Ctx $Ctx -Level 2 -Activity $cur.JobName -Status $status -CurrentOperation $runUrl -PercentComplete $pct
            }
            else {
                Update-ReleaseProgress -Ctx $Ctx -Level 2 -Activity $Workflow -Status "$($run.status) ($(Format-ReleaseDuration $elapsed))" -CurrentOperation $runUrl
            }
            Update-ReleaseOverallProgress -Ctx $Ctx -CurrentElapsedSec $elapsed
        }

        if ($idle -gt 0.75 * $np -and -not $warned) {
            $where = if ($cur -and $cur.StepName) { "'$($cur.JobName)' / '$($cur.StepName)'" } else { "status $($run.status)" }
            Write-ReleaseLog -Ctx $Ctx -Event 'stall-suspected' -Detail ("run {0}: no progress for {1} at {2} (threshold {3})" -f $RunId, (Format-ReleaseDuration $idle), $where, (Format-ReleaseDuration $np)) -RunId $RunId -Warn
            $warned = $true
        }

        # Hard budget: Stalled, whatever the progress signals say (§5.1).
        if ($elapsed -gt $hardSec) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Stalled -Goal "Watch $Workflow run $RunId" `
                    -Problem ("Run {0} passed its hard budget of {1} (2 x p95, floor) and is still {2}{3}." -f $RunId, (Format-ReleaseDuration $hardSec), $run.status, $(if ($cur) { " at '$($cur.JobName)' / '$($cur.StepName)'" } else { '' })) `
                    -NextSteps @("Inspect it: $runUrl", 'The run keeps going; re-attach with -Resume, which never dispatches again') -RunId $RunId)
        }

        if ($idle -gt $np) {
            $class = Get-ReleaseStallClass -Run $run -Current $cur -Policy $Policy
            $where = if ($cur -and $cur.StepName) { "'$($cur.JobName)' / '$($cur.StepName)'" } else { "status $($run.status)" }
            Write-ReleaseLog -Ctx $Ctx -Event 'stall' -Detail "run $RunId classified $class after $(Format-ReleaseDuration $idle) without progress at $where" -RunId $RunId -Class 'Stalled' -Warn
            switch ($class) {
                'S1' {
                    $org = Get-ReleaseOrgRunningCount -Ctx $Ctx
                    if ($org.Total -eq 0) {
                        if (-not $s1Extended) {
                            Write-ReleaseLog -Ctx $Ctx -Event 'S1' -Detail "GitHub Actions not starting jobs: 0 runs in progress across the org (lesson #388). Extending the budget once." -RunId $RunId -Warn
                            Update-ReleaseProgress -Ctx $Ctx -Level 2 -Status 'GitHub Actions not starting jobs (0 running org-wide)'
                            $s1Extended = $true; $lastProgress = $now; $hardSec += $np
                        }
                        else {
                            throw (New-ReleaseStop -Ctx $Ctx -Class Stalled -Goal "Watch $Workflow run $RunId" -Problem "Run $RunId stayed queued and 0 jobs are running anywhere in the org: a GitHub platform or runner outage." `
                                    -NextSteps @('Check https://www.githubstatus.com and deploy/azure/runbooks/github-outage.md', 'Re-run with -Resume once Actions recovers; the queued run is adopted') -Evidence @("org running count: 0", $runUrl) -RunId $RunId)
                        }
                    }
                    else {
                        $blocker = Get-ReleaseQueuedBlocker -Ctx $Ctx -Workflow $Workflow -RunId $RunId
                        $msg = if ($blocker) { "queued behind $blocker" } else { "queued while $($org.Total) run(s) are in progress elsewhere ($($org.PerRepo -join ', ')): runner capacity" }
                        Write-ReleaseLog -Ctx $Ctx -Event 'S1' -Detail "concurrency wait: $msg; waiting within the hard budget" -RunId $RunId
                        Update-ReleaseProgress -Ctx $Ctx -Level 2 -Status "Queued: $msg"
                        $lastProgress = $now
                    }
                }
                'S2' {
                    if ($stallAttempts -ge $maxStall) {
                        throw (New-ReleaseStop -Ctx $Ctx -Class Stalled -Goal "Watch $Workflow run $RunId" -Problem "Run $RunId hung at $where again after $stallAttempts restart(s)." `
                                -NextSteps @("Inspect it: $runUrl", 'Suggest a timeout-minutes on the hung job to its owner', 'Re-run with -Resume after fixing the cause') -RunId $RunId -RowId 'C6/B5')
                    }
                    $stallAttempts++
                    if ($StepState) { $StepState['stallAttempts'] = $stallAttempts; Save-ReleaseState -Ctx $Ctx }
                    Write-ReleaseLog -Ctx $Ctx -Event 'S2' -Detail "hung step in an idempotent workflow: cancelling run $RunId and re-running its failed jobs (restart $stallAttempts/$maxStall)" -RunId $RunId -Attempt $stallAttempts -Warn
                    $null = Stop-ReleaseRun -Ctx $Ctx -RunId $RunId
                    $null = Invoke-ReleaseRerunFailed -Ctx $Ctx -RunId $RunId
                    $lastProgress = Get-ReleaseUtcNow; $lastSig = $null; $start = $lastProgress; $lastPoll = $null
                }
                'S3' {
                    if ((Test-ReleaseStagingCancelAllowed -Current $cur) -and $stallAttempts -lt 1) {
                        $stallAttempts++
                        if ($StepState) { $StepState['stallAttempts'] = $stallAttempts; Save-ReleaseState -Ctx $Ctx }
                        Write-ReleaseLog -Ctx $Ctx -Event 'S3' -Detail "staging deploy hung at $where, before the traffic steps: cancelling and re-running once" -RunId $RunId -Warn
                        $null = Stop-ReleaseRun -Ctx $Ctx -RunId $RunId
                        $null = Invoke-ReleaseRerunFailed -Ctx $Ctx -RunId $RunId
                        $lastProgress = Get-ReleaseUtcNow; $lastSig = $null; $start = $lastProgress; $lastPoll = $null
                    }
                    else {
                        $jobTimeout = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'stagingJobTimeoutSec' -Default 1800)
                        $jobEnd = if ($cur -and $cur.JobStarted) { $cur.JobStarted.AddSeconds($jobTimeout + 300) } else { $now.AddSeconds($jobTimeout) }
                        # Once per stall: the same line every no-progress period until the job times out was log spam.
                        if (-not $s3Logged) {
                            Write-ReleaseLog -Ctx $Ctx -Event 'S3' -Detail ("staging deploy hung at {0}: NOT cancelling (during/after the traffic steps, or already restarted). Waiting for the job's own timeout-minutes, until {1:HH:mm}Z. The workflow keeps the prior revision serving on failure." -f $where, $jobEnd) -RunId $RunId -Warn
                            $s3Logged = $true
                        }
                        $hardSec = [math]::Max($hardSec, ($jobEnd - $start).TotalSeconds)
                        $lastProgress = $now
                    }
                }
                'S4' {
                    $jobTimeout = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'prodDeployJobTimeoutSec' -Default 2700)
                    $jobEnd = if ($cur -and $cur.JobStarted) { $cur.JobStarted.AddSeconds($jobTimeout + 300) } else { $now.AddSeconds($jobTimeout) }
                    $inRetire = $cur -and (Test-ReleaseJobName -Actual $cur.JobName -Expected 'retire-previous-revision')
                    $msg = if ($inRetire) {
                        "the soak job looks hung at $where. Cancelling retire-previous-revision is safe (it leaves the previous revision active) but is NEVER automatic: gh run cancel $RunId -R $($Ctx.Repo)"
                    }
                    else { "PROD DEPLOY LOOKS HUNG at $where. NOT cancelling: never cancel during the Bicep apply or the traffic shift (guide §6). Watching until the job's own 45-minute timeout." }
                    if (-not $s4Alerted) { Write-Warning "Deploy-TaxEditorRelease: $msg  $runUrl"; $s4Alerted = $true }
                    Write-ReleaseLog -Ctx $Ctx -Event 'S4' -Detail $msg -RunId $RunId -Class 'Stalled'
                    $hardSec = [math]::Max($hardSec, ($jobEnd - $start).TotalSeconds)
                    $lastProgress = $now
                }
                'S5' {
                    $state = Get-ReleaseRevisionStateText -Ctx $Ctx -Workflow $Workflow
                    Write-ReleaseLog -Ctx $Ctx -Event 'S5' -Detail "readiness wait at $where; the workflow's warm gate owns it. Revision state: $state" -RunId $RunId -Warn
                    $lastProgress = $now
                }
            }
        }

        $interval = if ($run.status -ne 'in_progress') { [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'pollQueuedSec' -Default 120) }
        elseif ($cur -and $cur.StepName -and (Test-ReleaseLongStep -Ctx $Ctx -StepName $cur.StepName)) { [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'pollLongWaitSec' -Default 60) }
        else { $active }
        Start-ReleaseSleep -Seconds $interval
    }
}

function Test-ReleaseLongStep {
    # Known long steps that are not stalls (T3, the /readyz warm gate, the soak): polled every 60 s.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [string]$StepName)
    $over = Get-ReleasePolicyValue -Ctx $Ctx -Name 'stepNoProgressOverrides' -Default @{}
    foreach ($k in $over.Keys) { if ($StepName.StartsWith($k)) { return $true } }
    return $false
}

function Get-ReleaseRevisionStateText {
    # S5: the newest revision's provisioning and running state, for the stall message. Read-only; best effort.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [string]$Workflow)
    $app = if ($Workflow -eq 'deploy-staging.yml') { $Ctx.Facts.StagingApp } else { $Ctx.Facts.ProdApp }
    try {
        $revs = Get-ReleaseRevisions -Ctx $Ctx -App $app
        $r = $revs | Where-Object Active | Sort-Object CreatedAt -Descending | Select-Object -First 1   # t/1780: the list now holds retired revisions too; the stall message is about the live ones
        if ($r) { return "$($r.Name): provisioning=$($r.Provisioning) running=$($r.RunningState) traffic=$($r.TrafficWeight)%" }
        return 'no revisions listed'
    }
    catch { return "unreadable ($($_.Exception.Message))" }
}
