# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3177 (contract t/3149#9): the names people type to approve a setup stage. The files and git are RosettaStone's.

function Set-TopicCamp {
    <#
    .SYNOPSIS
        Approves a new topic's camps (stage 3) and writes its topic.json. The list given replaces the stored one.
    .DESCRIPTION
        Two to five camps with key, prefix, label, role, description and proponents. Colour and symbol come from the palette.
        A camp's key and prefix cannot change once a node uses them. -WhatIf lists what a change would flag and saves nothing.
    .EXAMPLE
        $Found.camps | Set-TopicCamp -FactCheck
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory, ValueFromPipeline)][object[]]$Camp,
        [switch]$PolicyActions,
        [switch]$FactCheck,
        [AllowEmptyString()][string]$DraftUpdatedAt,
        [string]$Path
    )
    begin {
        Set-StrictMode -Version Latest
        $All = [System.Collections.Generic.List[object]]::new()
    }
    process { foreach ($One in $Camp) { $All.Add($One) } }
    end {
        $Forward = @{} + $PSBoundParameters
        $Forward['Camp'] = $All.ToArray()
        if (-not $Forward.ContainsKey('Path')) { $Forward['Path'] = Get-DataRoot }
        Write-Host "  Saving to the topic in $($Forward['Path'])" -ForegroundColor Cyan
        RosettaStone\Set-RSTopicCamp @Forward
    }
}
