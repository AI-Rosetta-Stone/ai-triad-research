# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3179 (contract t/3149#9): the debater voices of a new topic. Drafted here, approved with Set-CampPersona, heard with Test-CampPersona.

function New-CampPersona {
    <#
    .SYNOPSIS
        Drafts a debater voice for each camp of a new topic, for a person to adjust. One paid call per camp.
    .DESCRIPTION
        The drafts are kept in the topic's progress file, not in its voice files: approve each with Set-CampPersona. A voice that
        names a real person or organisation from the topic's list is refused. -WhatIf returns the call plan.
    .PARAMETER Camp
        Draft only these camp keys. Default: all of them.
    .EXAMPLE
        $Drafts = (New-CampPersona).result
        Set-CampPersona -Camp builder -Persona $Drafts.builder
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [string[]]$Camp,
        [ValidateScript({ Test-AIModelId $_ })][string]$Model = (Get-AITierModel -Tier basic),
        [switch]$Force,
        [string]$CancelFile = '',
        [switch]$ProgressJson,
        [string]$Path
    )
    Set-StrictMode -Version Latest
    if (-not $Path) { $Path = Get-DataRoot }
    $Pack = Read-TopicStepPack -Pack $Path
    if (-not $Pack.Manifest -or [string]$Pack.Flow['stages']['3']['state'] -ne 'approved') {
        Stop-TopicStep -Code 'InvalidInput' -Problem 'The camps are not approved yet.' -NextSteps @('Run Set-TopicCamp first')
    }
    $Camps = @($Pack.Manifest['camps'])
    $All = @($Camps | ForEach-Object { [string]$_['key'] })
    $Parts = @(if ($Camp) { $Camp } else { $All })
    $Unknown = @($Parts | Where-Object { $_ -cnotin $All })
    if ($Unknown.Count) { Stop-TopicStep -Code 'InvalidInput' -Problem "No camp of this topic is called '$($Unknown -join "', '")'." -NextSteps @("Use one of: $($All -join ', ')") }

    $Taxonomy = Join-Path $Path $(if ($Pack.Manifest['topic'].Contains('taxonomyDir')) { [string]$Pack.Manifest['topic']['taxonomyDir'] } else { 'taxonomy' })
    $Profiles = @{}
    $Authors = [System.Collections.Generic.List[string]]::new()
    foreach ($Entry in $Camps) {
        $File = Join-Path $Path 'camps' "$($Entry['key']).profile.json"
        $Read = if (Test-Path -LiteralPath $File -PathType Leaf) { Get-Content -Raw -LiteralPath $File | ConvertFrom-Json -AsHashtable -Depth 30 }
        $Profiles[[string]$Entry['key']] = $Read
        foreach ($Text in @(if ($Read) { $Read['keyTexts'] })) { if ($Text -and $Text['author']) { $Authors.Add([string]$Text['author']) } }
    }
    $Base = @{
        issue = $Pack.Issue; domainPhrase = [string]$Pack.Manifest['topic']['framing']['domainPhrase']
        camps = @($Camps | ForEach-Object {
                $Of = $Profiles[[string]$_['key']]
                @{ key = $_['key']; prefix = $_['prefix']; label = $_['label']; role = $_['role']; description = $_['description']; proponents = @(if ($Of) { $Of['proponents'] }) }
            })
        keyTextAuthors = $Authors.ToArray()
    }
    # A missing list is left out, so the step can say the names were not checked (t/3179#3).
    if ($Pack.Flow.Contains('namesToAvoid')) { $Base['namesToAvoid'] = @($Pack.Flow['namesToAvoid']) }

    $Stored = $Pack.Flow['stages']['5']
    $Stored = if ($Stored -and $Stored.Contains('draft')) { $Stored['draft']['suggested'] }
    $Drafts = if ($Stored -and $Stored['personas']) { $Stored['personas'] } else { @{} }
    $Calls = @($Parts | ForEach-Object {
            $Key = $_
            $Entry = $Camps | Where-Object { $_['key'] -ceq $Key } | Select-Object -First 1
            $File = Join-Path $Taxonomy ([string]$Entry['taxonomyFile'])
            $Nodes = @(if (Test-Path -LiteralPath $File -PathType Leaf) {
                    foreach ($Node in @((Get-Content -Raw -LiteralPath $File | ConvertFrom-Json -AsHashtable -Depth 30)['nodes'])) { @{ label = [string]$Node['label']; category = [string]$Node['category']; description = [string]$Node['description'] } }
                })
            $Own = @{} + $Base; $Own['nodes'] = $Nodes
            @{ Part = $Key; Skip = $(if (-not $Force) { $Drafts[$Key] }); Input = { param($Results) $Own }.GetNewClosure() }
        })

    $Plan = -not $PSCmdlet.ShouldProcess($Path, "ask $Model for debater voices")
    $Out = Invoke-TopicStepRun -Pack $Path -Command 'New-CampPersona' -Stage 5 -Step 'personas' -Model $Model -CancelFile $CancelFile -ProgressJson:$ProgressJson -PlanOnly:$Plan `
        -Calls $Calls -Save {
        param($Part, $Result)
        $Kept = RosettaStone\Get-RSTopicFlow -Path $Path
        $Suggested = if ($Kept['stages']['5'].Contains('draft')) { $Kept['stages']['5']['draft']['suggested'] }
        if (-not $Suggested) { $Suggested = @{} }
        if (-not $Suggested['personas']) { $Suggested['personas'] = @{} }
        $Suggested['personas'][$Part] = $Result
        RosettaStone\Set-RSTopicStepRecord -Path $Path -Stage 5 -Suggested $Suggested
    }
    if (-not $Plan) { $Out.result = [pscustomobject]$Out.result }
    $Out
}
