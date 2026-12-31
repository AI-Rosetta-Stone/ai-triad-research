# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Invoke-AITWeeklyCuration {
    <#
    .SYNOPSIS
        Runs the week's document work: source check, then import and summary of the chosen documents, within a spending limit.
    .DESCRIPTION
        Works only in its own copies of the data and sources repositories and refuses the configured folders. It needs both
        copies to hold origin's main and no earlier curation pull request to be open. Every AI call is held to -BudgetUsd for
        the week (Monday to Sunday, US Eastern): the run first checks that a call is refused at a limit of 0, and stops at
        the first refusal. Each finished step is recorded, so a rerun continues where it stopped, keeps what was already
        spent and never summarizes a finished document again. A document whose import or summary did not finish is listed
        as 'incomplete' with its id and what is missing (snapshot, metadata, summary); only a missing summary is made on a
        rerun, nothing else is repaired. It adds no ideas, commits nothing and opens no pull request.
    .PARAMETER ReportPath
        The week's source report, checked by Test-AITSourceList. The run record goes in runs/ beside it.
    .PARAMETER DataRoot
        The run's own copy (git worktree) of ai-triad-data.
    .PARAMETER SourcesRoot
        The run's own copy (git worktree) of ai-triad-sources.
    .PARAMETER ChosenPath
        The documents to take: JSON [{ "url", "pov", "reason", "settled" }], at most 12. A document the source check did not
        accept needs "settled": true; a refused one is never taken. Required unless -Preview.
    .PARAMETER Preview
        Makes the checks and lists what would be taken. No AI call and no write.
    .PARAMETER BudgetUsd
        The week's hard limit for AI calls. 5 or less (D-350).
    .EXAMPLE
        Invoke-AITWeeklyCuration -ReportPath .\report.txt -DataRoot C:\work\data -SourcesRoot C:\work\sources -Preview
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][string]$ReportPath,
        [Parameter(Mandatory)][string]$DataRoot,
        [Parameter(Mandatory)][string]$SourcesRoot,
        [string]$ChosenPath,
        [switch]$Preview,
        [ValidateRange(0.01, 5.0)][double]$BudgetUsd = 5.0
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'
    if (-not (Test-Path -LiteralPath $ReportPath -PathType Leaf)) {
        throw (New-WeeklyError "The source report '$ReportPath' does not exist." 'Save this week''s report and pass its path.')
    }
    if (-not $Preview -and -not $ChosenPath) {
        throw (New-WeeklyError 'No chosen list was given.' @('Run with -Preview to see the accepted documents', 'Pass the list as -ChosenPath'))
    }
    $ReportPath = (Resolve-Path -LiteralPath $ReportPath).Path
    if ($ChosenPath) { $ChosenPath = (Resolve-Path -LiteralPath $ChosenPath).Path }
    Assert-WeeklyWorkCopy -Path $DataRoot -Name 'data'
    Assert-WeeklyWorkCopy -Path $SourcesRoot -Name 'sources'

    $Week = Get-WeeklyId
    $RunDir = Join-Path (Split-Path $ReportPath -Parent) 'runs'
    $RecordPath = Join-Path $RunDir "$Week.json"
    $SpendFile = Join-Path $RunDir "$Week.spend.json"
    $Camps = @((Get-TopicNodePrefixMap -DataRoot $DataRoot).Camps | ForEach-Object Key)

    $Saved = @{}
    foreach ($Name in 'AI_TRIAD_DATA_ROOT', 'AI_TRIAD_SOURCES_ROOT', 'AITRIAD_AI_SPEND_FILE') { $Saved[$Name] = [Environment]::GetEnvironmentVariable($Name) }
    try {
        $env:AI_TRIAD_DATA_ROOT = [System.IO.Path]::GetFullPath($DataRoot)
        $env:AI_TRIAD_SOURCES_ROOT = [System.IO.Path]::GetFullPath($SourcesRoot)
        if (-not $Preview) { $null = New-Item -ItemType Directory -Force -Path $RunDir }
        $CheckArgs = @{ Path = $ReportPath; OutFile = Join-Path $RunDir "$Week.checked.json"; WhatIf = [bool]$Preview }
        $Checked = @((Test-AITSourceList @CheckArgs).sources)
        $Choice = if ($ChosenPath) { @(Get-WeeklyChoice -Path $ChosenPath -Checked $Checked -Camps $Camps) }
        else { @($Checked | Where-Object status -eq 'accepted' | ForEach-Object { [pscustomobject]@{ Url = $_.url; Pov = ''; Refused = '' } }) }

        if ($Preview) {
            return [pscustomobject]@{
                Week = $Week; Preview = $true; SpentUsd = if (Test-Path -LiteralPath $SpendFile) { Read-WeeklySpent $SpendFile } else { 0.0 }
                RecordPath = $null
                Documents = @($Choice | ForEach-Object { [pscustomobject]@{ url = Hide-WeeklyEmail $_.Url; pov = $_.Pov; state = if ($_.Refused) { 'refused' } else { 'would take' }; docId = ''; reason = Hide-WeeklyEmail $_.Refused; costUsd = 0.0 } })
            }
        }

        # The limit must be seen to work before any paid call: at 0, a call is refused (t/3905#5 point 4).
        $Probe = Join-Path $RunDir "$Week.probe.json"
        Write-Utf8NoBom -Path $Probe -Value '{ "limitUsd": 0, "spentUsd": 0 }'
        $env:AITRIAD_AI_SPEND_FILE = $Probe
        $Answer = Invoke-WeeklyStep @{ Step = 'Probe' }
        if (-not $Answer.refused) {
            throw (New-WeeklyError 'A test call was not refused at a limit of 0, so the spending limit is not working.' 'Fix the spending limit before running.')
        }
        Remove-Item -LiteralPath $Probe
        Set-WeeklySpendFile -SpendFile $SpendFile -LimitUsd $BudgetUsd
        $env:AITRIAD_AI_SPEND_FILE = $SpendFile

        $Documents = [System.Collections.Generic.List[object]]::new()
        if (Test-Path -LiteralPath $RecordPath) {
            foreach ($Old in @((Get-Content -Raw -LiteralPath $RecordPath | ConvertFrom-Json).documents)) { $Documents.Add($Old) }
        }
        $Save = {
            Write-Utf8NoBom -Path $RecordPath -Value ([pscustomobject]@{ week = $Week; budgetUsd = $BudgetUsd; spentUsd = Read-WeeklySpent $SpendFile; documents = $Documents.ToArray() } | ConvertTo-Json -Depth 5)
        }
        $Marker = Join-Path $RunDir "$Week.importing.json"
        Resolve-WeeklyImport -MarkerPath $Marker -SourcesRoot $SourcesRoot -Documents $Documents
        $Stopped = ''
        foreach ($Item in $Choice) {
            $Key = Hide-WeeklyEmail $Item.Url
            $Entry = @($Documents | Where-Object url -ceq $Key) | Select-Object -First 1
            if (-not $Entry) {
                $Entry = [pscustomobject]@{ url = $Key; pov = $Item.Pov; state = 'chosen'; docId = ''; reason = ''; missing = @(); costUsd = 0.0; lastRunUsd = 0.0 }
                $Documents.Add($Entry)
            }
            if ($Entry.state -eq 'summarized') { continue }
            # Half an import is left for a person: importing again would make a second copy or be refused as a duplicate.
            if (@($Entry.missing | Where-Object { $_ -ne 'summary' }).Count -gt 0) { continue }
            if ($Item.Refused) { $Entry.state = 'refused'; $Entry.reason = Hide-WeeklyEmail $Item.Refused; continue }
            # A document is not started when less is left than the dearest one so far this week.
            $Dearest = [double](@($Documents | ForEach-Object lastRunUsd) | Measure-Object -Maximum).Maximum
            if (-not $Stopped -and $Dearest -gt 0 -and $BudgetUsd - (Read-WeeklySpent $SpendFile) -lt $Dearest) { $Stopped = 'not enough of the weekly limit left for another document' }
            if ($Stopped) { $Entry.reason = "left out: $Stopped"; continue }

            $Before = Read-WeeklySpent $SpendFile
            if (-not $Entry.docId) {
                # Recorded before the import, so a run killed during it can still say what was left.
                Write-Utf8NoBom -Path $Marker -Value (@{ url = $Key; before = @(Get-WeeklyDocumentFolders $SourcesRoot) } | ConvertTo-Json)
                & $Save
                $Import = Invoke-WeeklyStep @{ Step = 'Import'; Url = $Item.Url; Pov = $Item.Pov }
                if ($Import.ok -and $Import.docId) { $Entry.docId = $Import.docId; $Entry.state = 'imported'; $Entry.reason = '' }
                else {
                    $Entry.state = 'failed'; $Entry.reason = "import: $(Hide-WeeklyEmail $Import.error)"
                    Resolve-WeeklyImport -MarkerPath $Marker -SourcesRoot $SourcesRoot -Documents $Documents
                }
                if ($Import.refused) {
                    $Stopped = 'the weekly spending limit was reached'
                    # The import went on without the AI, so its metadata is not the real thing.
                    if ($Entry.docId) { $Entry.missing = @('metadata', 'summary'); $Entry.state = 'incomplete'; $Entry.reason = "left out: $Stopped" }
                }
                & $Save
                Remove-Item -LiteralPath $Marker
            }
            $Whole = @($Entry.missing | Where-Object { $_ -ne 'summary' }).Count -eq 0
            if ($Entry.docId -and $Whole -and -not $Stopped) {
                $Summary = Invoke-WeeklyStep @{ Step = 'Summary'; DocId = $Entry.docId }
                if ($Summary.refused) { $Stopped = 'the weekly spending limit was reached'; $Entry.state = 'cut off'; $Entry.reason = 'the summary was cut off by the limit; it is redone on the next run' }
                elseif ($Summary.ok) { $Entry.state = 'summarized'; $Entry.reason = ''; $Entry.missing = @() }
                else { $Entry.state = 'incomplete'; $Entry.missing = @('summary'); $Entry.reason = "summary: $(Hide-WeeklyEmail $Summary.error)" }
            }
            elseif ($Entry.docId -and $Whole) { $Entry.state = 'incomplete'; $Entry.missing = @('summary'); $Entry.reason = "left out: $Stopped" }
            $Entry.lastRunUsd = [math]::Round((Read-WeeklySpent $SpendFile) - $Before, 6)
            $Entry.costUsd = [math]::Round([double]$Entry.costUsd + $Entry.lastRunUsd, 6)
            & $Save
        }
        & $Save
        [pscustomobject]@{ Week = $Week; Preview = $false; SpentUsd = Read-WeeklySpent $SpendFile; RecordPath = $RecordPath; Documents = $Documents.ToArray() }
    }
    finally {
        foreach ($Name in $Saved.Keys) { [Environment]::SetEnvironmentVariable($Name, $Saved[$Name]) }
    }
}
