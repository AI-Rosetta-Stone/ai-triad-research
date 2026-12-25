# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3177 (contract t/3149#9): the stage commands that ask a model for a suggestion. The person decides with the Set- commands.

function Find-TopicCamp {
    <#
    .SYNOPSIS
        Asks a model to propose a new topic's camps and to compare two sub-topics as each camp sees them. Two paid calls.
    .DESCRIPTION
        The model suggests kinds of people, never names beside a camp and never key texts; real sources come from the documents step.
        Names that no debater voice may use are added to the topic's list without being printed. -ContrastSubtopic runs only the
        comparison, on the camps already proposed. -WhatIf returns the call plan. Approve your choice with Set-TopicCamp.
    .PARAMETER Role
        The roles to propose, two to five. Default: one for the issue, one against it and a skeptic.
    .EXAMPLE
        (Find-TopicCamp).result.camps | Set-TopicCamp
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [ValidateSet('for', 'against', 'skeptic', 'other')][ValidateCount(2, 5)][string[]]$Role = @('for', 'against', 'skeptic'),
        [ValidateCount(2, 2)][string[]]$ContrastSubtopic,
        [ValidateScript({ Test-AIModelId $_ })][string]$Model = (Get-AITierModel -Tier basic),
        [switch]$Force,
        [string]$CancelFile = '',
        [switch]$ProgressJson,
        [string]$Path
    )
    Set-StrictMode -Version Latest
    if (-not $Path) { $Path = Get-DataRoot }
    $Pack = Read-TopicStepPack -Pack $Path
    if (@($Pack.Subtopics).Count -lt 2) { Stop-TopicStep -Code 'InvalidInput' -Problem 'The topic needs at least two approved sub-topics.' -NextSteps @('Run Set-TopicSubtopic first') }
    $Base = @{
        issue = $Pack.Issue; scope = @{ in = @($Pack.Scope['in']); out = @($Pack.Scope['out']) }; roles = @($Role)
        subtopics = @($Pack.Subtopics | ForEach-Object { @{ id = $_['id']; label = $_['label']; description = $_['description'] } })
    }
    if ($ContrastSubtopic) { $Base['contrastSubtopics'] = @($ContrastSubtopic) }
    # Everything the camps were drafted from, so a changed scope or a renamed sub-topic asks again.
    $Hash = Get-TopicStepInputHash -InputData @{ issue = $Base.issue; roles = $Base.roles; scope = $Base.scope; subtopics = $Base.subtopics }
    $Stored = $Pack.Flow['stages']['3']
    $Stored = if ($Stored -and $Stored.Contains('draft')) { $Stored['draft']['suggested'] }
    $Proposed = if ($Stored -and $Stored['inputHash'] -eq $Hash) { $Stored['camps'] }
    if ($ContrastSubtopic -and -not $Proposed -and $Pack.Manifest) { $Proposed = @{ camps = @($Pack.Manifest['camps']) } }
    if ($ContrastSubtopic -and -not $Proposed) { Stop-TopicStep -Code 'InvalidInput' -Problem 'No camps have been proposed for this issue yet.' -NextSteps @('Run Find-TopicCamp without -ContrastSubtopic first') }

    $CampsCall = @{ Part = 'camps'; Skip = $(if ($ContrastSubtopic -or -not $Force) { $Proposed }); Input = { param($Results) $Base }.GetNewClosure() }
    $ContrastCall = @{ Part = 'contrast'; Skip = $null; Input = {
            param($Results)
            $With = @{} + $Base
            $With['accepted'] = @(if ($Results['camps']) { $Results['camps'].camps })
            $Flow = RosettaStone\Get-RSTopicFlow -Path $Path
            if ($Flow.Contains('namesToAvoid')) { $With['namesToAvoid'] = @($Flow['namesToAvoid']) }
            $With
        }.GetNewClosure() }

    $Plan = -not $PSCmdlet.ShouldProcess($Path, "ask $Model for camps")
    # The comparison's input holds the camps of the first call; the plan prices it with stand-ins of the same size.
    if ($Plan -and -not $Proposed) {
        $Stand = @($Role | ForEach-Object -Begin { $I = 0 } -Process { $I++; @{ key = "camp$I"; prefix = "c$([char](96 + $I))"; label = "Camp $I"; role = $_; description = ('x' * 300); proponents = @() } })
        $ContrastCall.Input = { param($Results) $With = @{} + $Base; $With['accepted'] = $Stand; $With }.GetNewClosure()
    }
    elseif ($Plan) {
        $ContrastCall.Input = { param($Results) $With = @{} + $Base; $With['accepted'] = @($Proposed['camps']); $With }.GetNewClosure()
    }

    $Out = Invoke-TopicStepRun -Pack $Path -Command 'Find-TopicCamp' -Stage 3 -Step 'camps' -Model $Model -CancelFile $CancelFile -ProgressJson:$ProgressJson -PlanOnly:$Plan `
        -Calls @($CampsCall, $ContrastCall) -Save {
        param($Part, $Result)
        if ($Part -eq 'camps') {
            # The names go to the topic's one list and nowhere else (t/3177#7); an answer without a list leaves the list as it is.
            $Names = if ($Result.PSObject.Properties['namesToAvoid']) { @($Result.namesToAvoid) } else { $null }
            if ($null -eq $Names) { Write-Warning 'Find-TopicCamp: the answer had no list of names to avoid, so a persona cannot be checked against new names.' }
            $Result.PSObject.Properties.Remove('namesToAvoid')
            RosettaStone\Set-RSTopicStepRecord -Path $Path -Stage 3 -Suggested @{ inputHash = $Hash; camps = $Result } -NamesToAvoid $Names
        }
        else {
            $Kept = RosettaStone\Get-RSTopicFlow -Path $Path
            $Suggested = if ($Kept['stages']['3'].Contains('draft')) { $Kept['stages']['3']['draft']['suggested'] }
            if (-not $Suggested) { $Suggested = @{ inputHash = $Hash } }
            $Suggested['contrast'] = $Result
            RosettaStone\Set-RSTopicStepRecord -Path $Path -Stage 3 -Suggested $Suggested
        }
    }
    if (-not $Plan) {
        $Camps = $Out.result['camps']
        # A stored suggestion is a hashtable, a fresh one an object; a key the model left out is absent either way.
        $Get = { param($Object, $Name)
            if ($Object -is [System.Collections.IDictionary]) { $Object[$Name] } elseif ($Object -and $Object.PSObject.Properties[$Name]) { $Object.$Name } }
        $Value = [ordered]@{
            camps       = @(& $Get $Camps 'camps')
            contrast    = @(& $Get $Out.result['contrast'] 'contrast')
            subjectLike = @(& $Get $Camps 'subjectLike')
        }
        if (& $Get $Camps 'modules') { $Value['modules'] = & $Get $Camps 'modules' }
        $Out.result = [pscustomobject]$Value
    }
    $Out
}
