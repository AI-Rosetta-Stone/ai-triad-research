# Tag: enrichment (t/2982)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# A new topic has exactly one debate after its first one; the aggregation must work then.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

AfterAll { Exit-IsolatedDataRoot }

Describe 'Export-AggregatedCruxes with one debate (t/2982)' -Tag 'enrichment' {
    It 'writes <Cruxes> crux(es) from a single debate file' -ForEach @(
        @{ Cruxes = 1 }
        @{ Cruxes = 2 }
    ) {
        $debates = Join-Path $TestDrive "debates-$Cruxes"
        $null = New-Item -ItemType Directory -Force -Path $debates
        $tracker = @(1..$Cruxes | ForEach-Object { @{ id = "c$_"; description = "Crux number $_"; disagreement_type = 'empirical' } })
        @{ id = 'one'; topic = 'T'; crux_tracker = $tracker } | ConvertTo-Json -Depth 5 |
            Set-Content -LiteralPath (Join-Path $debates 'debate-one.json')
        $out = Join-Path $TestDrive "out-$Cruxes.json"

        InModuleScope AITriad -Parameters @{ Debates = $debates; Out = $out } {
            Mock Assert-TaxonomyCacheFresh { }
            Mock Get-DebatesDir { $Debates }
            Mock Get-TaxonomyDir { $Debates }        # no embeddings.json there, so node linking is skipped
            Mock Get-TextEmbedding { $null }
            Mock Assert-NoRetiredNodeRefs { }
            Mock Merge-CruxQuestionForm { [pscustomobject]@{ Preserved = 0; Generated = 0; Failed = 0 } }
            Mock Merge-CruxExternalEvidence { [pscustomobject]@{ Preserved = 0; Dropped = 0 } }
            Export-AggregatedCruxes -OutputPath $Out -WarningAction SilentlyContinue 6>$null
        }

        $result = Get-Content -Raw -LiteralPath $out | ConvertFrom-Json
        @($result.cruxes).Count | Should -Be $Cruxes
        $result.source_debates | Should -Be 1
    }
}
