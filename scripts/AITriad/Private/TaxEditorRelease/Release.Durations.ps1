# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Deploy-TaxEditorRelease -RefreshDurations: re-measures p50/p95 for every workflow run, job and step from
# successful runs (prompt §1.1) and rewrites release-step-durations.json. The hand-maintained `policy`
# section and each step's floorSec/noProgressSec are preserved. Dot-sourced by AITriad.psm1.

function Get-ReleasePercentile {
    # Nearest-rank percentile; $null for an empty set (the empty-result arm, lesson #426).
    [CmdletBinding()]
    param([double[]]$Values = @(), [Parameter(Mandatory)][double]$Percent)
    $v = @($Values | Where-Object { $_ -ge 0 } | Sort-Object)
    if ($v.Count -eq 0) { return $null }
    $rank = [math]::Ceiling(($Percent / 100.0) * $v.Count)
    return [double]$v[[math]::Max(0, [int]$rank - 1)]
}

function ConvertTo-ReleaseStat {
    [CmdletBinding()]
    param([double[]]$Values = @())
    $p50 = Get-ReleasePercentile -Values $Values -Percent 50
    if ($null -eq $p50) { return $null }
    [ordered]@{ p50 = [math]::Round($p50); p95 = [math]::Round((Get-ReleasePercentile -Values $Values -Percent 95)); n = @($Values).Count }
}

function Get-ReleaseRunDurationSample {
    <#
    .SYNOPSIS
        Pure: from runs and their jobs, collects run, queue, job and step durations in seconds.
    .PARAMETER Samples
        Array of @{ Run = <run object>; Jobs = <jobs array> }.
    #>
    [CmdletBinding()]
    param([object[]]$Samples = @())
    $run = [System.Collections.Generic.List[double]]::new()
    $queue = [System.Collections.Generic.List[double]]::new()
    $jobs = @{}
    foreach ($s in $Samples) {
        $r = $s.Run
        $startProp = if ($r.PSObject.Properties['run_started_at'] -and $r.run_started_at) { $r.run_started_at } else { $r.created_at }
        if ($r.updated_at -and $startProp) { $run.Add(((ConvertTo-ReleaseUtc $r.updated_at) - (ConvertTo-ReleaseUtc $startProp)).TotalSeconds) }
        $firstJob = @($s.Jobs | Where-Object { $_.started_at } | Sort-Object started_at | Select-Object -First 1)
        if ($firstJob.Count -gt 0 -and $r.created_at) { $queue.Add(((ConvertTo-ReleaseUtc $firstJob[0].started_at) - (ConvertTo-ReleaseUtc $r.created_at)).TotalSeconds) }
        foreach ($j in @($s.Jobs)) {
            if ($j.conclusion -ne 'success' -or -not $j.started_at -or -not $j.completed_at) { continue }
            $name = ($j.name -replace ' \(.*\)$', '')   # C5: fold matrix suffixes
            if (-not $jobs.ContainsKey($name)) { $jobs[$name] = @{ d = [System.Collections.Generic.List[double]]::new(); steps = @{} } }
            $jobs[$name].d.Add(((ConvertTo-ReleaseUtc $j.completed_at) - (ConvertTo-ReleaseUtc $j.started_at)).TotalSeconds)
            foreach ($st in @($j.steps)) {
                if (-not $st -or $st.conclusion -ne 'success' -or -not $st.started_at -or -not $st.completed_at) { continue }
                if (-not $jobs[$name].steps.ContainsKey($st.name)) { $jobs[$name].steps[$st.name] = [System.Collections.Generic.List[double]]::new() }
                $jobs[$name].steps[$st.name].Add(((ConvertTo-ReleaseUtc $st.completed_at) - (ConvertTo-ReleaseUtc $st.started_at)).TotalSeconds)
            }
        }
    }
    $out = [ordered]@{ run = (ConvertTo-ReleaseStat -Values $run.ToArray()); queue = (ConvertTo-ReleaseStat -Values $queue.ToArray()); jobs = [ordered]@{} }
    foreach ($jn in ($jobs.Keys | Sort-Object)) {
        $jo = ConvertTo-ReleaseStat -Values $jobs[$jn].d.ToArray()
        $steps = [ordered]@{}
        foreach ($sn in ($jobs[$jn].steps.Keys | Sort-Object)) {
            $ss = ConvertTo-ReleaseStat -Values $jobs[$jn].steps[$sn].ToArray()
            # Only long steps are worth a stall budget; short ones fall back to the job default.
            if ($ss -and $ss.p95 -ge 20) { $steps[$sn] = $ss }
        }
        if ($jo) { $jo['steps'] = $steps; $out.jobs[$jn] = $jo }
    }
    return $out
}

