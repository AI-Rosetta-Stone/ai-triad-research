# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3177 (contract t/3149#9): the names people type to approve a setup stage. The files and git are RosettaStone's.

function Set-TopicIssue {
    <#
    .SYNOPSIS
        Approves the issue of a new topic (stage 1): its sentence, id, domain phrase, scope and budget. -BudgetUsd alone changes the budget.
    .DESCRIPTION
        The topic id cannot change once approved. A later change of the issue or scope flags what was drafted from the older text;
        -WhatIf lists those and saves nothing.
    .EXAMPLE
        Set-TopicIssue -Issue 'Should the region build tidal power?' -TopicId tidal-power -DomainPhrase 'tidal power' -BudgetUsd 5
    #>
    [CmdletBinding(SupportsShouldProcess, DefaultParameterSetName = 'Budget')]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory, ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][string]$Issue,
        [Parameter(Mandatory, ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][string]$TopicId,
        [Parameter(Mandatory, ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][string]$DomainPhrase,
        [Parameter(ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][string[]]$ScopeIn,
        [Parameter(ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][string[]]$ScopeOut,
        [Parameter(ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][string]$CoreProposition,
        [Parameter(ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][Alias('Tensions')][string[]]$Tension,
        [Parameter(Mandatory, ParameterSetName = 'Budget')][Parameter(ParameterSetName = 'Issue')][double]$BudgetUsd,
        [Parameter(ParameterSetName = 'Issue')][AllowEmptyString()][string]$DraftUpdatedAt,
        [string]$Path
    )
    process {
        Set-StrictMode -Version Latest
        $Forward = @{} + $PSBoundParameters
        if (-not $Forward.ContainsKey('Path')) { $Forward['Path'] = Get-DataRoot }
        Write-Host "  Saving to the topic in $($Forward['Path'])" -ForegroundColor Cyan
        RosettaStone\Set-RSTopicIssue @Forward
    }
}
