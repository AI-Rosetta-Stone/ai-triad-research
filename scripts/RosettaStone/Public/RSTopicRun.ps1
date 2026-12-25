# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3174 (contract t/3149#9): what every command that calls a model returns, and how the app follows and cancels it.

function New-RSTopicError {
    <#
    .SYNOPSIS
        The contract's error object { code, goal, problem, location, nextSteps } from an ErrorRecord.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][System.Management.Automation.ErrorRecord]$ErrorRecord)
    Set-StrictMode -Version Latest
    $Target = $ErrorRecord.TargetObject
    $Has = $Target -is [System.Collections.IDictionary] -and $Target.Contains('Problem')
    $Code = if ($ErrorRecord.Exception.Data.Contains('TopicCode')) { [string]$ErrorRecord.Exception.Data['TopicCode'] } else { 'Internal' }
    [pscustomobject]@{
        code      = $Code
        goal      = if ($Has) { [string]$Target['Goal'] } else { '' }
        # An unexpected exception's own text is not shown: it can carry a path, a reply or a key.
        problem   = if ($Has) { [string]$Target['Problem'] } else { 'The command failed unexpectedly.' }
        location  = if ($Has) { [string]$Target['Location'] } else { '' }
        # An array even with one step or none: an `if` expression unrolls it to a string or $null (t/3290).
        nextSteps = [string[]]@(if ($Has) { $Target['NextSteps'] })
    }
}

function New-RSTopicStepResult {
    <#
    .SYNOPSIS
        The result of a command that calls a model.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][string]$Command, [Parameter(Mandatory)][ValidateRange(1, 9)][int]$Stage,
        [Parameter(Mandatory)][ValidateSet('Completed', 'Partial', 'Cancelled', 'BudgetStop', 'Failed')][string]$Status,
        [int]$Calls = 0, [double]$CostUsd = 0, [object[]]$Done = @(), [object[]]$Remaining = @(), $Result = $null, $ErrorInfo = $null,
        [Nullable[double]]$BudgetUsd, [Nullable[double]]$SpentUsd, [Nullable[double]]$ProjectedUsd
    )
    Set-StrictMode -Version Latest
    $Out = [ordered]@{
        PSTypeName = 'RosettaStone.TopicStepResult'; command = $Command; stage = $Stage; status = $Status; calls = $Calls; costUsd = $CostUsd
        done = @($Done); remaining = @($Remaining); result = $Result; error = $ErrorInfo
    }
    if ($Status -eq 'BudgetStop') { $Out['budgetUsd'] = $BudgetUsd; $Out['spentUsd'] = $SpentUsd; $Out['projectedUsd'] = $ProjectedUsd }
    [pscustomobject]$Out
}

function Write-RSTopicProgress {
    <#
    .SYNOPSIS
        One progress event for the app: a '##topic {json}' line on stderr (-ProgressJson).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][ValidateSet('start', 'call', 'callDone', 'end')][string]$Event, [System.Collections.IDictionary]$Data = @{})
    $Line = [ordered]@{ event = $Event }
    foreach ($Key in $Data.Keys) { $Line[$Key] = $Data[$Key] }
    [Console]::Error.WriteLine("##topic $(ConvertTo-Json -InputObject $Line -Compress -Depth 10)")
}

function Write-RSTopicResult {
    <#
    .SYNOPSIS
        The one result line the app reads: '##result {json}' on stdout. Write it once, for a refusal too.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Result)
    [Console]::Out.WriteLine("##result $(ConvertTo-Json -InputObject $Result -Compress -Depth 30)")
}

function Test-RSTopicCancel {
    <#
    .SYNOPSIS
        True when the app has created the cancel file. Check it before each model call.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([AllowEmptyString()][string]$CancelFile = '')
    [bool]$CancelFile -and [System.IO.File]::Exists($CancelFile)
}
