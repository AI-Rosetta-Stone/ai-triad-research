# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function New-RSActionableError {
    <#
    .SYNOPSIS
        RosettaStone's own actionable-error builder: an ErrorRecord with the same Goal / Error / Location / Resolve rendering as AITriad's.
    .DESCRIPTION
        AITriad's New-ActionableError is not visible from this module (the AIEnrich precedent, t/4078), and this module never calls AITriad.
        The ErrorRecord id is 'ActionableError' and its TargetObject is {ErrorType; Goal; Problem; Location; NextSteps}.
    #>
    [CmdletBinding()]
    [OutputType([System.Management.Automation.ErrorRecord])]
    param(
        [Parameter(Mandatory)][string]$Goal,
        [Parameter(Mandatory)][string]$Problem,
        [Parameter(Mandatory)][string]$Location,
        [Parameter(Mandatory)][string[]]$NextSteps
    )
    # Match AITriad byte-for-byte: its step list joins with LF, while the surrounding here-string frame uses CRLF.
    $StepList = @(for ($i = 0; $i -lt $NextSteps.Count; $i++) { "   $($i + 1). $($NextSteps[$i])" }) -join "`n"
    $Message = "`r`n  Goal:     $Goal`r`n  Error:    $Problem`r`n  Location: $Location`r`n  Resolve:`r`n$StepList"
    $Target = [ordered]@{ ErrorType = $null; Goal = $Goal; Problem = $Problem; Location = $Location; NextSteps = @($NextSteps) }
    [System.Management.Automation.ErrorRecord]::new([System.Exception]::new($Message), 'ActionableError',
        [System.Management.Automation.ErrorCategory]::NotSpecified, $Target)
}
