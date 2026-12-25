# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

@{
    RootModule        = 'RosettaStone.psm1'
    ModuleVersion     = '0.1.0'
    GUID              = '5b0f2a6e-8c1d-4f3a-9e7b-2d4c6a8e0b13'
    Author            = 'Jeffrey Snover'
    CompanyName       = 'Snover International Consulting LLC'
    Copyright         = '(c) 2026 Snover International Consulting LLC. All rights reserved.'
    Description       = 'Rosetta Stone platform commands: topic-neutral research tooling that works on a topic context (t/2075).'
    PowerShellVersion = '7.4'

    # Every exported name carries the RS noun prefix (TL t/1948#5) and none names the AI topic (a test pins both).
    FunctionsToExport = @(
        'Add-RSTopicSeed'
        'Add-RSTopicStageCost'
        'Complete-RSTopicSeedReview'
        'Expand-RSTopicPrompt'
        'Get-RSCampDocumentPath'
        'Get-RSTopicCoverage'
        'Get-RSTopicFlow'
        'Get-RSTopicFolder'
        'Get-RSTopicPack'
        'Get-RSTopicSeedState'
        'Get-RSTopicStatus'
        'Invoke-RSProposalApply'
        'Invoke-RSTopicGit'
        'Lock-RSTopicStage'
        'New-RSTopicContext'
        'New-RSTopicError'
        'New-RSTopicPack'
        'New-RSTopicStepResult'
        'Read-RSCampRecord'
        'Resolve-RSTopicContext'
        'Resolve-RSTopicFlag'
        'Save-RSCampDocument'
        'Save-RSProposalFile'
        'Save-RSTopicDraft'
        'Set-RSCampPersona'
        'Set-RSProposalDecision'
        'Set-RSTopicCamp'
        'Set-RSTopicIssue'
        'Set-RSTopicStepRecord'
        'Set-RSTopicSubtopic'
        'Test-RSTaxonomyDir'
        'Test-RSTopicCancel'
        'Test-RSTopicChange'
        'Test-RSTopicManifest'
        'Test-RSTopicSecret'
        'Unlock-RSTopicStage'
        'Update-RSTaxEmbeddings'
        'Use-RSTopic'
        'Write-RSCampRecord'
        'Write-RSTopicProgress'
        'Write-RSTopicResult'
    )
    CmdletsToExport   = @()
    VariablesToExport = @()
    AliasesToExport   = @('Get-TopicCoverage', 'Get-TopicStatus')
}
