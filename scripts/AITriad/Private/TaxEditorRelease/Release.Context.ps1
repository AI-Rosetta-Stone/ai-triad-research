# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Deploy-TaxEditorRelease: run context, deployment facts, the durations/policy data file, the failure
# type, the state file, the lock, the JSONL run log and progress. Dot-sourced by AITriad.psm1.

$script:ReleaseExitCodes = @{
    Succeeded = 0; GateRefused = 2; Stalled = 3; RateLimited = 4; PreconditionFailed = 5; Incident = 6; Transient = 7
    RolledBack = 2; Cancelled = 1; Unknown = 1
}

# Failure class (prompt §6) -> Outcome (prompt §3).
$script:ReleaseClassOutcome = @{
    GateRefused = 'GateRefused'; Stalled = 'Stalled'; RateLimited = 'RateLimited'; Precondition = 'PreconditionFailed'
    Conflict = 'PreconditionFailed'; WorkflowBug = 'PreconditionFailed'; Incident = 'Incident'; RolledBack = 'RolledBack'
    Transient = 'Transient'; Unknown = 'Unknown'; Cancelled = 'Cancelled'
}

function New-ReleaseStop {
    <#
    .SYNOPSIS
        Builds the terminating error every release failure travels as: an ActionableError record whose
        TargetObject also carries the failure class, the step and the evidence.
    #>
    [CmdletBinding()]
    param(
        $Ctx,
        [Parameter(Mandatory)]
        [ValidateSet('Transient', 'RateLimited', 'Stalled', 'GateRefused', 'Precondition', 'Conflict', 'WorkflowBug', 'Incident', 'RolledBack', 'Unknown', 'Cancelled')]
        [string]$Class,
        [Parameter(Mandatory)][string]$Goal,
        [Parameter(Mandatory)][string]$Problem,
        [Parameter(Mandatory)][string[]]$NextSteps,
        [string]$Location,
        [string[]]$Evidence = @(),
        [Nullable[datetime]]$RetryAfter,
        [string]$RowId,
        [string]$RunId,
        [string]$OwningAgent
    )
    $step = if ($Ctx -and $Ctx.CurrentStep) { $Ctx.CurrentStep } else { 'n/a' }
    if (-not $Location) { $Location = "Deploy-TaxEditorRelease step '$step'" }
    $rec = New-ActionableError -Goal $Goal -Problem $Problem -Location $Location -NextSteps $NextSteps `
        -ErrorType "TaxEditorRelease.$Class" -AsErrorRecord
    $rec.TargetObject['ReleaseClass'] = $Class
    $rec.TargetObject['Step'] = $step
    $rec.TargetObject['Evidence'] = @($Evidence)
    $rec.TargetObject['RetryAfter'] = $RetryAfter
    $rec.TargetObject['RowId'] = $RowId
    $rec.TargetObject['RunId'] = $RunId
    $rec.TargetObject['OwningAgent'] = $OwningAgent
    return $rec
}

function Get-ReleaseStopInfo {
    # Returns the TargetObject of a release stop, or $null for any other error.
    [CmdletBinding()]
    param([Parameter(Mandatory)][System.Management.Automation.ErrorRecord]$ErrorRecord)
    $t = $ErrorRecord.TargetObject
    if ($t -is [System.Collections.IDictionary] -and $t.Contains('ReleaseClass')) { return $t }
    $inner = $ErrorRecord.Exception
    while ($inner) {
        if ($inner -is [System.Management.Automation.IContainsErrorRecord]) {
            $t2 = $inner.ErrorRecord.TargetObject
            if ($t2 -is [System.Collections.IDictionary] -and $t2.Contains('ReleaseClass')) { return $t2 }
        }
        $inner = $inner.InnerException
    }
    return $null
}

function Get-ReleaseDeploymentFacts {
    <#
    .SYNOPSIS
        Reads app names, resource group, URLs and the image repository from deployment-facts.md, the one
        place they are stated (prompt §1). Never a second hard-coded copy.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) {
        throw (New-ReleaseStop -Class Precondition -Goal 'Read the deployment facts' `
                -Problem "deployment-facts.md not found at '$Path'." -Location 'Get-ReleaseDeploymentFacts' `
                -NextSteps @('Run Deploy-TaxEditorRelease from an ai-triad-research checkout (the module imported from scripts/AITriad)', 'Or set $env:AI_TRIAD_CODE_ROOT to the checkout'))
    }
    $section = ''
    $facts = @{ Production = @{}; Staging = @{} }
    foreach ($line in (Get-Content -LiteralPath $Path)) {
        if ($line -match '^##\s+(Production|Staging)\s*$') { $section = $Matches[1]; continue }
        if ($line -match '^##\s') { $section = ''; continue }
        if ($section -and $line -match '^\|\s*([^|]+?)\s*\|\s*(.+?)\s*\|\s*$') {
            $facts[$section][$Matches[1]] = $Matches[2]
        }
    }
    function Get-FactCell([hashtable]$Table, [string]$Key) {
        if (-not $Table.ContainsKey($Key)) { return $null }
        $v = $Table[$Key]
        if ($v -match '`([^`]+)`') { return $Matches[1] }
        if ($v -match '(https://\S+)') { return $Matches[1].TrimEnd('.', ',') }
        return $v.Trim()
    }
    $image = Get-FactCell $facts.Production 'Container Image'
    $result = [pscustomobject]@{
        ProdApp         = Get-FactCell $facts.Production 'Container App'
        ResourceGroup   = Get-FactCell $facts.Production 'Resource Group'
        ProdUrl         = Get-FactCell $facts.Production 'App URL'
        StagingApp      = Get-FactCell $facts.Staging 'Container App'
        StagingRg       = Get-FactCell $facts.Staging 'Resource Group'
        StagingUrl      = Get-FactCell $facts.Staging 'App URL'
        ImageRepository = if ($image) { ($image -replace ':[^/:]+$', '') } else { $null }
    }
    foreach ($p in $result.PSObject.Properties) {
        if ([string]::IsNullOrWhiteSpace([string]$p.Value)) {
            throw (New-ReleaseStop -Class Precondition -Goal 'Read the deployment facts' `
                    -Problem "deployment-facts.md has no value for '$($p.Name)' (its Production/Staging tables changed shape)." `
                    -Location 'Get-ReleaseDeploymentFacts' `
                    -NextSteps @("Check the tables in $Path", 'Update Get-ReleaseDeploymentFacts if the table layout changed on purpose'))
        }
    }
    return $result
}

function Get-ReleaseDurationData {
    # Loads release-step-durations.json (measured p50/p95 plus the hand-maintained policy section).
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) {
        throw (New-ReleaseStop -Class Precondition -Goal 'Load the stall budgets' `
                -Problem "release-step-durations.json not found at '$Path'." -Location 'Get-ReleaseDurationData' `
                -NextSteps @('Restore scripts/AITriad/Data/release-step-durations.json from main', 'Or regenerate it: Deploy-TaxEditorRelease -RefreshDurations'))
    }
    try { return (Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json -AsHashtable -ErrorAction Stop) }
    catch {
        throw (New-ReleaseStop -Class Precondition -Goal 'Load the stall budgets' `
                -Problem "release-step-durations.json is not valid JSON: $($_.Exception.Message)" -Location 'Get-ReleaseDurationData' `
                -NextSteps @('Regenerate it: Deploy-TaxEditorRelease -RefreshDurations'))
    }
}

function Get-ReleasePolicyValue {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Name, $Default)
    $pol = $null
    if ($Ctx -and $Ctx.Durations -and $Ctx.Durations.ContainsKey('policy')) { $pol = $Ctx.Durations['policy'] }
    if ($pol -and $pol.ContainsKey($Name) -and $null -ne $pol[$Name]) { return $pol[$Name] }
    return $Default
}

function Get-ReleasePolicyRequired {
    <#
    .SYNOPSIS
        Reads one key of Data/release-policy.json: an array of non-empty strings, with NO default (t/974 item 3).
    .DESCRIPTION
        A missing file, unparsable file, absent key or a value that is not an array of non-empty strings stops the
        release (Precondition) instead of falling back to a built-in value that could silently skip a checklist.
        An explicitly present empty array is valid (it means "no such paths"); only an ABSENT key is the error.
    #>
    [CmdletBinding()]
    param(
        $Ctx,
        [Parameter(Mandatory)][string]$Name,
        [string]$Path = (Join-Path $PSScriptRoot '..' '..' 'Data' 'release-policy.json')
    )
    $fix = @('Restore scripts/AITriad/Data/release-policy.json from main (it holds envWiringGlobs and serializePathGlobs)', 'Do not add a default in code: the file is the single source')
    if (-not (Test-Path -LiteralPath $Path)) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal "Read release policy '$Name'" -Problem "release-policy.json not found at '$Path'." -Location 'Get-ReleasePolicyRequired' -NextSteps $fix)
    }
    try { $data = Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json -AsHashtable -ErrorAction Stop }
    catch {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal "Read release policy '$Name'" -Problem "release-policy.json is not valid JSON: $($_.Exception.Message)" -Location 'Get-ReleasePolicyRequired' -NextSteps $fix)
    }
    if ($data -isnot [System.Collections.IDictionary] -or -not $data.ContainsKey($Name)) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal "Read release policy '$Name'" -Problem "release-policy.json ('$Path') has no key '$Name'." -Location 'Get-ReleasePolicyRequired' -NextSteps $fix)
    }
    $v = $data[$Name]
    $ok = $v -is [System.Collections.IList]
    if ($ok) { foreach ($e in $v) { if ($e -isnot [string] -or [string]::IsNullOrWhiteSpace($e)) { $ok = $false; break } } }
    if (-not $ok) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal "Read release policy '$Name'" -Problem "release-policy.json key '$Name' must be an array of non-empty strings." -Location 'Get-ReleasePolicyRequired' -NextSteps $fix)
    }
    return [string[]]@($v)   # callers wrap in @(): an empty array unrolls to nothing
}

function Get-ReleaseStat {
    # Returns @{p50; p95; n} for a workflow run, a job ('<wf>|<job>') or a step ('<wf>|<job>|<step>'), or $null.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Workflow, [string]$Job, [string]$Step)
    $wfs = $Ctx.Durations['workflows']
    if (-not $wfs -or -not $wfs.ContainsKey($Workflow)) { return $null }
    $w = $wfs[$Workflow]
    if (-not $Job) { return $w['run'] }
    if (-not $w.ContainsKey('jobs')) { return $null }
    $jobKey = @($w['jobs'].Keys | Where-Object { $Job -eq $_ -or $Job.StartsWith("$_ ") -or $Job.StartsWith("$_(") }) | Select-Object -First 1   # C5: prefix match
    if (-not $jobKey) { return $null }
    $j = $w['jobs'][$jobKey]
    if (-not $Step) { return $j }
    if (-not $j.ContainsKey('steps')) { return $null }
    if ($j['steps'].ContainsKey($Step)) { return $j['steps'][$Step] }
    return $null
}

function Get-ReleaseBudget {
    <#
    .SYNOPSIS
        The two clocks for one wait (prompt §5.1): Hard = max(floor, 2 x p95); NoProgress from policy and the
        step's own p95. All numbers come from release-step-durations.json.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$StepKey)
    $steps = $Ctx.Durations['steps']
    $s = if ($steps -and $steps.ContainsKey($StepKey)) { $steps[$StepKey] } else { @{} }
    $floor = if ($s.ContainsKey('floorSec')) { [double]$s['floorSec'] } else { [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'defaultFloorSec' -Default 600) }
    $p95 = if ($s.ContainsKey('p95')) { [double]$s['p95'] } else { 0 }
    $p50 = if ($s.ContainsKey('p50')) { [double]$s['p50'] } else { [math]::Max(1, $p95 / 2) }
    $np = if ($s.ContainsKey('noProgressSec')) { [double]$s['noProgressSec'] } else { [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'defaultNoProgressSec' -Default 900) }
    $scale = [double]$Ctx.BudgetScale
    [pscustomobject]@{
        StepKey       = $StepKey
        HardSec       = [math]::Max($floor, 2 * $p95) * $scale
        NoProgressSec = $np * $scale
        P50Sec        = $p50
        P95Sec        = $p95
    }
}

function Get-ReleaseStepNoProgressSec {
    # Per-step no-progress timeout inside a workflow job: an override by step-name prefix, else
    # max(floor, factor x that step's p95), else the step-key default.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Workflow, [string]$Job, [string]$StepName, [double]$DefaultSec)
    $over = Get-ReleasePolicyValue -Ctx $Ctx -Name 'stepNoProgressOverrides' -Default @{}
    if ($StepName -and $over) {
        foreach ($k in $over.Keys) { if ($StepName.StartsWith($k)) { return [double]$over[$k] * $Ctx.BudgetScale } }
    }
    $st = if ($Job -and $StepName) { Get-ReleaseStat -Ctx $Ctx -Workflow $Workflow -Job $Job -Step $StepName } else { $null }
    if ($st -and $st.ContainsKey('p95')) {
        $floor = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'stepNoProgressFloorSec' -Default 300)
        $factor = [double](Get-ReleasePolicyValue -Ctx $Ctx -Name 'stepNoProgressFactor' -Default 3)
        return [math]::Max($floor, $factor * [double]$st['p95']) * $Ctx.BudgetScale
    }
    return $DefaultSec
}

function Get-ReleaseStateDirectory {
    [CmdletBinding()]
    param()
    if ($IsWindows -and $env:LOCALAPPDATA) { return (Join-Path $env:LOCALAPPDATA 'AITriad' 'release') }
    $base = if ($env:XDG_STATE_HOME) { $env:XDG_STATE_HOME } else { Join-Path $HOME '.local' 'state' }
    return (Join-Path $base 'aitriad' 'release')
}

function Write-ReleaseLog {
    <#
    .SYNOPSIS
        One decision or action: a JSONL record in the run log (always) and a Write-Verbose line with the
        [HH:mm:ss] [step n/N key] prefix (prompt §8).
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Ctx,
        [Parameter(Mandatory)][Alias('Event')][string]$EventName,
        [string]$Detail = '',
        [string]$RunId,
        [int]$Attempt = 0,
        [string]$Class,
        [switch]$Quiet,
        [switch]$Warn
    )
    $now = Get-ReleaseUtcNow
    $detailSafe = Get-ReleaseRedactedText $Detail
    $rec = [ordered]@{
        ts = $now.ToString('o'); step = $Ctx.CurrentStep; event = $EventName; detail = $detailSafe
        runId = $RunId; attempt = $Attempt; class = $Class
    }
    if ($Ctx.LogPath) {
        try {
            $dir = Split-Path -Parent $Ctx.LogPath
            if ($dir -and -not (Test-Path -LiteralPath $dir)) { $null = New-Item -ItemType Directory -Path $dir -Force -WhatIf:$false }
            Add-Content -LiteralPath $Ctx.LogPath -Value ($rec | ConvertTo-Json -Compress -Depth 4) -Encoding utf8 -WhatIf:$false
        }
        catch { Write-Warning "WARN Deploy-TaxEditorRelease: run log write to '$($Ctx.LogPath)' failed ($($_.Exception.Message)); continuing without it for this line." }
    }
    $prefix = "[{0:HH:mm:ss}] [step {1}/{2} {3}]" -f $now.ToLocalTime(), $Ctx.CurrentStepIndex, $Ctx.StepCount, $Ctx.CurrentStep
    if ($Warn) { Write-Warning "$prefix $detailSafe" }
    elseif (-not $Quiet -or $Ctx.VerboseExternal) { Write-Verbose "$prefix $EventName`: $detailSafe" }
}

function Save-ReleaseState {
    # Writes the state file after every transition (prompt §3 -Resume). Atomic: temp file + move.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx)
    if (-not $Ctx.StatePath -or $Ctx.WhatIfMode) { return }
    $Ctx.State['updatedAt'] = (Get-ReleaseUtcNow).ToString('o')
    # Heartbeat for the running step: a resumed step counts only the time it was active, not the time the
    # process was interrupted (its first `started` stays for the record).
    if ($Ctx.CurrentStep -and $Ctx.State.ContainsKey('steps') -and $Ctx.State['steps'].ContainsKey($Ctx.CurrentStep) -and $Ctx.State['steps'][$Ctx.CurrentStep]['status'] -eq 'Running') {
        $Ctx.State['steps'][$Ctx.CurrentStep]['lastActive'] = $Ctx.State['updatedAt']
    }
    try {
        $dir = Split-Path -Parent $Ctx.StatePath
        if ($dir -and -not (Test-Path -LiteralPath $dir)) { $null = New-Item -ItemType Directory -Path $dir -Force -WhatIf:$false }
        $tmp = "$($Ctx.StatePath).tmp"
        Set-Content -LiteralPath $tmp -Value ($Ctx.State | ConvertTo-Json -Depth 8) -Encoding utf8
        Move-Item -LiteralPath $tmp -Destination $Ctx.StatePath -Force
    }
    catch { Write-Warning "WARN Deploy-TaxEditorRelease: could not write the state file '$($Ctx.StatePath)' ($($_.Exception.Message)). -Resume will not see this transition; the remote-run adoption check still prevents a second dispatch." }
}

function Read-ReleaseState {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try { return (Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json -AsHashtable -ErrorAction Stop) }
    catch {
        Write-Warning "WARN Deploy-TaxEditorRelease: state file '$Path' is unreadable ($($_.Exception.Message)); starting fresh. Remote runs are still adopted by SHA, so nothing is dispatched twice."
        return $null
    }
}

function Get-ReleaseStepState {
    # The state record for one step, created on first use.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Key)
    if (-not $Ctx.State.ContainsKey('steps')) { $Ctx.State['steps'] = @{} }
    if (-not $Ctx.State['steps'].ContainsKey($Key)) {
        $Ctx.State['steps'][$Key] = @{ status = 'Pending'; attempts = 0; runId = $null; runUrl = $null; started = $null; ended = $null; result = $null; dispatchedAt = $null }
    }
    return $Ctx.State['steps'][$Key]
}

function Enter-ReleaseLock {
    <#
    .SYNOPSIS
        Takes the per-machine lock (a file holding PID and SHA) so two runs on one machine can't race.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx)
    if ($Ctx.WhatIfMode) { return }
    $lock = Join-Path $Ctx.StateDirectory 'release.lock'
    if (-not (Test-Path -LiteralPath $Ctx.StateDirectory)) { $null = New-Item -ItemType Directory -Path $Ctx.StateDirectory -Force }
    if (Test-Path -LiteralPath $lock) {
        $held = $null
        try { $held = Get-Content -Raw -LiteralPath $lock | ConvertFrom-Json -AsHashtable } catch { $held = $null }
        $alive = $false
        if ($held -and $held.ContainsKey('pid') -and $held['pid'] -ne $PID) {
            $proc = Get-Process -Id ([int]$held['pid']) -ErrorAction SilentlyContinue
            $alive = [bool]$proc
        }
        if ($alive) {
            throw (New-ReleaseStop -Ctx $Ctx -Class Conflict -Goal 'Take the local release lock' `
                    -Problem "Another Deploy-TaxEditorRelease (PID $($held['pid']), sha $($held['sha'])) holds $lock." `
                    -NextSteps @("Wait for it to finish, or stop it (Stop-Process -Id $($held['pid'])) and use -Resume", "If the process is gone, delete $lock"))
        }
        Write-ReleaseLog -Ctx $Ctx -Event 'lock' -Detail "taking over a stale lock left by PID $(if ($held) { $held['pid'] } else { '?' })" -Warn
    }
    $body = @{ pid = $PID; sha = $Ctx.Sha; host = [Environment]::MachineName; started = (Get-ReleaseUtcNow).ToString('o') } | ConvertTo-Json -Compress
    Set-Content -LiteralPath $lock -Value $body -Encoding utf8
    $Ctx.LockPath = $lock
}

function Exit-ReleaseLock {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx)
    if (-not $Ctx.LockPath) { return }
    try {
        $held = Get-Content -Raw -LiteralPath $Ctx.LockPath -ErrorAction Stop | ConvertFrom-Json -AsHashtable
        if ($held['pid'] -eq $PID) { Remove-Item -LiteralPath $Ctx.LockPath -Force -ErrorAction Stop }
    }
    catch { Write-Warning "WARN Deploy-TaxEditorRelease: could not release the lock '$($Ctx.LockPath)' ($($_.Exception.Message)); delete it by hand if no run is active." }
    $Ctx.LockPath = $null
}

function Write-ReleaseProgressRecord {
    # The mockable Write-Progress seam (prompt §9 progress tests).
    [CmdletBinding()]
    param([Parameter(Mandatory)][hashtable]$Splat)
    Write-Progress @Splat
}

function Update-ReleaseProgress {
    <#
    .SYNOPSIS
        Level 1 (Id 1) and level 2 (Id 2, ParentId 1) progress (prompt §7). A no-op without -Progress.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Ctx,
        [ValidateSet(1, 2)][int]$Level = 2,
        [string]$Activity,
        [string]$Status,
        [string]$CurrentOperation,
        [int]$PercentComplete = -1,
        [int]$SecondsRemaining = -1,
        [switch]$Completed
    )
    if (-not $Ctx.ProgressEnabled) { return }
    $splat = @{ Id = $Level }
    if ($Level -eq 2) { $splat['ParentId'] = 1 }
    $splat['Activity'] = if ($Activity) { $Activity } elseif ($Level -eq 1) { $Ctx.ProgressActivity } else { $Ctx.CurrentStep }
    if ($Completed) { $splat['Completed'] = $true; Write-ReleaseProgressRecord -Splat $splat; return }
    if ($Status) { $splat['Status'] = $Status }
    if ($CurrentOperation) { $splat['CurrentOperation'] = $CurrentOperation }
    if ($PercentComplete -ge 0) { $splat['PercentComplete'] = [math]::Min(100, $PercentComplete) }
    if ($SecondsRemaining -ge 0) { $splat['SecondsRemaining'] = $SecondsRemaining }
    Write-ReleaseProgressRecord -Splat $splat
}

function Update-ReleaseOverallProgress {
    # Level 1, weighted by each applicable step's p50 (not by step count), with the remaining time corrected
    # by how far the current step is ahead of or behind its p50.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [double]$CurrentElapsedSec = 0)
    if (-not $Ctx.ProgressEnabled) { return }
    $total = 0.0; $done = 0.0; $remaining = 0.0
    $i = 0
    foreach ($s in $Ctx.Plan) {
        $i++
        $w = [math]::Max(1.0, (Get-ReleaseBudget -Ctx $Ctx -StepKey $s.Key).P50Sec)
        $total += $w
        if ($i -lt $Ctx.CurrentStepIndex) { $done += $w }
        elseif ($i -eq $Ctx.CurrentStepIndex) {
            $done += [math]::Min($w * 0.95, $CurrentElapsedSec)
            $remaining += [math]::Max($w * 0.05, $w - $CurrentElapsedSec)
        }
        else { $remaining += $w }
    }
    $pct = if ($total -gt 0) { [int](100 * $done / $total) } else { 0 }
    $label = ($Ctx.Plan | Where-Object Key -eq $Ctx.CurrentStep | Select-Object -First 1).Label
    Update-ReleaseProgress -Ctx $Ctx -Level 1 -Status ("Step {0}/{1}: {2}" -f $Ctx.CurrentStepIndex, $Ctx.StepCount, $label) `
        -PercentComplete $pct -SecondsRemaining ([int]$remaining)
}

function Clear-ReleaseProgress {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx)
    if (-not $Ctx.ProgressEnabled) { return }
    Update-ReleaseProgress -Ctx $Ctx -Level 2 -Completed
    Update-ReleaseProgress -Ctx $Ctx -Level 1 -Completed
}

function Format-ReleaseDuration {
    [CmdletBinding()]
    param([double]$Seconds)
    if ($Seconds -lt 0) { $Seconds = 0 }
    $ts = [timespan]::FromSeconds([math]::Round($Seconds))
    if ($ts.TotalHours -ge 1) { return ('{0}h{1:00}m' -f [int][math]::Floor($ts.TotalHours), $ts.Minutes) }
    if ($ts.TotalMinutes -ge 1) { return ('{0}m{1:00}s' -f $ts.Minutes, $ts.Seconds) }
    return ('{0}s' -f $ts.Seconds)
}

function New-ReleaseContext {
    # The run context every release function takes. One constructor, used by the cmdlet and the tests.
    [CmdletBinding()]
    param(
        [string]$Repo = 'AI-Rosetta-Stone/ai-triad-research',
        [string]$RepoRoot,
        [string]$Sha,
        [string]$Target = 'Staging',
        [string]$Ticket,
        $Cmdlet,
        $BoundConfirm,
        [bool]$WhatIfMode = $false,
        [bool]$ProgressEnabled = $false,
        [bool]$VerboseExternal = $false,
        [double]$BudgetScale = 1.0,
        [double]$GoMaxAgeHours = 24,
        [string]$StateDirectory,
        [string]$LogPath,
        $Facts,
        $Durations
    )
    [pscustomobject]@{
        Repo = $Repo; RepoRoot = $RepoRoot; Facts = $Facts; Durations = $Durations; KnownFlaky = @()
        Sha = $Sha; Target = $Target; Ticket = $Ticket
        Cmdlet = $Cmdlet; BoundConfirm = $BoundConfirm
        WhatIfMode = $WhatIfMode; ProgressEnabled = $ProgressEnabled; ProgressActivity = ''
        VerboseExternal = $VerboseExternal; BudgetScale = $BudgetScale; GoMaxAgeHours = $GoMaxAgeHours
        StateDirectory = $StateDirectory; StatePath = $null; LogPath = $LogPath; LockPath = $null
        State = @{ version = 1; steps = @{}; createdAt = (Get-ReleaseUtcNow).ToString('o') }
        Plan = @(); StepCount = 0; CurrentStep = 'init'; CurrentStepIndex = 0
        StepRecords = [System.Collections.Generic.List[object]]::new()
        Warnings = [System.Collections.Generic.List[string]]::new()
        ExternalCallCount = 0; LastRateLimit = $null; Login = $null; AzAvailable = $true; AzTokenExpiresOn = $null
        OnMain = $true; AlreadyServing = $false; StagingShaBefore = $null; ProdShaBefore = $null
        StagingEvidence = $null; StagingTemplateBefore = $null; RollbackTarget = $null; DeployedRevision = $null
        ProdRunStarted = $null; Go = $null; Diagnostics = $null
        ToolingSha = $null; InfraGate = $null; Attestations = [System.Collections.Generic.List[string]]::new(); OrgRunningCache = $null
    }
}

function Test-ReleaseShouldDispatch {
    <#
    .SYNOPSIS
        Whether a dispatch may proceed. -WhatIf never reaches a dispatch (it runs the plan instead). The build is
        the default staging path, so it is confirmed only when -Confirm was passed explicitly. A prod dispatch
        follows the recorded go (Confirm-ReleaseProductionGo), so it is not prompted a second time.
        Calling $PSCmdlet.ShouldProcess unconditionally under ConfirmImpact=High prompts, and in a
        non-interactive host that prompt throws (seen live on the first staging run).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Target, [Parameter(Mandatory)][string]$Action, [switch]$Production)
    if ($Ctx.WhatIfMode) { return $false }
    if ($Production -and -not $Ctx.Go) { return $false }
    if ($Ctx.BoundConfirm -eq $true) { return [bool]$Ctx.Cmdlet.ShouldProcess($Target, $Action) }
    return $true
}

function ConvertTo-ReleaseUtc {
    <#
    .SYNOPSIS
        One timestamp normalizer. ConvertFrom-Json yields UTC DateTimes, a [datetime] cast of an ISO string
        yields LOCAL time, and DateTime subtraction ignores Kind: mixing them was off by the UTC offset (seen
        live: step durations clamped to 0s). Every time read from JSON, the API or the state file goes
        through here. Unspecified kind is treated as UTC (API and state timestamps are UTC).
    #>
    [CmdletBinding()]
    param([AllowNull()]$Value)
    if ($null -eq $Value -or "$Value" -eq '') { return $null }
    if ($Value -is [datetime]) {
        if ($Value.Kind -eq [DateTimeKind]::Local) { return $Value.ToUniversalTime() }
        return [datetime]::SpecifyKind($Value, [DateTimeKind]::Utc)
    }
    if ($Value -is [DateTimeOffset]) { return $Value.UtcDateTime }
    return [DateTimeOffset]::Parse([string]$Value, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::AssumeUniversal).UtcDateTime
}
