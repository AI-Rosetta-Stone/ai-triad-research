# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.
<#
.SYNOPSIS
    Classifies every exported AITriad function for the RosettaStone split and writes the name table (t/2075, t/1948#4 section 3).
.DESCRIPTION
    Builds the call graph of scripts/AITriad/Public and Private from the AST (a call is a CommandAst naming a function defined in
    the module; dynamic invocation is not seen), takes each exported function's transitive closure, and checks it against
    tests/baselines/camp-literals.json. Classes:
      W1  the NAME carries the AI topic but the function is core platform work: it needs a platform counterpart (PA t/1948#7 point 3)
      W2  the name and the function are AI-specific: wrapper only
      T   'Triad' in the name (config, dialogue, debate brief): wrapper keeps the name, counterpart named in its slice
      X   AI as the model (Invoke-AIApi ...): the AI-backend layer, stays in AITriad this phase (TL t/1948#5, decided in t/2088)
      O   operations (deploy, container apps, flight recorder, GitHub, complexity): no topic; does not move in phase 7 (TL t/1948#8)
      M1  no camp literal in the call closure and no AI-backend call: can move first
      MB  no camp literal, but the closure calls a function defined outside Public/Private (AIEnrich and the other scripts/*.psm1, AITriad.psm1): waits for t/2088
      M2  some file in the closure holds a camp literal: moves after t/1973 clears it
    kind: pack (touches the data/sources/taxonomy helpers), ops, tool (neither), ai-backend.
    calls outside Public/Private: some function in the closure calls a function defined in scripts/*.psm1 or AITriad.psm1 (Invoke-AIApi, ConvertFrom-TruncatableJson, Test-GeminiKeyPool ...); PA t/1948#10 (the first column recorded only Invoke-AIByUsage reachers).
    Platform name = same verb + 'RS' + noun (TL t/1948#5, no exceptions). Writes tests/baselines/module-split-names.md.
.PARAMETER OutputPath
    Markdown file to write. Default tests/baselines/module-split-names.md under the repo root.
.PARAMETER NoWrite
    Return the rows without writing.
#>
[CmdletBinding()]
param(
    [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$OutputPath,
    [switch]$NoWrite
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $OutputPath) { $OutputPath = Join-Path $RepoRoot 'tests/baselines/module-split-names.md' }
$Mod = Join-Path $RepoRoot 'scripts/AITriad'
$Psd = Import-PowerShellDataFile (Join-Path $Mod 'AITriad.psd1')
$Camp = @{}
$Base = Get-Content -Raw -LiteralPath (Join-Path $RepoRoot 'tests/baselines/camp-literals.json') | ConvertFrom-Json
foreach ($f in $Base.files) { if ($f.total -gt 0) { $Camp[[string]$f.file] = [int]$f.total } }

$Outside = [System.Collections.Generic.HashSet[string]]::new()
foreach ($m in @(Get-ChildItem (Join-Path $RepoRoot 'scripts') -Filter *.psm1 -File) + @(Get-Item (Join-Path $Mod 'AITriad.psm1'))) {
    $mast = [System.Management.Automation.Language.Parser]::ParseFile($m.FullName, [ref]$null, [ref]$null)
    foreach ($fn in $mast.FindAll({ $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) { [void]$Outside.Add($fn.Name) }
}
$FuncFile = @{}; $Calls = @{}
foreach ($file in @(Get-ChildItem (Join-Path $Mod 'Public'), (Join-Path $Mod 'Private') -Filter *.ps1 -File | Sort-Object FullName)) {
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$null, [ref]$null)
    $rel = 'scripts/AITriad/' + $file.Directory.Name + '/' + $file.Name
    foreach ($fn in $ast.FindAll({ $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) {
        $FuncFile[$fn.Name] = $rel
        $set = [System.Collections.Generic.HashSet[string]]::new()
        foreach ($c in $fn.FindAll({ $args[0] -is [System.Management.Automation.Language.CommandAst] }, $true)) {
            $n = $c.GetCommandName(); if ($n) { [void]$set.Add($n) }
        }
        $Calls[$fn.Name] = $set
    }
}

function Get-CallClosure([string]$Name) {
    $seen = [System.Collections.Generic.HashSet[string]]::new(); $q = [System.Collections.Generic.Queue[string]]::new(); $q.Enqueue($Name)
    while ($q.Count) {
        $n = $q.Dequeue(); if (-not $seen.Add($n)) { continue }
        if ($Calls.ContainsKey($n)) { foreach ($c in $Calls[$n]) { if ($FuncFile.ContainsKey($c)) { $q.Enqueue($c) } } }
    }
    $seen
}

$PackHelpers = 'Get-DataRoot', 'Get-TaxonomyDir', 'Get-SourcesDir', 'Get-SummariesDir', 'Get-ConflictsDir', 'Get-DebatesDir', 'Get-PlatformDataDir'
$OpsPattern = '^(Deploy|Disable|Enable|Restart)-|Container|Azure|FlightRecorder|GitHub|Complexity|TaxEditor|Docker|Revision|Release|Sync-.*Image'
# Names that carry the AI topic but whose FUNCTION is core platform work (PA t/1948#7 point 3): they need platform counterparts.
$WrapperOnly = 'Invoke-CcToSitMigration'   # PA t/1948#10: a one-off migration of the AI pack, W2 despite the plain name
$Counterpart = 'Import-AITriadDocument', 'Find-AITSource', 'Save-AITSource', 'Get-AITSource', 'Get-AITDebate', 'Invoke-AITDebate', 'Resume-AITDebate', 'Get-AITClaim', 'Update-AITSourceIndex'

$rows = foreach ($e in @($Psd.FunctionsToExport | Sort-Object -CaseSensitive)) {
    $own = if ($FuncFile.ContainsKey($e)) { $FuncFile[$e] } else { '(AITriad.psm1)' }
    $closure = Get-CallClosure $e
    $files = @($closure | ForEach-Object { if ($FuncFile.ContainsKey($_)) { $FuncFile[$_] } } | Sort-Object -Unique)
    $campFiles = @($files | Where-Object { $Camp.ContainsKey($_) })
    $backend = $false
    foreach ($n in $closure) { if ($Calls.ContainsKey($n) -and @($Calls[$n] | Where-Object { $Outside.Contains($_) -and -not $FuncFile.ContainsKey($_) }).Count) { $backend = $true; break } }
    $touchesPack = @($closure | Where-Object { $_ -in $PackHelpers }).Count -gt 0
    $kind = if ($e -cmatch 'AI' -and $e -cnotmatch '-AIT|AITriad') { 'ai-backend' } elseif ($e -match $OpsPattern) { 'ops' } elseif ($touchesPack) { 'pack' } else { 'tool' }
    $verb, $noun = $e -split '-', 2
    $class = if ($e -in $WrapperOnly) { 'W2' }
             elseif ($e -cmatch '-AIT|AITriad') { if ($e -in $Counterpart) { 'W1' } else { 'W2' } }
             elseif ($e -cmatch 'AI') { 'X' }
             elseif ($e -cmatch 'Triad') { 'T' }
             elseif ($kind -eq 'ops') { 'O' }
             elseif ($campFiles.Count -eq 0 -and -not $backend) { 'M1' }
             elseif ($campFiles.Count -eq 0) { 'MB' }
             else { 'M2' }
    $platNoun = $noun -creplace '^AITriad', '' -creplace '^AIT', ''
    [pscustomobject]@{
        Name = $e; Class = $class; Kind = $kind; ReachesBackend = $backend
        PlatformName = $(if ($class -in 'M1', 'M2', 'MB', 'W1') { "$verb-RS$platNoun" } else { '' })
        OwnCampSites = $(if ($Camp.ContainsKey($own)) { $Camp[$own] } else { 0 }); CampFilesInClosure = $campFiles.Count
    }
}
if ($NoWrite) { return $rows }

$counts = $rows | Group-Object Class | Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Count)" }
$md = [System.Collections.Generic.List[string]]::new()
$md.Add('# AITriad to RosettaStone: name table (t/2075)')
$md.Add('')
$md.Add('Generated by `scripts/Measure-ModuleSplit.ps1`; do not edit; class and kind definitions are in its header. Platform name = verb + `RS` + noun, `-TopicContext` is the context parameter.')
$md.Add('')
$md.Add("Functions: $($rows.Count) ($($counts -join ', ')). Aliases are listed in tests/baselines/module-surface.json.")
$md.Add('')
$md.Add('| AITriad name | class | kind | calls outside Public/Private | platform name | camp sites in own file | camp-literal files in closure |')
$md.Add('|---|---|---|---|---|---|---|')
foreach ($r in $rows) { $md.Add("| $($r.Name) | $($r.Class) | $($r.Kind) | $(if ($r.ReachesBackend) { 'yes' } else { '' }) | $($r.PlatformName) | $($r.OwnCampSites) | $($r.CampFilesInClosure) |") }
$dir = Split-Path -Parent $OutputPath
if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
[System.IO.File]::WriteAllText($OutputPath, (($md -join "`n") + "`n"), [System.Text.UTF8Encoding]::new($false))   # sink-guard-allow: writes the name table (Markdown) under tests/baselines in this repo; it only NAMES the data helpers, it writes no data file
Write-Host "Wrote $OutputPath ($($counts -join ', '))"
