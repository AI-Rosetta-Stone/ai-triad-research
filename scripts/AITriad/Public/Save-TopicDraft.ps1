# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3174 (contract t/3149#9): the names people type for a topic pack. The pack's files, locks and git are RosettaStone's;
# Use-TopicPack is here because only AITriad turns its environment into what its commands read (scripts/RosettaStone/WRAPPER-RULE.md).

function Save-TopicDraft {
    <#
    .SYNOPSIS
        Saves your working draft of one setup stage. Refused when someone else saved it since you opened it, or while the stage runs.
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][ValidateRange(1, 9)][int]$Stage,
        [Parameter(Mandatory)][System.Collections.IDictionary]$Draft,
        [AllowEmptyString()][string]$DraftUpdatedAt = '',
        [string]$Path
    )
    Set-StrictMode -Version Latest
    if (-not $PSBoundParameters.ContainsKey('Path')) { $PSBoundParameters['Path'] = Get-DataRoot }
    Write-Host "  Saving to the topic in $($PSBoundParameters['Path'])" -ForegroundColor Cyan
    RosettaStone\Save-RSTopicDraft @PSBoundParameters
}
