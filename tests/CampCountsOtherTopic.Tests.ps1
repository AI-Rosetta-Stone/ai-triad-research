# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

Describe 'Camp counts on a topic other than AI (t/3448)' -Tag 'unit', 'topic' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        $script:OldRoot = $env:AI_TRIAD_DATA_ROOT
        $env:AI_TRIAD_DATA_ROOT = Join-Path $TestDrive 'pack-a'
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a') -Destination $env:AI_TRIAD_DATA_ROOT -Recurse
    }
    AfterAll { $env:AI_TRIAD_DATA_ROOT = $script:OldRoot }

    It 'Get-Situation counts the open topic''s camps and has no AI-named property' {
        $tax = Join-Path $TestDrive 'repo' 'taxonomy' 'Origin'
        $null = New-Item -ItemType Directory -Path $tax -Force
        @{ nodes = @(@{ id = 'sit-001'; label = 'One'; linked_nodes = @('bld-1', 'bld-2', 'wit-1') }) } | ConvertTo-Json -Depth 5 |
            Set-Content -LiteralPath (Join-Path $tax 'situations.json')
        $s = Get-Situation -RepoRoot (Join-Path $TestDrive 'repo') -WarningAction SilentlyContinue
        @($s.EvidenceByCamp.PSObject.Properties.Name) | Should -Be @('builder', 'steward', 'witness')
        $s.EvidenceByCamp.builder | Should -Be 2
        $s.EvidenceByCamp.steward | Should -Be 0
        $s.EvidenceByCamp.witness | Should -Be 1
        $s.PSObject.Properties.Name | Should -Not -Contain 'AccEvidence'
    }

    It 'Get-AITSource counts claims per camp of the open topic, plus situations' {
        InModuleScope AITriad {
            $summary = [pscustomobject]@{ factual_claims = @([pscustomobject]@{ linked_taxonomy_nodes = @('bld-beliefs-001', 'stw-beliefs-001', 'sit-001') }) }
            $computed = Resolve-AITSourceStats -Meta ([pscustomobject]@{ id = 'd' }) -Summary $summary
            @($computed.ClaimsByPov.PSObject.Properties.Name) | Should -Be @('builder', 'steward', 'witness', 'situations')
            @($computed.ClaimsByPov.PSObject.Properties.Value) | Should -Be @(1, 1, 0, 1)

            # The cached forms: metadata written by Invoke-POVSummary, and an index entry.
            $cached = Resolve-AITSourceStats -Meta ([pscustomobject]@{ id = 'd'; total_claims = 2; claims_by_pov = [pscustomobject]@{ witness = 2 } }) -Summary $null
            @($cached.ClaimsByPov.PSObject.Properties.Value) | Should -Be @(0, 0, 2, 0)
            $none = Resolve-AITSourceStats -Meta ([pscustomobject]@{ id = 'd' }) -Summary $null
            @($none.ClaimsByPov.PSObject.Properties.Name) | Should -Be @('builder', 'steward', 'witness', 'situations')
        }
    }

    It 'Get-AITSource returns those counts on the source object' {
        $source = InModuleScope AITriad {
            $pack = $env:AI_TRIAD_DATA_ROOT
            $folder = Join-Path $pack 'sources' 'tide-array-costs-2026'
            $meta = Get-Content -Raw -LiteralPath (Join-Path $folder 'metadata.json') | ConvertFrom-Json
            New-AITSourceFromMetadata -Meta $meta -FolderPath $folder -SummariesDir (Join-Path $pack 'summaries')
        }
        @($source.ClaimsByPov.PSObject.Properties.Name) | Should -Be @('builder', 'steward', 'witness', 'situations')
    }
}
