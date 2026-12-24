# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Import-AITriadDocument budget accounting (t/3175)' -Tag 'ingestion','cost' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
        $script:IsoRoot = Enter-IsolatedDataRoot
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        Assert-DataRootIsolated -Root $script:IsoRoot
    }
    AfterAll { Exit-IsolatedDataRoot }

    It 'records the metadata call through the shared flow writer and releases the lock' {
        $root = Join-Path $TestDrive 'pack'
        $null = New-TopicPack -Path $root -Name 'Import budget' 6>$null
        Use-TopicPack -Path $root 6>$null | Out-Null
        $file = Join-Path $root 'study.md'
        [System.IO.File]::WriteAllText($file, "# A short study`n`nEvidence.`n", [System.Text.UTF8Encoding]::new($false))
        Mock Get-AIModelKeyStatus -ModuleName AITriad { [pscustomobject]@{ HasKey = $true; Backend = 'gemini'; EnvHint = 'GEMINI_API_KEY' } }
        Mock Get-AIMetadata -ModuleName AITriad {
            [pscustomobject]@{
                title = 'Stub title'; authors = @(); pov_tags = @(); topic_tags = @(); one_liner = ''; date_published = $null
                Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 100; CachedTokens = 0; ThoughtsTokens = 0 }
            }
        }
        $null = Import-AITriadDocument -File $file -Model 'gemini-3.6-flash' -SkipWayback -NoSummarize 6>$null
        @(Get-ChildItem -LiteralPath (Join-Path $root 'sources') -Directory -Force | Where-Object { $_.Name -notmatch '^[._]' }).Count | Should -Be 1
        $stage = (Get-RSTopicFlow -Path $root)['stages']['6']
        $stage['calls'] | Should -Be 1
        [double]$stage['costUsd'] | Should -BeGreaterThan 0
        & (Get-Module RosettaStone) { param($P) Test-RSStageRunning -Path $P -Stage 6 } $root | Should -BeFalse
        Should -Invoke Get-AIMetadata -ModuleName AITriad -Times 1 -Exactly
    }
}
