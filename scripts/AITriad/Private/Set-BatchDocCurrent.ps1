# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Set-BatchDocCurrent {
    <#
    .SYNOPSIS
        Invoke-BatchSummary STEP 4 (t/3910): stamp docs that need no reprocessing as
        current for this taxonomy version, without any API call.
    .DESCRIPTION
        Sets summary_version, summary_status = 'current' and summary_checked in each
        doc's metadata.json. It never touches summary_updated (t/2760): that means the summary was
        regenerated; summary_checked means 'confirmed current for this taxonomy version'.
        A failed write only WARNs; the batch continues.
    #>
    [CmdletBinding()]
    param(
        [AllowEmptyCollection()][System.Collections.Generic.List[hashtable]]$Doc,
        [Parameter(Mandatory)][string]$TaxonomyVersion,
        [Parameter(Mandatory)][string]$Now
    )

    foreach ($Item in $Doc) {
        try {
            $MetaRaw     = Get-Content $Item.MetaFile -Raw
            # Shape-preserving read (t/4366): a bare -AsHashtable read coerces ISO strings such as
            # import_time to [datetime], which this whole-object rewrite re-emits in the local offset.
            $MetaUpdated = ConvertFrom-JsonPreserveShape -Json $MetaRaw -AsOrderedHashtable
            $MetaUpdated['summary_version'] = $TaxonomyVersion
            # t/1246: flag an under-extracted summary here too (needs the stored total_claims; absent = not tested, WARN).
            $StoredClaims = if ($MetaUpdated.Contains('total_claims')) { $MetaUpdated['total_claims'] } else { $null }
            $Under = Get-SummaryStatusForClaimCount -Doc $Item -FactualClaimCount $StoredClaims
            $MetaUpdated['summary_status']  = $Under.Status
            $MetaUpdated['summary_checked'] = $Now   # t/2760: never summary_updated (that is regeneration only)
            if (-not (Test-SourcesWriteAllowed -Path $Item.MetaFile)) { continue }   # the guard WARNs
            Write-Utf8NoBom -Path $Item.MetaFile -Value ($MetaUpdated | ConvertTo-Json -Depth 10)
            Write-Info "  Marked current: $($Item.DocId)"
        } catch {
            Write-Warn "  Could not update metadata for $($Item.DocId): $_"
        }
    }
}
