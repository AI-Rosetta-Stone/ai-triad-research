# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-AITSourceCampPropertyMap {
    <#
    .SYNOPSIS
        The AI-named output surface of the source commands (t/1973 slice 24, PA ruling t/1973#47 item 2): camp key -> the fixed property name Get-AITSource's ClaimsByPov carries.
    .DESCRIPTION
        The public output does not change: ClaimsByPov stays { Accelerationist; Safetyist; Skeptic; Situations }. Inside, the commands count per camp key from the active topic's
        manifest and fill these properties through this one table. A camp the table does not name has no property in this output. The topic-neutral map becomes the platform
        command's output when the command moves (phase 7, t/2075#8 item 2).
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.Specialized.OrderedDictionary])]
    param()
    [ordered]@{ accelerationist = 'Accelerationist'; safetyist = 'Safetyist'; skeptic = 'Skeptic'; situations = 'Situations' }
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
        [PSCustomObject] { Accelerationist; Safetyist; Skeptic; Situations }
    #>
    [CmdletBinding()]
    [OutputType([PSCustomObject])]
    param([Parameter(Mandatory)][PSObject]$Meta)
    Set-StrictMode -Version Latest

    $ClaimsPov = [PSCustomObject]@{ Accelerationist = 0; Safetyist = 0; Skeptic = 0; Situations = 0 }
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
