# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'New-TopicCallPlan and Assert-TopicBudget (t/3175)' -Tag 'topic','cost' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        $script:Prices = @{
            'gemini-3.6-flash' = [pscustomobject]@{ inputPer1M = 2.0; outputPer1M = 10.0; cachedInputPer1M = 0.5 }
        }
        $script:OnePart = @{
            Part = 'summary'; Model = 'gemini-3.6-flash'; InputTokens = 1000; ExpectedOutputTokens = 100; MaxOutputTokens = 400
        }
        $script:Plan = { param($P, $T, $B = 0, $S = 0)
            & (Get-Module AITriad) { param($Part, $Table, $Budget, $Spent)
                New-TopicCallPlan -Part $Part -PriceTable $Table -BudgetUsd $Budget -SpentUsd $Spent
            } $P $T $B $S
        }
    }

    It 'prices low and high output ranges from the registry shape and preserves the contract' {
        $r = & $script:Plan $script:OnePart $script:Prices 0.02 0.003
        $r.PSObject.TypeNames | Should -Contain 'TopicCallPlan'
        $r.Parts[0].PSObject.TypeNames | Should -Contain 'TopicCallPart'
        $r.Calls | Should -Be 1
        $r.Parts[0].Part | Should -Be 'summary'
        $r.Parts[0].Model | Should -Be 'gemini-3.6-flash'
        $r.Parts[0].InputTokens | Should -Be 1000
        $r.Parts[0].ExpectedOutputTokens | Should -Be 100
        $r.Parts[0].MaxOutputTokens | Should -Be 400
        $r.CostUsdLow | Should -Be 0.003
        $r.CostUsdHigh | Should -Be 0.006
        $r.BudgetUsd | Should -Be 0.02
        $r.SpentUsd | Should -Be 0.003
        $r.WithinBudget | Should -BeTrue
    }

    It 'uses all parts and reports false when the high estimate crosses the budget' {
        $other = @{ Part = 'metadata'; Model = 'gemini-3.6-flash'; InputTokens = 500; ExpectedOutputTokens = 50; MaxOutputTokens = 100 }
        $r = & $script:Plan @($script:OnePart, $other) $script:Prices 0.01 0.005
        $r.Calls | Should -Be 2
        $r.CostUsdLow | Should -Be 0.0045
        $r.CostUsdHigh | Should -Be 0.008
        $r.WithinBudget | Should -BeFalse
    }

    It 'treats a non-positive budget as uncapped' {
        $r = & $script:Plan $script:OnePart $script:Prices
        $r.BudgetUsd | Should -Be 0
        $r.WithinBudget | Should -BeTrue
    }

    It 'fails closed for an unpriced model' {
        $bad = @{ Part = 'summary'; Model = 'test-unpriced'; InputTokens = 1; ExpectedOutputTokens = 1; MaxOutputTokens = 1 }
        { & $script:Plan $bad $script:Prices } | Should -Throw "*no inputPer1M/outputPer1M price*"
    }

    It 'rejects an expected output above the maximum' {
        $bad = @{ Part = 'summary'; Model = 'gemini-3.6-flash'; InputTokens = 1; ExpectedOutputTokens = 5; MaxOutputTokens = 1 }
        { & $script:Plan $bad $script:Prices } | Should -Throw '*below ExpectedOutputTokens*'
    }

    It 'estimates tokens with the same four-character rule used by the existing budget guard' {
        & (Get-Module AITriad) { Get-TopicTokenEstimate -Text '123456789' } | Should -Be 3
        & (Get-Module AITriad) { Get-TopicTokenEstimate -Text '' } | Should -Be 0
    }

    It 'allows the next call when its high estimate fits' {
        { & (Get-Module AITriad) { Assert-TopicBudget -NextCallHighUsd 0.004 -BudgetUsd 0.01 -SpentUsd 0.006 -Command 'Test-Command' } } |
            Should -Not -Throw
    }

    It 'builds one call part per estimated document chunk' {
        $small = @(& (Get-Module AITriad) { New-TopicDocumentCallPart -DocId 'd1' -Model 'gemini-3.6-flash' -Text ('x' * 100) })
        @($small).Count | Should -Be 1
        $small[0].Part | Should -Be 'd1/chunk-1'
        $small[0].InputTokens | Should -Be 25
        $large = @(& (Get-Module AITriad) { New-TopicDocumentCallPart -DocId 'd2' -Model 'gemini-3.6-flash' -Text ('x' * 48004) })
        @($large).Count | Should -Be 3
        $large[0].InputTokens | Should -Be 6000
        $large[2].InputTokens | Should -Be 1
    }

    It 'bounds FIRE and AutoFire calls with their real output limits' {
        $fire = @(& (Get-Module AITriad) { New-TopicDocumentCallPart -DocId 'd1' -Model 'gemini-3.6-flash' -Text ('x' * 100) -FireMode Fire })
        $fire.Count | Should -Be 26
        $fire[0].MaxOutputTokens | Should -Be 32768
        $fire[1].Part | Should -Be 'd1/fire-parse-retry'
        $fire[1].MaxOutputTokens | Should -Be 32768
        $fire[2].Part | Should -Be 'd1/fire-refinement-1'
        $fire[2].MaxOutputTokens | Should -Be 2048
        $auto = @(& (Get-Module AITriad) { New-TopicDocumentCallPart -DocId 'd1' -Model 'gemini-3.6-flash' -Text ('x' * 100) -FireMode AutoFire })
        $auto.Count | Should -Be 27
        $auto[0].Part | Should -Be 'd1/chunk-1'
        $auto[1].Part | Should -Be 'd1/fire-initial'
        $auto[2].Part | Should -Be 'd1/fire-parse-retry'
        $auto[2].MaxOutputTokens | Should -Be 32768
        $auto[3].MaxOutputTokens | Should -Be 2048
        $largeFire = @(& (Get-Module AITriad) { New-TopicDocumentCallPart -DocId 'd2' -Model 'gemini-3.6-flash' -Text ('x' * 48004) -FireMode Fire })
        $largeFire.Count | Should -Be 26
        $largeFire[0].Part | Should -Be 'd2/fire-initial'
        $largeFire[0].MaxOutputTokens | Should -Be 32768
    }

    It 'returns an empty call plan when no document would be processed' {
        $r = & (Get-Module AITriad) { param($T) New-TopicBatchSummaryPlan -Doc @() -Model 'gemini-3.6-flash' -PriceTable $T } $script:Prices
        $r.Calls | Should -Be 0
        $r.CostUsdLow | Should -Be 0
        $r.CostUsdHigh | Should -Be 0
        $r.WithinBudget | Should -BeTrue
    }

    It 'reads budget and stage spend from the real writer without writing the flow file' {
        $root = Join-Path $TestDrive 'pack'
        $null = New-TopicPack -Path $root -Name 'Budget state' 6>$null
        & (Get-Module RosettaStone) { param($P)
            Update-RSSetupFlow -Path $P -Change { param($f) $f['budgetUsd'] = 12.5 }
            Add-RSTopicStageCost -Path $P -Stage 6 -Calls 1 -CostUsd 1.25
            Add-RSTopicStageCost -Path $P -Stage 6 -Calls 1 -CostUsd 0.75
        } $root
        $flowPath = Join-Path $root 'setup' 'flow.json'
        $before = Get-Content -Raw -LiteralPath $flowPath
        $r = & (Get-Module AITriad) { param($P) Get-TopicBudgetState -DataRoot $P } $root
        $r.Exists | Should -BeTrue
        $r.BudgetUsd | Should -Be 12.5
        $r.SpentUsd | Should -Be 2.0
        Get-Content -Raw -LiteralPath $flowPath | Should -Be $before
    }

    It 'returns an uncapped unspent state when no flow file exists' {
        $r = & (Get-Module AITriad) { param($P) Get-TopicBudgetState -DataRoot $P } (Join-Path $TestDrive 'absent')
        $r.Exists | Should -BeFalse
        $r.BudgetUsd | Should -Be 0
        $r.SpentUsd | Should -Be 0
    }

    It 'stops with structured BudgetStop data before the next call' {
        $e = try {
            & (Get-Module AITriad) { Assert-TopicBudget -NextCallHighUsd 0.00401 -BudgetUsd 0.01 -SpentUsd 0.006 -Command 'Test-Command' }
        } catch { $_ }
        $e | Should -Not -BeNullOrEmpty
        $e.Exception.Data['TopicStatus'] | Should -Be 'BudgetStop'
        $e.Exception.Data['BudgetUsd'] | Should -Be 0.01
        $e.Exception.Data['SpentUsd'] | Should -Be 0.006
        $e.Exception.Data['ProjectedUsd'] | Should -Be 0.01001
        $e.Exception.Message | Should -Match 'above the .* budget'
    }
}
