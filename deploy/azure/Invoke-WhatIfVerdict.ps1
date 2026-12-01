# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
Writes the what-if verdict file (contract v1, t/947#2 as amended by t/947#4) that Deploy-TaxEditorRelease checks.

.DESCRIPTION
Runs the Bicep what-if of a candidate SHA against live prod twice: once with the candidate's template, once
with the template of what prod runs now (the control, at -ControlSha). It diffs the two results, so the
baseline what-if noise that appears identically in both is not reported, and writes ONE JSON file:

  $env:LOCALAPPDATA\AITriad\deploy-verdicts\whatif-<full sha>.json   (outside every git working tree)

verdict is PASS only when there are no resource deletes, no Key Vault change, and every changed resource
matches an -Intended entry. Otherwise STOP. A Key Vault change always forces STOP.

The file holds resource names, change kinds and property paths only. Parameter values, secret values and
before/after values are never written (values are only hashed to detect a change under the same path).

Container-app env changes show in what-if only as an 'env' leaf (no variable names), so the verdict carries a blindSpots entry
with the size of the source diff, for a human to read. A human still decides -Intended.

This script runs `az deployment group what-if`, which reads live state and writes nothing. It adds two
temporary git worktrees under .worktrees/ and removes them. -WhatIf prints the plan and does neither.

.PARAMETER Sha
Full 40-hex candidate commit.
.PARAMETER ControlSha
Full 40-hex commit prod runs now. Default: prod's /health buildSha (resolved to the full SHA).
.PARAMETER ParamsFile
Path to the what-if parameters JSON (the t/838#28 recipe: live revision pins, the live image digest for both
sides, placeholder secrets). Required to run az.
.PARAMETER Intended
Entries @{ Resource = '<wildcard on the resource key>'; Ticket = 't/NNN'; Change = 'Create|Modify|Delete' (optional) }.
A changed resource that matches none is `unintended` and forces STOP.
.PARAMETER Author
Collaborator id of whoever checked the comparison.
.PARAMETER Ticket
The deploy ticket the verdict belongs to.
.PARAMETER ControlWhatIfPath
.PARAMETER CandidateWhatIfPath
Offline mode: use two saved what-if JSON files instead of running az (tests and re-use).
.PARAMETER OutPath
Override the output path. Refused when the folder is inside a git working tree.
.PARAMETER Now
Test seam for generatedAt.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$Sha,
    [ValidatePattern('^[0-9a-f]{40}$')][string]$ControlSha,
    [string]$ParamsFile,
    [hashtable[]]$Intended = @(),
    [Parameter(Mandatory)][string]$Author,
    [Parameter(Mandatory)][string]$Ticket,
    [string]$ResourceGroup = 'ai-triad',
    [string]$ProdHost = 'taxonomy-editor.yellowbush-aeda037d.eastus.azurecontainerapps.io',
    [string]$ControlWhatIfPath,
    [string]$CandidateWhatIfPath,
    [string]$OutPath,
    [string]$RepoRoot,
    [datetime]$Now = [datetime]::UtcNow
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..' '..' 'scripts' 'AITriad' 'Private' 'New-ActionableError.ps1')

# ---- pure functions (dot-sourced by the Pester suite with -Sha etc. unused: see the guard at the bottom) ------

function ConvertTo-WhatIfLeafMap {
    # what-if JSON -> @{ <resource key> = @{ Change = <resource-level change>; Leaves = @{ '<path>|<kind>|<valueHash>' = '<path>' } } }
    # NoChange and Ignore are skipped. The resource key is the text after the FIRST '/providers/', so a role assignment
    # scoped to a vault keeps the vault in its key (the Key Vault check depends on it).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$WhatIf)
    $map = @{}
    $sha1 = [System.Security.Cryptography.SHA1]::Create()
    $hash = { param($v) if ($null -eq $v) { '' } else { ([BitConverter]::ToString($sha1.ComputeHash([Text.Encoding]::UTF8.GetBytes(($v | ConvertTo-Json -Depth 20 -Compress)))) -replace '-', '').Substring(0, 12) } }
    $walk = {
        param($deltas, $prefix, $entry)
        foreach ($d in @($deltas | Where-Object { $null -ne $_ })) {
            # Real what-if deltas omit properties (no path, no before/after on some entries): read them defensively.
            $dp = if ($d.PSObject.Properties['path']) { "$($d.path)" } else { '' }
            $p = if ($prefix -and $dp) { "$prefix.$dp" } elseif ($prefix) { $prefix } else { $dp }
            if ($d.PSObject.Properties['children'] -and @($d.children | Where-Object { $null -ne $_ }).Count -gt 0) { & $walk $d.children $p $entry; continue }
            $coarse = ($p -replace '\.\d+(?=\.|$)', '[]')
            $bv = if ($d.PSObject.Properties['before']) { $d.before } else { $null }
            $av = if ($d.PSObject.Properties['after']) { $d.after } else { $null }
            $pk = if ($d.PSObject.Properties['propertyChangeType']) { "$($d.propertyChangeType)" } else { '' }
            $key = "$p|$pk|$(& $hash $bv)>$(& $hash $av)"
            $entry.Leaves[$key] = $coarse
        }
    }
    foreach ($c in @($WhatIf.changes)) {
        if ($c.changeType -in 'NoChange', 'Ignore') { continue }
        $id = ($c.resourceId -split '/providers/', 2)[1]
        $entry = @{ Change = [string]$c.changeType; Leaves = @{} }
        $hasDelta = $c.PSObject.Properties['delta'] -and @($c.delta | Where-Object { $null -ne $_ }).Count -gt 0
        if ($hasDelta) { & $walk $c.delta '' $entry } else { $entry.Leaves["(resource)|$($c.changeType)|"] = '(resource)' }
        $map[$id] = $entry
    }
    return $map
}

function Get-WhatIfCounts {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$WhatIf)
    $n = @{ modify = 0; noChange = 0; ignore = 0; create = 0; delete = 0 }
    foreach ($c in @($WhatIf.changes)) {
        switch ([string]$c.changeType) { 'Modify' { $n.modify++ } 'NoChange' { $n.noChange++ } 'Ignore' { $n.ignore++ } 'Create' { $n.create++ } 'Delete' { $n.delete++ } 'Deploy' { $n.modify++ } }
    }
    return $n
}

