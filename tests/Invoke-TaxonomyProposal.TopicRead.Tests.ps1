# Tag: taxonomy (t/2975)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# A topic.json that cannot be read must stop the run before the paid model call, not after it.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

AfterAll { Exit-IsolatedDataRoot }

Describe 'Invoke-TaxonomyProposal reads the topic before the model call (t/2975)' -Tag 'taxonomy' {
    It 'makes no model call when topic.json cannot be read' {
        Set-Content -LiteralPath (Join-Path $script:IsoRoot 'topic.json') -Value '{ not json'
        Mock Invoke-AIApi -ModuleName AITriad { throw 'the model must not be called' }
        # Everything before the model call is stubbed, so only the topic read can stop the run short of it.
        Mock Get-TaxonomyProposalCompactNodeList -ModuleName AITriad { @{ id = 'acc-beliefs-001' } }
        Mock Get-TaxonomyProposalUnmapped -ModuleName AITriad { , @() }
        Mock Get-TaxonomyProposalCitationStatistic -ModuleName AITriad { @{ orphan_nodes = @(); high_variance = @() } }
        Mock Get-TaxonomyProposalVocabulary -ModuleName AITriad { [pscustomobject]@{ Standardized = '[]'; Colloquial = '[]' } }
        Mock Get-Prompt -ModuleName AITriad { 'STUB PROMPT' }
        Mock ConvertTo-TaxonomyProposalPrompt -ModuleName AITriad { 'STUB PROMPT' }
        $health = @{ SummaryCount = 1; TaxonomyVersion = '1'; CoverageBalance = @{} }
        { Invoke-TaxonomyProposal -RepoRoot $script:IsoRoot -Model 'gemini-3.5-flash-lite' -ApiKey 'stub' -HealthData $health 6>$null } | Should -Throw '*topic.json*'
        Should -Invoke Invoke-AIApi -ModuleName AITriad -Times 0 -Exactly
    }
}
