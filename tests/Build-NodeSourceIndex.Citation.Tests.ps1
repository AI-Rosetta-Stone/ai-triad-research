# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Build-NodeSourceIndex citations (t/3182, D-147)' -Tag 'config','topic' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        $script:Fx = Join-Path $TestDrive 'citation-index'
        $script:Tax = Join-Path $script:Fx 'taxonomy'
        $script:Sum = Join-Path $script:Fx 'summaries'
        New-Item -ItemType Directory -Path $script:Tax, $script:Sum -Force | Out-Null
        $write = { param($Path, $Value) $Value | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $Path -Encoding utf8NoBOM }
        & $write (Join-Path $script:Tax 'accelerationist.json') @{
            nodes = @(
                @{ id = 'acc-beliefs-001'; source_refs = @('doc-cited', 'doc-evidence', 'doc-cited') },
                @{ id = 'acc-beliefs-002'; source_refs = @('doc-cited') }
            )
        }
        & $write (Join-Path $script:Tax 'safetyist.json') @{ nodes = @() }
        & $write (Join-Path $script:Tax 'skeptic.json') @{ nodes = @() }
        & $write (Join-Path $script:Sum 'doc-evidence.json') @{
            doc_id = 'doc-evidence'
            pov_summaries = @{ accelerationist = @{ key_points = @(
                @{ taxonomy_node_id = 'acc-beliefs-001'; point = 'Evidence'; verbatim = 'Quoted passage'; extraction_confidence = 0.9 }
            ) } }
            factual_claims = @()
        }
        & $write (Join-Path $script:Sum 'doc-cited.json') @{ doc_id = 'doc-cited'; pov_summaries = @{}; factual_claims = @() }
        $script:PreviousDataRoot = $env:AI_TRIAD_DATA_ROOT
        $env:AI_TRIAD_DATA_ROOT = $script:Fx
        $manifest = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'topic' 'builtin-ai-manifest.json') | ConvertFrom-Json
        $manifest.topic.id = 'tidal-test'
        & $write (Join-Path $script:Fx 'topic.json') $manifest
        InModuleScope AITriad { Initialize-DataConfig }
        $script:Out = Join-Path $script:Fx 'source_index.json'
        $script:Index = Build-NodeSourceIndex -SummariesDir $script:Sum -TaxonomyDir $script:Tax -OutputPath $script:Out -PassThru
    }
    AfterAll { $env:AI_TRIAD_DATA_ROOT = $script:PreviousDataRoot }

    It 'emits a citation only when the cited document has no linked passage' {
        $entries = @($script:Index.index.'acc-beliefs-001')
        $entries.Count | Should -Be 2
        @($entries | Where-Object link_source -EQ 'key_point').Count | Should -Be 1
        @($entries | Where-Object link_source -EQ 'citation').Count | Should -Be 1
        $citation = @($entries | Where-Object link_source -EQ 'citation')[0]
        $citation.source_id | Should -Be 'doc-cited'
        $citation.quote | Should -BeNullOrEmpty
        $citation.doc_position | Should -BeNullOrEmpty
        $citation.evidence_level | Should -BeNullOrEmpty
        @($script:Index.index.'acc-beliefs-002').Count | Should -Be 1
        $script:Index.index.'acc-beliefs-002'[0].link_source | Should -Be 'citation'
    }

    It 'counts citations separately and bumps the builder version' {
        $script:Index.builderVersion | Should -Be '1.4.0'
        $script:Index.totals.byLinkSource.citation | Should -Be 2
        $script:Index.totals.byLinkSource.key_point | Should -Be 1
        $script:Index.totals.byLinkSource.factual_claim | Should -Be 0
        $sum = $script:Index.totals.byLinkSource.citation + $script:Index.totals.byLinkSource.key_point + $script:Index.totals.byLinkSource.factual_claim
        $sum | Should -Be $script:Index.totals.entries
    }

    It 'writes citation links for the built-in AI topic too (t/3186)' {
        $root = Join-Path $TestDrive 'ai-citations'
        $tax = Join-Path $root 'taxonomy'
        $sum = Join-Path $root 'summaries'
        New-Item -ItemType Directory -Path $tax, $sum -Force | Out-Null
        $write = { param($Path, $Value) $Value | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $Path -Encoding utf8NoBOM }
        & $write (Join-Path $tax 'accelerationist.json') @{ nodes = @(@{ id = 'acc-beliefs-001'; source_refs = @('doc-cited') }) }
        & $write (Join-Path $tax 'safetyist.json') @{ nodes = @() }
        & $write (Join-Path $tax 'skeptic.json') @{ nodes = @() }
        $env:AI_TRIAD_DATA_ROOT = $root
        InModuleScope AITriad { Initialize-DataConfig }
        $ix = Build-NodeSourceIndex -SummariesDir $sum -TaxonomyDir $tax -OutputPath (Join-Path $root 'source_index.json') -PassThru
        $ix.totals.byLinkSource.citation | Should -Be 1
        @($ix.index.'acc-beliefs-001').Count | Should -Be 1
        $ix.index.'acc-beliefs-001'[0].link_source | Should -Be 'citation'
    }
}
