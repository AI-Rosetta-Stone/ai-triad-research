# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.
<#
.SYNOPSIS
    Counts hard-coded camp literals in scripts/AITriad (outside tests) and writes a baseline file.
    tests/Measure-CampLiteral.Tests.ps1 fails when a fresh count differs from that file (t/3266).
.DESCRIPTION
    Platform separation phase 0 (t/1953, t/1931). This script only counts; the test enforces.
    Per file, counts lines (not occurrences) in four categories:
      ValidateSetCamp   [ValidateSet(...)] attributes naming a camp (full name or short id)
      TaxonomyFileName  accelerationist.json / safetyist.json / skeptic.json
      IdPrefixMap       a camp short id used as a map key or id prefix: 'acc' = / 'acc' => / "acc-" / 'acc-
      CampNameLiteral   any other quoted camp full name ('accelerationist', "Safetyist", ...)
    Scope: scripts/AITriad/**/*.ps1, *.psm1, *.psd1 (Prompts/*.prompt and Tests are excluded).
.PARAMETER OutputPath
    Baseline JSON to write. Default tests/baselines/camp-literals.json under the repo root.
.PARAMETER NoWrite
    Report only.
#>
[CmdletBinding()]
param(
    [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$OutputPath,
    [switch]$NoWrite
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $OutputPath) { $OutputPath = Join-Path $RepoRoot 'tests/baselines/camp-literals.json' }
$Module = Join-Path $RepoRoot 'scripts/AITriad'
$Names = 'accelerationist|safetyist|skeptic'
$Short = 'acc|saf|skp'
$Patterns = [ordered]@{
    ValidateSetCamp  = "(?i)\[ValidateSet\([^)]*['""]($Names|$Short)['""]"
    TaxonomyFileName = "(?i)\b($Names)\.json\b"
    IdPrefixMap      = "['""]($Short)['""]\s*(=|=>|:)|['""]($Short)-|\b($Short)-(beliefs|desires|intentions)"
    CampNameLiteral  = "(?i)['""]($Names)['""]"
}
$Files = Get-ChildItem -LiteralPath $Module -Recurse -File -Include *.ps1, *.psm1, *.psd1 |
    Where-Object { $_.FullName -notmatch '[\\/](Tests?|Prompts)[\\/]' -and $_.Name -notmatch '\.Tests\.ps1$' } |
    Sort-Object FullName
$Rows = foreach ($F in $Files) {
    $Lines = [System.IO.File]::ReadAllLines($F.FullName)
    $Row = [ordered]@{ file = ($F.FullName.Substring($RepoRoot.Length).TrimStart([char]92, [char]47) -replace '[\\]', '/') }
    $Total = 0
    foreach ($K in $Patterns.Keys) {
        $N = @($Lines | Where-Object { $_ -match $Patterns[$K] }).Count
        $Row[$K] = $N; $Total += $N
    }
    $Row['total'] = $Total
    if ($Total -gt 0) { [pscustomobject]$Row }
}
$Rows = @($Rows)
$Totals = [ordered]@{ files = $Rows.Count }
foreach ($K in @($Patterns.Keys) + 'total') { $Totals[$K] = [int](($Rows | Measure-Object -Property $K -Sum).Sum) }
$Totals['filesNamingTaxonomyJson'] = @($Rows | Where-Object { $_.TaxonomyFileName -gt 0 }).Count
$Out = [ordered]@{
    _doc = 'Camp-literal baseline for scripts/AITriad outside tests (t/1953). Must equal a fresh count (t/3266); rewrite with scripts/Measure-CampLiteral.ps1. Lines per category, not occurrences.'
    totals = $Totals
    files = $Rows
}
$Json = ($Out | ConvertTo-Json -Depth 6) -replace "`r`n", "`n"
if (-not $NoWrite) {
    New-Item -ItemType Directory -Path (Split-Path $OutputPath) -Force | Out-Null
    [System.IO.File]::WriteAllText($OutputPath, $Json + "`n", [System.Text.UTF8Encoding]::new($false))
}
[pscustomobject]$Totals
