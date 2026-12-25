# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3179 (contract t/3149#9): one short debate so a person can hear the voices.

function Test-CampPersona {
    <#
    .SYNOPSIS
        Runs one short debate between a new topic's camps with their approved voices. Paid, and it cannot be stopped part-way.
    .DESCRIPTION
        The whole debate's high estimate is checked against the budget before it starts. -CancelFile is checked only then.
        -WhatIf returns the call plan. The debate is written to the topic's debates folder.
    .PARAMETER SubTopic
        A sub-topic id to narrow the debate to.
    .EXAMPLE
        (Test-CampPersona).result.debatePath
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [string]$SubTopic,
        [ValidateScript({ Test-AIModelId $_ })][string]$Model = (Get-AITierModel -Tier basic),
        [ValidateRange(1, 5)][int]$Rounds = 1,
        [string]$CancelFile = '',
        [switch]$ProgressJson,
        [string]$Path
    )
    Set-StrictMode -Version Latest
    if (-not $Path) { $Path = Get-DataRoot }
    $Path = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path)
    $Pack = Read-TopicStepPack -Pack $Path
    if (-not $Pack.Manifest -or [string]$Pack.Flow['stages']['5']['state'] -ne 'approved') {
        Stop-TopicStep -Code 'InvalidInput' -Problem 'Not every camp has an approved voice yet.' -NextSteps @('Run New-CampPersona, then Set-CampPersona for each camp')
    }
    $Issue = $Pack.Issue
    if ($SubTopic) {
        $Chosen = @($Pack.Subtopics | Where-Object { $_['id'] -ceq $SubTopic }) | Select-Object -First 1
        if (-not $Chosen) { Stop-TopicStep -Code 'InvalidInput' -Problem "No sub-topic of this topic has the id '$SubTopic'." -NextSteps @("Use one of: $(@($Pack.Subtopics | ForEach-Object { $_['id'] }) -join ', ')") }
        $Issue = "$Issue Focus on: $($Chosen['label'])."
    }
    $Slug = 'persona-test-' + [datetime]::UtcNow.ToString('yyyyMMdd-HHmmss')
    $Folder = Join-Path $Path 'debates'
    $Config = @{ topic = $Issue; name = 'Voice check'; slug = $Slug; topicPack = $Path; outputDir = $Folder; model = $Model; rounds = $Rounds; responseLength = 'short' }

    if (-not $PSCmdlet.ShouldProcess($Path, "run a test debate with $Model")) {
        $State = Get-TopicBudgetState -DataRoot $Path
        $Planned = @(Invoke-TopicDebateCli -Config $Config -DataRoot $Path -PlanOnly)
        return New-TopicCallPlan -BudgetUsd $State.BudgetUsd -SpentUsd $State.SpentUsd -Part @($Planned | ForEach-Object {
                @{ Part = $_.part; Model = $_.model; InputTokens = $_.inputTokens; ExpectedOutputTokens = $_.expectedOutputTokens; MaxOutputTokens = $_.maxOutputTokens } })
    }

    $Planned = @(Invoke-TopicDebateCli -Config $Config -DataRoot $Path -PlanOnly)
    $State = Get-TopicBudgetState -DataRoot $Path
    $Whole = New-TopicCallPlan -BudgetUsd $State.BudgetUsd -SpentUsd $State.SpentUsd -Part @($Planned | ForEach-Object {
            @{ Part = $_.part; Model = $_.model; InputTokens = $_.inputTokens; ExpectedOutputTokens = $_.expectedOutputTokens; MaxOutputTokens = $_.maxOutputTokens } })
    Write-Warning "Test-CampPersona: $($Planned.Count) calls, at most `$$([math]::Round($Whole.CostUsdHigh, 4)). The debate cannot be stopped once it starts."
    $Status = 'Completed'
    $Failure = $null
    $Money = @{}
    $Cost = 0.0
    $Calls = 0
    $Before = $State.SpentUsd
    try {
        $Reply = Invoke-TopicBudgetedCall -Command 'Test-CampPersona' -Stage 5 -DataRoot $Path -Plan $Whole -CancelFile $CancelFile -ProgressJson:$ProgressJson `
            -Part @{ Part = 'debate'; Model = $Model } -Caller {
            $R = Invoke-TopicDebateCli -Config $Config -DataRoot $Path
            $R | Add-Member -NotePropertyName total_api_calls -NotePropertyValue $Planned.Count -Force
            $R
        }
        $Calls = Get-TopicCallCount -Result $Reply
    }
    catch {
        $Why = [string]$_.Exception.Data['TopicStatus']
        if ($Why -eq 'BudgetStop') {
            $Status = 'BudgetStop'
            $Money = @{ BudgetUsd = $_.Exception.Data['BudgetUsd']; SpentUsd = $_.Exception.Data['SpentUsd']; ProjectedUsd = $_.Exception.Data['ProjectedUsd'] }
        }
        elseif ($Why -eq 'Cancelled') { $Status = 'Cancelled' }
        else {
            $Status = 'Failed'
            $Failure = RosettaStone\New-RSTopicError -ErrorRecord $_
            $failureUsage = $_.Exception.Data['Usage']
            if ($null -ne $failureUsage) { $Calls = Get-TopicCallCount -Result ([pscustomobject]@{ Usage = $failureUsage }) }
            Write-Warning "Test-CampPersona did not complete: $($_.Exception.Message)"
        }
    }
    $Cost = (Get-TopicBudgetState -DataRoot $Path).SpentUsd - $Before
    $Done = @(if ($Status -eq 'Completed') { 'debate' })
    $Out = RosettaStone\New-RSTopicStepResult -Command 'Test-CampPersona' -Stage 5 -Status $Status -Calls $Calls -CostUsd $Cost -Done $Done `
        -Remaining @(if (-not $Done) { 'debate' }) -ErrorInfo $Failure @Money
    $Out.result = [pscustomobject]@{ debatePath = $(if ($Status -eq 'Completed') { $Reply.debatePath }) }
    $Out
}
