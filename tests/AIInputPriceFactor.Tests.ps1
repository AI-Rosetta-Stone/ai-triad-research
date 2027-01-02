# Tag: cost (t/3922)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    From a pricing row's cacheWriteFrom, non-cached input is priced at uncountedCacheWriteMultiplier times inputPer1M,
    in the cost figures and in the spending limit (t/3922). Nothing is sent; replies are made up here.
#>

BeforeAll {
    $Script:SavedSpendFile = $env:AITRIAD_AI_SPEND_FILE
    Import-Module "$PSScriptRoot/../scripts/AIEnrich.psm1" -Force -WarningAction SilentlyContinue
    Import-Module "$PSScriptRoot/../scripts/AITriad/AITriad.psm1" -Force -WarningAction SilentlyContinue
    # 2 in, 10 out, 0.2 cached per 1M. One row charges extra since long ago, one not for a long while.
    $Script:Row = { param($From) [pscustomobject]@{ inputPer1M = 2.0; outputPer1M = 10.0; cachedInputPer1M = 0.2; uncountedCacheWriteMultiplier = 1.25; cacheWriteFrom = $From } }
}

AfterAll { $env:AITRIAD_AI_SPEND_FILE = $Script:SavedSpendFile }

Describe 'The price factor of a row' -Tag 'cost' {
    It 'is <Factor> at <At>' -ForEach @(
        @{ At = '2027-01-11T23:59:59Z';      Factor = 1.0 }
        @{ At = '2027-01-12T00:00:00Z';      Factor = 1.25 }
        @{ At = '2027-01-11T20:00:00-05:00'; Factor = 1.25 }   # already the 12th in UTC
        @{ At = '2027-01-12T01:00:00+05:00'; Factor = 1.0 }    # still the 11th in UTC
    ) {
        InModuleScope AITriad -Parameters @{ R = (& $Script:Row '2027-01-12'); At = $At; F = $Factor } {
            Get-AIInputPriceFactor -Row $R -At $At | Should -Be $F
        }
    }

    It 'reads a time with no zone as UTC' {
        InModuleScope AITriad -Parameters @{ R = (& $Script:Row '2027-01-12') } {
            Get-AIInputPriceFactor -Row $R -At ([datetime]'2027-01-12T00:00:00') | Should -Be 1.25
            Get-AIInputPriceFactor -Row $R -At ([datetime]'2027-01-11T23:59:59') | Should -Be 1
        }
    }

    It 'is 1 for a row with no extra charge' {
        InModuleScope AITriad { Get-AIInputPriceFactor -Row ([pscustomobject]@{ inputPer1M = 2.0 }) -At '2030-01-01T00:00:00Z' | Should -Be 1 }
    }

    It 'counts the charge, with a warning, when the date cannot be read' {
        InModuleScope AITriad -Parameters @{ R = (& $Script:Row 'soon') } {
            Get-AIInputPriceFactor -Row $R -WarningVariable w -WarningAction SilentlyContinue | Should -Be 1.25
            "$w" | Should -BeLike '*no readable cacheWriteFrom*'
        }
    }

    It 'matches the four Gemini 4 rows of ai-models.json from January 12' {
        InModuleScope AITriad {
            $Pricing = (Get-AICostPricing).Pricing
            foreach ($Id in 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-helium') {
                Get-AIInputPriceFactor -Row $Pricing[$Id] -At '2027-01-11T12:00:00Z' | Should -Be 1 -Because $Id
                Get-AIInputPriceFactor -Row $Pricing[$Id] -At '2027-01-12T12:00:00Z' | Should -Be 1.25 -Because $Id
            }
        }
    }
}

Describe 'Cost figures' -Tag 'cost' {
    It 'price each logged call as of its own time, on non-cached input only' {
        InModuleScope AITriad -Parameters @{ R = (& $Script:Row '2027-01-12') } {
            $Entries = [System.Collections.Generic.List[PSObject]]::new()
            foreach ($Ts in '2027-01-11T10:00:00Z', '2027-01-13T10:00:00Z') {
                $Entries.Add(('{"modelId":"m","ts":"' + $Ts + '","promptTokens":1000000,"completionTokens":0,"cachedTokens":400000}' | ConvertFrom-Json))
            }
            ConvertTo-AIUsageCostEstimate -Entries $Entries -Pricing @{ m = $R } -ApiModelIdMap @{}
            [math]::Round($Entries[0].estimatedCost, 6) | Should -Be 1.28   # 0.6M at 2, 0.4M at 0.2
            [math]::Round($Entries[1].estimatedCost, 6) | Should -Be 1.58   # 0.6M at 2.5, 0.4M at 0.2
        }
    }

    It 'give a spend cap the input price of today (<From>)' -ForEach @(
        @{ From = '2000-01-01'; Price = 2.5 }
        @{ From = '2999-01-01'; Price = 2.0 }
    ) {
        InModuleScope AITriad -Parameters @{ R = (& $Script:Row $From); Price = $Price } {
            $p = Get-ClaimModelPrice -Model 'm' -PriceTable @{ m = $R }   # model-lint:allow-nonselect a key in this test's own price table
            $p.InputPer1M | Should -Be $Price
            $p.CachedInputPer1M | Should -Be 0.2
        }
    }
}

Describe 'The spending limit' -Tag 'cost' {
    It 'counts non-cached input at today''s price and reserves at least as much (<From>)' -ForEach @(
        # The limit already prices cached Gemini tokens at the full input rate; only the extra differs by date.
        @{ From = '2000-01-01'; Expected = 2.3 }   # 2.0, plus a quarter of 2 on the 0.6M not read from the store
        @{ From = '2999-01-01'; Expected = 2.0 }
    ) {
        $env:AITRIAD_AI_SPEND_FILE = Join-Path $TestDrive "spend-$([guid]::NewGuid()).json"
        @{ limitUsd = 100; spentUsd = 0 } | ConvertTo-Json | Set-Content $env:AITRIAD_AI_SPEND_FILE
        InModuleScope AIEnrich -Parameters @{ R = (& $Script:Row $From) } {
            $Saved = $script:ModelPricing
            try {
                $script:ModelPricing = [pscustomobject]@{ 'test-model' = $R }
                $Reservation = Request-AISpend -Backend 'gemini' -Model 'test-model' -Body ('{"maxOutputTokens": 100}' + ('x' * 1000000))   # model-lint:allow-nonselect a key in this test's own price table
                $Reservation.Highest | Should -BeGreaterThan 2.5
                Complete-AISpend -Reservation $Reservation -Response ([pscustomobject]@{ usageMetadata = [pscustomobject]@{ promptTokenCount = 1000000; cachedContentTokenCount = 400000; candidatesTokenCount = 0 } })
            }
            finally { $script:ModelPricing = $Saved }
        }
        [math]::Round((Get-Content -Raw $env:AITRIAD_AI_SPEND_FILE | ConvertFrom-Json).spentUsd, 6) | Should -Be $Expected
    }
}
