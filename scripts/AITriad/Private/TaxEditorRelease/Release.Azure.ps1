# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Deploy-TaxEditorRelease: Azure READS (revisions, app config, token expiry) and the app's HTTP probes.
# The cmdlet makes no Azure write in normal operation (prompt §2.1). Dot-sourced by AITriad.psm1.

function Assert-ReleaseAzToken {
    <#
    .SYNOPSIS
        L2: checked before each Azure read. A run with a soak lasts 45+ minutes and the token can't be
        refreshed non-interactively, so warn at the policy margin and stop once it has expired.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx)
    $now = Get-ReleaseUtcNow
    if ($Ctx.AzTokenExpiresOn -and ($Ctx.AzTokenExpiresOn - $now).TotalMinutes -gt 15) { return }
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name az -Arguments @('account', 'get-access-token', '--query', 'expiresOn', '-o', 'tsv', '--only-show-errors') -Idempotent -Timeout ([timespan]::FromSeconds(60))
    if ($x.ExitCode -ne 0 -or -not $x.StdOut.Trim()) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Read Azure state' -Problem "az has no usable token: $(Get-ReleaseRedactedText $x.StdErr.Trim())" `
                -NextSteps @('Run: az login', 'Then re-run with -Resume') -RowId 'L2')
    }
    $exp = [datetime]::MinValue
    if (-not [datetime]::TryParse($x.StdOut.Trim(), [ref]$exp)) {
        Write-ReleaseLog -Ctx $Ctx -Event 'az-token' -Detail "could not parse az token expiry '$($x.StdOut.Trim())'; assuming it is valid now" -Warn
        $Ctx.AzTokenExpiresOn = $now.AddMinutes(10); return
    }
    $exp = $exp.ToUniversalTime()
    $Ctx.AzTokenExpiresOn = $exp
    $margin = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'azTokenWarnMinutes' -Default 5)
    if ($exp -le $now) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Read Azure state' -Problem ("The az token expired at {0:HH:mm}Z." -f $exp) `
                -NextSteps @('Run: az login', 'Then re-run with -Resume (remote runs keep going)') -RowId 'L2')
    }
    if (($exp - $now).TotalMinutes -lt $margin) {
        Write-ReleaseLog -Ctx $Ctx -Event 'az-token' -Detail ("the az token expires at {0:HH:mm}Z (in {1}); it can't be refreshed non-interactively. Run az login in another shell." -f $exp, (Format-ReleaseDuration ($exp - $now).TotalSeconds)) -Warn
    }
}

function Invoke-ReleaseAzJson {
    # One az read returning parsed JSON. stderr is never parsed (lesson #336: extension warnings).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string[]]$Arguments, [string]$Goal = 'Read Azure state')
    Assert-ReleaseAzToken -Ctx $Ctx
    $x = Invoke-ReleaseCommand -Ctx $Ctx -Name az -Arguments ($Arguments + @('-o', 'json', '--only-show-errors')) -Idempotent -Timeout ([timespan]::FromSeconds(120))
    if ($x.ExitCode -ne 0 -or $x.TimedOut) {
        throw (New-ReleaseStop -Ctx $Ctx -Class $(if ($x.TimedOut) { 'Transient' } else { 'Precondition' }) -Goal $Goal `
                -Problem "az $($Arguments[0..2] -join ' ') failed (exit $($x.ExitCode)): $(Get-ReleaseRedactedText $x.StdErr.Trim())" `
                -NextSteps @('Check az account show (subscription) and az login', 'Re-run with -Resume'))
    }
    try { return ($x.StdOut | ConvertFrom-Json -Depth 64 -ErrorAction Stop) }
    catch {
        throw (New-ReleaseStop -Ctx $Ctx -Class Unknown -Goal $Goal -Problem "az returned output that is not JSON: $($_.Exception.Message)" -NextSteps @('Re-run with -Verbose and read the run log'))
    }
}

function Get-ReleaseRevisions {
    # Revisions of one app with traffic, running and provisioning state (the fields Get-TaxEditorRevision reads,
    # read through the seam so the call has a timeout). ALL revisions, inactive ones too (t/1780): the release retires the previous
    # revision after the soak, and that retired revision is exactly the rollback target (Invoke-GatedRollback.ps1 reactivates it).
    # `az containerapp revision list` without --all lists only the active ones. A caller that wants the serving set filters on
    # TrafficWeight or Active.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$App)
    $raw = Invoke-ReleaseAzJson -Ctx $Ctx -Arguments @('containerapp', 'revision', 'list', '--all', '-n', $App, '-g', $Ctx.Facts.ResourceGroup) -Goal "List revisions of $App"
    return @(foreach ($r in @($raw)) {
            $p = $r.properties
            [pscustomobject]@{
                Name          = $r.name
                TrafficWeight = if ($p.PSObject.Properties['trafficWeight']) { [int]$p.trafficWeight } else { 0 }
                Active        = if ($p.PSObject.Properties['active']) { [bool]$p.active } else { $false }
                RunningState  = if ($p.PSObject.Properties['runningState']) { $p.runningState } else { 'Unknown' }
                Provisioning  = if ($p.PSObject.Properties['provisioningState']) { $p.provisioningState } else { 'Unknown' }
                CreatedAt     = if ($p.PSObject.Properties['createdTime']) { (ConvertTo-ReleaseUtc $p.createdTime) } else { [datetime]::MinValue }
                Image         = if ($p.PSObject.Properties['template'] -and $p.template.containers) { @($p.template.containers)[0].image } else { '' }
            }
        })
}

