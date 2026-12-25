# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3179 (contract t/3149#9).

function Set-CampPersona {
    <#
    .SYNOPSIS
        Approves one camp's debater voice in a new topic. No model call.
    .EXAMPLE
        Set-CampPersona -Camp builder -Persona (New-CampPersona -Camp builder).result.builder
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][string]$Camp, [Parameter(Mandatory)][object]$Persona,
        [string]$Path
    )
    Set-StrictMode -Version Latest
    $Forward = @{} + $PSBoundParameters
    if (-not $Forward.ContainsKey('Path')) { $Forward['Path'] = Get-DataRoot }
    Write-Host "  Saving to the topic in $($Forward['Path'])" -ForegroundColor Cyan
    RosettaStone\Set-RSCampPersona @Forward
}
