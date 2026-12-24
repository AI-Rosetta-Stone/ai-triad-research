# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Get-IngestionPriority with no documents (t/3229)' -Tag 'ingestion','topic' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
        $script:IsoRoot = Enter-IsolatedDataRoot
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        Assert-DataRootIsolated -Root $script:IsoRoot
    }

    AfterAll {
        Exit-IsolatedDataRoot
    }

    It 'accepts empty summary statistics' {
        $r = & (Get-Module AITriad) { Get-SummaryLevelStats -SummaryStats @() }
        $r.TotalDocs | Should -Be 0
        $r.TotalKeyPoints | Should -Be 0
        $r.TotalClaims | Should -Be 0
        $r.TotalUnmapped | Should -Be 0
        $r.PerDoc | Should -BeNullOrEmpty
    }

    It 'returns no gaps and makes no AI call when there are no documents' {
        $health = @{
            SummaryCount = 0
            NodeCitations = @()
            OrphanNodes = @()
            StrongCandidates = @()
            CoverageBalance = @{
                accelerationist = @{ Beliefs = 0; Desires = 0; Intentions = 0 }
                safetyist = @{ Beliefs = 0; Desires = 0; Intentions = 0 }
                skeptic = @{ Beliefs = 0; Desires = 0; Intentions = 0 }
            }
            GraphHealth = $null
        }
        Mock Get-TaxonomyHealthData -ModuleName AITriad { $health }
        Mock Get-ConflictsDir -ModuleName AITriad { Join-Path $TestDrive 'no-conflicts' }
        Mock Get-AIModelKeyStatus -ModuleName AITriad { throw 'AI must not be called for an empty corpus' }
        $r = Get-IngestionPriority -NoAI
        $r.total_gaps | Should -Be 0
        $r.gaps.Count | Should -Be 0
        Should -Invoke Get-AIModelKeyStatus -ModuleName AITriad -Times 0 -Exactly
    }

    It 'uses situations, not the AI cc- prefix, and forbids invented sources in the prompt' {
        $prompt = Get-Content -Raw (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Prompts' 'ingestion-priority.prompt')
        $prompt | Should -Match '\(sit-\)'
        $prompt | Should -Not -Match '\(cc-\)'
        $prompt | Should -Match 'never invent an existing source'
        $prompt | Should -Match 'Never name, title, author, organisation, or study'
        $prompt | Should -Match 'No reading list is required'
    }
}
