# Tag: ingestion (t/3137)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/3137: the claim readers walk the topic's camps, so another topic's key points are read, not silently skipped.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    Copy-Item (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a' 'topic.json') $script:IsoRoot

    $script:Summary = @{
        doc_id = 'doc-1'; factual_claims = @()
        pov_summaries = @{
            builder = @{ key_points = @(@{ point = 'Ada Lovelace built it.'; stance = 'aligned'; taxonomy_node_id = 'bld-beliefs-001'; category = 'Beliefs' }) }
            witness = @{ key_points = @(@{ point = 'Nobody saw it.'; stance = 'opposed' }) }
        }
    }
    $script:SummDir = (New-Item -ItemType Directory (Join-Path $TestDrive 'summaries')).FullName
    $script:Summary | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $script:SummDir 'doc-1.json')
}

AfterAll { Exit-IsolatedDataRoot }

Describe 'claim readers follow the topic''s camps (t/3137)' {
    It 'Get-AITClaim lists the key points under another topic''s camps' {
        Mock -ModuleName AITriad Get-SummariesDir { $script:SummDir }
        $Claims = @(Get-AITClaim -Type KeyPoint 3>$null)
        @($Claims.POV | Sort-Object) | Should -Be @('builder', 'witness')
    }

    It 'Set-ClaimEntityRef reads the key points under another topic''s camps' {
        $Stats = InModuleScope AITriad -Parameters @{ S = ($script:Summary | ConvertTo-Json -Depth 8 | ConvertFrom-Json) } {
            param($S)
            Set-ClaimEntityRef -Summary $S -AliasEntries @()
        }
        $Stats.ClaimsProcessed | Should -Be 2
    }
}
