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
        $null = Import-AITriadDocument -File $file -Model 'gemini-3.6-flash' -SkipWayback -NoSummarize 6>$null -WarningVariable said 3>$null
        "$said" | Should -Match 'has no web address.*leave the document out'   # D-291 (t/3482)
        @(Get-ChildItem -LiteralPath (Join-Path $root 'sources') -Directory -Force | Where-Object { $_.Name -notmatch '^[._]' }).Count | Should -Be 1
        $stage = (Get-RSTopicFlow -Path $root)['stages']['6']
        $stage['calls'] | Should -Be 1
        [double]$stage['costUsd'] | Should -BeGreaterThan 0
        & (Get-Module RosettaStone) { param($P) Test-RSStageRunning -Path $P -Stage 6 } $root | Should -BeFalse
        Should -Invoke Get-AIMetadata -ModuleName AITriad -Times 1 -Exactly
    }

    It 'records the web address of a file, refuses one that is not a web address, and finds the same address again (t/3484)' {
        $root = Join-Path $TestDrive 'addresses'
        $null = New-TopicPack -Path $root -Name 'File addresses' 6>$null
        Use-TopicPack -Path $root 6>$null | Out-Null
        Mock Get-AIMetadata -ModuleName AITriad { throw 'no model call in this test' }
        $file = { param($Name) $made = Join-Path $root "$Name.md"; [System.IO.File]::WriteAllText($made, "# $Name`n`nEvidence about $Name.`n"); $made }
        $record = { param($Name) Get-ChildItem -LiteralPath (Join-Path $root 'sources') -Directory | Where-Object Name -Like "$Name*" | ForEach-Object { Get-Content -Raw -LiteralPath (Join-Path $_.FullName 'metadata.json') | ConvertFrom-Json } }
        $import = @{ SkipWayback = $true; NoSummarize = $true; SkipAiMeta = $true }

        Import-AITriadDocument -File (& $file 'first') -Url 'https://example.invalid/first.pdf' @import -WarningVariable said 6>$null 3>$null
        (& $record 'first').url | Should -Be 'https://example.invalid/first.pdf'
        "$said" | Should -Not -Match 'has no web address'
        { Import-AITriadDocument -File (& $file 'second') -Url 'https://example.invalid/first.pdf' @import 6>$null 3>$null } | Should -Throw '*Duplicate source*'
        foreach ($bad in 'example.invalid/x', 'file:///C:/x.pdf', '   ') {
            { Import-AITriadDocument -File (& $file 'third') -Url $bad @import 6>$null 3>$null } | Should -Throw '*is not a web address*'
        }
        Import-AITriadDocument -File (& $file 'fourth') @import 6>$null 3>$null
        (& $record 'fourth').url | Should -BeNullOrEmpty

        $inbox = Join-Path $root 'sources' '_inbox'
        $null = New-Item -ItemType Directory -Force -Path $inbox
        foreach ($pair in @{ Name = 'fifth'; Url = 'https://example.invalid/fifth' }, @{ Name = 'sixth'; Url = 'ftp://example.invalid/sixth' }) {
            Move-Item -LiteralPath (& $file $pair.Name) -Destination $inbox
            @{ url = $pair.Url } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $inbox "$($pair.Name).md.meta.json")
        }
        Import-AITriadDocument -Inbox @import 6>$null 3>$null
        $all = @(Get-ChildItem -LiteralPath (Join-Path $root 'sources') -Directory | Where-Object Name -NotMatch '^[._]' | ForEach-Object { (Get-Content -Raw -LiteralPath (Join-Path $_.FullName 'metadata.json') | ConvertFrom-Json).url })
        $all | Should -Contain 'https://example.invalid/fifth'
        $all | Should -Not -Contain 'ftp://example.invalid/sixth'
        Test-Path -LiteralPath (Join-Path $inbox 'sixth.md') | Should -BeTrue -Because 'a refused file stays in the inbox'
        Should -Invoke Get-AIMetadata -ModuleName AITriad -Times 0 -Exactly
    }
}
