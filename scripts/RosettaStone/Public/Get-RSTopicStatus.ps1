# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-RSTopicStatus {
    <#
    .SYNOPSIS
        Returns setup progress, Topic Home measures and the next useful action (t/3181).
    .DESCRIPTION
        Read-only and model-free. The index freshness hash is opt-in because it scans every summary.
        nodesNotIndexed are live camp nodes missing from the index, not 'no source'. A pack with no
        setup/flow.json, such as the AI topic, has no setup stage list.
    .PARAMETER Path
        Pack root. Defaults to the session topic's PackRoot.
    .PARAMETER TopicContext
        Optional explicit topic context used when Path is not supplied.
    .PARAMETER CheckIndex
        Recompute the summaries hash to report indexCurrent; otherwise indexCurrent is null.
    .OUTPUTS
        State, topicId, name, issue, budgetUsd, spentUsd, stages[], flagged[], measures, nextAction.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([AllowEmptyString()][string]$Path, [psobject]$TopicContext, [switch]$CheckIndex)
    Set-StrictMode -Version Latest
    $view = New-TopicStatusContext -Path $Path -TopicContext $TopicContext -CheckIndex:$CheckIndex
    $ctx = $view.Context
    $summary = $view.Summary
    $flow = $ctx.Flow
    $topic = $ctx.Manifest['topic']
    $pending = if ($null -ne $flow -and $flow.Contains('pending')) { $flow['pending'] } else { @{} }
    $stageList = [System.Collections.Generic.List[object]]::new()
    $spent = 0.0
    if ($null -ne $flow) {
        $stageMap = $flow['stages']
        foreach ($n in 1..9) {
            $id = [string]$n
            $entry = if ($stageMap.Contains($id)) { $stageMap[$id] } else { $null }
            $approved = if ($entry -and $entry.Contains('approved')) { $entry['approved'] } else { $null }
            $lastRun = if ($entry -and $entry.Contains('lastRun')) { $entry['lastRun'] } else { $null }
            $cost = if ($entry -and $entry.Contains('costUsd')) { [double]$entry['costUsd'] } else { 0.0 }
            $spent += $cost
            $stageList.Add([pscustomobject]@{
                stage = $n
                state = if ($entry) { [string]$entry['state'] } else { 'not_started' }
                approvedBy = if ($approved) { [string]$approved['by'] } else { '' }
                approvedAt = if ($approved) { [string]$approved['at'] } else { '' }
                calls = if ($entry -and $entry.Contains('calls')) { [int]$entry['calls'] } else { 0 }
                costUsd = $cost
                lastRun = $lastRun
                running = Test-RSStageRunning -Path $ctx.PackRoot -Stage $n
            })
        }
    }
    $issue = if ($pending.Contains('issue')) { [string]$pending['issue'] } else { [string]$topic['issue'] }
    $budget = if ($null -ne $flow -and $flow.Contains('budgetUsd')) { [double]$flow['budgetUsd'] } else { 0.0 }
    $state = if ($null -eq $flow -and -not $ctx.SetupFlowFilePresent) { 'Ready' } elseif (@($stageList | Where-Object { $_.State -ne 'approved' }).Count -eq 0 -and $null -ne $flow) { 'Ready' } else { 'InSetup' }
    $measures = [pscustomobject]@{
        Evidenced = $summary.Evidenced
        CitedNotEvidenced = $summary.CitedNotEvidenced
        NoSource = $summary.NoSource
        NodesNotIndexed = $summary.NodesNotIndexed
        IndexCurrent = $summary.IndexCurrent
        Documents = $summary.Documents
        AwaitingReview = $summary.AwaitingReview
        Issue = $issue
    }
    [object[]]$flagged = @()
    if ($null -ne $flow -and $flow.Contains('flagged')) { $flagged = @($flow['flagged']) }
    [pscustomobject]@{
        State = $state
        TopicId = [string]$topic['id']
        Name = [string]$topic['name']
        Issue = $issue
        BudgetUsd = $budget
        SpentUsd = $spent
        Stages = $stageList.ToArray()
        Flagged = $flagged
        Measures = $measures
        NextAction = $view.NextAction
    }
}
