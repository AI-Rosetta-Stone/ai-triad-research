# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

. (Join-Path $PSScriptRoot 'TopicUsage.ps1')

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

function Test-TopicModelPriced {
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Model, [hashtable]$PriceTable)
    Set-StrictMode -Version Latest
    if (-not $PriceTable) { $PriceTable = (Get-AICostPricing).Pricing }
    if (-not $PriceTable.ContainsKey($Model)) { return $false }
    $row = $PriceTable[$Model]
    return ($null -ne (Get-CwField $row 'inputPer1M') -and $null -ne (Get-CwField $row 'outputPer1M'))
}

function New-TopicDocumentCallPart {
    [CmdletBinding()]
    [OutputType([hashtable[]])]
    param(
        [Parameter(Mandatory)][string]$DocId,
        [Parameter(Mandatory)][string]$Model,
        [AllowEmptyString()][string]$Text,
        [AllowEmptyString()][string]$ContextText = '',
        [ValidateSet('None', 'Fire', 'AutoFire')][string]$FireMode = 'None'
    )
    Set-StrictMode -Version Latest
    if ([string]::IsNullOrWhiteSpace($Text)) { return }
    $estimated = Get-TopicTokenEstimate -Text $Text
    $contextTokens = Get-TopicTokenEstimate -Text $ContextText
    $chunks = if ($FireMode -eq 'None' -and $estimated -gt 12000) { [int][math]::Ceiling($estimated / 6000.0) } else { 1 }
    if ($chunks -gt 1) {
        for ($i = 1; $i -le $chunks; $i++) {
            $documentTokens = if ($i -lt $chunks) { 6000 } else { $estimated - (6000 * ($chunks - 1)) }
            @{
                Part = "$DocId/chunk-$i"; Model = $Model; InputTokens = $documentTokens + $contextTokens
                ExpectedOutputTokens = 2000; MaxOutputTokens = 65536
            }
        }
        return
    }
    if ($FireMode -eq 'AutoFire') {
        @{
            Part = "$DocId/chunk-1"; Model = $Model; InputTokens = $estimated + $contextTokens
            ExpectedOutputTokens = 2000; MaxOutputTokens = 32768
        }
    }
    if ($FireMode -eq 'None') {
        @{
            Part = "$DocId/chunk-1"; Model = $Model; InputTokens = $estimated + $contextTokens
            ExpectedOutputTokens = 2000; MaxOutputTokens = 32768
        }
        return
    }
    @{
        Part = "$DocId/fire-initial"; Model = $Model; InputTokens = $estimated + $contextTokens
        ExpectedOutputTokens = 2000; MaxOutputTokens = 32768
    }
    # FIRE's guardrail is 26 calls in all: the initial extraction, one parse retry,
    # and at most 24 refinements. The retry repeats the initial call's 32,768-token limit.
    @{
        Part = "$DocId/fire-parse-retry"; Model = $Model; InputTokens = $estimated + $contextTokens
        ExpectedOutputTokens = 2000; MaxOutputTokens = 32768
    }
    for ($i = 1; $i -le 24; $i++) {
        @{
            Part = "$DocId/fire-refinement-$i"; Model = $Model; InputTokens = $estimated + $contextTokens
            ExpectedOutputTokens = 200; MaxOutputTokens = 2048
        }
    }
}

function New-TopicBatchSummaryPlan {
    <#
    .SYNOPSIS
        Builds the stage 6 call preview for documents selected by Invoke-BatchSummary.
    .DESCRIPTION
        Uses the same snapshot reader and Length/4 estimate as Invoke-DocumentSummary. The high
        estimate is an upper bound: prompt/schema/taxonomy context is included, single and chunk
        calls use their real output limits, and FIRE includes its 26-call guardrail (initial parse retry included). AutoFire's
        possible initial single-shot is included too. Missing snapshots contribute no calls.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [AllowEmptyCollection()][System.Collections.IDictionary[]]$Doc,
        [Parameter(Mandatory)][string]$Model,
        [AllowEmptyString()][string]$SystemPrompt = '',
        [AllowEmptyString()][string]$OutputSchema = '',
        [AllowEmptyString()][string]$TaxonomyJson = '',
        [ValidateSet('None', 'Fire', 'AutoFire')][string]$FireMode = 'None',
        [ValidateRange(0.0, [double]::MaxValue)][double]$BudgetUsd = 0,
        [ValidateRange(0.0, [double]::MaxValue)][double]$SpentUsd = 0,
        [hashtable]$PriceTable
    )
    Set-StrictMode -Version Latest
    $parts = [System.Collections.Generic.List[object]]::new()
    $contextText = "$SystemPrompt`n$OutputSchema`n$TaxonomyJson"
    foreach ($d in @($Doc)) {
        $docId = [string]$d['DocId']
        $snapshot = [string]$d['SnapshotFile']
        if (-not $snapshot -or -not (Test-Path -LiteralPath $snapshot -PathType Leaf)) { continue }
        $text = Read-SnapshotForModel -Path $snapshot -CallerName 'New-TopicBatchSummaryPlan'
        foreach ($part in @(New-TopicDocumentCallPart -DocId $docId -Model $Model -Text $text -ContextText $contextText -FireMode $FireMode)) { $parts.Add($part) }
    }
    return New-TopicCallPlan -Part $parts.ToArray() -BudgetUsd $BudgetUsd -SpentUsd $SpentUsd -PriceTable $PriceTable
}

