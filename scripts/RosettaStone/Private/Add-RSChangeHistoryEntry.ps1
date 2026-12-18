# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Appends a change history entry to a taxonomy node, capped at 5 entries (FIFO).
.DESCRIPTION
    RosettaStone's copy of AITriad's Add-ChangeHistoryEntry (t/2541 step 2, PA ruling t/2541#17 item 3): the same entry, but the date
    is -Now as ISO 8601 ('o'), never the clock (PA item 5). The original's -At (a caller's fixed stamp) is not copied: the one caller here
    passes the apply's instant. A parity test holds it to the original; the original is deleted when its last caller moves (t/2621).
.PARAMETER Node
    The taxonomy node PSObject (from ConvertFrom-Json).
.PARAMETER Action
    The action type: created, modified, deprecated.
.PARAMETER Fields
    Array of field names that changed (e.g., 'description', 'graph_attributes.confidence').
.PARAMETER Now
    The instant of the apply.
#>
function Add-RSChangeHistoryEntry {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]
        [PSObject]$Node,

        [Parameter(Mandatory)]
        [ValidateSet('created', 'modified', 'deprecated')]
        [string]$Action,

        [Parameter(Mandatory)]
        [string[]]$Fields,

        [Parameter(Mandatory)]
        [datetime]$Now
    )

    $Entry = [ordered]@{
        date   = $Now.ToString('o')
        action = $Action
        fields = @($Fields)
    }

    if (-not $Node.PSObject.Properties['change_history']) {
        $Node | Add-Member -NotePropertyName 'change_history' -NotePropertyValue @($Entry) -Force
    } else {
        # Prepend new entry and cap at 5 (FIFO — newest first)
        $History = @($Entry) + @($Node.change_history)
        if ($History.Count -gt 5) {
            $History = $History[0..4]
        }
        $Node.change_history = $History
    }
}