function Update-ReleaseStepDuration {
    <#
    .SYNOPSIS
        Re-measures the durations file from live run history. Read-only on GitHub.
    #>
    [CmdletBinding(SupportsShouldProcess)]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Path, [int]$SampleSize = 40)
    $existing = if (Test-Path -LiteralPath $Path) { Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json -AsHashtable } else { @{} }
    $workflows = [ordered]@{}
    foreach ($wf in @('ci.yml', 'container.yml', 'deploy-staging.yml', 'deploy-azure.yml')) {
        $runs = @(Get-ReleaseWorkflowRuns -Ctx $Ctx -Workflow $wf -Status 'success' -PerPage 100)
        if ($wf -eq 'ci.yml') { $runs = @($runs | Where-Object { Test-ReleaseTrustedEvent -Event $_.event -HeadBranch $_.head_branch }) }
        if ($wf -eq 'deploy-azure.yml') {
            # Only runs with today's job shape (pin-digest and the soak landed ~2026-11-24): older runs skew the soak.
            $cut = Get-ReleasePolicyValue -Ctx $Ctx -Name 'prodDurationsSince' -Default '2026-11-24T00:00:00Z'
            $runs = @($runs | Where-Object { (ConvertTo-ReleaseUtc $_.created_at) -ge (ConvertTo-ReleaseUtc $cut) })
        }
        $runs = @($runs | Select-Object -First $SampleSize)
        $samples = @(foreach ($r in $runs) {
                Write-Progress -Id 3 -Activity 'Refreshing release-step-durations.json' -Status "$wf run $($r.id)"
                @{ Run = $r; Jobs = (Get-ReleaseRunJobs -Ctx $Ctx -RunId $r.id) }
            })
        $workflows[$wf] = Get-ReleaseRunDurationSample -Samples $samples
        $workflows[$wf]['sampledRuns'] = $samples.Count
    }
    Write-Progress -Id 3 -Activity 'Refreshing release-step-durations.json' -Completed

    # Level-1 step weights from the measured workflows; floors and no-progress values are policy and kept.
    $old = if ($existing.ContainsKey('steps')) { $existing['steps'] } else { @{} }
    $stat = { param($wf, $job) if ($job) { $workflows[$wf].jobs[$job] } else { $workflows[$wf].run } }
    $sumJobs = { param($wf, [string[]]$names)
        $p50 = 0; $p95 = 0
        foreach ($n in $names) { $s = $workflows[$wf].jobs[$n]; if ($s) { $p50 += $s.p50; $p95 += $s.p95 } }
        [ordered]@{ p50 = $p50; p95 = $p95 } }
    $measured = [ordered]@{
        ci            = (& $stat 'ci.yml' $null)
        image         = (& $stat 'container.yml' $null)
        staging       = (& $stat 'deploy-staging.yml' $null)
        prod          = (& $sumJobs 'deploy-azure.yml' @('preflight', 'pin-digest', 'deploy'))
        soak          = (& $sumJobs 'deploy-azure.yml' @('retire-previous-revision', 'tag-known-good'))
    }
    $steps = [ordered]@{}
    foreach ($k in @('preflight', 'prs', 'resolve', 'ci', 'image', 'staging', 'verify', 'prodpreflight', 'prod', 'soak', 'after')) {
        $e = [ordered]@{}
        if ($old.ContainsKey($k)) { foreach ($kk in $old[$k].Keys) { $e[$kk] = $old[$k][$kk] } }
        if ($measured.Contains($k) -and $measured[$k]) { $e['p50'] = $measured[$k]['p50']; $e['p95'] = $measured[$k]['p95'] }
        $steps[$k] = $e
    }
    $doc = [ordered]@{
        '$comment'  = 'Generated by Deploy-TaxEditorRelease -RefreshDurations from successful runs (seconds). Edit only the policy section and each step''s floorSec/noProgressSec by hand; the rest is overwritten.'
        generatedAt = (Get-ReleaseUtcNow).ToString('o')
        repo        = $Ctx.Repo
        policy      = if ($existing.ContainsKey('policy')) { $existing['policy'] } else { [ordered]@{} }
        steps       = $steps
        workflows   = $workflows
    }
    if ($PSCmdlet.ShouldProcess($Path, 'Rewrite the release durations file')) {
        Set-Content -LiteralPath $Path -Value ($doc | ConvertTo-Json -Depth 12) -Encoding utf8
    }
    return $doc
}