function Compare-WhatIfLeafMaps {
    # Candidate-vs-control difference: one record per resource whose leaf set differs.
    [CmdletBinding()]
    param([Parameter(Mandatory)][hashtable]$Control, [Parameter(Mandatory)][hashtable]$Candidate)
    $out = @()
    foreach ($id in (@($Control.Keys) + @($Candidate.Keys) | Sort-Object -Unique)) {
        $a = $Control[$id]; $b = $Candidate[$id]
        $aKeys = if ($a) { @($a.Leaves.Keys) } else { @() }
        $bKeys = if ($b) { @($b.Leaves.Keys) } else { @() }
        $added = @($bKeys | Where-Object { $_ -notin $aKeys })
        $removed = @($aKeys | Where-Object { $_ -notin $bKeys })
        if ($added.Count -eq 0 -and $removed.Count -eq 0) { continue }
        $paths = @(@($added | ForEach-Object { $b.Leaves[$_] }) + @($removed | ForEach-Object { $a.Leaves[$_] }) | Sort-Object -Unique | Select-Object -First 20)
        $change = if ($b -and -not $a) { $b.Change } elseif ($a -and -not $b) { 'Modify' } elseif ($b.Change -eq 'Delete') { 'Delete' } else { $b.Change }
        $out += [pscustomobject]@{ Resource = $id; Change = $change; Paths = $paths }
    }
    return $out
}

