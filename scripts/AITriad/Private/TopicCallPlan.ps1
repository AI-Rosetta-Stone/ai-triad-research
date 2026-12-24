# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-TopicTokenEstimate {
    <#
    .SYNOPSIS
        Returns the flow's conservative prompt-token estimate (four characters per token).
    #>
    [CmdletBinding()]
    [OutputType([int])]
    param([AllowNull()][AllowEmptyString()][string]$Text)
    Set-StrictMode -Version Latest
    if ([string]::IsNullOrEmpty($Text)) { return 0 }
    return [int][math]::Ceiling($Text.Length / 4.0)
}

function New-TopicCallPlan {
    <#
    .SYNOPSIS
        Builds the one call-and-cost preview used by New Topic model commands (t/3149#9).
    .DESCRIPTION
        Each part describes one intended model call. Low cost uses expected output tokens; high cost uses
        max output tokens. Pricing comes from ai-models.json through Get-ClaimModelPrice, which refuses
        an unpriced model instead of silently estimating zero. A non-positive BudgetUsd means no cap.
    .OUTPUTS
        PSCustomObject typed TopicCallPlan: calls, parts[], costUsdLow, costUsdHigh, budgetUsd, spentUsd, withinBudget.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.IDictionary[]]$Part,
        [ValidateRange(0.0, [double]::MaxValue)][double]$BudgetUsd = 0,
        [ValidateRange(0.0, [double]::MaxValue)][double]$SpentUsd = 0,
        # Test seam: ai-models.json's pricing shape. Production callers leave this unset.
        [hashtable]$PriceTable
    )
    Set-StrictMode -Version Latest

    $low = 0.0
    $high = 0.0
    $parts = [System.Collections.Generic.List[object]]::new()
    foreach ($p in $Part) {
        foreach ($required in 'Part', 'Model', 'InputTokens', 'ExpectedOutputTokens', 'MaxOutputTokens') {
            if (-not $p.Contains($required)) {
                throw (New-ActionableError -AsErrorRecord `
                    -Goal 'Build a model call plan' `
                    -Problem "A call part is missing '$required'." `
                    -Location 'New-TopicCallPlan' `
                    -NextSteps @('Supply Part, Model, InputTokens, ExpectedOutputTokens and MaxOutputTokens for every intended call'))
            }
        }
        $model = [string]$p['Model']
        $inputTokens = [long]$p['InputTokens']
        $expected = [long]$p['ExpectedOutputTokens']
        $max = [long]$p['MaxOutputTokens']
        if ($inputTokens -lt 0 -or $expected -lt 0 -or $max -lt 0) {
            throw (New-ActionableError -AsErrorRecord `
                -Goal 'Build a model call plan' `
                -Problem "Token counts cannot be negative (part '$($p['Part'])')." `
                -Location 'New-TopicCallPlan' `
                -NextSteps @('Use zero or a positive integer for every token count'))
        }
        if ($max -lt $expected) {
            throw (New-ActionableError -AsErrorRecord `
                -Goal 'Build a model call plan' `
                -Problem "MaxOutputTokens ($max) is below ExpectedOutputTokens ($expected) for part '$($p['Part'])'." `
                -Location 'New-TopicCallPlan' `
                -NextSteps @('Make MaxOutputTokens greater than or equal to ExpectedOutputTokens'))
        }
        $price = Get-ClaimModelPrice -Model $model -PriceTable $PriceTable
        $partLow = ($inputTokens * $price.InputPer1M + $expected * $price.OutputPer1M) / 1000000.0
        $partHigh = ($inputTokens * $price.InputPer1M + $max * $price.OutputPer1M) / 1000000.0
        $low += $partLow
        $high += $partHigh
        $row = [pscustomobject]@{
            Part                 = [string]$p['Part']
            Model                = $model
            InputTokens          = $inputTokens
            ExpectedOutputTokens = $expected
            MaxOutputTokens      = $max
            CostUsdLow           = $partLow
            CostUsdHigh          = $partHigh
        }
        $row.PSObject.TypeNames.Insert(0, 'TopicCallPart')
        $parts.Add($row)
    }
    $within = ($BudgetUsd -le 0) -or (($SpentUsd + $high) -le $BudgetUsd)
    $plan = [pscustomobject]@{
        Calls        = $parts.Count
        Parts        = $parts.ToArray()
        CostUsdLow   = [math]::Round($low, 6)
        CostUsdHigh  = [math]::Round($high, 6)
        BudgetUsd    = $BudgetUsd
        SpentUsd     = $SpentUsd
        WithinBudget = $within
    }
    $plan.PSObject.TypeNames.Insert(0, 'TopicCallPlan')
    return $plan
}

