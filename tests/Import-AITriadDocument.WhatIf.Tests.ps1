# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Import-AITriadDocument -WhatIf (t/3175)' -Tag 'ingestion','cost' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
        $script:IsoRoot = Enter-IsolatedDataRoot
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        Assert-DataRootIsolated -Root $script:IsoRoot
    }
    AfterAll { Exit-IsolatedDataRoot }

    BeforeEach {
        $script:Sources = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path (Join-Path $script:Sources '_inbox') -Force | Out-Null
        $script:Work = Join-Path $script:Sources '_work'
        New-Item -ItemType Directory -Path $script:Work -Force | Out-Null
        $script:File = Join-Path $script:Work 'study.md'
        [System.IO.File]::WriteAllText($script:File, "# A short study`n`nSome evidence.`n", [System.Text.UTF8Encoding]::new($false))
        Mock Get-SourcesDir -ModuleName AITriad { $script:Sources }
        Mock Update-AITSourceIndex -ModuleName AITriad { }
        Mock Add-ToSummaryQueue -ModuleName AITriad { }
        Mock Submit-ToWaybackMachine -ModuleName AITriad { }
        Mock Get-AIMetadata -ModuleName AITriad { throw 'metadata must not run under -WhatIf' }
        Mock Invoke-BatchSummary -ModuleName AITriad { throw 'summary must not run under -WhatIf' }
        & (Get-Module RosettaStone) { param($P)
            Update-RSSetupFlow -Path $P -Create -Change { param($f) }
        } $script:IsoRoot
    }

    It 'returns metadata and summary costs without calling AI or writing a source' {
        $r = Import-AITriadDocument -File $script:File -Model 'gemini-3.6-flash' -WhatIf 6>$null
        $r.PSObject.TypeNames | Should -Contain 'TopicCallPlan'
        $r.Calls | Should -Be 2
        $r.Parts[0].Part | Should -Be 'metadata-extraction'
        $r.Parts[1].Part | Should -Be 'summary/chunk-1'
        [double]$r.CostUsdLow | Should -BeGreaterThan 0
        [double]$r.CostUsdHigh | Should -BeGreaterThan ([double]$r.CostUsdLow)
        $r.WithinBudget | Should -BeTrue
        Should -Invoke Get-AIMetadata -ModuleName AITriad -Times 0 -Exactly
        Should -Invoke Invoke-BatchSummary -ModuleName AITriad -Times 0 -Exactly
        @(Get-ChildItem -LiteralPath $script:Sources -Directory -Force | Where-Object { $_.Name -notmatch '^[._]' }).Count | Should -Be 0
    }

    It 'returns one plan for every inbox file without removing either file' {
        $inbox = Join-Path $script:Sources '_inbox'
        foreach ($name in 'one.md', 'two.md') {
            [System.IO.File]::WriteAllText((Join-Path $inbox $name), "# $name`n`nEvidence.`n", [System.Text.UTF8Encoding]::new($false))
        }
        $plans = @(Import-AITriadDocument -Inbox -Model 'gemini-3.6-flash' -WhatIf 6>$null)
        $plans.Count | Should -Be 2
        @($plans | ForEach-Object { $_.PSObject.TypeNames } | Where-Object { $_ -eq 'TopicCallPlan' }).Count | Should -Be 2
        ($plans | Measure-Object -Property Calls -Sum).Sum | Should -Be 4
        Test-Path -LiteralPath (Join-Path $inbox 'one.md') | Should -BeTrue
        Test-Path -LiteralPath (Join-Path $inbox 'two.md') | Should -BeTrue
        Should -Invoke Get-AIMetadata -ModuleName AITriad -Times 0 -Exactly
        Should -Invoke Invoke-BatchSummary -ModuleName AITriad -Times 0 -Exactly
    }

    It 'does not price an unpriced model when the topic has no setup flow' {
        Remove-Item -LiteralPath (Join-Path $script:IsoRoot 'setup' 'flow.json') -Force
        $warnings = @()
        Import-AITriadDocument -File $script:File -Model 'openai-o4-mini' -WhatIf -WarningVariable warnings 6>$null 3>$null   # not inside { }: -WarningVariable would fill a variable of that block's scope
        $warnings.Count | Should -BeGreaterThan 0
        ($warnings -join "`n") | Should -Match 'openai-o4-mini'
        Should -Invoke Get-AIMetadata -ModuleName AITriad -Times 0 -Exactly
        Should -Invoke Invoke-BatchSummary -ModuleName AITriad -Times 0 -Exactly
        @(Get-ChildItem -LiteralPath $script:Sources -Directory -Force | Where-Object { $_.Name -notmatch '^[._]' }).Count | Should -Be 0
    }

    It 'returns a zero-call plan when enrichment and summarisation are skipped' {
        $r = Import-AITriadDocument -File $script:File -Model 'gemini-3.6-flash' -SkipAiMeta -NoSummarize -WhatIf 6>$null
        $r.PSObject.TypeNames | Should -Contain 'TopicCallPlan'
        $r.Calls | Should -Be 0
        $r.CostUsdLow | Should -Be 0
        $r.CostUsdHigh | Should -Be 0
        $r.WithinBudget | Should -BeTrue
        @(Get-ChildItem -LiteralPath $script:Sources -Directory -Force | Where-Object { $_.Name -notmatch '^[._]' }).Count | Should -Be 0
    }
}