function Get-ReleaseAppTemplateSummary {
    # P12: image, cpu and memory of an app's template (a prod apply rewrites staging's).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$App)
    $raw = Invoke-ReleaseAzJson -Ctx $Ctx -Arguments @('containerapp', 'show', '-n', $App, '-g', $Ctx.Facts.ResourceGroup) -Goal "Read $App's template"
    $c = @($raw.properties.template.containers)[0]
    [pscustomobject]@{ Image = [string]$c.image; Cpu = [string]$c.resources.cpu; Memory = [string]$c.resources.memory }
}

function Get-ReleaseHealth {
    <#
    .SYNOPSIS
        /health with cold-start retries (T5): returns @{StatusCode; BuildSha; Status; Attempts}. The
        deployed SHA is read here, never from `gh run view --json headSha` (the dispatch branch tip).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$BaseUrl, [int]$MaxAttempts = 0)
    if ($MaxAttempts -le 0) { $MaxAttempts = [int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'healthMaxAttempts' -Default 6) }
    $backoff = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'healthRetrySec' -Default 10)
    $last = $null
    for ($i = 1; $i -le $MaxAttempts; $i++) {
        $r = Invoke-ReleaseHttp -Uri "$BaseUrl/health" -TimeoutSec ([int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'httpTimeoutSec' -Default 30))
        $Ctx.ExternalCallCount++
        $sha = $null; $status = $null
        if ($r.StatusCode -eq 200 -and $r.Content) {
            try { $j = $r.Content | ConvertFrom-Json -ErrorAction Stop; $sha = [string]$j.buildSha; $status = [string]$j.status } catch { $sha = $null }
        }
        $last = [pscustomobject]@{ StatusCode = $r.StatusCode; BuildSha = $sha; Status = $status; Attempts = $i; Error = $r.Error }
        if ($sha) { return $last }
        Write-ReleaseLog -Ctx $Ctx -Event 'health' -Detail "$BaseUrl/health -> $($r.StatusCode) $($r.Error) (attempt $i/$MaxAttempts; cold start tolerance, T5)" -Quiet:($i -lt $MaxAttempts)
        Update-ReleaseProgress -Ctx $Ctx -Level 2 -Status "health: $($r.StatusCode) (attempt $i/$MaxAttempts)"
        if ($i -lt $MaxAttempts) { Start-ReleaseSleep -Seconds ($backoff * $i) }
    }
    return $last
}

function Get-ReleaseReadyz {
    # /readyz must return 200 with status ready. Polled with backoff; returns the last reading.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$BaseUrl, [int]$MaxAttempts = 0)
    if ($MaxAttempts -le 0) { $MaxAttempts = [int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'readyzMaxAttempts' -Default 30) }
    $interval = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'readyzRetrySec' -Default 10)
    $last = $null; $lastSig = $null
    for ($i = 1; $i -le $MaxAttempts; $i++) {
        $r = Invoke-ReleaseHttp -Uri "$BaseUrl/readyz" -TimeoutSec ([int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'httpTimeoutSec' -Default 30))
        $Ctx.ExternalCallCount++
        $status = $null
        try { if ($r.Content) { $status = [string]($r.Content | ConvertFrom-Json -ErrorAction Stop).status } } catch { $status = $null }
        $last = [pscustomobject]@{ StatusCode = $r.StatusCode; Status = $status; Attempts = $i }
        if ($r.StatusCode -eq 200 -and $status -eq 'ready') { return $last }
        if ($status -eq 'failed') { return $last }   # a definitive failure: stop polling
        $sig = "$($r.StatusCode)|$status"
        if ($sig -ne $lastSig) { Write-ReleaseLog -Ctx $Ctx -Event 'readyz' -Detail "$BaseUrl/readyz -> $($r.StatusCode) $status (attempt $i/$MaxAttempts)"; $lastSig = $sig }
        Update-ReleaseProgress -Ctx $Ctx -Level 2 -Status "readyz: $($r.StatusCode) $(if ($status) { $status } else { 'not ready' }) (attempt $i/$MaxAttempts)"
        if ($i -lt $MaxAttempts) { Start-ReleaseSleep -Seconds $interval }
    }
    return $last
}

function Invoke-ReleaseSmoke {
    # The mockable wrapper around Invoke-TaxEditorSmokeTest (its Write-Host output is suppressed unless -Verbose).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$BaseUrl)
    $attempts = [int](Get-ReleasePolicyValue -Ctx $Ctx -Name 'smokeHealthMaxAttempts' -Default 12)
    if ($Ctx.VerboseExternal) {
        return (Invoke-TaxEditorSmokeTest -BaseUrl $BaseUrl -AssertDataPresence -HealthMaxAttempts $attempts)
    }
    return (Invoke-TaxEditorSmokeTest -BaseUrl $BaseUrl -AssertDataPresence -HealthMaxAttempts $attempts 6>$null)
}
