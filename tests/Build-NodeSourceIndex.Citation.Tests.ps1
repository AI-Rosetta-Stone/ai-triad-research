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
        $script:Out = Join-Path $script:Fx 'source_index.json'
        $script:Index = Build-NodeSourceIndex -SummariesDir $script:Sum -TaxonomyDir $script:Tax -OutputPath $script:Out -PassThru
    }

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

    It 'counts citations separately, including zero on later builders, and bumps the builder version' {
        $script:Index.builderVersion | Should -Be '1.4.0'
        $script:Index.totals.byLinkSource.citation | Should -Be 2
        $script:Index.totals.byLinkSource.key_point | Should -Be 1
        $script:Index.totals.byLinkSource.factual_claim | Should -Be 0
        $sum = $script:Index.totals.byLinkSource.citation + $script:Index.totals.byLinkSource.key_point + $script:Index.totals.byLinkSource.factual_claim
        $sum | Should -Be $script:Index.totals.entries
    }
}
