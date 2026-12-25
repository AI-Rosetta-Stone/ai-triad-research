# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Invoke-BatchSummary budget accounting (t/3175)' -Tag 'ingestion','cost' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
        $script:IsoRoot = Enter-IsolatedDataRoot
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        Assert-DataRootIsolated -Root $script:IsoRoot
    }
    AfterAll { Exit-IsolatedDataRoot }

    BeforeEach {
        $script:Root = Join-Path $TestDrive 'pack'
        if (Test-Path $script:Root) { Remove-Item -LiteralPath $script:Root -Recurse -Force }
        $null = New-TopicPack -Path $script:Root -Name 'Batch budget' 6>$null
        Use-TopicPack -Path $script:Root 6>$null | Out-Null
        $script:SourcesDir = Join-Path $script:Root 'sources'
        $script:DocDir = Join-Path $script:SourcesDir 'd1'
        New-Item -ItemType Directory -Path $script:DocDir -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $script:DocDir 'snapshot.md') -Value '# Doc'
        @{ id = 'd1'; title = 'Doc 1'; pov_tags = @('accelerationist'); summary_status = 'pending' } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $script:DocDir 'metadata.json')
        $script:TaxonomyDir = Join-Path $script:Root 'taxonomy'
        New-Item -ItemType Directory -Path $script:TaxonomyDir -Force | Out-Null
        foreach ($f in 'accelerationist', 'safetyist', 'skeptic', 'situations') {
            Set-Content -LiteralPath (Join-Path $script:TaxonomyDir "$f.json") -Value '{"nodes":[{"id":"x"}]}'
        }
        Set-Content -LiteralPath (Join-Path $script:Root 'TAXONOMY_VERSION') -Value '2.0.0'
        Mock Resolve-AIApiKey -ModuleName AITriad { 'fake-key' }
        Mock Assert-DataWriteAllowed -ModuleName AITriad { }
        Mock Get-Prompt -ModuleName AITriad { "PROMPT:$Name" }
        Mock Update-AITSourceIndex -ModuleName AITriad { }
        Mock Invoke-QbafConflictAnalysis -ModuleName AITriad { }
        Mock Get-UnregisteredPolicyActionNodeIds -ModuleName AITriad { @() }
        Mock Write-BatchExtractionMetric -ModuleName AITriad { }
        Mock Invoke-DocSummaryWithCapture -ModuleName AITriad {
            $script:StageRunningDuringCall = & (Get-Module RosettaStone) { param($P) Test-RSStageRunning -Path $P -Stage 6 } $script:Root
            [PSCustomObject]@{
                Success = $true; DocId = 'd1'; TotalPoints = 1; NullNodes = 0; FactualCount = 0; UnmappedCount = 0
                ElapsedSecs = 1; ChunkCount = 0; OutputTokens = 100
                FireStats = [pscustomobject]@{ total_api_calls = 1 }
            }
        }
    }

    It 'prorates the high estimate across planned calls before applying actual call count' {
        $plan = [pscustomobject]@{ CostUsdHigh = 0.195; Calls = 5 }
        $result = [pscustomobject]@{ total_api_calls = 5 }
        $cost = & (Get-Module AITriad) { param($P, $R)
            Get-TopicCallCost -Model 'gemini-3.6-flash' -Result $R -Plan $P -PriceTable @{}
        } $plan $result
        $cost | Should -Be 0.195
    }

    It 'records actual API calls and releases the stage lock' {
        # Input size differs by platform line endings, so price the run's own planned input tokens and the mocked 100 output tokens.
        $plan = Invoke-BatchSummary -ForceAll -Model 'gemini-3.6-flash' -WhatIf 6>$null 3>$null
        Invoke-BatchSummary -ForceAll -Model 'gemini-3.6-flash' 6>$null
        $stage = (Get-RSTopicFlow -Path $script:Root)['stages']['6']
        $stage['calls'] | Should -Be 1
        $expected = & (Get-Module AITriad) { param($In) Get-TopicCallCost -Model 'gemini-3.6-flash' -InputTokens $In -OutputTokens 100 } $plan.Parts[0].InputTokens
        [double]$stage['costUsd'] | Should -Be $expected
        & (Get-Module RosettaStone) { param($P) Test-RSStageRunning -Path $P -Stage 6 } $script:Root | Should -BeFalse
        $script:StageRunningDuringCall | Should -BeTrue
        Should -Invoke Invoke-DocSummaryWithCapture -ModuleName AITriad -Times 1 -Exactly
    }

    It 'uses sequential budget checks for a parallel request and records no extra call' {
        Copy-Item -LiteralPath $script:DocDir -Destination (Join-Path $script:SourcesDir 'd2') -Recurse
        @{ id = 'd2'; title = 'Doc 2'; pov_tags = @('accelerationist'); summary_status = 'pending' } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $script:SourcesDir 'd2' 'metadata.json')
        $plan = Invoke-BatchSummary -ForceAll -Model 'gemini-3.6-flash' -WhatIf 6>$null 3>$null
        & (Get-Module RosettaStone) { param($P, $B)
            Update-RSSetupFlow -Path $P -Change { param($f) $f['budgetUsd'] = $B }
        } $script:Root ([double]$plan.CostUsdHigh / 2.0)
        { Invoke-BatchSummary -ForceAll -MaxConcurrent 2 -Model 'gemini-3.6-flash' 6>$null } |
            Should -Throw '1 document(s) failed during batch summarization.'
        Should -Invoke Invoke-DocSummaryWithCapture -ModuleName AITriad -Times 1 -Exactly
        $stage = (Get-RSTopicFlow -Path $script:Root)['stages']['6']
        $stage['calls'] | Should -Be 1
        & (Get-Module RosettaStone) { param($P) Test-RSStageRunning -Path $P -Stage 6 } $script:Root | Should -BeFalse
    }

    It 'stops before the batch call when its high estimate crosses the budget' {
        & (Get-Module RosettaStone) { param($P)
            Update-RSSetupFlow -Path $P -Change { param($f) $f['budgetUsd'] = 0.0000001 }
        } $script:Root
        { Invoke-BatchSummary -ForceAll -Model 'gemini-3.6-flash' 6>$null } | Should -Throw '1 document(s) failed during batch summarization.'
        Should -Invoke Invoke-DocSummaryWithCapture -ModuleName AITriad -Times 0 -Exactly
        $stage = (Get-RSTopicFlow -Path $script:Root)['stages']['6']
        $stageCalls = if ($stage) { $stage['calls'] } else { 0 }
        $stageCalls | Should -Be 0
        & (Get-Module RosettaStone) { param($P) Test-RSStageRunning -Path $P -Stage 6 } $script:Root | Should -BeFalse
    }

    It 'records the FIRE path through the same budget wrapper' {
        Mock Invoke-POVSummary -ModuleName AITriad { }
        Mock Get-BatchSummaryFileStat -ModuleName AITriad {
            [pscustomobject]@{ TotalPoints = 1; FactualCount = 0; UnmappedCount = 0; total_api_calls = 2 }
        }
        Invoke-BatchSummary -ForceAll -AutoFire -Model 'gemini-3.6-flash' 6>$null
        $stage = (Get-RSTopicFlow -Path $script:Root)['stages']['6']
        $stage['calls'] | Should -Be 2
        [double]$stage['costUsd'] | Should -BeGreaterThan 0.001
        & (Get-Module RosettaStone) { param($P) Test-RSStageRunning -Path $P -Stage 6 } $script:Root | Should -BeFalse
    }

    It 'stops on spend already accumulated by the real writer, not only on one large estimate' {
        & (Get-Module RosettaStone) { param($P)
            Update-RSSetupFlow -Path $P -Change { param($f) $f['budgetUsd'] = 0.0000001 }
            Add-RSTopicStageCost -Path $P -Stage 6 -Calls 1 -CostUsd 0.0000001
        } $script:Root
        { Invoke-BatchSummary -ForceAll -Model 'gemini-3.6-flash' 6>$null } | Should -Throw '1 document(s) failed during batch summarization.'
        Should -Invoke Invoke-DocSummaryWithCapture -ModuleName AITriad -Times 0 -Exactly
        $stage = (Get-RSTopicFlow -Path $script:Root)['stages']['6']
        $stageCalls = if ($stage) { $stage['calls'] } else { 0 }
        $stageCalls | Should -Be 1
        & (Get-Module RosettaStone) { param($P) Test-RSStageRunning -Path $P -Stage 6 } $script:Root | Should -BeFalse
    }
}
