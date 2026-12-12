# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function New-RSTopicContext {
    <#
    .SYNOPSIS
        Builds the immutable topic context that every RosettaStone command works on.
    .DESCRIPTION
        The context is { TopicId, Manifest, DataRoot, SourcesRoot, PackRoot, IsValid, ValidityProblem } with the type name
        'RosettaStone.TopicContext'. Every property is read-only (a ScriptProperty with a getter and no setter) and Manifest returns a
        fresh deep copy on each read, so a caller that edits what it got cannot change the context. Validity is a property of the
        context, not a switch at construction: a context is built once, before anyone knows whether a read or a write follows. A command
        that writes calls the private Assert-RSTopicContextValid. This module reads no environment variable and no config file: the caller
        (AITriad's Get-AITriadTopicContext for the AI pack) supplies every value.
    .PARAMETER Manifest
        The topic manifest (a hashtable from topic.json or the built-in pack): needs a non-empty topic.id and a camps list.
    .PARAMETER DataRoot
        The topic's data root.
    .PARAMETER SourcesRoot
        The topic's sources root (default: none).
    .PARAMETER PackRoot
        The folder that holds the pack's own files such as prompts (default: none).
    .PARAMETER ValidityProblem
        When set, the context is INVALID and carries this text (the first problem found in the topic's manifest); reads may use it, writes refuse it.
    .OUTPUTS
        PSCustomObject typed RosettaStone.TopicContext.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][hashtable]$Manifest,
        [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$DataRoot,
        [string]$SourcesRoot,
        [string]$PackRoot,
        [string]$ValidityProblem
    )
    Set-StrictMode -Version Latest

    $topic = if ($Manifest.ContainsKey('topic')) { $Manifest['topic'] } else { $null }
    $topicId = if ($topic -is [System.Collections.IDictionary] -and $topic.Contains('id')) { [string]$topic['id'] } else { '' }
    if ([string]::IsNullOrWhiteSpace($topicId) -or -not $Manifest.ContainsKey('camps') -or @($Manifest['camps']).Count -eq 0) {
        throw (New-RSActionableError -Goal 'Build a topic context' `
            -Problem 'The manifest has no topic.id or no camps, so it is not a topic manifest.' `
            -Location 'New-RSTopicContext' `
            -NextSteps @('Pass a manifest read from topic.json (or the built-in pack manifest)', 'Check that topic.id and camps are present'))
    }

    # The manifest is held as JSON text so no caller ever holds a reference into the context.
    $manifestJson = ConvertTo-Json -InputObject $Manifest -Depth 50 -Compress
    $isValid = [string]::IsNullOrEmpty($ValidityProblem)
    $problem = [string]$ValidityProblem
    $values = [ordered]@{ TopicId = $topicId; DataRoot = $DataRoot; SourcesRoot = [string]$SourcesRoot; PackRoot = [string]$PackRoot; IsValid = $isValid; ValidityProblem = $problem }

    $ctx = [pscustomobject]@{}
    $ctx.PSObject.TypeNames.Insert(0, 'RosettaStone.TopicContext')
    foreach ($name in $values.Keys) {
        $v = $values[$name]
        Add-Member -InputObject $ctx -MemberType ScriptProperty -Name $name -Value ({ $v }.GetNewClosure())
    }
    Add-Member -InputObject $ctx -MemberType ScriptProperty -Name Manifest -Value ({ ConvertFrom-Json -InputObject $manifestJson -AsHashtable -NoEnumerate -Depth 50 }.GetNewClosure())
    $ctx
}
