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
    # canonical.txt is full text and the data repository is public: refuse an -OutDir inside the data root (TL t/2040#3, fail closed).
    $dataRoot = Get-DataRoot
    if (Test-PathInsideDirectory -Path $OutDir -Root $dataRoot) {
        throw (New-ActionableError -AsErrorRecord `
            -Goal 'Export the claim segment store' `
            -Problem "-OutDir '$OutDir' is inside the data root '$dataRoot'. The export writes canonical.txt (the full source text), and the data repository is public." `
            -Location 'Export-ClaimSegmentStore' `
            -NextSteps @('Pass an -OutDir outside the data root, for example a folder under your user profile such as ~/r5-segments (not C:/tmp: it is world-writable)', 'Or write to the sources layout (ai-triad-sources), which is private'))
    }
    $store = Get-ClaimSegmentStoreForDoc -DocId $DocId -SourcesDir $SourcesDir
    $dir = Join-Path $OutDir $DocId
    $path = Join-Path $dir ($store.parse_version + '.json')
    if ($PSCmdlet.ShouldProcess($path, 'Write the claim segment store')) {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        # canonical.txt is the text every segment's start and end index (t/1412); the store JSON carries only its sha256.
        $json = $store | Select-Object -ExcludeProperty canonical_text | ConvertTo-Json -Depth 8
        Write-Utf8NoBom -Path $path -Value $json   # the guarded funnel: LF, UTF-8 no BOM, trailing newline
        [System.IO.File]::WriteAllText((Join-Path $dir 'canonical.txt'), [string]$store.canonical_text, [System.Text.UTF8Encoding]::new($false))   # exact bytes: the hash covers them
        Write-Verbose "Export-ClaimSegmentStore: $($store.segments.Count) segment(s), $(@($store.segments | Where-Object eligible).Count) eligible, parse_version $($store.parse_version.Substring(0, 12)) -> $path"
    }
    if ($PassThru) { $store }
}