function Get-TopicPlanHighForCallCount {
    [CmdletBinding()]
    [OutputType([double])]
    param([Parameter(Mandatory)][pscustomobject]$Plan, [Parameter(Mandatory)][int]$CallCount, [ValidateRange(1, [int]::MaxValue)][int]$StartCall = 1)
    Set-StrictMode -Version Latest
    if ($CallCount -le 0) { return 0.0 }
    if (-not $Plan.PSObject.Properties['Parts']) {
        $plannedCalls = if ($Plan.PSObject.Properties['Calls'] -and [int]$Plan.Calls -gt 0) { [int]$Plan.Calls } else { 1 }
        return ([double]$Plan.CostUsdHigh / $plannedCalls) * $CallCount
    }
    $parts = @($Plan.Parts)
    if ($parts.Count -eq 0) { return 0.001 * $CallCount }
    $high = 0.0
    for ($i = $StartCall - 1; $i -lt ($StartCall + $CallCount - 1); $i++) {
        $part = $parts[[math]::Min($i, $parts.Count - 1)]
        $high += [double]$part.CostUsdHigh
    }
    return $high
}

function Get-TopicDebateUsageRows {
    [CmdletBinding()]
    [OutputType([object[]])]
    param($Result)
    Set-StrictMode -Version Latest
    # The leading commas keep an empty list a list: a debate that failed before its first call reports usage: [] (t/3323).
    $stats = Get-TopicUsageField -InputObject $Result -Name 'Stats'
    if ($null -ne $stats -and $stats.PSObject.Properties['usage']) { return , @($stats.usage) }
    $usage = Get-TopicUsageField -InputObject $Result -Name 'Usage'
    if ($null -ne $usage -and $usage.PSObject.Properties['usage']) { return , @($usage.usage) }
    return $null
}

