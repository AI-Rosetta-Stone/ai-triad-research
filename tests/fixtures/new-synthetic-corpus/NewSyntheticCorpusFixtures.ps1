# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Fixtures for tests/New-SyntheticCorpus.Characterization.Tests.ps1 (t/3652). The functions run in the AITriad module's scope.

# One prompt as generate_corpus.py get-prompts gives it. $Text picks the stand-in's answer.
function New-ScPrompt {
    param([string]$Node, [string]$Hash, [string]$Text = 'two', [string]$Archetype = 'arch', [string]$Audience = '', [int]$Count = 2)
    [ordered]@{ node_id = $Node; archetype = $Archetype; audience = $Audience; count = $Count; system = 'SYS'; user = "$Text $Hash"; prompt_hash = $Hash; description_hash = "d-$Hash" }
}

function New-ScEntry {
    param([string]$Node, [string]$Hash, [string]$Statement)
    [ordered]@{ node_id = $Node; statement = $Statement; prompt_hash = $Hash; pruned = $false }
}

function Set-ScCorpus {
    param([string]$Pov, [object[]]$Entries)
    [System.IO.File]::WriteAllText((Join-Path $script:ScSynthetic "corpus_$Pov.json"), ([ordered]@{ pov = $Pov; entries = $Entries } | ConvertTo-Json -Depth 6))
}

function Set-ScCheckpoint {
    param([string]$Name, [string[]]$Lines)
    [System.IO.File]::WriteAllText((Join-Path $script:ScSynthetic "_checkpoint_$Name.jsonl"), (($Lines -join "`n") + "`n"))
}

