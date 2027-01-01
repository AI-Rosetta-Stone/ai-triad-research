# Tag: summary (t/2926)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# Invoke-POVSummary writes its summary without Finalize-Summary, so it skipped the camp-bridge, numeric and verbatim guards (t/2926).

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Snapshot = 'Open models spread quickly across small laboratories. Twelve teams reported the same pattern in the survey.'
}

AfterAll { Exit-IsolatedDataRoot }

Describe 'Invoke-POVSummary runs the grounding guards (t/2926)' -Tag 'summary' {
    BeforeAll {
        $script:Root = Join-Path $TestDrive 'repo'
        $doc = Join-Path $script:Root 'sources' 'doc-1'
        $null = New-Item -ItemType Directory -Force -Path $doc, (Join-Path $script:Root 'summaries'), (Join-Path $script:Root 'conflicts')
        Set-Content -LiteralPath (Join-Path $doc 'snapshot.md') -Value $script:Snapshot -Encoding utf8NoBOM
        @{ id = 'doc-1'; title = 'T'; summary_status = 'pending'; pov_tags = @('accelerationist') } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $doc 'metadata.json') -Encoding utf8NoBOM
        InModuleScope AITriad -Parameters @{ Root = $script:Root } {
            param($Root)
            Mock Get-POVSummaryPathSet {
                @{ SourcesDir = "$Root/sources"; SummariesDir = "$Root/summaries"; ConflictsDir = "$Root/conflicts"; TaxonomyDir = "$Root"; VersionFile = "$Root/VERSION"
                    SnapshotFile = "$Root/sources/doc-1/snapshot.md"; MetadataFile = "$Root/sources/doc-1/metadata.json"; SummaryFile = "$Root/summaries/doc-1.json" }
            }
            Mock Assert-POVSummaryInput { }
            # t/3960: a stand-in checker that records what it was given and returns a block.
            Mock Get-FidelityModel { 'gemini-3.5-flash-lite' }
            Mock Invoke-SummaryFidelityCheck {
                $global:T3960Text = $DocumentText
                @{ Block = [ordered]@{ status = 'checked'; model = 'checker'; sentences = 3; not_checked = 0; removed = @() }; Results = @() }
            }
            Mock Resolve-POVSummaryApiKey { 'test-key' }
            Mock Get-POVSummaryTaxonomyVersion { '1.0' }
            Mock Get-TaxonomyNodeIdSet { $s = [System.Collections.Generic.HashSet[string]]::new(); , $s }
            Mock Invoke-POVSummaryConflictDetection { }
            Mock Update-BatchSourceIndex { }
            Mock Update-AITSourceIndex { }
            Mock Write-Host { }
            Mock Invoke-SummaryPipeline {
                $kp = { param($p, $v) [pscustomobject]@{ point = $p; verbatim = $v; taxonomy_node_id = $null; stance = 'supports' } }
                [pscustomobject]@{ Success = $true; UsedFire = $false; FireStats = $null; TaxonomyJson = '[]'; MaxTokens = 100; ElapsedSeconds = 1; Backend = 'gemini'; FactualCount = 2; UnmappedCount = 0
                    Summary = [pscustomobject]@{
                        pov_summaries     = [pscustomobject]@{
                            accelerationist = [pscustomobject]@{ key_points = @(
                                    (& $kp 'Open models spread fast.' 'Open models spread quickly across small laboratories.'),
                                    (& $kp 'Nobody can stop them.' 'No regulator anywhere could ever slow this diffusion down.')) }
                            safetyist       = [pscustomobject]@{ key_points = @((& $kp 'Safetyists would reject this approach.' 'Twelve teams reported the same pattern in the survey.')) }
                            skeptic         = [pscustomobject]@{ key_points = @() }
                        }
                        factual_claims    = @(
                            [pscustomobject]@{ claim = 'Twelve teams reported the same pattern.'; claim_label = 'twelve teams' },
                            [pscustomobject]@{ claim = 'Costs fell by 73 percent last year.'; claim_label = 'cost fall' })
                        unmapped_concepts = @()
                    }
                }
            }
            $script:warnings = $null
            Invoke-POVSummary -DocId 'doc-1' -RepoRoot $Root -Model 'gemini-3.5-flash-lite' -Force -WarningVariable +w -WarningAction SilentlyContinue -Confirm:$false
            $global:T2926Warnings = @($w | ForEach-Object { "$_" })
        }
        $script:Out = Get-Content -Raw -LiteralPath (Join-Path $script:Root 'summaries/doc-1.json') | ConvertFrom-Json
    }
    AfterAll { Remove-Variable -Name T2926Warnings -Scope Global -ErrorAction SilentlyContinue }

    It 'checks the points against the snapshot before writing, and saves the block (t/3960)' {
        $global:T3960Text.Trim() | Should -BeExactly $script:Snapshot.Trim()
        $script:Out.fidelity.status | Should -Be 'checked'
        $script:Out.fidelity.sentences | Should -Be 3
    }
    It 'drops a quote the source does not hold, keeps the point, and warns' {
        $kps = @($script:Out.pov_summaries.accelerationist.key_points)
        $kps[0].verbatim | Should -BeExactly 'Open models spread quickly across small laboratories.'
        $kps[1].verbatim | Should -BeNullOrEmpty
        $script:Out.model_info.verbatim_dropped | Should -Be 1
        ($global:T2926Warnings -join "`n") | Should -Match 'verbatim dropped'
    }
    It 'drops a factual claim whose number is not in the source, and warns' {
        @($script:Out.factual_claims).Count | Should -Be 1
        $script:Out.model_info.numeric_ungrounded_dropped | Should -Be 1
        ($global:T2926Warnings -join "`n") | Should -Match 'not in the snapshot'
    }
    It 'drops a bridging point from a camp the document is not tagged with, and warns under its own name' {
        @($script:Out.pov_summaries.safetyist.key_points).Count | Should -Be 0
        $script:Out.model_info.camp_bridge_dropped | Should -Be 1
        ($global:T2926Warnings -join "`n") | Should -Match 'Invoke-POVSummary: dropped camp-bridge key_point'
        ($global:T2926Warnings -join "`n") | Should -Not -Match 'Finalize-Summary:'
    }
}
