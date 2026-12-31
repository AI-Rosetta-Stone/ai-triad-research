# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-NodeEmbeddingsCache {
    <#
    .SYNOPSIS
        Loads the cached node description embeddings from embeddings.json (t/3910 extraction
        from Get-TaxonomyHealthData). Returns $null if the file is absent or unreadable.
        Malformed node entries are skipped with a WARN so valid entries remain usable.
    .OUTPUTS
        [hashtable] node id -> double[] vector, or $null.
    .PARAMETER DataRoot
        Optional explicit data copy; defaults to the configured data root.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$DataRoot)

    Set-StrictMode -Version Latest

    $EmbPath = Join-Path (Get-TaxonomyDir -DataRoot $DataRoot) 'embeddings.json'
    if (-not (Test-Path $EmbPath)) { return $null }

    try {
        $EmbData = Get-Content -Raw -Path $EmbPath | ConvertFrom-Json
    }
    catch {
        Write-Warning "Get-NodeEmbeddingsCache: could not parse '$EmbPath': $($_.Exception.Message)"
        return $null
    }
    if ($null -eq $EmbData) {
        Write-Warning "Get-NodeEmbeddingsCache: '$EmbPath' contains JSON null; the meaning search is unavailable."
        return $null
    }
    $EmbNodes = if ($EmbData.PSObject.Properties['nodes']) { $EmbData.nodes } else { $null }
    if (-not $EmbNodes) {
        Write-Warning "Get-NodeEmbeddingsCache: '$EmbPath' has no nodes field; the meaning search is unavailable."
        return $null
    }
    $NodeEmbeddings = @{}
    foreach ($Prop in $EmbNodes.PSObject.Properties) {
        $Value = $Prop.Value
        if ($null -eq $Value -or -not $Value.PSObject.Properties['vector']) {
            Write-Warning "Get-NodeEmbeddingsCache: node '$($Prop.Name)' has no vector; it was skipped."
            continue
        }
        try {
            $Vector = [double[]]@($Value.vector)
            if ($Vector.Count -eq 0) { Write-Warning "Get-NodeEmbeddingsCache: node '$($Prop.Name)' has an empty vector; it was skipped."; continue }
            $NodeEmbeddings[$Prop.Name] = $Vector
        }
        catch {
            Write-Warning "Get-NodeEmbeddingsCache: node '$($Prop.Name)' has an invalid vector; it was skipped: $($_.Exception.Message)"
        }
    }
    return $NodeEmbeddings
}
