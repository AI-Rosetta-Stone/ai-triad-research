# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function New-VernacularEditList {
    <#
    .SYNOPSIS
        The field edits Invoke-VernacularBatch writes for one file's generated plain descriptions (t/1897).
    .DESCRIPTION
        Every generated node gets plain_description and plain_description_version. A node that was marked hand-edited
        (plain_description_provenance human-edited or agent-corrected) and is being overwritten under -Force also gets a WARN
        and plain_description_provenance 'ai-generated', so the marker never claims a person wrote machine text.
    .PARAMETER FileResults
        Node id -> generated plain text, for one file.
    .PARAMETER MarkedIds
        Node id -> the hand-edited provenance it had, for every node -Force will overwrite.
    #>
    [CmdletBinding()]
    [OutputType([hashtable[]])]
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$FileResults,
        [Parameter(Mandatory)][System.Collections.IDictionary]$MarkedIds,
        [Parameter(Mandatory)][string]$Version
    )
    Set-StrictMode -Version Latest
    $Edits = [System.Collections.Generic.List[hashtable]]::new()
    foreach ($NodeId in $FileResults.Keys) {
        $Edits.Add(@{ NodeId = $NodeId; Field = 'plain_description';         Value = $FileResults[$NodeId] })
        $Edits.Add(@{ NodeId = $NodeId; Field = 'plain_description_version'; Value = $Version })
        if ($MarkedIds.Contains([string]$NodeId)) {
            Write-Warning "Invoke-VernacularBatch: -Force overwrote the $($MarkedIds[[string]$NodeId]) plain_description of $NodeId; its plain_description_provenance is now 'ai-generated'."
            $Edits.Add(@{ NodeId = $NodeId; Field = 'plain_description_provenance'; Value = 'ai-generated' })
        }
    }
    $Edits.ToArray()
}
