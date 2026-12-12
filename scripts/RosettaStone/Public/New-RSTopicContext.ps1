# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function New-RSTopicContext {
    <#
    .SYNOPSIS
        Builds the immutable topic context that every RosettaStone command works on.
    .DESCRIPTION
        The context is { TopicId, Manifest, DataRoot, SourcesRoot, PackRoot, PromptRoot, TaxonomyDir, IsValid, ValidityProblem } with the type name
        'RosettaStone.TopicContext'. Every property is read-only (a ScriptProperty with a getter and no setter) and Manifest returns a
        fresh deep copy on each read, so a caller that edits what it got cannot change the context. The properties are VIEWS: a command reads validity and the manifest
        from the facts this function records (private Get-RSTopicContextFact), so an object that was not built here, or whose properties were
        overwritten with Add-Member -Force, is refused by Resolve-RSTopicContext, Use-RSTopic and the write assertion. Validity is a property of the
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
        The directory topic.json lives in (the same meaning as packRoot in lib/topic; default: none). TaxonomyDir is this plus the manifest's topic.taxonomyDir.
    .PARAMETER PromptRoot
        The folder that holds the pack's prompt files, the fallback a prompt lookup uses (default: none).
    .PARAMETER ValidityProblem
        When set, the context is INVALID and carries this text (the first problem found in the topic's manifest); reads may use it, writes refuse it.
    .OUTPUTS
        PSCustomObject typed RosettaStone.TopicContext.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$Manifest,
        [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$DataRoot,
        [string]$SourcesRoot,
        [string]$PackRoot,
        [string]$PromptRoot,
        [string]$ValidityProblem
    )
    Set-StrictMode -Version Latest

    $topic = if ($Manifest.Contains('topic')) { $Manifest['topic'] } else { $null }
    $topicId = if ($topic -is [System.Collections.IDictionary] -and $topic.Contains('id')) { [string]$topic['id'] } else { '' }
    if ([string]::IsNullOrWhiteSpace($topicId) -or -not $Manifest.Contains('camps') -or @($Manifest['camps']).Count -eq 0) {
        throw (New-RSActionableError -Goal 'Build a topic context' `
            -Problem 'The manifest has no topic.id or no camps, so it is not a topic manifest.' `
            -Location 'New-RSTopicContext' `
            -NextSteps @('Pass a manifest read from topic.json (or the built-in pack manifest)', 'Check that topic.id and camps are present'))
    }

    # The manifest is held as a private deep copy (no JSON round trip, so date-like values keep their type); no caller holds a reference into it.
    $held = Copy-RSValue $Manifest
    # A closure cannot see this module's private functions, so it carries the function's scriptblock (bound to this module's session state).
    $copier = ${function:Copy-RSValue}
    $isValid = [string]::IsNullOrEmpty($ValidityProblem)
    $problem = [string]$ValidityProblem
    # TaxonomyDir = PackRoot + the manifest's topic.taxonomyDir (PA t/2075#7); empty when the context has no PackRoot or the manifest names none.
    $taxRel = if ($topic -is [System.Collections.IDictionary] -and $topic.Contains('taxonomyDir')) { [string]$topic['taxonomyDir'] } else { '' }
    # Containment (PA t/2075#12): the directory must match the schema's pattern (lib/topic PACK_DIR): relative, '/' separators, no '..', no drive letter, no backslash. It never resolves outside the pack root.
    if (-not [string]::IsNullOrEmpty($taxRel) -and $taxRel -cnotmatch '^([A-Za-z0-9_-]{1,60}/){0,5}[A-Za-z0-9_-]{1,60}\z') {
        throw (New-RSActionableError -Goal 'Build a topic context' `
            -Problem "topic.taxonomyDir '$taxRel' is not a relative directory inside the pack (it must match the topic schema's pattern: up to six segments of letters, digits, '_' or '-', separated by '/', with no '..', no drive letter and no backslash)." `
            -Location 'New-RSTopicContext (topic.taxonomyDir)' `
            -NextSteps @('Name the taxonomy directory relative to the pack root, for example taxonomy/Origin', 'Validate the manifest against taxonomy/schemas/topic.schema.json'))
    }
    $taxonomyDir = if ([string]::IsNullOrEmpty($taxRel) -or [string]::IsNullOrEmpty($PackRoot)) { '' } else { [System.IO.Path]::Combine($PackRoot, $taxRel) }
    $values = [ordered]@{ TopicId = $topicId; DataRoot = $DataRoot; SourcesRoot = [string]$SourcesRoot; PackRoot = [string]$PackRoot; PromptRoot = [string]$PromptRoot; TaxonomyDir = $taxonomyDir; IsValid = $isValid; ValidityProblem = $problem }

    $ctx = [pscustomobject]@{}
    $ctx.PSObject.TypeNames.Insert(0, 'RosettaStone.TopicContext')
    foreach ($name in $values.Keys) {
        $v = $values[$name]
        Add-Member -InputObject $ctx -MemberType ScriptProperty -Name $name -Value ({ $v }.GetNewClosure())
    }
    Add-Member -InputObject $ctx -MemberType ScriptProperty -Name Manifest -Value ({ & $copier $held }.GetNewClosure())
    Register-RSTopicContextFact -TopicContext $ctx -Fact ([ordered]@{ TopicId = $topicId; DataRoot = $DataRoot; SourcesRoot = [string]$SourcesRoot; PackRoot = [string]$PackRoot; PromptRoot = [string]$PromptRoot; TaxonomyDir = $taxonomyDir; IsValid = $isValid; ValidityProblem = $problem; Manifest = $held })
    $ctx
}
