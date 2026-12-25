# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Test-RSTopicChange {
    <#
    .SYNOPSIS
        Checks topic-pack changes without running any pack content (t/3301).
    .DESCRIPTION
        Scans text for hard-coded secrets, validates topic.json and the taxonomy loader shape, and checks
        every non-deprecated situation for BDI interpretations under the camp keys in topic.json. Pack
        hooks and scripts are read as text only: they are never imported, dot-sourced or executed. Findings
        use pack-relative paths and never include a matched secret value. Passed is false only for an 'error'
        finding; an incomplete situation is a 'warning'.
    .PARAMETER Path
        Topic-pack folder. A pack still being set up, without topic.json, receives the secret scan only.
    .PARAMETER Files
        Optional pack-relative paths whose text is secret-scanned. Structural pack checks still run.
    .OUTPUTS
        PSCustomObject { Passed, Path, Findings[] }. The function never exits the host.
    .EXAMPLE
        Test-RSTopicChange -Path ./energy-policy
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Path,
        [string[]]$Files
    )
    Set-StrictMode -Version Latest
    $fullPath = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path).TrimEnd('\', '/')
    if (-not (Test-Path -LiteralPath $fullPath -PathType Container)) {
        throw (New-RSActionableError -Goal 'Check a topic change' `
            -Problem "Topic pack directory not found: $fullPath" `
            -Location 'Test-RSTopicChange' `
            -NextSteps @('Pass an existing topic-pack directory with -Path'))
    }
    $findings = @(Get-RSTopicChangeFinding -PackRoot $fullPath -Files $Files)
    [pscustomobject]@{
        Passed   = (@($findings | Where-Object Severity -EQ 'error').Count -eq 0)
        Path     = $fullPath
        Findings = $findings
    }
}