function New-TopicDocumentCallPart {
    [CmdletBinding()]
    [OutputType([hashtable[]])]
    param(
        [Parameter(Mandatory)][string]$DocId,
        [Parameter(Mandatory)][string]$Model,
        [AllowEmptyString()][string]$Text
    )
    Set-StrictMode -Version Latest
    if ([string]::IsNullOrWhiteSpace($Text)) { return }
    $estimated = Get-TopicTokenEstimate -Text $Text
    $chunks = [math]::Max(1, [int][math]::Ceiling($estimated / 12000.0))
    for ($i = 1; $i -le $chunks; $i++) {
        $input = if ($chunks -eq 1) { $estimated } elseif ($i -lt $chunks) { 12000 } else { $estimated - (12000 * ($chunks - 1)) }
        @{
            Part = "$DocId/chunk-$i"; Model = $Model; InputTokens = $input
            ExpectedOutputTokens = 2000; MaxOutputTokens = 8000
        }
    }
}

function New-TopicBatchSummaryPlan {
    <#
    .SYNOPSIS
        Builds the stage 6 call preview for documents selected by Invoke-BatchSummary.
    .DESCRIPTION
        Uses the same snapshot reader and Length/4 estimate as Invoke-DocumentSummary. A document over
        the 12,000-token chunk threshold contributes one part per estimated chunk; an absent or empty
        snapshot contributes none because the real worker skips it.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [AllowEmptyCollection()][System.Collections.IDictionary[]]$Doc,
        [Parameter(Mandatory)][string]$Model,
        [ValidateRange(0.0, [double]::MaxValue)][double]$BudgetUsd = 0,
        [ValidateRange(0.0, [double]::MaxValue)][double]$SpentUsd = 0,
        [hashtable]$PriceTable
    )
    Set-StrictMode -Version Latest
    $parts = [System.Collections.Generic.List[object]]::new()
    foreach ($d in @($Doc)) {
        $docId = [string]$d['DocId']
        $snapshot = [string]$d['SnapshotFile']
        if (-not $snapshot -or -not (Test-Path -LiteralPath $snapshot -PathType Leaf)) { continue }
        $text = Read-SnapshotForModel -Path $snapshot -CallerName 'New-TopicBatchSummaryPlan'
        foreach ($part in @(New-TopicDocumentCallPart -DocId $docId -Model $Model -Text $text)) { $parts.Add($part) }
    }
    return New-TopicCallPlan -Part $parts.ToArray() -BudgetUsd $BudgetUsd -SpentUsd $SpentUsd -PriceTable $PriceTable
}

function Get-TopicCallCost {
    [CmdletBinding()]
    [OutputType([double])]
    param(
        [Parameter(Mandatory)][string]$Model,
        $Result,
        [long]$InputTokens = -1,
        [long]$OutputTokens = -1,
        [pscustomobject]$Plan,
        [hashtable]$PriceTable
    )
    Set-StrictMode -Version Latest
    if ($OutputTokens -lt 0 -and $null -ne $Result -and $Result.PSObject.Properties['OutputTokens'] -and $null -ne $Result.OutputTokens) {
        $OutputTokens = [long]$Result.OutputTokens
    }
    if ($InputTokens -ge 0 -and $OutputTokens -ge 0) {
        $price = Get-ClaimModelPrice -Model $Model -PriceTable $PriceTable
        return ($InputTokens * $price.InputPer1M + $OutputTokens * $price.OutputPer1M) / 1000000.0
    }
    if ($null -eq $Result -or -not $Result.PSObject.Properties['Usage'] -or $null -eq $Result.Usage) {
        if ($null -ne $Plan) {
            $callCount = Get-TopicCallCount -Result $Result
            $plannedCalls = if ($Plan.PSObject.Properties['Calls']) { [int]$Plan.Calls } else { 1 }
            if ($plannedCalls -lt 1) { $plannedCalls = 1 }
            $highPerCall = [double]$Plan.CostUsdHigh / $plannedCalls
            Write-Warning "Topic budget: no provider usage was returned; charging the plan's per-call high estimate of $highPerCall USD for $callCount call(s)."
            return [double]($highPerCall * $callCount)
        }
        Write-Warning 'Topic budget: no provider usage was returned and no plan was supplied; charging the 0.001 USD fallback.'
        return 0.001
    }
    $usage = $Result.Usage
    $price = Get-ClaimModelPrice -Model $Model -PriceTable $PriceTable
    $thoughts = if ($usage.PSObject.Properties['ThoughtsTokens']) { [long]$usage.ThoughtsTokens } else { 0L }
    $input = [long]$usage.InputTokens
    $output = [long]$usage.OutputTokens + $thoughts
    $cached = if ($usage.PSObject.Properties['CachedTokens']) { [math]::Min([long]$usage.CachedTokens, $input) } else { 0L }
    return (($input - $cached) * $price.InputPer1M + $cached * $price.CachedInputPer1M + $output * $price.OutputPer1M) / 1000000.0
}

