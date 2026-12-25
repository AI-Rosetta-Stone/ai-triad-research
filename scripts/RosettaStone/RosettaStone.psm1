# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    RosettaStone: the platform module (t/2075, design t/1948#4).
.DESCRIPTION
    Topic-neutral commands that act on a TOPIC CONTEXT. Rules (TL t/1948#5, #8; PA t/1948#7, #10):
      - Every command and library function takes -TopicContext (never -Topic). Only Resolve-RSTopicContext may resolve a missing one,
        once, at the top of a command: explicit -TopicContext, then the session default set by Use-RSTopic, else an ActionableError.
        It never falls back to the AI pack.
      - This module reads no environment variable and no config file by walking up, and never imports or calls AITriad.
        The AITriad wrapper builds the AI pack's context (Get-AITriadTopicContext) and passes it in; AITriad never sets the session default.
      - Every exported name has the RS noun prefix; none matches 'Triad' or 'AIT'.
      - The context is immutable after construction; its validity is a property of the context (IsValid), asserted by commands that write.
#>

Set-StrictMode -Version Latest

# The session default topic context: one pointer, in one place. Read ONLY by Resolve-RSTopicContext, written ONLY by Use-RSTopic.
$script:ActiveTopicContext = $null

# Platform code that ships beside this folder (embed_taxonomy.py): dev scripts/, package module root. Resolved from this module's own location, never from an environment variable.
$script:ModuleParent = Split-Path -Parent $PSScriptRoot
# Where the topic schema is looked up from (Get-RSTopicSchemaPath): this module's own folder, fixed at load (ModuleParent is a test seam and may be redirected).
$script:SchemaSearchRoot = $script:ModuleParent

foreach ($_dir in 'Private', 'Public') {
    foreach ($_file in @(Get-ChildItem -Path (Join-Path $PSScriptRoot $_dir) -Filter *.ps1 -File -ErrorAction SilentlyContinue | Sort-Object Name)) {
        . $_file.FullName
    }
}

Set-Alias -Name Get-TopicCoverage -Value Get-RSTopicCoverage
Set-Alias -Name Get-TopicStatus -Value Get-RSTopicStatus

Export-ModuleMember -Function 'Add-RSTopicSeed', 'Add-RSTopicStageCost', 'Complete-RSTopicSeedReview', 'Get-RSTopicSeedState', 'Expand-RSTopicPrompt', 'Get-RSCampDocumentPath', 'Get-RSTopicCoverage', 'Get-RSTopicFlow', 'Get-RSTopicFolder', 'Get-RSTopicPack', 'Get-RSTopicStatus', 'Invoke-RSProposalApply', 'Invoke-RSTopicGit', 'Lock-RSTopicStage', 'New-RSTopicContext', 'New-RSTopicError', 'New-RSTopicPack', 'New-RSTopicStepResult', 'Read-RSCampRecord', 'Resolve-RSTopicContext', 'Save-RSCampDocument', 'Save-RSProposalFile', 'Resolve-RSTopicFlag', 'Save-RSTopicDraft', 'Set-RSCampPersona', 'Set-RSProposalDecision', 'Set-RSTopicCamp', 'Set-RSTopicIssue', 'Set-RSTopicStepRecord', 'Set-RSTopicSubtopic', 'Test-RSTaxonomyDir', 'Test-RSTopicCancel', 'Test-RSTopicChange', 'Test-RSTopicManifest', 'Test-RSTopicSecret', 'Unlock-RSTopicStage', 'Update-RSTaxEmbeddings', 'Use-RSTopic', 'Write-RSCampRecord', 'Write-RSTopicProgress', 'Write-RSTopicResult' -Alias 'Get-TopicCoverage', 'Get-TopicStatus'
