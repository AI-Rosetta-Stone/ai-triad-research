# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3178 (contract t/3149#9): drafts a new topic's first ideas. Nothing enters the taxonomy until Approve-TaxonomyProposal.

function New-TopicSeed {
    <#
    .SYNOPSIS
        Drafts a first set of beliefs, desires and intentions for each camp, and ten situations, for a person to accept or reject.
    .DESCRIPTION
        One paid call per camp and one for the situations. The ideas go to a proposal file in the topic, each with a node id; they are
        marked as the tool's suggestions and name no source. Decide them with Approve-TaxonomyProposal, which calls no model.
        A second run drafts again with fresh ids and leaves approved nodes alone. -WhatIf returns the call plan.
    .PARAMETER Camp
        Draft only these camp keys, or 'situations'. Default: all of them.
    .EXAMPLE
        $Seed = New-TopicSeed
        Approve-TaxonomyProposal -Path $Seed.result.proposalFile -Interactive
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [string[]]$Camp,
        [ValidateScript({ Test-AIModelId $_ })][string]$Model = (Get-AITierModel -Tier basic),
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
    $All = @($Camps | ForEach-Object { [string]$_['key'] }) + @('situations')
    $Parts = @(if ($Camp) { $Camp } else { $All })
    $Unknown = @($Parts | Where-Object { $_ -cnotin $All })
    if ($Unknown.Count) { Stop-TopicStep -Code 'InvalidInput' -Problem "No camp of this topic is called '$($Unknown -join "', '")'." -NextSteps @("Use one of: $($All -join ', ')") }

    $Taxonomy = Join-Path $Path $(if ($Pack.Manifest['topic'].Contains('taxonomyDir')) { [string]$Pack.Manifest['topic']['taxonomyDir'] } else { 'taxonomy' })
    $Existing = @(foreach ($Entry in $Camps) {
            $File = Join-Path $Taxonomy ([string]$Entry['taxonomyFile'])
            if (Test-Path -LiteralPath $File -PathType Leaf) {
                foreach ($Node in @((Get-Content -Raw -LiteralPath $File | ConvertFrom-Json -AsHashtable -Depth 30)['nodes'])) { @{ label = [string]$Node['label']; category = [string]$Node['category'] } }
            }
        })
    $Base = @{
        issue = $Pack.Issue; scope = @{ in = @($Pack.Scope['in']); out = @($Pack.Scope['out']) }
        subtopics = @($Pack.Subtopics | ForEach-Object { @{ id = $_['id']; label = $_['label']; description = $_['description'] } })
        camps = @($Camps | ForEach-Object {
                $ProfileFile = Join-Path $Path 'camps' "$($_['key']).profile.json"
                $Proponents = @(if (Test-Path -LiteralPath $ProfileFile -PathType Leaf) { (Get-Content -Raw -LiteralPath $ProfileFile | ConvertFrom-Json -AsHashtable)['proponents'] })
                @{ key = $_['key']; prefix = $_['prefix']; label = $_['label']; role = $_['role']; description = $_['description']; proponents = $Proponents }
            })
        existing = $Existing
    }
    $Plan = -not $PSCmdlet.ShouldProcess($Path, "ask $Model for the first ideas")
    $FileName = 'seed-{0}.json' -f [datetime]::UtcNow.ToString('yyyyMMdd-HHmmssfff')
    $Calls = @($Parts | ForEach-Object { @{ Part = $_; Skip = $null; Input = { param($Results) $Base }.GetNewClosure() } })
    $Ids = [System.Collections.Generic.List[string]]::new()
    $Out = Invoke-TopicStepRun -Pack $Path -Command 'New-TopicSeed' -Stage 4 -Step 'seeds' -Model $Model -CancelFile $CancelFile -ProgressJson:$ProgressJson -PlanOnly:$Plan `
        -Calls $Calls -Save {
        param($Part, $Result)
        foreach ($One in @(RosettaStone\Add-RSTopicSeed -Path $Path -FileName $FileName -Proposal @($Result.proposals))) { $Ids.Add($One.suggested_id) }
    }
    if (-not $Plan) {
        $File = Join-Path $Taxonomy 'proposals' $FileName
        $Out.result = [pscustomobject]@{ proposalFile = $(if (Test-Path -LiteralPath $File) { $File }); ids = $Ids.ToArray() }
    }
    $Out
}
