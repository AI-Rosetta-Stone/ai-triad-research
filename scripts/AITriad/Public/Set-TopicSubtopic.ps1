# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3177 (contract t/3149#9): the names people type to approve a setup stage. The files and git are RosettaStone's.

function Set-TopicSubtopic {
    <#
    .SYNOPSIS
        Approves a new topic's sub-topics (stage 2). The list given replaces the stored one; each keeps a stable id through renames.
    .EXAMPLE
        $Found.subtopics | Where-Object label -in 'Cost', 'Wildlife' | Set-TopicSubtopic
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory, ValueFromPipeline)][object[]]$Subtopic,
        [AllowEmptyString()][string]$DraftUpdatedAt,
        [string]$Path
    )
    begin {
        Set-StrictMode -Version Latest
        $All = [System.Collections.Generic.List[object]]::new()
    }
    process { foreach ($One in $Subtopic) { $All.Add($One) } }
    end {
        $Forward = @{} + $PSBoundParameters
        $Forward['Subtopic'] = $All.ToArray()
        if (-not $Forward.ContainsKey('Path')) { $Forward['Path'] = Get-DataRoot }
        Write-Host "  Saving to the topic in $($Forward['Path'])" -ForegroundColor Cyan
        RosettaStone\Set-RSTopicSubtopic @Forward
    }
}
