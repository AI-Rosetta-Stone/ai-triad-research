# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Add-RSTextHistoryEntry {
    <#
    .SYNOPSIS
        Appends a label_history or description_history entry to a taxonomy node.
    .DESCRIPTION
        RosettaStone's copy of AITriad's Add-TextHistoryEntry (t/2541 step 2, PA ruling t/2541#17 item 3): the same entry, but the date
        comes from -Now, never from the clock (PA item 5). A parity test holds it to the original (same inputs and instant, same node JSON);
        the original is deleted when its last caller moves (t/2621).
    .PARAMETER Node
        The taxonomy node PSObject.
    .PARAMETER Field
        Which field changed: 'label' or 'description'.
    .PARAMETER Previous
        The previous value (before modification). Omit for 'initial' source.
    .PARAMETER Value
        The new value (after modification).
    .PARAMETER Source
        Edit source: 'interactive', 'debate_reflection', 'batch_audit', 'initial'.
    .PARAMETER Reason
        Optional reason string for the change.
    .PARAMETER Now
        The instant of the apply; the entry's date is its yyyy-MM-dd.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]
        [PSObject]$Node,

        [Parameter(Mandatory)]
        [ValidateSet('label', 'description')]
        [string]$Field,

        [Parameter()]
        [string]$Previous,

        [Parameter(Mandatory)]
        [string]$Value,

        [Parameter(Mandatory)]
        [ValidateSet('interactive', 'debate_reflection', 'batch_audit', 'initial')]
        [string]$Source,

        [Parameter()]
        [string]$Reason,

        [Parameter(Mandatory)]
        [datetime]$Now
    )

    $HistoryProp = "${Field}_history"
    $Entry = [ordered]@{
        date   = $Now.ToString('yyyy-MM-dd')
        value  = $Value
        source = $Source
    }
    if ($Previous) { $Entry['previous'] = $Previous }
    if ($Reason)   { $Entry['reason'] = $Reason }

    if (-not $Node.PSObject.Properties[$HistoryProp]) {
        $Node | Add-Member -NotePropertyName $HistoryProp -NotePropertyValue @([PSCustomObject]$Entry) -Force
    } else {
        $Node.$HistoryProp = @($Node.$HistoryProp) + @([PSCustomObject]$Entry)
    }
    # t/3575: the node's stored testing figures describe the old wording. Readers recompute what is missing (lib/debate/testingFigures.ts).
    if ($Field -eq 'description' -and $Source -ne 'initial' -and $Node.PSObject.Properties['graph_attributes']) {
        $Attributes = $Node.graph_attributes
        if ($Attributes -is [System.Collections.IDictionary]) { $Attributes.Remove('testing_figures') }
        elseif ($Attributes -and $Attributes.PSObject.Properties['testing_figures']) { $Attributes.PSObject.Properties.Remove('testing_figures') }
    }
}
