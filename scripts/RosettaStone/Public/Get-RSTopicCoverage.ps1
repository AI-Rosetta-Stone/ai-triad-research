# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-RSTopicCoverage {
    <#
    .SYNOPSIS
        Returns camps against sub-topics, with documents, nodes and sourced nodes per cell (t/3181).
    .DESCRIPTION
        Assignment uses stored embeddings and cosine similarity when available, otherwise lexical overlap.
        Nodes below the assignment threshold are reported under `unassigned`. No model is called.
    .PARAMETER Path
        Pack root. Defaults to the session topic's PackRoot.
    .PARAMETER TopicContext
        Optional explicit topic context used when Path is not supplied.
    .OUTPUTS
        Cells (camp, subtopic, documents, nodes, sourcedNodes).
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param([AllowEmptyString()][string]$Path, [psobject]$TopicContext)
    Set-StrictMode -Version Latest
    $packRoot = Resolve-TopicPackRoot -Path $Path -TopicContext $TopicContext
    if (-not (Test-Path -LiteralPath (Join-Path $packRoot 'setup' 'subtopics.json') -PathType Leaf)) { return @() }
    $view = New-TopicStatusContext -Path $Path -TopicContext $TopicContext
    return @($view.Cells)
}
