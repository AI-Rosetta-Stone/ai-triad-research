# Tag: ingestion (t/1973 slice 18)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Update-AITSourceIndex builds claims_by_pov from the active topic's camps and id prefixes, not from literals (t/1973 slice 18).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot

    # One source with NO cached counts (so the legacy path counts from its summary), one with cached node_references_by_pov.
    $script:Src = Join-Path $TestDrive 'sources'
    $script:Sum = Join-Path $TestDrive 'summaries'
    foreach ($d in 'legacy', 'cached') { New-Item -ItemType Directory -Path (Join-Path $script:Src $d) -Force | Out-Null }
    New-Item -ItemType Directory -Path $script:Sum -Force | Out-Null
    @{ id = 'legacy'; title = 'L' } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $script:Src 'legacy' 'metadata.json')
    @{ id = 'cached'; title = 'C'; total_claims = 9; total_facts = 3; node_references_by_pov = @{ ALPHA = 4; beta = 2; situations = 1; acc = 99 } } |
        ConvertTo-Json | Set-Content -LiteralPath (Join-Path $script:Src 'cached' 'metadata.json')
    @{
        factual_claims = @(
            @{ linked_taxonomy_nodes = @('al-beliefs-001', 'be-beliefs-001', 'pl-001') },
            @{ linked_taxonomy_nodes = @('al-beliefs-002', 'acc-beliefs-001', 'zz-001') }
        )
        pov_summaries  = @{ alpha = @{ key_points = @(1, 2, 3) }; beta = @{ key_points = @(1) }; accelerationist = @{ key_points = @(1, 2, 3, 4, 5) } }
    } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $script:Sum 'legacy.json')
}

AfterAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'Update-AITSourceIndex claims_by_pov follows the topic' -Tag 'ingestion' {
    BeforeAll {
        # A topic with camps alpha (al) and beta (be), and a situations bucket (pl).
        Mock Get-TopicNodePrefixMap -ModuleName AITriad {
            @{ PovByGlob = [ordered]@{ 'al-*' = 'alpha'; 'be-*' = 'beta'; 'pl-*' = 'situations' }; PrefixByPov = @{}; CampKeys = @('alpha', 'beta'); CampPrefixes = @('al', 'be') }
        }
        $script:SrcDir = $script:Src; $script:SumDir = $script:Sum
        Mock Get-SourcesDir -ModuleName AITriad { $script:SrcDir }
        Mock Get-SummariesDir -ModuleName AITriad { $script:SumDir }
        InModuleScope AITriad { Update-AITSourceIndex -Quiet }
        $script:Index = Get-Content -Raw -LiteralPath (Join-Path $script:Src '_index.json') | ConvertFrom-Json
        $script:Legacy = $script:Index.sources | Where-Object id -EQ 'legacy'
        $script:Cached = $script:Index.sources | Where-Object id -EQ 'cached'
    }

    It 'the legacy path counts each linked node under the camp its prefix names, in manifest order, and ignores other prefixes' {
        @($script:Legacy.claims_by_pov.PSObject.Properties.Name) -join ',' | Should -BeExactly 'alpha,beta,situations'
        $script:Legacy.claims_by_pov.alpha | Should -Be 2
        $script:Legacy.claims_by_pov.beta | Should -Be 1
        $script:Legacy.claims_by_pov.situations | Should -Be 1 -Because 'acc-* and zz-* are not this topic''s ids'
    }

    It 'the legacy path counts key points only of the topic''s camps' {
        $script:Legacy.total_facts | Should -Be 4 -Because 'alpha 3 + beta 1; accelerationist is not a camp of this topic'
    }

    It 'the cached path reads the topic''s camp keys (any case) and ignores keys it does not know' {
        @($script:Cached.claims_by_pov.PSObject.Properties.Name) -join ',' | Should -BeExactly 'alpha,beta,situations'
        $script:Cached.claims_by_pov.alpha | Should -Be 4
        $script:Cached.claims_by_pov.beta | Should -Be 2
        $script:Cached.claims_by_pov.situations | Should -Be 1
    }
}
