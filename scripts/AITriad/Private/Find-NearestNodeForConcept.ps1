# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Find-NearestNodeForConcept {
    <#
    .SYNOPSIS
        Finds the best-matching node (by cosine similarity on description embeddings) for
        one unmapped-concept vector, plus its nearest matches. Top3 preserves the original
        caller contract; Nearest contains up to -Count matches for wider searches.
    .PARAMETER ConceptVector
        The concept's embedding.
    .PARAMETER NodeEmbeddings
        Node id -> double[] vector (equal-length vectors to ConceptVector are compared;
        length-mismatched entries are skipped).
    .PARAMETER Count
        Maximum entries in Nearest. Default 3; Top3 is always at most three.
    .OUTPUTS
        [pscustomobject] { BestSimilarity (double, -1.0 if no comparable node);
        BestNodeId (string or $null); Top3 and Nearest (arrays of { NodeId; Similarity }) }.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][double[]]$ConceptVector,
        [Parameter(Mandatory)][hashtable]$NodeEmbeddings,
        [ValidateRange(1, 100)][int]$Count = 3
    )

    Set-StrictMode -Version Latest

    $bestSim = -1.0
    $bestNodeId = $null
    $topMatches = [System.Collections.Generic.List[PSObject]]::new()

    foreach ($NodeId in $NodeEmbeddings.Keys) {
        $nodeVec = $NodeEmbeddings[$NodeId]
        if ($nodeVec.Count -ne $ConceptVector.Count) { continue }

        $sim = Get-CosineSimilarity -A $ConceptVector -B $nodeVec
        if ($sim -gt $bestSim) {
            $bestSim = $sim
            $bestNodeId = $NodeId
        }
        $topMatches.Add([PSCustomObject]@{ NodeId = $NodeId; Similarity = [Math]::Round($sim, 4) })
    }

    $sorted = @($topMatches | Sort-Object Similarity -Descending)
    $top3 = @($sorted | Select-Object -First 3)
    $nearest = @($sorted | Select-Object -First $Count)

    return [PSCustomObject]@{ BestSimilarity = $bestSim; BestNodeId = $bestNodeId; Top3 = $top3; Nearest = $nearest }
}
