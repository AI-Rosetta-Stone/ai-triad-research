# Claim extraction r5: the segment store of one document from its stored snapshot (step 1 on the baseline parse). Shared by
# Export-ClaimSegmentStore and the pilot runner (t/1298). The snapshot is read through Read-SnapshotForModel (mojibake repaired).

function Get-ClaimSegmentStoreForDoc {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$DocId, [string]$SourcesDir)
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
    $store
}
