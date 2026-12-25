# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Get-IngestionPriority thin cells (t/3229)' -Tag 'ingestion','topic' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
        $script:IsoRoot = Enter-IsolatedDataRoot
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        Assert-DataRootIsolated -Root $script:IsoRoot
    }
    AfterAll {
        $env:AI_TRIAD_DATA_ROOT = $script:IsoRoot
        Exit-IsolatedDataRoot
    }

    BeforeEach {
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null = New-TopicPack -Path $script:Root -Name 'Tidal power'
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'topic' 'builtin-ai-manifest.json') -Destination (Join-Path $script:Root 'topic.json')
        $env:AI_TRIAD_DATA_ROOT = $script:Root
        InModuleScope AITriad { Initialize-DataConfig }
        $tax = Join-Path $script:Root 'taxonomy' 'Origin'
        New-Item -ItemType Directory -Path $tax -Force | Out-Null
        $nodes = @(
            @{ id = 'acc-beliefs-001'; label = 'Solar expansion'; description = 'Solar power expansion'; category = 'Beliefs' },
            @{ id = 'acc-beliefs-002'; label = 'Wind baseload'; description = 'Wind power reliability'; category = 'Beliefs' },
            @{ id = 'acc-beliefs-003'; label = 'Carbon capture'; description = 'Carbon removal'; category = 'Beliefs' }
        )
        @{ nodes = $nodes } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $tax 'accelerationist.json')
        foreach ($file in 'safetyist.json', 'skeptic.json', 'situations.json') {
            @{ nodes = @() } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $tax $file)
        }
        $index = [ordered]@{
            schemaVersion = 1; inputHash = 'hash'; totals = [ordered]@{ nodes = 3; entries = 3 }
            index = [ordered]@{
                'acc-beliefs-001' = @([pscustomobject]@{ source_id = 'doc-1'; link_source = 'key_point' })
                'acc-beliefs-002' = @([pscustomobject]@{ source_id = 'doc-2'; link_source = 'citation' })
                'acc-beliefs-003' = @()
            }
        }
        $index | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $tax 'source_index.json')
        $setup = Join-Path $script:Root 'setup'
        @{ schemaVersion = 1; subtopics = @(
            @{ id = 'solar'; label = 'Solar'; description = 'Solar energy and photovoltaic power'; tensions = @() },
            @{ id = 'wind'; label = 'Wind'; description = 'Wind energy and turbines'; tensions = @() }
        ) } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $setup 'subtopics.json')
        $campDir = Join-Path $script:Root 'camps'
        New-Item -ItemType Directory -Path $campDir -Force | Out-Null
        @{ keyTexts = @('Community Energy Handbook', 'Regional Grid Review') } |
            ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $campDir 'accelerationist.profile.json')
        Mock Get-TaxonomyHealthData -ModuleName AITriad {
            @{
                SummaryCount = 0; NodeCitations = @(); OrphanNodes = @(); StrongCandidates = @(); GraphHealth = $null
                CoverageBalance = @{
                    accelerationist = @{ Beliefs = 0; Desires = 0; Intentions = 0 }
                    safetyist = @{ Beliefs = 0; Desires = 0; Intentions = 0 }
                    skeptic = @{ Beliefs = 0; Desires = 0; Intentions = 0 }
                }
            }
        }
        Mock Get-ConflictsDir -ModuleName AITriad { Join-Path $TestDrive 'no-conflicts' }
        Mock Get-AIModelKeyStatus -ModuleName AITriad { throw 'AI must not run for -NoAI' }
    }

    It 'ranks thin cells first with a no-AI query, reason and camp key texts' {
        $r = Get-IngestionPriority -NoAI
        $r.total_gaps | Should -BeGreaterThan 0
        $r.gaps[0].type | Should -Be 'thin_cell'
        $r.gaps[0].score | Should -Be 12
        $r.gaps[0].pov | Should -Be 'accelerationist'
        $r.gaps[0].query | Should -Match 'The rapid development and deployment of advanced AI'
        $r.gaps[0].query | Should -Match 'Accelerationist'
        $r.gaps[0].query | Should -Match 'Solar'
        $r.gaps[0].reason | Should -Match 'first-hand texts, datasets and critical analyses'
        @($r.gaps[0].key_texts).Count | Should -Be 2
        $r.gaps[0].key_texts | Should -Contain 'Community Energy Handbook'
        $r.gaps[0].key_texts | Should -Contain 'Regional Grid Review'
        Should -Invoke Get-AIModelKeyStatus -ModuleName AITriad -Times 0 -Exactly
    }

    It 'leaves out the unassigned bucket, keeps to -POV and uses the topic''s own thin-cell threshold' {
        $all = @((Get-IngestionPriority -NoAI -TopN 50).gaps | Where-Object type -EQ 'thin_cell')
        $all.node_id | Should -Not -Contain 'unassigned'
        @($all | Where-Object pov -NE 'safetyist').Count | Should -BeGreaterThan 0
        $one = @((Get-IngestionPriority -NoAI -TopN 50 -POV safetyist).gaps | Where-Object type -EQ 'thin_cell')
        $one.Count | Should -BeGreaterThan 0
        $one.pov | Sort-Object -Unique | Should -Be 'safetyist'
        @{ schemaVersion = 1; thinCellDocuments = 0 } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $script:Root 'setup' 'thresholds.json')
        $stricter = @((Get-IngestionPriority -NoAI -TopN 50).gaps | Where-Object type -EQ 'thin_cell')
        $stricter.Count | Should -BeLessThan $all.Count
    }

    It 'treats an empty key-text list as normal and leaves AI topics without subtopics alone' {
        Remove-Item -LiteralPath (Join-Path $script:Root 'camps' 'accelerationist.profile.json') -Force
        $r = Get-IngestionPriority -NoAI
        $r.gaps[0].type | Should -Be 'thin_cell'
        @($r.gaps[0].key_texts).Count | Should -Be 0
        $aiRoot = Join-Path $TestDrive 'ai-no-subtopics'
        New-Item -ItemType Directory -Path $aiRoot -Force | Out-Null
        $env:AI_TRIAD_DATA_ROOT = $aiRoot
        InModuleScope AITriad { Initialize-DataConfig }
        $ai = Get-IngestionPriority -NoAI -RepoRoot $aiRoot
        @($ai.gaps | Where-Object { $_.type -eq 'thin_cell' }).Count | Should -Be 0
    }
}
