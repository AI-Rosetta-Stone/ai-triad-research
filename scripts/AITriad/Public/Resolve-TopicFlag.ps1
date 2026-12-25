# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3177 (contract t/3149#9): the names people type to approve a setup stage. The files and git are RosettaStone's.

function Resolve-TopicFlag {
    <#
    .SYNOPSIS
        Clears one "drafted from an earlier version" flag of a topic, once you have decided about the item.
    .EXAMPLE
        Resolve-TopicFlag -Kind persona -Id advocate
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory, ValueFromPipelineByPropertyName)][string]$Kind,
        [Parameter(Mandatory, ValueFromPipelineByPropertyName)][string]$Id,
        [Parameter(ValueFromPipelineByPropertyName)][string]$Camp,
        [string]$Path
    )
    process {
        Set-StrictMode -Version Latest
        $Forward = @{} + $PSBoundParameters
        if (-not $Forward.ContainsKey('Path')) { $Forward['Path'] = Get-DataRoot }
        Write-Host "  Saving to the topic in $($Forward['Path'])" -ForegroundColor Cyan
        RosettaStone\Resolve-RSTopicFlag @Forward
    }
}
