# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2773: an organization's pov_alignment_derived in either stored form, through RosettaStone's camp-record twin (Read-RSCampRecord / Write-RSCampRecord).
# The AI pack's manifest lists acc/saf/skp for organization.pov_alignment_derived (the camp prefixes), so its file keeps { acc, saf, skp, provenance } byte for byte;
# a pack without an entry stores { camps: { <campKey>: ... }, provenance }. The counting itself is keyed by camp PREFIX (the node-id prefix); the map below
# turns a prefix into the camp key the twin works in.

function Get-AITOrgCampKeyByPrefix {
    # Camp prefix -> camp key, in manifest order.
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Manifest)
    $Map = [ordered]@{}
    foreach ($C in @($Manifest['camps'])) { $Map[[string]$C['prefix']] = [string]$C['key'] }
    $Map
}

function ConvertTo-AITOrgDerivedStored {
    # The record to persist: the per-camp counts (prefix -> json record) in the pack's form, then the provenance last (the order the file always had).
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$Manifest,
        [Parameter(Mandatory)][System.Collections.IDictionary]$CountsByPrefix,
        [Parameter(Mandatory)]$Provenance,
        [string]$DataRoot = ''
    )
    $ByPrefix = Get-AITOrgCampKeyByPrefix -Manifest $Manifest
    $Values = [ordered]@{}
    foreach ($P in $ByPrefix.Keys) { if ($CountsByPrefix.Contains($P)) { $Values[$ByPrefix[$P]] = $CountsByPrefix[$P] } }
    $Rec = RosettaStone\Write-RSCampRecord -Manifest $Manifest -RecordId 'organization.pov_alignment_derived' -Record @{} -Values $Values -DataRoot $DataRoot
    $Rec['provenance'] = $Provenance
    $Rec
}

function Read-AITOrgDerivedCamp {
    # The stored per-camp records of a raw pov_alignment_derived object (PSCustomObject or dictionary), read in either form: camp key -> raw record.
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Manifest, [AllowNull()]$Raw, [string]$DataRoot = '')
    $Dict = [ordered]@{}
    if ($Raw -is [System.Collections.IDictionary]) { foreach ($K in $Raw.Keys) { $Dict[[string]$K] = $Raw[$K] } }
    elseif ($null -ne $Raw) { foreach ($P in $Raw.PSObject.Properties) { $Dict[$P.Name] = $P.Value } }
    # The camp map's own value is a PSCustomObject from ConvertFrom-Json: the twin wants a dictionary under 'camps'.
    if ($Dict.Contains('camps') -and $Dict['camps'] -isnot [System.Collections.IDictionary] -and $null -ne $Dict['camps']) {
        $Inner = [ordered]@{}; foreach ($P in $Dict['camps'].PSObject.Properties) { $Inner[$P.Name] = $P.Value }; $Dict['camps'] = $Inner
    }
    (RosettaStone\Read-RSCampRecord -Manifest $Manifest -RecordId 'organization.pov_alignment_derived' -Record $Dict -DataRoot $DataRoot).Values
}
