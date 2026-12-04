# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Deploy-TaxEditorRelease: the infrastructure gate. DeployAzure's what-if verdict contract v1 (t/947#2, amended
# by t/947#4 and the TL's location ruling): one JSON file per candidate SHA, written after a human-checked
# Bicep what-if of the candidate against live prod. The cmdlet only CHECKS it; it never computes a what-if.
# Dot-sourced by AITriad.psm1.

$script:ReleaseVerdictMaxAgeHours = 24
$script:ReleaseVerdictSkewMinutes = 5

function Get-WhatIfVerdictContract {
    <#
    .SYNOPSIS
        The what-if verdict contract (schemaVersion, kind, requiredFields, pathSegments, fileNamePattern, clearingMode) from
        Data/whatif-verdict-contract.json. No defaults: a missing or malformed file or key stops the release
        (Precondition), so the check never silently runs against a copy of its own.
    #>
    [CmdletBinding()]
    param([string]$Path = (Join-Path $PSScriptRoot '..' '..' 'Data' 'whatif-verdict-contract.json'))
    $fix = @('Restore scripts/AITriad/Data/whatif-verdict-contract.json from main', 'Do not add a default in code: the file is the single definition')
    $stop = { param($why) New-ReleaseStop -Class Precondition -Goal 'Read the what-if verdict contract' -Problem $why -Location 'Get-WhatIfVerdictContract' -NextSteps $fix }
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw (& $stop "whatif-verdict-contract.json not found at '$Path'.") }
    try { $c = Get-Content -Raw -LiteralPath $Path -ErrorAction Stop | ConvertFrom-Json -AsHashtable -ErrorAction Stop }
    catch { throw (& $stop "whatif-verdict-contract.json is not valid JSON: $($_.Exception.Message)") }
    if ($c -isnot [System.Collections.IDictionary]) { throw (& $stop 'whatif-verdict-contract.json must hold a JSON object.') }
    foreach ($k in 'schemaVersion', 'kind', 'requiredFields', 'pathSegments', 'fileNamePattern', 'clearingMode') {
        if (-not $c.ContainsKey($k) -or $null -eq $c[$k]) { throw (& $stop "whatif-verdict-contract.json ('$Path') has no key '$k'.") }
    }
    if ($c['schemaVersion'] -isnot [long] -and $c['schemaVersion'] -isnot [int] -or $c['schemaVersion'] -lt 1) { throw (& $stop "schemaVersion must be an integer of 1 or more, not '$($c['schemaVersion'])'.") }
    foreach ($k in 'kind', 'fileNamePattern', 'clearingMode') {
        if ($c[$k] -isnot [string] -or [string]::IsNullOrWhiteSpace($c[$k])) { throw (& $stop "'$k' must be a non-empty string.") }
    }
    if ($c['fileNamePattern'] -notlike '*{sha}*') { throw (& $stop "fileNamePattern '$($c['fileNamePattern'])' must contain {sha}.") }
    foreach ($k in 'requiredFields', 'pathSegments') {
        $v = $c[$k]
        $ok = ($v -is [System.Collections.IList]) -and @($v).Count -gt 0
        if ($ok) { foreach ($e in $v) { if ($e -isnot [string] -or [string]::IsNullOrWhiteSpace($e)) { $ok = $false; break } } }
        if (-not $ok) { throw (& $stop "'$k' must be a non-empty array of non-empty strings.") }
    }
    return [pscustomobject]@{
        SchemaVersion   = [int]$c['schemaVersion']
        Kind            = [string]$c['kind']
        RequiredFields  = [string[]]@($c['requiredFields'])
        PathSegments    = [string[]]@($c['pathSegments'])
        FileNamePattern = [string]$c['fileNamePattern']
        ClearingMode    = [string]$c['clearingMode']
    }
}

function Get-ReleaseVerdictPath {
    <#
    .SYNOPSIS
        Where the verdict for a SHA lives: <LocalApplicationData>/AITriad/deploy-verdicts/whatif-<sha>.json,
        outside every git working tree (ai-triad-data is public, and a verdict names resource ids and
        principals). -VerdictPath overrides the location.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Sha, [string]$VerdictPath, $Contract)
    if ($VerdictPath) { return [System.IO.Path]::GetFullPath($VerdictPath) }
    if (-not $Contract) { $Contract = Get-WhatIfVerdictContract }
    $base = [Environment]::GetFolderPath('LocalApplicationData')
    if (-not $base) { $base = Join-Path $HOME '.local' 'state' }
    $name = $Contract.FileNamePattern.Replace('{sha}', $Sha)
    return [System.IO.Path]::Combine([string[]](@($base) + @($Contract.PathSegments) + @($name)))
}

