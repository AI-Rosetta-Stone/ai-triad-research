# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-AphorismGap {
    <#
    .SYNOPSIS
        POV nodes that should carry an aphorism but have none (t/1484).
    .DESCRIPTION
        Applies the same eligibility rule as New-NodeAphorism / Invoke-AphorismBatch: a node is
        eligible unless it is superseded, its description is empty or under 20 characters, begins 'A thematic
        pillar', or the label or description begins '[DEPRECATED]'. Returns the eligible nodes
        whose graph_attributes.aphorism is missing or blank, so a node-creating path that skips
        Set-NodeAphorism is seen (Get-TaxonomyHealth WARNs on a non-empty result).
    .PARAMETER TaxonomyPath
        POV taxonomy directory. Defaults to Get-TaxonomyDir.
    .OUTPUTS
        [pscustomobject[]] with Pov and Id, sorted by Id.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param([string]$TaxonomyPath)

    Set-StrictMode -Version Latest

    if (-not $TaxonomyPath) { $TaxonomyPath = Get-TaxonomyDir }
    $Gap = [System.Collections.Generic.List[object]]::new()
    $PovFiles = Get-TopicPovFileMapForRead -CampsOnly
    foreach ($Pov in $PovFiles.Keys) {
        $File = Join-Path $TaxonomyPath $PovFiles[$Pov]
        if (-not (Test-Path -LiteralPath $File)) { Write-Warning "Get-AphorismGap: no taxonomy file for '$Pov' at $File; its nodes are not checked."; continue }
        $Doc = Get-Content -LiteralPath $File -Raw -Encoding UTF8 | ConvertFrom-Json
        if (-not $Doc.PSObject.Properties['nodes']) { continue }
        foreach ($Node in @(Select-SelectableTaxonomyNode -Nodes @($Doc.nodes))) {   # a superseded node is left empty on purpose
            $Desc  = if ($Node.PSObject.Properties['description']) { [string]$Node.description } else { '' }
            $Label = if ($Node.PSObject.Properties['label']) { [string]$Node.label } else { '' }
            if ([string]::IsNullOrWhiteSpace($Desc) -or $Desc.Length -lt 20) { continue }
            if ($Desc.StartsWith('A thematic pillar')) { continue }
            if ($Desc.StartsWith('[DEPRECATED]') -or $Label.StartsWith('[DEPRECATED]')) { continue }
            $Aph = ''
            if ($Node.PSObject.Properties['graph_attributes'] -and $Node.graph_attributes -and
                $Node.graph_attributes.PSObject.Properties['aphorism']) {
                $Aph = [string]$Node.graph_attributes.aphorism
            }
            if ([string]::IsNullOrWhiteSpace($Aph)) {
                $Gap.Add([pscustomobject]@{ Pov = $Pov; Id = [string]$Node.id })
            }
        }
    }
    return @($Gap | Sort-Object Id)
}
