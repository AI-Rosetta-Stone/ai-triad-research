# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Export-ClaimSegmentStore {
    <#
    .SYNOPSIS
        Builds the claim-extraction segment store (spec r5 step 1) for one source document from its stored snapshot, on the
        baseline converter, and writes it as <OutDir>/<DocId>/<parse_version>.json (t/1265, W1).
    .DESCRIPTION
        Reads sources/<DocId>/snapshot.md through Read-SnapshotForModel (encoding repaired, data URIs stripped), and the
        card fields (title, authors, date_published, source_type) from metadata.json. Runs Convert-SnapshotToSegmentStore:
        hyphen joins, repeated-line page-furniture removal (the baseline text has no coordinates, so the geometric rule is
        not available and the fallback is logged), blocks, sentences, non-claim marks, quality flags. No model call, no spend.
        The file name is the parse_version (the sha256 of the ordered segment ids, kinds and texts), so an unchanged parse
        writes the same file. Nothing is written to a data repository: pass an -OutDir of your own.
    .PARAMETER DocId
        The source document id (a folder of the sources checkout).
    .PARAMETER OutDir
        The folder for the store files.
    .PARAMETER SourcesDir
        The ai-triad-sources directory. Defaults to Get-SourcesDir.
    .PARAMETER PassThru
        Also return the store object.
    .EXAMPLE
        Export-ClaimSegmentStore -DocId when-bad-data-leads-good-models-2026 -OutDir C:/tmp/r5-segments -PassThru
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][string]$DocId,
        [Parameter(Mandatory)][string]$OutDir,
        [string]$SourcesDir,
        [switch]$PassThru
    )
    Set-StrictMode -Version Latest
    if (-not $SourcesDir) { $SourcesDir = Get-SourcesDir }
    $snap = Join-Path (Join-Path $SourcesDir $DocId) 'snapshot.md'
    $metaPath = Join-Path (Join-Path $SourcesDir $DocId) 'metadata.json'
    if (-not (Test-Path -LiteralPath $snap -PathType Leaf)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Build the claim segment store for a document' -Problem "No snapshot for '$DocId' at '$snap'." `
            -Location 'Export-ClaimSegmentStore.ps1' -NextSteps @('Check the document id', 'Check the sources directory (-SourcesDir or the data-root configuration)'))
    }
    $meta = @{}
    if (Test-Path -LiteralPath $metaPath -PathType Leaf) {
        $m = [System.IO.File]::ReadAllText($metaPath) | ConvertFrom-Json
        foreach ($k in 'title', 'source_type') { if ($m.PSObject.Properties[$k] -and $m.$k) { $meta[$k] = [string]$m.$k } }
        if ($m.PSObject.Properties['authors'] -and $m.authors) { $meta['author'] = (@($m.authors) -join '; ') }
        if ($m.PSObject.Properties['date_published'] -and $m.date_published) { $meta['date'] = [string]$m.date_published }
    }
    else { Write-Warning "Export-ClaimSegmentStore: no metadata.json for '$DocId'; title, author and date come from the snapshot wrapper only." }
    $text = Read-SnapshotForModel -Path $snap -CallerName 'Export-ClaimSegmentStore'
    $store = Convert-SnapshotToSegmentStore -Text $text -Metadata $meta -DocId $DocId -RawDocumentHash ((Get-FileHash -LiteralPath $snap -Algorithm SHA256).Hash.ToLowerInvariant())
    $dir = Join-Path $OutDir $DocId
    $path = Join-Path $dir ($store.parse_version + '.json')
    if ($PSCmdlet.ShouldProcess($path, 'Write the claim segment store')) {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        $json = $store | ConvertTo-Json -Depth 8
        [System.IO.File]::WriteAllText($path, ($json -replace "`r`n", "`n") + "`n", [System.Text.UTF8Encoding]::new($false))
        Write-Verbose "Export-ClaimSegmentStore: $($store.segments.Count) segment(s), $(@($store.segments | Where-Object eligible).Count) eligible, parse_version $($store.parse_version.Substring(0, 12)) -> $path"
    }
    if ($PassThru) { $store }
}
