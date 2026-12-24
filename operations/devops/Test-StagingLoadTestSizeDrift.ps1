# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    t/2964: warn-only staging load-test-size drift check for health-monitor.yml's
    staging-load-test-size-drift job.

    stagingLoadTestSize=true sizes staging like prod (prodCpu/prodMemory, maxReplicas 3) and
    ordinary deploy-staging runs never apply Bicep, so the oversize persists until the next prod
    Bicep apply (t/4203 SO C2). This script decides, against live Azure, whether staging is above
    its ordinary footprint.

    The t/2964 fix: the check's threshold was a hard-coded "cpu > 0.25" — the PRE-t/520 staging
    baseline. t/520 (PI-approved 2026-11-24) raised stagingCpu to 0.5, so the check false-alarmed
    on healthy ordinary staging (issue #5477). The threshold is now the DECLARED baseline, read from
    deploy/azure/main.bicep (var stagingCpu) at run time, so it tracks the template instead of
    drifting away from it.

    FAIL CLOSED per input: an unreadable live cpu (az failure) or an absent/non-literal Bicep var
    yields Determinable=$false, which the workflow maps to 'unknown' and skips BOTH the open/escalate
    step and the auto-close step (t/4203 SO C2b tri-state) — never a false "not drifted".
#>

<#
.SYNOPSIS
    Pure predicate: is the live staging cpu above the declared ordinary baseline? No Azure calls —
    the orchestrator below does the live query and the Bicep read and passes the results in.
    An empty/non-numeric live cpu OR an empty/non-numeric baseline means "could not determine"
    (Determinable=$false), reported as its own outcome, never silently read as a pass.
#>
function Get-StagingLoadTestSizeDriftVerdict {
    param(
        [string]$LiveCpu,
        [string]$BaselineCpu
    )
    $live = $null
    $baseline = $null
    if (-not [string]::IsNullOrWhiteSpace($LiveCpu)) {
        try { $live = [double]$LiveCpu } catch { $live = $null }
    }
    if (-not [string]::IsNullOrWhiteSpace($BaselineCpu)) {
        try { $baseline = [double]$BaselineCpu } catch { $baseline = $null }
    }
    $liveIsValid = $null -ne $live -and -not [double]::IsNaN($live) -and -not [double]::IsInfinity($live) -and $live -gt 0
    $baselineIsValid = $null -ne $baseline -and -not [double]::IsNaN($baseline) -and -not [double]::IsInfinity($baseline) -and $baseline -gt 0
    if (-not $liveIsValid -or -not $baselineIsValid) {
        return [PSCustomObject]@{
            Determinable = $false
            Drifted      = $false
            LiveCpu      = $LiveCpu
            BaselineCpu  = $BaselineCpu
            Message      = "Could not determine staging size drift: both CPU values must be finite and above zero (live cpu='$LiveCpu', baseline cpu='$BaselineCpu') — UNKNOWN, not a confirmed pass."
        }
    }
    $drifted = ($live -gt $baseline)
    $msg = if ($drifted) {
        "Staging cpu=$live exceeds the declared ordinary baseline ($baseline) — load-test sizing (stagingLoadTestSize=true) is left on, or staging is oversized."
    } else {
        "Staging cpu=$live is at or below the declared ordinary baseline ($baseline)."
    }
    return [PSCustomObject]@{
        Determinable = $true
        Drifted      = $drifted
        LiveCpu      = $LiveCpu
        BaselineCpu  = $BaselineCpu
        Message      = $msg
    }
}

<#
.SYNOPSIS
    Pure: extract the declared ordinary staging cpu from Bicep text (`var stagingCpu = '0.5'`).
    Returns $null when the var is absent or is not a plain string literal (e.g. an expression or a
    commented-out line) — the caller fails closed on $null.
#>
function Get-DeclaredStagingBaselineCpu {
    param([string]$BicepText)
    if ([string]::IsNullOrWhiteSpace($BicepText)) { return $null }
    $m = [regex]::Match($BicepText, "(?m)^\s*var\s+stagingCpu\s*=\s*'([^']*)'\s*$")
    if ($m.Success) { return $m.Groups[1].Value }
    return $null
}

function Test-StagingLoadTestSizeDrift {
    param(
        [string]$StagingApp = 'taxonomy-editor-staging',
        [Parameter(Mandatory)][string]$ResourceGroup,
        [string]$BicepPath = 'deploy/azure/main.bicep'
    )
    # Declared baseline (fail closed: absent/non-literal var -> undeterminable + WARN).
    $baselineCpu = $null
    if (Test-Path -LiteralPath $BicepPath) {
        $baselineCpu = Get-DeclaredStagingBaselineCpu -BicepText (Get-Content -Raw -LiteralPath $BicepPath)
    }
    if ($null -eq $baselineCpu) {
        Write-Warning "t/2964: could not read 'var stagingCpu' from '$BicepPath' — staging size drift UNKNOWN (fail closed)."
    }
    # Live query: same shape the inline check used; an az failure or empty stdout leaves $Info null
    # -> undeterminable (the t/4203 SO C2b tri-state keeps 'unknown' from reading as a pass).
    $Info = $null
    try {
        $json = az containerapp show --name $StagingApp -g $ResourceGroup `
            --query '{cpu:properties.template.containers[0].resources.cpu,maxReplicas:properties.template.scale.maxReplicas}' `
            -o json 2>$null
        if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace([string]$json)) {
            $Info = $json | ConvertFrom-Json
        }
    } catch { $Info = $null }
    if ($null -eq $Info) {
        Write-Warning "t/2964: az containerapp show for '$StagingApp' returned nothing — staging size drift UNKNOWN (fail closed)."
    }
    $liveCpu = if ($null -ne $Info) { [string]$Info.cpu } else { '' }
    $maxReplicas = if ($null -ne $Info) { [string]$Info.maxReplicas } else { '' }
    $verdict = Get-StagingLoadTestSizeDriftVerdict -LiveCpu $liveCpu -BaselineCpu ([string]$baselineCpu)
    # t/2964 review (p/584#12): every undeterminable verdict gets a WARN naming the reason, including the
    # malformed-non-numeric-CPU path (az returned JSON, but cpu is not a number) that no cause-WARN above covers.
    if (-not $verdict.Determinable) {
        Write-Warning "t/2964: staging size drift UNDETERMINABLE: $($verdict.Message) — the open/escalate and auto-close steps are both skipped (fail closed)."
    }
    return [PSCustomObject]@{
        Determinable = $verdict.Determinable
        Drifted      = $verdict.Drifted
        LiveCpu      = $liveCpu
        BaselineCpu  = [string]$baselineCpu
        MaxReplicas  = $maxReplicas
        Message      = $verdict.Message
    }
}

function Get-StagingLoadTestSizeDriftWorkflowActions {
    param([Parameter(Mandatory)]$Verdict)
    $drifted = if (-not $Verdict.Determinable) { 'unknown' } elseif ($Verdict.Drifted) { 'true' } else { 'false' }
    return [PSCustomObject]@{
        Drifted        = $drifted
        OpenOrEscalate = ($drifted -eq 'true')
        AutoClose      = ($drifted -eq 'false')
    }
}
