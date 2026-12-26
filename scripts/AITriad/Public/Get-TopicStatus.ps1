# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# A wrapper (scripts/RosettaStone/WRAPPER-RULE.md): only AITriad knows where the configured data root keeps its documents.
function Get-TopicStatus {
    <#
    .SYNOPSIS
        Returns setup progress, Topic Home measures and the next useful action (t/3181).
    .DESCRIPTION
        Read-only and model-free. The work is Get-RSTopicStatus's. A topic pack keeps its documents in its own sources
        folder; the AI topic keeps them in a separate repository, so for the configured data root without a sources
        folder the documents are counted where the configuration says they are (t/3466).
    .PARAMETER Path
        Pack or data root. Defaults to the session topic's PackRoot.
    .PARAMETER TopicContext
        Optional explicit topic context.
    .PARAMETER CheckIndex
        Recompute the summaries hash to report indexCurrent; otherwise indexCurrent is null.
    .OUTPUTS
        State, topicId, name, issue, budgetUsd, spentUsd, stages[], flagged[], measures, nextAction.
    .EXAMPLE
        Get-TopicStatus -Path ./energy-policy -CheckIndex
    .LINK
        Get-TopicCoverage
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([AllowEmptyString()][string]$Path, [psobject]$TopicContext, [switch]$CheckIndex)
    Set-StrictMode -Version Latest

    if ($Path -and -not $TopicContext) {
        $Full = [System.IO.Path]::GetFullPath($PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path)).TrimEnd('\', '/')
        if (-not (Test-Path -LiteralPath (Join-Path $Full 'sources') -PathType Container)) {
            $Configured = [System.IO.Path]::GetFullPath([string](Get-DataRoot)).TrimEnd('\', '/')
            $Compare = if ($IsWindows) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
            if ([string]::Equals($Full, $Configured, $Compare)) { $PSBoundParameters['TopicContext'] = Get-AITriadTopicContext }
        }
    }
    RosettaStone\Get-RSTopicStatus @PSBoundParameters
}