function Test-ReleaseInsideGitTree {
    # True when the folder that holds the path is inside any git working tree. Mockable.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Path)
    $dir = Split-Path -Parent $Path
    while ($dir -and -not (Test-Path -LiteralPath $dir)) { $dir = Split-Path -Parent $dir }
    if (-not $dir) { return $false }
    $r = Invoke-ReleaseCommand -Ctx $Ctx -Name git -Arguments @('-C', $dir, 'rev-parse', '--show-toplevel') -Idempotent -Timeout ([timespan]::FromSeconds(20))
    return ($r.ExitCode -eq 0 -and "$($r.StdOut)".Trim())
}

function Get-ReleaseVerdictProblem {
    <#
    .SYNOPSIS
        Pure check of a parsed verdict against the contract (t/947#2 + #4). Returns the first problem as a
        string, or $null when the verdict clears the infrastructure gate. The fields are re-checked, never
        just `verdict`: a PASS that sits beside a non-empty `unintended`, a delete or a Key Vault change is
        refused. `controlSha` must be prod's CURRENT buildSha, so a verdict goes stale when prod moves.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Verdict, [Parameter(Mandatory)][string]$Sha, [Parameter(Mandatory)][string]$ProdSha, [Parameter(Mandatory)][datetime]$Now, $Contract)
    if (-not $Contract) { $Contract = Get-WhatIfVerdictContract }
    $props = @($Verdict.PSObject.Properties.Name)
    foreach ($need in $Contract.RequiredFields) {
        if ($need -notin $props) { return "the verdict has no '$need' field" }
    }
    if ("$($Verdict.schemaVersion)" -ne "$($Contract.SchemaVersion)") { return "schemaVersion is '$($Verdict.schemaVersion)', this cmdlet reads $($Contract.SchemaVersion)" }
    if ($Verdict.kind -ne $Contract.Kind) { return "kind is '$($Verdict.kind)', expected '$($Contract.Kind)'" }
    if ($Verdict.sha -cne $Sha) { return "the verdict is for $($Verdict.sha), not for $Sha" }
    if ($Verdict.controlSha -cne $ProdSha) { return "the verdict was made against prod $($Verdict.controlSha), but prod now serves $ProdSha, so it is stale" }
    $gen = $null
    try { $gen = ConvertTo-ReleaseUtc $Verdict.generatedAt } catch { return "generatedAt '$($Verdict.generatedAt)' is not a timestamp" }
    if (-not $gen) { return 'generatedAt is empty' }
    $age = ($Now - $gen)
    if ($age.TotalMinutes -lt - $script:ReleaseVerdictSkewMinutes) { return "generatedAt $($gen.ToString('o')) is in the future (more than $script:ReleaseVerdictSkewMinutes minutes)" }
    if ($age.TotalHours -gt $script:ReleaseVerdictMaxAgeHours) { return "the verdict is $([int]$age.TotalHours) hours old (limit $script:ReleaseVerdictMaxAgeHours), so it is stale" }
    # P1: only a live what-if (against prod as it is now) clears a production deploy. A verdict made from saved
    # or offline inputs, or one that does not say, is refused: fail closed on an unknown mode.
    $mode = if ('mode' -in $props) { [string]$Verdict.mode } else { '' }
    if ($mode -ne $Contract.ClearingMode) { return "the verdict's mode is '$mode', and only mode '$($Contract.ClearingMode)' (a what-if run against prod now) clears a production deploy" }
    if ($Verdict.verdict -ne 'PASS') { return "verdict is '$($Verdict.verdict)', not PASS" }
    if (@($Verdict.deletes).Count -gt 0) { return "the verdict lists $(@($Verdict.deletes).Count) delete(s) but says PASS" }
    if (@($Verdict.unintended).Count -gt 0) { return "the verdict lists $(@($Verdict.unintended).Count) unintended change(s) but says PASS" }
    if ($Verdict.keyVaultTouched -ne $false) { return 'the verdict says a Key Vault change is involved' }
    return $null
}

function Invoke-ReleaseInfraGate {
    <#
    .SYNOPSIS
        t/946 step 3. If anything under deploy/ or .github/ changed between what prod serves and the
        candidate, a what-if verdict is required; otherwise records 'no infra change'. Fails closed (GateRefused
        or Precondition) when the verdict is missing, stale, for another SHA, or not a clean PASS.
        Re-reads prod's buildSha here, not from an earlier step.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ctx, [Parameter(Mandatory)][string]$Sha, [Parameter(Mandatory)][string]$ProdSha, [string]$VerdictPath)
    $cmp = Get-ReleaseCompare -Ctx $Ctx -Base $ProdSha -Head $Sha
    $infra = @(Test-ReleaseTouchesPaths -Files $cmp.Files -Globs @('deploy/**', '.github/**'))
    if ($cmp.FilesIncomplete) {
        $infra = @($infra) + @('(the compare''s file list is incomplete (300-file cap, or empty although the head is ahead), so infra changes cannot be ruled out)')
    }
    if ($infra.Count -eq 0) {
        Write-ReleaseLog -Ctx $Ctx -Event 'infra-gate' -Detail "no change under deploy/ or .github/ between prod $ProdSha and ${Sha}: no what-if verdict needed"
        $Ctx.InfraGate = [pscustomobject]@{ Required = $false; Result = 'no infra change'; VerdictPath = $null; GeneratedAt = $null; Author = $null }
        return $Ctx.InfraGate
    }
    $path = Get-ReleaseVerdictPath -Sha $Sha -VerdictPath $VerdictPath
    $steps = @("Ask DeployAzure for a what-if verdict for sha $Sha against prod $ProdSha (t/947 contract v1)", "It is read from $path")
    if (Test-ReleaseInsideGitTree -Ctx $Ctx -Path $path) {
        throw (New-ReleaseStop -Ctx $Ctx -Class Precondition -Goal 'Infrastructure gate' -Problem "The verdict path $path is inside a git working tree; a verdict names resource ids and principals and must never sit where a git add can publish it." `
                -NextSteps @("Keep verdicts under $([Environment]::GetFolderPath('LocalApplicationData'))/AITriad/deploy-verdicts") -RowId 'P6')
    }
    $changed = "$($infra.Count) path(s) under deploy/ or .github/ changed since prod: $(($infra | Select-Object -First 4) -join ', ')"
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw (New-ReleaseStop -Ctx $Ctx -Class GateRefused -Goal 'Infrastructure gate' -Problem "$changed, so a what-if verdict is required, and none exists at $path." -NextSteps $steps -RowId 'P6' -OwningAgent 'DeployAzure')
    }
    $verdict = $null
    try { $verdict = Get-Content -Raw -LiteralPath $path -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop }
    catch {
        throw (New-ReleaseStop -Ctx $Ctx -Class GateRefused -Goal 'Infrastructure gate' -Problem "$changed, and the verdict at $path cannot be read: $($_.Exception.Message)" -NextSteps $steps -RowId 'P6' -OwningAgent 'DeployAzure')
    }
    $problem = Get-ReleaseVerdictProblem -Verdict $verdict -Sha $Sha -ProdSha $ProdSha -Now (Get-ReleaseUtcNow)
    if ($problem) {
        throw (New-ReleaseStop -Ctx $Ctx -Class GateRefused -Goal 'Infrastructure gate' -Problem "$changed, and the what-if verdict does not clear it: $problem." -NextSteps $steps -RowId 'P6' -OwningAgent 'DeployAzure')
    }
    $author = if ($verdict.PSObject.Properties['author']) { [string]$verdict.author } else { $null }
    Write-ReleaseLog -Ctx $Ctx -Event 'infra-gate' -Detail "what-if verdict PASS for $Sha against prod $ProdSha (generated $($verdict.generatedAt), author $author); $changed"
    $Ctx.InfraGate = [pscustomobject]@{ Required = $true; Result = 'PASS'; VerdictPath = $path; GeneratedAt = [string]$verdict.generatedAt; Author = $author }
    return $Ctx.InfraGate
}