# A stand-in module folder for the -Parallel workers, which load AITriad.psm1 and ../AIEnrich.psm1 from the module's path.
function Set-ScWorkerModule {
    $Fake = Join-Path $script:ScDrive 'scripts' 'AITriad'
    $null = New-Item -ItemType Directory -Force -Path $Fake
    @'
function Get-AIPackCallLogger { 'pack-logger' }
function Get-Random { param($Minimum, $Maximum) [System.AppDomain]::CurrentDomain.GetData('ScCalls').Enqueue("RANDOM|$Minimum|$Maximum"); $Maximum - 1 }
function Get-Date { [datetime]::new(2026, 1, 2, 3, 4, 5, [System.DateTimeKind]::Utc).ToLocalTime() }
Export-ModuleMember -Function Get-Random, Get-Date
'@ | Set-Content -Path (Join-Path $Fake 'AITriad.psm1')
    @"
. '$($script:ScFixtureDir.Replace("'", "''"))/StandInApi.ps1'
function Set-AIDefaultCallLogger { param(`$Logger) [System.AppDomain]::CurrentDomain.GetData('ScCalls').Enqueue("LOGGER|`$Logger") }
function Resolve-AIModelId { param([string]`$Model) `$Model }
function Invoke-AIApi { param([string]`$SystemInstruction, [string]`$Prompt, [string]`$Model, [double]`$Temperature, [switch]`$JsonMode, [int]`$MaxTokens) Invoke-ScApi @PSBoundParameters }
function Repair-TruncatedJson { param([string]`$Text) if (`$Text -like '{*') { '{"statements":[{"statement":"Kept.","rationale":"r"}]}' } }
Export-ModuleMember -Function Set-AIDefaultCallLogger, Resolve-AIModelId, Invoke-AIApi, Repair-TruncatedJson
"@ | Set-Content -Path (Join-Path $script:ScDrive 'scripts' 'AIEnrich.psm1')
    $script:ModuleRoot = $Fake
}

# One line of text that reads the same on every machine.
function Format-ScText {
    param([string]$Text)
    $Out = $Text
    foreach ($Pair in @(@($script:ScDrive, '<DRIVE>'), @($script:ScRepoRoot, '<REPO>'))) {
        if ($Pair[0]) { $Out = $Out.Replace($Pair[0], $Pair[1]) }
    }
    $Out = $Out -replace '(?<=<(DRIVE|REPO)>\S*)\\', '/'
    $Out.Replace("`r`n", "`n").Replace("`n", '\n')
}

# Every file left in the synthetic folder. Entries are listed by node: nodes have no defined order in the saved file.
# -Unordered: nor do one node's entries, which came from groups that ran side by side.
function Get-ScFileLine {
    param([switch]$Unordered)
    if (-not (Test-Path $script:ScSynthetic)) { return 'FILES|no folder' }
    foreach ($File in @(Get-ChildItem $script:ScSynthetic -File | Sort-Object Name)) {
        $Raw = [System.IO.File]::ReadAllText($File.FullName)
        "FILE|$($File.Name)|$(@($Raw.TrimEnd() -split "`n").Count) line(s)"
        if ($File.Name -like 'corpus_*') {
            try { $Data = $Raw | ConvertFrom-Json } catch { "  RAW|$(Format-ScText $Raw)"; continue }
            "  HEAD|$($Data | Select-Object -ExcludeProperty entries | ConvertTo-Json -Compress)"
            if ($Data.PSObject.Properties['entries']) { $Data.entries | Sort-Object -Stable node_id, { if ($Unordered) { $_.prompt_hash } } | ForEach-Object { "  ENTRY|$($_ | ConvertTo-Json -Compress)" } }
        }
        elseif ($File.Name -like '_checkpoint*') {
            foreach ($Line in @($Raw.TrimEnd() -split "`n")) {
                try { $Cp = $Line | ConvertFrom-Json } catch { "  RAW|$Line"; continue }
                "  DONE|$($Cp.node_id)|$($Cp.prompt_hash)|$(@($Cp.PSObject.Properties.Name | Sort-Object) -join ',')|$($Cp.entries | ConvertTo-Json -Compress -AsArray)"
            }
        }
        else { "  TEXT|$(Format-ScText $Raw.TrimEnd())" }
    }
}

# Runs the command once and returns everything it did, one line each. -Unordered: several groups ran side by side.
function Invoke-ScScenario {
    param([hashtable]$Params, [object[]]$Prompts = @(), [switch]$Unordered)
    $script:ScPromptJson = [ordered]@{ prompts = $Prompts } | ConvertTo-Json -Depth 6 -Compress
    $Lines = [System.Collections.Generic.List[string]]::new()
    try {
        New-SyntheticCorpus @Params -Verbose 3>&1 4>&1 6>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.VerboseRecord]) { if ($_.Message -notmatch '^(Loading module from path|Importing (function|cmdlet|alias|variable)|Exporting |Removing the imported)') { $Lines.Add("VERBOSE|$(Format-ScText $_.Message)") } }
            elseif ($_ -is [System.Management.Automation.WarningRecord]) { $Lines.Add("WARN|$(Format-ScText $_.Message)") }
            elseif ($_ -is [System.Management.Automation.InformationRecord]) { $H = Get-HostCaptureParts $_.MessageData; $Lines.Add("HOST|$($H.Color)|$(Format-ScText $H.Message)") }
            else { $Lines.Add("RESULT|$(Format-ScText (@($_.PSObject.Properties | ForEach-Object { "$($_.Name)=$($_.Value)" }) -join ' | '))") }
        }
    }
    catch { $Lines.Add("THROW|$(Format-ScText $_.Exception.Message)") }
    foreach ($Call in [System.AppDomain]::CurrentDomain.GetData('ScCalls').ToArray()) { $Lines.Add("CALL|$(Format-ScText $Call)") }
    if ($Unordered) { $Sorted = [string[]]$Lines.ToArray(); [array]::Sort($Sorted, [System.StringComparer]::Ordinal); $Lines = [System.Collections.Generic.List[string]]::new($Sorted) }
    foreach ($Line in @(Get-ScFileLine -Unordered:$Unordered)) { $Lines.Add($Line) }
    $Lines.ToArray()
}