function Get-TopicDebateUsageCost {
    [CmdletBinding()]
    [OutputType([double])]
    param([Parameter(Mandatory)][AllowEmptyCollection()][object[]]$UsageRows, [pscustomobject]$Plan, [hashtable]$PriceTable)
    Set-StrictMode -Version Latest
    $cost = 0.0
    $callsSeen = 0
    foreach ($row in $UsageRows) {
        $model = [string]$row.model
        $price = Get-ClaimModelPrice -Model $model -PriceTable $PriceTable
        $inputCount = [long]$row.inputTokens
        $cached = [Math]::Min([long]$row.cachedTokens, $inputCount)
        $output = [long]$row.outputTokens
        # inputTokens includes cachedTokens; outputTokens includes Gemini thinking tokens.
        # Add neither cache reads nor thinking tokens a second time (t/3323, Debate Engine).
        $cost += (($inputCount - $cached) * $price.InputPer1M + $cached * $price.CachedInputPer1M + $output * $price.OutputPer1M) / 1000000.0
        $missing = [int]$row.callsWithoutUsage
        if ($missing -gt 0) {
            $fallback = if ($null -ne $Plan) { Get-TopicPlanHighForCallCount -Plan $Plan -CallCount $missing -StartCall ($callsSeen + 1) } else { 0.001 * $missing }
            Write-Warning "Topic budget: $missing debate call(s) for $model had no provider usage; charging $fallback USD of plan high estimate."
            $cost += $fallback
        }
        $callsSeen += [int]$row.calls
    }
    return $cost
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
    $debateRows = Get-TopicDebateUsageRows -Result $Result
    if ($null -ne $debateRows) { return Get-TopicDebateUsageCost -UsageRows $debateRows -Plan $Plan -PriceTable $PriceTable }
    $usage = Get-TopicUsageField -InputObject $Result -Name 'Usage'
    if ($null -eq $usage) {
        if ($null -ne $Plan) {
            $callCount = Get-TopicCallCount -Result $Result
            $high = Get-TopicPlanHighForCallCount -Plan $Plan -CallCount $callCount
            Write-Warning "Topic budget: no provider usage was returned; charging the plan's high estimate of $high USD for $callCount actual call(s)."
            return [double]$high
        }
        Write-Warning 'Topic budget: no provider usage was returned and no plan was supplied; charging the 0.001 USD fallback.'
        return 0.001
    }
    $usage = $Result.Usage
    $price = Get-ClaimModelPrice -Model $Model -PriceTable $PriceTable
    $thoughts = if ($usage.PSObject.Properties['ThoughtsTokens']) { [long]$usage.ThoughtsTokens } else { 0L }
    $cacheRead = if ($usage.PSObject.Properties['CacheReadTokens']) { [long]$usage.CacheReadTokens } else { 0L }
    $cacheWrite = if ($usage.PSObject.Properties['CacheCreationTokens']) { [long]$usage.CacheCreationTokens } else { 0L }
    $input = [long]$usage.InputTokens + $cacheRead + $cacheWrite
    $output = [long]$usage.OutputTokens + $thoughts
    $cached = if ($usage.PSObject.Properties['CachedTokens']) { [long]$usage.CachedTokens } else { 0L }
    $cached = [math]::Min($cached + $cacheRead, $input)
    $cost = (($input - $cached) * $price.InputPer1M + $cached * $price.CachedInputPer1M + $output * $price.OutputPer1M) / 1000000.0
    $incomplete = Get-TopicUsageField -InputObject $usage -Name 'IncompleteCalls'
    if ($null -ne $incomplete -and [int]$incomplete -gt 0) {
        $totalCalls = Get-TopicUsageField -InputObject $usage -Name 'Calls'
        if ($null -eq $totalCalls) { $totalCalls = [int]$incomplete }
        $fallback = if ($null -ne $Plan) { Get-TopicPlanHighForCallCount -Plan $Plan -CallCount ([int]$incomplete) -StartCall ($totalCalls - [int]$incomplete + 1) } else { 0.001 * [int]$incomplete }
        Write-Warning "Topic budget: $incomplete model call(s) had missing or incomplete provider usage; charging $fallback USD of plan high estimate in addition to the reported usage."
        $cost += $fallback
    }
    return $cost
}

function Get-TopicCallCount {
    [CmdletBinding()]
    [OutputType([int])]
    param($Result)
    Set-StrictMode -Version Latest
    $debateRows = Get-TopicDebateUsageRows -Result $Result
    if ($null -ne $debateRows) {
        $calls = 0
        foreach ($row in $debateRows) { $calls += [int]$row.calls }
        return $calls   # 0 is real: nothing was called
    }
    $calls = Get-TopicUsageField -InputObject $Result -Name 'total_api_calls'
    if ($null -ne $calls -and [int]$calls -gt 0) { return [int]$calls }
    $stats = Get-TopicUsageField -InputObject $Result -Name 'FireStats'
    if ($null -ne $stats) {
        $calls = Get-TopicUsageField -InputObject $stats -Name 'total_api_calls'
        if ($null -ne $calls -and [int]$calls -gt 0) { return [int]$calls }
    }
    $chunks = Get-TopicUsageField -InputObject $Result -Name 'ChunkCount'
    if ($null -ne $chunks -and [int]$chunks -gt 0) { return [int]$chunks }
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
        $exceptionUsage = $_.Exception.Data['Usage']
        $callCount = if ($null -ne $_.Exception.Data['total_api_calls']) { [int]$_.Exception.Data['total_api_calls'] } else { 1 }
        $result = if ($null -ne $exceptionUsage) { [pscustomobject]@{ Usage = $exceptionUsage } } else { $null }
        $cost = Get-TopicCallCost -Model ([string]$Part.Model) -Result $result -InputTokens $inputTokens -Plan $Plan -PriceTable $PriceTable
        Add-RSTopicStageCost -Path $DataRoot -Stage $Stage -Calls $callCount -CostUsd $cost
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