function Get-TopicCallCount {
    [CmdletBinding()]
    [OutputType([int])]
    param($Result)
    Set-StrictMode -Version Latest
    if ($null -ne $Result -and $Result.PSObject.Properties['total_api_calls'] -and [int]$Result.total_api_calls -gt 0) { return [int]$Result.total_api_calls }
    if ($null -ne $Result -and $Result.PSObject.Properties['FireStats'] -and $null -ne $Result.FireStats) {
        $stats = $Result.FireStats
        if ($stats.PSObject.Properties['total_api_calls'] -and [int]$stats.total_api_calls -gt 0) { return [int]$stats.total_api_calls }
    }
    if ($null -ne $Result -and $Result.PSObject.Properties['ChunkCount'] -and [int]$Result.ChunkCount -gt 0) { return [int]$Result.ChunkCount }
    return 1
}

function Invoke-TopicBudgetedCall {
    <#
    .SYNOPSIS
        Runs one model call with the New Topic budget, cancel and spend contract (t/3175).
    .DESCRIPTION
        With no setup/flow.json the caller runs unchanged. With one, the high estimate is checked before
        the call, the stage is locked for the call, cancellation is honoured, and Add-RSTopicStageCost
        records actual usage after every call, failed ones too. The stage lock is always released.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][object]$Part,
        [Parameter(Mandatory)][string]$Command,
        [Parameter(Mandatory)][scriptblock]$Caller,
        [pscustomobject]$Plan,
        [ValidateRange(1, 9)][int]$Stage = 6,
        [string]$DataRoot = (Get-DataRoot),
        [string]$CancelFile = '',
        [switch]$ProgressJson,
        [switch]$StageAlreadyLocked,
        [ValidateRange(1, [int]::MaxValue)][int]$CallNumber = 1,
        [ValidateRange(1, [int]::MaxValue)][int]$TotalCalls = 1,
        [hashtable]$PriceTable
    )
    Set-StrictMode -Version Latest
    $flow = Get-RSTopicFlow -Path $DataRoot
    if ($null -eq $flow) { return & $Caller }

    $state = Get-TopicBudgetState -DataRoot $DataRoot
    if ($null -eq $Plan) { $Plan = New-TopicCallPlan -Part $Part -BudgetUsd $state.BudgetUsd -SpentUsd $state.SpentUsd -PriceTable $PriceTable }
    Assert-TopicBudget -NextCallHighUsd $plan.CostUsdHigh -BudgetUsd $state.BudgetUsd -SpentUsd $state.SpentUsd -Command $Command
    if (Test-RSTopicCancel -CancelFile $CancelFile) {
        $rec = New-ActionableError -AsErrorRecord -Goal "Run $Command" -Problem 'The run was cancelled before the next model call.' -Location $Command `
            -NextSteps @('Keep the completed work and start the step again when ready')
        $rec.Exception.Data['TopicStatus'] = 'Cancelled'
        throw $rec
    }

    if ($ProgressJson) {
        Write-RSTopicProgress -Event 'start' -Data @{ command = $Command; stage = $Stage; totalCalls = $TotalCalls }
        Write-RSTopicProgress -Event 'call' -Data @{ n = $CallNumber; of = $TotalCalls; part = [string]$Part.Part }
    }
    if (-not $StageAlreadyLocked) { Lock-RSTopicStage -Path $DataRoot -Stage $Stage }
    $status = 'Completed'
    try {
        $inputTokens = if ($Plan -and $Plan.Parts.Count -gt 0) { [long](($Plan.Parts | Measure-Object -Property InputTokens -Sum).Sum) } else { [long]$Part.InputTokens }
        $result = & $Caller
        $cost = Get-TopicCallCost -Model ([string]$Part.Model) -Result $result -InputTokens $inputTokens -Plan $Plan -PriceTable $PriceTable
        Add-RSTopicStageCost -Path $DataRoot -Stage $Stage -Calls (Get-TopicCallCount -Result $result) -CostUsd $cost
        if ($ProgressJson) { Write-RSTopicProgress -Event 'callDone' -Data @{ n = $CallNumber; costUsd = $cost } }
        return $result
    }
    catch {
        $status = 'Failed'
        $cost = Get-TopicCallCost -Model ([string]$Part.Model) -Result $null -InputTokens $inputTokens -Plan $Plan -PriceTable $PriceTable
        Add-RSTopicStageCost -Path $DataRoot -Stage $Stage -Calls 1 -CostUsd $cost
        if ($ProgressJson) { Write-RSTopicProgress -Event 'callDone' -Data @{ n = $CallNumber; costUsd = $cost } }
        throw
    }
    finally {
        if (-not $StageAlreadyLocked) { Unlock-RSTopicStage -Path $DataRoot -Stage $Stage }
        if ($ProgressJson) { Write-RSTopicProgress -Event 'end' -Data @{ status = $status } }
    }
}

function Get-TopicBudgetState {
    <#
    .SYNOPSIS
        Reads a pack's budget and recorded spend, without writing setup/flow.json (t/3174 owns that writer).
    .OUTPUTS
        PSCustomObject { Exists; Path; BudgetUsd; SpentUsd }. A missing file means an uncapped, unspent run.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([string]$DataRoot = (Get-DataRoot))
    Set-StrictMode -Version Latest
    $path = Join-Path (Join-Path $DataRoot 'setup') 'flow.json'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        return [pscustomobject]@{ Exists = $false; Path = $path; BudgetUsd = 0.0; SpentUsd = 0.0 }
    }
    $flow = Get-Content -Raw -LiteralPath $path | ConvertFrom-Json
    $budget = if ($flow.PSObject.Properties['budgetUsd']) { [double]$flow.budgetUsd } else { 0.0 }
    $spent = if ($flow.PSObject.Properties['spentUsd']) { [double]$flow.spentUsd } else { 0.0 }
    if (-not $flow.PSObject.Properties['spentUsd'] -and $flow.PSObject.Properties['stages']) {
        $stageRows = if ($flow.stages -is [System.Collections.IDictionary]) { @($flow.stages.Values) } else { @($flow.stages.PSObject.Properties | ForEach-Object { $_.Value }) }
        foreach ($stage in @($stageRows)) {
            if ($null -ne $stage -and $stage.PSObject.Properties['costUsd']) { $spent += [double]$stage.costUsd }
        }
    }
    return [pscustomobject]@{ Exists = $true; Path = $path; BudgetUsd = $budget; SpentUsd = $spent }
}

function Assert-TopicBudget {
    <#
    .SYNOPSIS
        Refuses the next model call when its high estimate would cross the topic's budget (t/3149#9).
    .DESCRIPTION
        The ErrorRecord carries TopicStatus=BudgetStop plus BudgetUsd, SpentUsd and ProjectedUsd in
        Exception.Data, so the caller can emit the contract's BudgetStop TopicStepResult without parsing text.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][double]$NextCallHighUsd,
        [Parameter(Mandatory)][ValidateRange(0.0, [double]::MaxValue)][double]$BudgetUsd,
        [Parameter(Mandatory)][ValidateRange(0.0, [double]::MaxValue)][double]$SpentUsd,
        [Parameter(Mandatory)][string]$Command
    )
    Set-StrictMode -Version Latest
    if ($BudgetUsd -le 0 -or ($SpentUsd + $NextCallHighUsd) -le $BudgetUsd) { return }

    $projected = $SpentUsd + $NextCallHighUsd
    $rec = New-ActionableError -AsErrorRecord `
        -Goal "Run $Command within its approved model budget" `
        -Problem ("The next call's high estimate of {0:C6} would take spend from {1:C6} to {2:C6}, above the {3:C6} budget." -f $NextCallHighUsd, $SpentUsd, $projected, $BudgetUsd) `
        -Location $Command `
        -NextSteps @('Keep the completed work and review the spend', 'Raise the budget explicitly before continuing, or run fewer calls')
    $rec.Exception.Data['TopicStatus'] = 'BudgetStop'
    $rec.Exception.Data['BudgetUsd'] = $BudgetUsd
    $rec.Exception.Data['SpentUsd'] = $SpentUsd
    $rec.Exception.Data['ProjectedUsd'] = $projected
    throw $rec
}
