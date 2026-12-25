# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Invoke-TaxonomyProposal WhatIf without a setup flow (t/3278)' -Tag 'taxonomy','cost' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
        $script:IsoRoot = Enter-IsolatedDataRoot
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        Assert-DataRootIsolated -Root $script:IsoRoot
    }
    AfterAll { Exit-IsolatedDataRoot }

    It 'does not price an unpriced model or call the provider' {
        Mock Get-TaxonomyHealthData -ModuleName AITriad {
            @{
                TaxonomyVersion = '1.0.0'; SummaryCount = 0; NearestNodeMap = @{}
                UnmappedConcepts = @(); OrphanNodes = @(); MostCited = @(); LeastCited = @()
                HighVarianceNodes = @(); CoverageBalance = @{}
            }
        }
        Mock Get-Prompt -ModuleName AITriad { 'test prompt' }
        Mock Resolve-AIApiKey -ModuleName AITriad { throw 'WhatIf must not resolve a key' }
        Mock Invoke-AIApi -ModuleName AITriad { throw 'WhatIf must not call AI' }
        Mock Assert-DataWriteAllowed -ModuleName AITriad { }
        { Invoke-TaxonomyProposal -Model 'openai-o4-mini' -WhatIf 6>$null 3>$null } | Should -Not -Throw
        Should -Invoke Invoke-AIApi -ModuleName AITriad -Times 0 -Exactly
    }
}
