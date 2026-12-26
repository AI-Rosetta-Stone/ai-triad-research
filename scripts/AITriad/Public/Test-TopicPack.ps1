# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

. (Join-Path $PSScriptRoot '..' 'Private' 'TopicPackValidation.ps1')

function Test-TopicPack {
    <#
    .SYNOPSIS
        Checks that a topic is complete and safe to share or publish (t/3182).
    .DESCRIPTION
        Uses the same read-only core as Test-RSTopicChange, then checks named files and node ids,
        a stated licence, the 100 MB limit in both repositories, private sources in pack history,
        and current source/source-list indexes. On a topic other than the AI topic it also checks that each quoted
        source has a web address and that no summary quotes more than 20% of its source or 1,500 words. Returns the sourced share and every safe finding;
        it never calls a model and never writes the pack. Run Build-NodeSourceIndex and
        Export-SourcesIndex for the repairs named by index findings.
    .PARAMETER Path
        Topic pack root. Defaults to the active data root.
    .PARAMETER RepoRoot
        Code checkout used for data configuration when Path is omitted.
    .OUTPUTS
        PSCustomObject { Passed, Path, Findings[], Measures }.
    .EXAMPLE
        Test-TopicPack -Path ./energy-policy
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [AllowEmptyString()][string]$Path,
        [string]$RepoRoot = $script:RepoRoot
    )
    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'
    if (-not $Path) { $Path = Get-DataRoot }
    $fullPath = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path).TrimEnd('\', '/')
    if (-not (Test-Path -LiteralPath $fullPath -PathType Container)) {
        throw (New-ActionableError -AsErrorRecord `
            -Goal 'Check a topic pack before sharing it' `
            -Problem "Topic pack directory not found: $fullPath" `
            -Location 'Test-TopicPack' `
            -NextSteps @('Pass an existing topic-pack directory with -Path'))
    }

    $base = Test-RSTopicChange -Path $fullPath
    $findings = [System.Collections.Generic.List[pscustomobject]]::new()
    foreach ($finding in @($base.Findings)) { $findings.Add($finding) }
    foreach ($finding in @(Get-TopicPackCompletionFinding -PackRoot $fullPath)) { $findings.Add($finding) }

    $measures = $null
    try {
        $status = Get-RSTopicStatus -Path $fullPath -CheckIndex
        $measures = [pscustomobject]@{
            Evidenced = $status.Measures.Evidenced
            CitedNotEvidenced = $status.Measures.CitedNotEvidenced
            NoSource = $status.Measures.NoSource
            NodesNotIndexed = $status.Measures.NodesNotIndexed
            Documents = $status.Measures.Documents
            IndexCurrent = $status.Measures.IndexCurrent
        }
    }
    catch {
        if (-not @($findings | Where-Object Code -EQ 'status_unreadable').Count) {
            $findings.Add([pscustomobject]@{ Severity = 'error'; Code = 'status_unreadable'; Path = 'topic.json'; Message = "The sourced share could not be read: $($_.Exception.Message)" })
        }
    }
    [pscustomobject]@{
        Passed = ($findings.Count -eq 0)
        Path = $fullPath
        Findings = $findings.ToArray()
        Measures = $measures
    }
}
