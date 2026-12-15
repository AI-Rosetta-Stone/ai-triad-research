# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2217: the content rule of tests/ParallelWorkerCallLogger.Tests.ps1, dot-sourced in both of Pester's phases (a function defined in BeforeDiscovery
# does not exist when the tests run).

function Test-ReachesDirectAICall {
    <#
    .SYNOPSIS
        True when $Text, or a function it loads into a worker by body ((Get-Command <name>).ScriptBlock), makes a direct Invoke-AIApi or Invoke-GeminiApi call.
    .DESCRIPTION
        Comment lines don't count. $FunctionText maps a function name to the text of the file that defines it, or $null when there is none.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([AllowEmptyString()][string]$Text, [Parameter(Mandatory)][scriptblock]$FunctionText)
    $direct = { param($t) [bool](@($t -split "`r?`n" | Where-Object { $_ -notmatch '^\s*#' -and $_ -match '\b(Invoke-AIApi|Invoke-GeminiApi)\b' }).Count) }
    if (& $direct $Text) { return $true }
    foreach ($m in [regex]::Matches($Text, '\(Get-Command\s+([A-Za-z][\w-]*)\)\.ScriptBlock')) {
        $body = & $FunctionText $m.Groups[1].Value
        if ($body -and (& $direct $body)) { return $true }
    }
    $false
}
