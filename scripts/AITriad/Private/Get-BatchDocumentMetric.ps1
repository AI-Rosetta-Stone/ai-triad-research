# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-BatchDocumentMetric {
    <#
    .SYNOPSIS
        One successful doc's entry in the extraction-metrics line (t/3910): its counts,
        source word count, and claim density (parameter #15).
    .DESCRIPTION
        claims_per_1k = (key points + factual claims) per 1,000 source words, rounded to 2
        places; $null when the word count is unknown or zero.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param(
        [Parameter(Mandatory)][object]$Result,
        [Parameter(Mandatory)][string]$SourcesDir
    )

    $DocSource = Join-Path $SourcesDir "$($Result.DocId)/metadata.json"
    $WordCount = 0
    $WordCountSource = 'metadata'
    if (Test-Path $DocSource) {
        try { $WordCount = (Get-Content $DocSource -Raw | ConvertFrom-Json).word_count ?? 0 } catch {}
    }
    if ($WordCount -le 0) {
        # No metadata.json in the corpus carries word_count (0 of 910, 2026-12-05), so the density was null for every document and the batch line said
        # N/A. Fall back to the snapshot's words, counted the way the summary pipeline counts them (Invoke-SummaryPipeline: $Text -split '\s+'), on the
        # text the model is given (Read-SnapshotForModel).
        $SnapPath = Join-Path $SourcesDir "$($Result.DocId)/snapshot.md"
        if (Test-Path -LiteralPath $SnapPath -PathType Leaf) {
            try { $WordCount = ((Read-SnapshotForModel -Path $SnapPath -CallerName 'Get-BatchDocumentMetric' 3>$null) -split '\s+').Count; $WordCountSource = 'snapshot' } catch { }
        }
    }
    return @{
        doc_id         = $Result.DocId
        key_points     = $Result.TotalPoints
        factual_claims = $Result.FactualCount
        unmapped       = $Result.UnmappedCount
        word_count     = $WordCount
        word_count_source = $WordCountSource
        claims_per_1k  = if ($WordCount -gt 0) { [Math]::Round(($Result.TotalPoints + $Result.FactualCount) / $WordCount * 1000, 2) } else { $null }
        elapsed_secs   = $Result.ElapsedSecs
        chunks         = $Result.ChunkCount
    }
}