function New-WhatIfVerdict {
    # Pure: builds the contract-v1 object from the two what-if results and the human's -Intended list.
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$ControlWhatIf, [Parameter(Mandatory)]$CandidateWhatIf,
        [Parameter(Mandatory)][string]$Sha, [Parameter(Mandatory)][string]$ControlSha, [string]$ProdRevision,
        [Parameter(Mandatory)][string]$Author, [Parameter(Mandatory)][string]$Ticket, [Parameter(Mandatory)][string]$ResourceGroup,
        [hashtable[]]$Intended = @(), [object[]]$BlindSpots = @(), [Parameter(Mandatory)][datetime]$Now
    )
    $diff = Compare-WhatIfLeafMaps -Control (ConvertTo-WhatIfLeafMap $ControlWhatIf) -Candidate (ConvertTo-WhatIfLeafMap $CandidateWhatIf)
    $changed = @()
    foreach ($d in $diff) {
        $hit = $Intended | Where-Object { $d.Resource -like $_.Resource -and (-not $_.ContainsKey('Change') -or $d.Change -eq $_.Change) } | Select-Object -First 1
        $changed += [ordered]@{ resource = $d.Resource; change = $d.Change; paths = @($d.Paths); intended = [bool]$hit; ticket = if ($hit) { [string]$hit.Ticket } else { $null } }
    }
    $kv = @($changed | Where-Object { $_.resource -match 'Microsoft\.KeyVault/' } | ForEach-Object { [ordered]@{ resource = $_.resource; change = $_.change; paths = $_.paths } })
    $deletes = @($changed | Where-Object { $_.change -eq 'Delete' } | ForEach-Object { $_.resource })
    $unintended = @($changed | Where-Object { -not $_.intended } | ForEach-Object { $_.resource })
    $pass = ($deletes.Count -eq 0 -and $kv.Count -eq 0 -and $unintended.Count -eq 0)
    return [ordered]@{
        schemaVersion = 1
        kind = 'bicep-whatif-verdict'
        sha = $Sha
        controlSha = $ControlSha
        prodRevision = $ProdRevision
        generatedAt = $Now.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
        author = $Author
        ticket = $Ticket
        resourceGroup = $ResourceGroup
        counts = [ordered]@{ control = (Get-WhatIfCounts $ControlWhatIf); candidate = (Get-WhatIfCounts $CandidateWhatIf) }
        changedResources = $changed
        keyVaultTouched = ($kv.Count -gt 0)
        keyVaultChanges = $kv
        deletes = $deletes
        unintended = $unintended
        blindSpots = @($BlindSpots)
        verdict = if ($pass) { 'PASS' } else { 'STOP' }
    }
}

function Test-InsideGitTree {
    param([Parameter(Mandatory)][string]$Path)
    $dir = Split-Path -Parent ([IO.Path]::GetFullPath($Path))
    while ($dir -and -not (Test-Path -LiteralPath $dir)) { $dir = Split-Path -Parent $dir }
    if (-not $dir) { return $false }
    $null = & git -C $dir rev-parse --show-toplevel 2>$null
    return ($LASTEXITCODE -eq 0)
}

function Resolve-VerdictOutPath {
    param([Parameter(Mandatory)][string]$Sha, [string]$OutPath)
    if ($OutPath) { return [IO.Path]::GetFullPath($OutPath) }
    $base = [Environment]::GetFolderPath('LocalApplicationData')
    if (-not $base) { $base = Join-Path $HOME '.local' 'state' }
    return (Join-Path $base 'AITriad' 'deploy-verdicts' "whatif-$Sha.json")
}

# Pester dot-sources this file with AITRIAD_WHATIF_VERDICT_LIB=1 to load the functions without running.
if ($env:AITRIAD_WHATIF_VERDICT_LIB -eq '1') { return }

# ---- run --------------------------------------------------------------------------------------------------------

$root = if ($RepoRoot) { $RepoRoot } else { (& git rev-parse --show-toplevel).Trim() }
$out = Resolve-VerdictOutPath -Sha $Sha -OutPath $OutPath
if (Test-InsideGitTree -Path $out) {
    New-ActionableError -Goal 'Write the what-if verdict' -Problem "The output folder is inside a git working tree, and a verdict names resource ids and principals" `
        -Location 'Invoke-WhatIfVerdict.ps1' -NextSteps @('Use the default under $env:LOCALAPPDATA\AITriad\deploy-verdicts', 'Or pass an -OutPath outside every repo') -Throw
}

$offline = $ControlWhatIfPath -and $CandidateWhatIfPath
if (-not $offline -and -not $ParamsFile) {
    New-ActionableError -Goal 'Run the Bicep what-if' -Problem '-ParamsFile is required unless both -ControlWhatIfPath and -CandidateWhatIfPath are given' `
        -Location 'Invoke-WhatIfVerdict.ps1' -NextSteps @('Pass the what-if parameters file (t/838#28 recipe)') -Throw
}

