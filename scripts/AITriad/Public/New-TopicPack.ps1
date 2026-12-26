# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3174 (contract t/3149#9): the names people type for a topic pack. The pack's files, locks and git are RosettaStone's;
# Use-TopicPack is here because only AITriad turns its environment into what its commands read (scripts/RosettaStone/WRAPPER-RULE.md).

function New-TopicPack {
    <#
    .SYNOPSIS
        Creates an empty topic pack and makes its first commit. It does not open it: run Use-TopicPack.
    .DESCRIPTION
        A folder inside OneDrive (the OneDrive, OneDriveConsumer and OneDriveCommercial environment variables) is refused.
    .EXAMPLE
        New-TopicPack -Path '~/AI Triad topics/Energy policy' -Name 'Energy policy' | ForEach-Object { Use-TopicPack $_.Path }
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory, Position = 0)][string]$Path,
        [Parameter(Mandatory, Position = 1)][string]$Name
    )
    Set-StrictMode -Version Latest
    RosettaStone\New-RSTopicPack @PSBoundParameters -SyncedFolder $env:OneDrive, $env:OneDriveConsumer, $env:OneDriveCommercial
}
