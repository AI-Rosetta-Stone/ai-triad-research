# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3177 (contract t/3149#9): the stage commands that ask a model for a suggestion. The person decides with the Set- commands.

function Test-TopicIssue {
    <#
    .SYNOPSIS
        Asks a model to check a new topic's issue sentence and to suggest its id, domain phrase and core proposition. One paid call.
    .DESCRIPTION
        Saves nothing as approved; approve with Set-TopicIssue. -WhatIf returns the call plan and its cost without calling a model.
    .EXAMPLE
        (Test-TopicIssue -Issue 'Should the region build tidal power?').result
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][ValidateLength(1, 300)][string]$Issue,
        [string[]]$ScopeIn = @(),
        [string[]]$ScopeOut = @(),
        [ValidateScript({ Test-AIModelId $_ })][string]$Model = (Get-AITierModel -Tier basic),
        [string]$CancelFile = '',
        [switch]$ProgressJson,
        [string]$Path
    )
    Set-StrictMode -Version Latest
    if (-not $Path) { $Path = Get-DataRoot }
    $null = Read-TopicStepPack -Pack $Path
    $InputData = @{ issue = $Issue; scopeIn = @($ScopeIn); scopeOut = @($ScopeOut) }
    $Plan = -not $PSCmdlet.ShouldProcess($Path, "ask $Model to check the issue")
    $Out = Invoke-TopicStepRun -Pack $Path -Command 'Test-TopicIssue' -Stage 1 -Step 'issue' -Model $Model -CancelFile $CancelFile -ProgressJson:$ProgressJson -PlanOnly:$Plan `
        -Calls @(@{ Part = 'issue'; Skip = $null; Input = { param($Results) $InputData }.GetNewClosure() }) -Save {
        param($Part, $Result)
        RosettaStone\Set-RSTopicStepRecord -Path $Path -Stage 1 -Suggested @{ result = $Result }
    }
    if (-not $Plan) { $Out.result = $Out.result['issue'] }
    $Out
}