$prodRevision = $null
if (-not $ControlSha) {
    $h = Invoke-RestMethod -Uri "https://$ProdHost/health" -TimeoutSec 30
    $ControlSha = [string]$h.buildSha
    if ($ControlSha -notmatch '^[0-9a-f]{40}$') { $ControlSha = (& git -C $root rev-parse $ControlSha).Trim() }
}
if (-not $offline) {
    $prodRevision = (& az containerapp show -n taxonomy-editor -g $ResourceGroup --query 'properties.latestRevisionName' -o tsv 2>$null)
}

if (-not $PSCmdlet.ShouldProcess("what-if of $Sha against prod (control $ControlSha)", "write $out")) { return }

function Invoke-OneWhatIf {
    param([string]$Commit, [string]$Tag)
    $wt = Join-Path $root '.worktrees' "whatif-$($Commit.Substring(0, 8))-$Tag"
    $json = Join-Path ([IO.Path]::GetTempPath()) "whatif-$($Commit.Substring(0, 8))-$Tag.json"
    & git -C $root worktree add --detach $wt $Commit | Out-Null
    try {
        $env:PYTHONIOENCODING = 'utf-8'
        & az deployment group what-if -g $ResourceGroup -f (Join-Path $wt 'deploy' 'azure' 'main.bicep') -p "@$ParamsFile" --no-pretty-print -o json 2>$null | Set-Content -LiteralPath $json -Encoding utf8
        if ($LASTEXITCODE -ne 0) {
            New-ActionableError -Goal "Run the Bicep what-if for $Commit" -Problem "az exited $LASTEXITCODE" -Location 'Invoke-WhatIfVerdict.ps1' `
                -NextSteps @('Run az login and retry', 'Check the params file against the template parameters') -Throw
        }
        return (Get-Content -LiteralPath $json -Raw | ConvertFrom-Json -Depth 50)
    } finally {
        & git -C $root worktree remove --force $wt 2>$null | Out-Null
        Remove-Item -LiteralPath $json -Force -ErrorAction SilentlyContinue
    }
}

if ($offline) {
    $ctl = Get-Content -LiteralPath $ControlWhatIfPath -Raw | ConvertFrom-Json -Depth 50
    $new = Get-Content -LiteralPath $CandidateWhatIfPath -Raw | ConvertFrom-Json -Depth 50
} else {
    $ctl = Invoke-OneWhatIf -Commit $ControlSha -Tag 'ctl'
    $new = Invoke-OneWhatIf -Commit $Sha -Tag 'new'
}

$blind = @()
$stat = & git -C $root diff --numstat $ControlSha $Sha -- deploy/azure 2>$null
if ($LASTEXITCODE -eq 0 -and $stat) {
    $files = @($stat | ForEach-Object { ($_ -split "`t")[2] })
    $blind += [ordered]@{ area = 'containerApp env/template'; coveredBy = 'source diff'; note = "what-if shows a container-app env change only as an 'env' leaf, with no variable names; read the source diff of: $($files -join ', ')" }
}

$verdict = New-WhatIfVerdict -ControlWhatIf $ctl -CandidateWhatIf $new -Sha $Sha -ControlSha $ControlSha -ProdRevision $prodRevision `
    -Author $Author -Ticket $Ticket -ResourceGroup $ResourceGroup -Intended $Intended -BlindSpots $blind -Now $Now
$null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $out)
($verdict | ConvertTo-Json -Depth 20) | Set-Content -LiteralPath $out -Encoding utf8
Write-Host "verdict $($verdict.verdict): $($verdict.changedResources.Count) changed resource(s), $($verdict.unintended.Count) unintended, $($verdict.deletes.Count) delete(s), key vault touched: $($verdict.keyVaultTouched). Written to $out"
[pscustomobject]@{ Path = $out; Verdict = $verdict.verdict; Unintended = $verdict.unintended; Deletes = $verdict.deletes; KeyVaultTouched = $verdict.keyVaultTouched }
