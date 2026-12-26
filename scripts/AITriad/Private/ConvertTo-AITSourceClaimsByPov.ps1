# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-AITSourceCampPropertyMap {
    <#
    .SYNOPSIS
        The properties of Get-AITSource's ClaimsByPov on the open topic: camp key -> property name (t/1973 slice 24; t/3448).
    .DESCRIPTION
        On the AI topic the output does not change: ClaimsByPov stays { Accelerationist; Safetyist; Skeptic; Situations }, and a camp this table does not name has no property.
        On any other topic there is one property per camp, under the camp's key, plus situations (t/3448).
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.Specialized.OrderedDictionary])]
    param()
    $Maps = Get-TopicNodePrefixMap
    if (-not $Maps['TopicId'] -or $Maps['TopicId'] -ceq 'ai-policy') {
        return [ordered]@{ accelerationist = 'Accelerationist'; safetyist = 'Safetyist'; skeptic = 'Skeptic'; situations = 'Situations' }
    }
    $Own = [ordered]@{}
    foreach ($Key in (@($Maps.CampKeys) + 'situations')) { $Own[$Key] = $Key }
    $Own
}

function New-AITSourceClaimsByPov {
    # A ClaimsByPov with every count of the open topic at 0.
    [CmdletBinding()]
    [OutputType([PSCustomObject])]
    param()
    Set-StrictMode -Version Latest
    $Zero = [ordered]@{}
    foreach ($Name in (Get-AITSourceCampPropertyMap).Values) { $Zero[$Name] = 0 }
    [PSCustomObject]$Zero
}

function ConvertTo-AITSourceClaimsByPov {
    <#
    .SYNOPSIS
        Builds the ClaimsByPov PSCustomObject from an index entry or metadata object (t/3910
        decomposition, no behavior change). Shared by both Get-AITSource code paths.
    .DESCRIPTION
        Prefers the new node_references_by_pov key, falls back to the legacy claims_by_pov
        key, and defaults every count to 0 when the chosen key or its sub-fields are absent.
    .PARAMETER Meta
        The index entry OR the parsed metadata.json object.
    .OUTPUTS
        [PSCustomObject] with the properties Get-AITSourceCampPropertyMap names.
    #>
    [CmdletBinding()]
    [OutputType([PSCustomObject])]
    param([Parameter(Mandatory)][PSObject]$Meta)
    Set-StrictMode -Version Latest

    $ClaimsPov = New-AITSourceClaimsByPov
    $Props = $Meta.PSObject.Properties
    $CbpKey = if ($Props['node_references_by_pov']) { 'node_references_by_pov' } elseif ($Props['claims_by_pov']) { 'claims_by_pov' } else { $null }
    if ($CbpKey -and $Meta.$CbpKey) {
        $Cbp = $Meta.$CbpKey
        $CbpProps = $Cbp.PSObject.Properties
        # The camp keys are the active topic's (manifest order), then situations; each fills its fixed property through the wrapper table.
        $Shape = Get-AITSourceCampPropertyMap
        foreach ($Key in (@((Get-TopicNodePrefixMap).CampKeys) + 'situations')) {
            if ($Shape.Contains($Key) -and $CbpProps[$Key]) { $ClaimsPov.($Shape[$Key]) = [int]$Cbp.$Key }
        }
    }
    return $ClaimsPov
}
