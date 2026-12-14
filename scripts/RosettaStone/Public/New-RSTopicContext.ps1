# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function New-RSTopicContext {
    <#
    .SYNOPSIS
        Builds the immutable topic context that every RosettaStone command works on.
    .DESCRIPTION
        The context is { TopicId, Manifest, DataRoot, SourcesRoot, ConflictsDir, PackRoot, PromptRoot, TaxonomyDir, IsValid, ValidityProblem } with the type name
        'RosettaStone.TopicContext'. Every property is read-only (a ScriptProperty with a getter and no setter) and Manifest returns a
        fresh deep copy on each read, so a caller that edits what it got cannot change the context. The properties are VIEWS: a command reads validity and the manifest
        from the facts this function records (private Get-RSTopicContextFact), so an object that was not built here, or whose properties were
        overwritten with Add-Member -Force, is refused by Resolve-RSTopicContext, Use-RSTopic and the write assertion. Validity is a property of the
        context, not a switch at construction: a context is built once, before anyone knows whether a read or a write follows. A command
        that writes calls the private Assert-RSTopicContextValid. This module reads no environment variable and no config file: the caller
        (AITriad's Get-AITriadTopicContext for the AI pack) supplies every value.
    .PARAMETER Manifest
        The topic manifest (a hashtable from topic.json or the built-in pack). It must pass Test-RSTopicManifest: an invalid manifest is refused (ActionableError naming every problem code), never turned into a context.
    .PARAMETER DataRoot
        The topic's data root.
    .PARAMETER SourcesRoot
        The topic's sources root (default: none).
    .PARAMETER ConflictsDir
        The topic's conflicts directory, RELATIVE to PackRoot (same pattern as topic.taxonomyDir; default: none). The context's ConflictsDir is PackRoot + this; a command that runs the embedding loader passes it as --conflicts-dir.
    .PARAMETER PackRoot
        The directory topic.json lives in (the same meaning as packRoot in lib/topic; default: none). TaxonomyDir is this plus the manifest's topic.taxonomyDir.
    .PARAMETER PromptRoot
        The folder that holds the pack's prompt files, the fallback a prompt lookup uses (default: none).
    .PARAMETER ValidityProblem
        When set, the context is INVALID and carries this text: the caller substituted a fallback manifest for a pack manifest it could not use, and says why. Reads may use it, writes refuse it.
    .OUTPUTS
        PSCustomObject typed RosettaStone.TopicContext.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$Manifest,
        [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$DataRoot,
        [string]$SourcesRoot,
        [string]$ConflictsDir,
        [string]$PackRoot,
        [string]$PromptRoot,
        [string]$ValidityProblem
    )
    Set-StrictMode -Version Latest

    # The manifest must be valid, always (t/2130 slice b, PA t/2130#6): a context is built only from an Ok Test-RSTopicManifest. A caller that
    # substitutes a fallback for a broken pack manifest passes the FALLBACK here and says so with -ValidityProblem; that, and only that, makes
    # the context IsValid=$false.
    $check = Test-RSTopicManifest -Manifest $Manifest
    if (-not $check.Ok) {
        $shown = (@($check.Issues | Select-Object -First 10 | ForEach-Object { if ($_.Path) { "$($_.Path): $($_.Message)" } else { $_.Message } })) -join '; '
        $codes = (@($check.Issues | ForEach-Object { $_.Code } | Select-Object -Unique)) -join ', '
        $rec = New-RSActionableError -Goal 'Build a topic context' `
            -Problem "The manifest is not a valid topic manifest ($(@($check.Issues).Count) problem(s) [$codes]): $shown" `
            -Location 'New-RSTopicContext' `
            -NextSteps @('Fix the manifest (see the topic schema, topic.schema.json); some schema lines can come from alternatives of the schema, not from separate defects', 'Or pass a valid fallback manifest together with -ValidityProblem, so the context is marked invalid for writes')
        $rec.Exception.Data['TopicCode'] = $check.Issues[0].Code
        throw $rec
    }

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
    # Containment (PA t/2075#12, #17): one check for every pack-relative directory the context holds; it never resolves outside the pack root.
    $taxonomyDir = Resolve-RSPackRelativeDir -Value $taxRel -PackRoot $PackRoot -Label 'topic.taxonomyDir' -Location 'New-RSTopicContext (topic.taxonomyDir)'
    $conflictsAbs = Resolve-RSPackRelativeDir -Value $ConflictsDir -PackRoot $PackRoot -Label 'ConflictsDir' -Location 'New-RSTopicContext (ConflictsDir)'
    $values = [ordered]@{ TopicId = $topicId; DataRoot = $DataRoot; SourcesRoot = [string]$SourcesRoot; ConflictsDir = $conflictsAbs; PackRoot = [string]$PackRoot; PromptRoot = [string]$PromptRoot; TaxonomyDir = $taxonomyDir; IsValid = $isValid; ValidityProblem = $problem }

    $ctx = [pscustomobject]@{}
    $ctx.PSObject.TypeNames.Insert(0, 'RosettaStone.TopicContext')
    foreach ($name in $values.Keys) {
        $v = $values[$name]
        Add-Member -InputObject $ctx -MemberType ScriptProperty -Name $name -Value ({ $v }.GetNewClosure())
    }
    Add-Member -InputObject $ctx -MemberType ScriptProperty -Name Manifest -Value ({ & $copier $held }.GetNewClosure())
    Register-RSTopicContextFact -TopicContext $ctx -Fact ([ordered]@{ TopicId = $topicId; DataRoot = $DataRoot; SourcesRoot = [string]$SourcesRoot; ConflictsDir = $conflictsAbs; PackRoot = [string]$PackRoot; PromptRoot = [string]$PromptRoot; TaxonomyDir = $taxonomyDir; IsValid = $isValid; ValidityProblem = $problem; Manifest = $held })
    $ctx
}
