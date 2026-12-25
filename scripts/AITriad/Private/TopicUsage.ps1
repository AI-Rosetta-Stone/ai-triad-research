# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function New-TopicUsageTotal {
    [CmdletBinding()]
    [OutputType([hashtable])]
    param()
    Set-StrictMode -Version Latest
    return @{ InputTokens = 0L; OutputTokens = 0L; ThoughtsTokens = 0L; CachedTokens = 0L; Calls = 0L; IncompleteCalls = 0L; Reported = $false }
}

function Get-TopicUsageField {
    [CmdletBinding()]
    param($InputObject, [Parameter(Mandatory)][string]$Name)
    Set-StrictMode -Version Latest
    if ($null -eq $InputObject) { return $null }
    if ($InputObject -is [System.Collections.IDictionary]) {
        if ($InputObject.Contains($Name)) { return $InputObject[$Name] }
        return $null
    }
    if ($InputObject.PSObject.Properties[$Name]) { return $InputObject.$Name }
    return $null
}

function Add-TopicUsage {
    <#
    .SYNOPSIS
        Adds one Invoke-AIApi usage block to a document's billed-token total (t/3278).
    .DESCRIPTION
        Gemini's InputTokens already include cached reads. Claude reports cache reads and writes
        separately, so both are added to input and reads are also charged at the cached rate.
        Thinking tokens remain separate because they are billed at the output rate.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][hashtable]$Total, $Usage)
    Set-StrictMode -Version Latest
    # A block that is itself a total (FIRE re-wraps its own) carries how many calls it stands for and how many of those went unreported.
    $calls = Get-TopicUsageField -InputObject $Usage -Name 'Calls'
    $unreported = Get-TopicUsageField -InputObject $Usage -Name 'IncompleteCalls'
    if ($null -ne $calls) {
        $Total.Calls += [long]$calls
        $Total.IncompleteCalls += [long]$unreported
        if ([long]$unreported -ge [long]$calls) { return }
    }
    else { $Total.Calls++ | Out-Null }
    if ($null -eq $Usage) {
        $Total.IncompleteCalls++
        return
    }
    $cacheRead = Get-TopicUsageField -InputObject $Usage -Name 'CacheReadTokens'
    $cacheWrite = Get-TopicUsageField -InputObject $Usage -Name 'CacheCreationTokens'
    $cached = Get-TopicUsageField -InputObject $Usage -Name 'CachedTokens'
    $thoughts = Get-TopicUsageField -InputObject $Usage -Name 'ThoughtsTokens'
    $input = Get-TopicUsageField -InputObject $Usage -Name 'InputTokens'
    $output = Get-TopicUsageField -InputObject $Usage -Name 'OutputTokens'
    if ($null -eq $input -or $null -eq $output) {
        $Total.IncompleteCalls++
        return
    }
    $Total.Reported = $true
    $Total.InputTokens += [long]$input + [long]$cacheRead + [long]$cacheWrite
    $Total.OutputTokens += [long]$output
    $Total.ThoughtsTokens += [long]$thoughts
    $Total.CachedTokens += [long]$cached + [long]$cacheRead
}

function ConvertTo-TopicUsageObject {
    [CmdletBinding()]
    param([Parameter(Mandatory)][hashtable]$Total)
    Set-StrictMode -Version Latest
    # With one unreported call, $null says it all. With more, the object keeps the count: a $null would read back as one call.
    if (-not $Total.Reported -and $Total.Calls -le 1) { return $null }
    return [pscustomobject]@{
        Calls = $Total.Calls
        InputTokens = $Total.InputTokens
        OutputTokens = $Total.OutputTokens
        ThoughtsTokens = $Total.ThoughtsTokens
        CachedTokens = $Total.CachedTokens
        IncompleteCalls = $Total.IncompleteCalls
    }
}

function Add-TopicResultUsage {
    [CmdletBinding()]
    param([Parameter(Mandatory)][hashtable]$Total, $Result)
    Set-StrictMode -Version Latest
    if ($null -eq $Result) { return }
    $usage = Get-TopicUsageField -InputObject $Result -Name 'Usage'
    Add-TopicUsage -Total $Total -Usage $usage | Out-Null
}
$PlantedCampName = 'safetyist'
