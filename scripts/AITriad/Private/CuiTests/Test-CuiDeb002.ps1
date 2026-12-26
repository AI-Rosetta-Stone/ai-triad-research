# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Test-CuiDeb002 {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$BaseUrl,
        [Parameter()][int]$TimeoutSec = 15,
        [Parameter()][hashtable]$AuthHeaders = @{}
    )

    Set-StrictMode -Version Latest
    $Sw = [System.Diagnostics.Stopwatch]::StartNew()
    $Checks = [System.Collections.Generic.List[PSObject]]::new()
    $BaseUrl = $BaseUrl.TrimEnd('/')

    $SkipReason = Get-CuiAITopicSkipReason -BaseUrl $BaseUrl -TimeoutSec $TimeoutSec   # it writes, so on the AI topic's site only (t/3391)
    if ($SkipReason) {
        return (New-CuiTestResult -CuiId 'CUI-DEB-002' -Domain 'Debate' -Priority 'P0' -DurationMs $Sw.ElapsedMilliseconds -ErrorMessage $SkipReason -Skipped)
    }

    # Check 1: Load existing debates list
    $r = Invoke-RemoteCheck -BaseUrl $BaseUrl -Path '/api/debates' -TimeoutSec $TimeoutSec
    $HasDebates = $r.Success -and $r.Body -and @($r.Body).Count -gt 0
    $Checks.Add((New-CuiCheckResult -Check 'Debates list loads' -Pass $r.Success `
        -Detail $(if ($HasDebates) { "$(@($r.Body).Count) debates" } elseif ($r.Success) { 'Empty list' } else { "Failed: $($r.Error)" }) -Ms $r.ResponseMs))

    # Check 2: Load a specific debate: one made here, so nobody's debate is saved over (t/3391)
    $NewId = "cui-turn-test-$(Get-Date -Format 'yyyyMMddHHmmss')"
    $DebateId = $null
    $MayExist = $false   # the create timed out, so the site may still have saved it
    try {
        $NewBody = @{ id = $NewId; topic = 'CUI multi-turn test — should be removed'; transcript = @() } | ConvertTo-Json -Compress
        $NewResp = Invoke-WebRequest -Uri "$BaseUrl/api/debates" -Method PUT `
            -Body $NewBody -ContentType 'application/json' -TimeoutSec $TimeoutSec `
            -UseBasicParsing -ErrorAction Stop -Headers $AuthHeaders
        if ($NewResp.StatusCode -eq 200) { $DebateId = $NewId }
    } catch {
        $MayExist = $_.Exception -is [System.OperationCanceledException]
        Write-Verbose "CUI-DEB-002: the test debate was not created: $($_.Exception.Message)"
    }

    $LoadOk = $false
    if ($DebateId) {
        $dr = Invoke-RemoteCheck -BaseUrl $BaseUrl -Path "/api/debates/$DebateId" -TimeoutSec $TimeoutSec
        $LoadOk = $dr.Success
        $Checks.Add((New-CuiCheckResult -Check 'Load specific debate' -Pass $LoadOk `
            -Detail $(if ($LoadOk) { "Loaded $DebateId" } else { "Failed: $($dr.Error)" }) -Ms $dr.ResponseMs))
    } else {
        $Checks.Add((New-CuiCheckResult -Check 'Load specific debate' -Pass $false `
            -Detail 'Create failed (may need auth), so there is no debate to load'))
    }

    # Check 3: AI generation with debate context
    $GenSw = [System.Diagnostics.Stopwatch]::StartNew()
    $GenOk = $false
    try {
        $GenBody = @{ prompt = 'In one sentence, argue for AI regulation.'; maxTokens = 100 } | ConvertTo-Json -Compress
        $GenResp = Invoke-WebRequest -Uri "$BaseUrl/api/ai/generate" -Method POST `
            -Body $GenBody -ContentType 'application/json' -TimeoutSec 60 `
            -UseBasicParsing -ErrorAction Stop -Headers $AuthHeaders
        $GenOk = $GenResp.StatusCode -eq 200
        $GenJson = $GenResp.Content | ConvertFrom-Json
        if (-not ($GenJson.PSObject.Properties['text'] -and $GenJson.text.Length -gt 0)) {
            $GenOk = $false
        }
    } catch { }
    $GenSw.Stop()
    $Checks.Add((New-CuiCheckResult -Check 'AI generation with context' -Pass $GenOk `
        -Detail $(if ($GenOk) { 'Generated' } else { 'Generation failed' }) -Ms $GenSw.ElapsedMilliseconds))

    # Check 4: Save updated debate (PUT)
    $SaveOk = $false
    if ($DebateId -and $LoadOk) {
        $SaveSw = [System.Diagnostics.Stopwatch]::StartNew()
        try {
            $SaveResp = Invoke-WebRequest -Uri "$BaseUrl/api/debates" -Method PUT `
                -Body ($dr.Body | ConvertTo-Json -Depth 20 -Compress) -ContentType 'application/json' `
                -TimeoutSec $TimeoutSec -UseBasicParsing -ErrorAction Stop -Headers $AuthHeaders
            $SaveOk = $SaveResp.StatusCode -eq 200
        } catch { }
        $SaveSw.Stop()
        $Checks.Add((New-CuiCheckResult -Check 'Save debate (PUT)' -Pass $SaveOk `
            -Detail $(if ($SaveOk) { 'Saved' } else { 'Save failed (may need auth)' }) -Ms $SaveSw.ElapsedMilliseconds))
    } else {
        $Checks.Add((New-CuiCheckResult -Check 'Save debate (PUT)' -Pass $false `
            -Detail 'Skipped — no debate loaded'))
    }

    if ($DebateId -or $MayExist) {
        try {
            $null = Invoke-WebRequest -Uri "$BaseUrl/api/debates/$NewId" -Method DELETE `
                -TimeoutSec $TimeoutSec -UseBasicParsing -ErrorAction Stop -Headers $AuthHeaders
        } catch { Write-Warning "CUI-DEB-002: the test debate $NewId could not be deleted ($($_.Exception.Message)). Delete it by hand." }
    }

    $Sw.Stop()
    New-CuiTestResult -CuiId 'CUI-DEB-002' -Domain 'Debate' -Priority 'P0' `
        -DurationMs $Sw.ElapsedMilliseconds -Details $Checks.ToArray()
}
