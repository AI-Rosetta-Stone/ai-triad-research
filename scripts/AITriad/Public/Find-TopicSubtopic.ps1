# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3177 (contract t/3149#9): the stage commands that ask a model for a suggestion. The person decides with the Set- commands.

function Find-TopicSubtopic {
    <#
    .SYNOPSIS
        Asks a model for a new topic's candidate sub-topics, from the approved issue and scope. One paid call.
    .DESCRIPTION
        A suggestion already stored for the same issue and scope is returned without a call; -Force asks again. Approve your choice
        with Set-TopicSubtopic. -WhatIf returns the call plan.
    .EXAMPLE
        (Find-TopicSubtopic).result.subtopics | Out-GridView -PassThru | Set-TopicSubtopic
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [ValidateScript({ Test-AIModelId $_ })][string]$Model = (Get-AITierModel -Tier basic),
        [switch]$Force,
        [string]$CancelFile = '',
        [switch]$ProgressJson,
        [string]$Path
    )
    Set-StrictMode -Version Latest
    if (-not $Path) { $Path = Get-DataRoot }
    $Pack = Read-TopicStepPack -Pack $Path
    if (-not $Pack.Scope) { Stop-TopicStep -Code 'InvalidInput' -Problem 'The issue is not approved yet.' -NextSteps @('Run Set-TopicIssue first') }
    $InputData = @{ issue = $Pack.Issue; scope = @{ in = @($Pack.Scope['in']); out = @($Pack.Scope['out']) } }
    if ($Pack.Scope['coreProposition']) { $InputData['coreProposition'] = $Pack.Scope['coreProposition'] }
    $Hash = Get-TopicStepInputHash -InputData @{ in = $InputData.scope.in; issue = $InputData.issue; out = $InputData.scope.out }
    $Stored = $Pack.Flow['stages']['2']
    $Stored = if ($Stored -and $Stored.Contains('draft')) { $Stored['draft']['suggested'] }
    $Skip = if (-not $Force -and $Stored -and $Stored['inputHash'] -eq $Hash) { $Stored['result'] }

    $Plan = -not $PSCmdlet.ShouldProcess($Path, "ask $Model for sub-topics")
    $Out = Invoke-TopicStepRun -Pack $Path -Command 'Find-TopicSubtopic' -Stage 2 -Step 'subtopics' -Model $Model -CancelFile $CancelFile -ProgressJson:$ProgressJson -PlanOnly:$Plan `
        -Calls @(@{ Part = 'subtopics'; Skip = $Skip; Input = { param($Results) $InputData }.GetNewClosure() }) -Save {
        param($Part, $Result)
        RosettaStone\Set-RSTopicStepRecord -Path $Path -Stage 2 -Suggested @{ inputHash = $Hash; result = $Result }
    }
    if (-not $Plan) { $Out.result = $Out.result['subtopics'] }
    $Out
}
