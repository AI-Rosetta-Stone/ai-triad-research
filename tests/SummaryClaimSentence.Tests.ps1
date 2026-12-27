# Tag: ingestion (t/3395)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/3395: a factual claim with a figure carries the document's own sentence, and code checks it.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    $script:Repo = Split-Path $PSScriptRoot -Parent
    Import-Module (Join-Path $script:Repo 'scripts' 'AITriad' 'AITriad.psd1') -Force -WarningAction SilentlyContinue
    $script:Document = @'
Over the first ten years the city collected 2.6 billion pounds. Of this, 1.2 billion pounds was invested in public transport, roads and walking.

Traffic entering the zone fell by twenty percent in the first year. The charge was introduced on 17 February 2003 and covers 21 square kilometres.

Between 5 and 7 million journeys are affected each year.
'@
}

Describe 'What counts as a figure in a claim' {
    It '<Text>' -ForEach @(
        @{ Text = 'The city spent £1.2bn on buses.'; Figures = @(1.2e9) }
        @{ Text = 'Traffic fell 20% and delays fell by twenty percent.'; Figures = @(20, 20) }
        @{ Text = 'The zone covers twenty-one square kilometres.'; Figures = @(21) }
        @{ Text = 'It raised two point three billion.'; Figures = @(3e9) }
        @{ Text = 'A billion dollars and 1,500 vehicles.'; Figures = @(1e9, 1500) }
        @{ Text = 'About a hundred and fifty buses ran.'; Figures = @(150) }
        @{ Text = 'Charging began on 17 February 2003, under Section 230, in the 21st century, on the M25 and GPT-4.'; Figures = @() }
        @{ Text = 'One of three cities started it in the 1990s, between 2023 and 2025.'; Figures = @() }
        @{ Text = 'The charge was £5.'; Figures = @(5) }
        @{ Text = 'It runs 24/7, from 07:00 to 18:30, in the twenty-first century.'; Figures = @() }
        @{ Text = 'It costs 5 to 7 million.'; Figures = @(5e6, 7e6) }
        @{ Text = 'From 500,000 to 2 million.'; Figures = @(500000, 2e6) }
        @{ Text = 'Thirty to forty thousand drivers.'; Figures = @(30000, 40000) }
        @{ Text = 'Ridership rose 25 per cent to 1,200 million.'; Figures = @(25, 1.2e9) }
        @{ Text = 'A fare of $25 and 30 million riders.'; Figures = @(25, 3e7) }
        @{ Text = 'Between $5 and $7 million.'; Figures = @(5e6, 7e6) }
        @{ Text = 'Data centres want 24/7 carbon-free power.'; Figures = @() }
        @{ Text = 'Grids of the twenty-first century must adapt.'; Figures = @() }
        @{ Text = 'I-66, US-101, M25, A4, CO2, COVID-19, GPT-4, F-35 and 5G are names.'; Figures = @() }
        @{ Text = 'On Interstate 66, Interstates 95 and 495, Route 101, Highway 401, US 101 and SR 91.'; Figures = @() }
        @{ Text = 'A `$5m fund, 40k riders, 3.4bn trips and a 10x rise.'; Figures = @(5e6, 40000, 3.4e9, 10) }
        @{ Text = 'It gave us 20 buses.'; Figures = @(20) }
        @{ Text = 'The city orders 500 buses a year.'; Figures = @(500) }
        @{ Text = 'They bill 400 customers.'; Figures = @(400) }
        @{ Text = 'gemma-3-27b and Qwen3.5-35B follow ISO/IEC 42001, SB 24-205 and California SB 222.'; Figures = @() }
        @{ Text = 'A 2-3 year delay cost 40-50 million.'; Figures = @(40e6, 50e6) }
    ) {
        $Got = InModuleScope AITriad -Parameters @{ T = $Text } { param($T) @(Get-SummaryFigure -Text $T | Where-Object IsFigure | ForEach-Object Value) }
        @($Got) | Should -Be $Figures
    }
}

Describe 'A claim with a figure is kept only with the document''s sentence' {
    BeforeAll {
        function script:Invoke-Check([object[]]$Claims) {
            $Summary = [pscustomobject]@{ factual_claims = $Claims }
            InModuleScope AITriad -Parameters @{ S = $Summary; D = $script:Document } {
                param($S, $D)
                $Warned = @()
                $Out = Repair-SummaryClaimSentence -SummaryObject $S -SnapshotText $D -ThisDocId 'doc-1' 3>&1 | ForEach-Object {
                    if ($_ -is [System.Management.Automation.WarningRecord]) { $Warned += $_.Message } else { $_ }
                }
                [pscustomobject]@{ Result = $Out; Claims = @($S.factual_claims); Warnings = $Warned }
            }
        }
    }

    It 'keeps <Name>' -ForEach @(
        @{ Name = 'a claim whose sentence holds its figure'; Claim = 'The city invested £1.2bn in transport.'; Quote = 'Of this, 1.2 billion pounds was invested in public transport, roads and walking.' }
        @{ Name = 'a figure the document writes in words'; Claim = 'Traffic fell 20% in year one.'; Quote = 'Traffic entering the zone fell by twenty percent in the first year.' }
        @{ Name = 'the end of a range whose scale is written once'; Claim = 'Between 5 million and 7 million journeys are affected.'; Quote = 'Between 5 and 7 million journeys are affected each year.' }
        @{ Name = 'figures from two sentences'; Claim = 'Of £2.6bn collected, £1.2bn was invested.'; Quote = @('Over the first ten years the city collected 2.6 billion pounds.', 'Of this, 1.2 billion pounds was invested in public transport, roads and walking.') }
    ) {
        $R = script:Invoke-Check @([pscustomobject]@{ claim = $Claim; verbatim = $Quote })
        $R.Warnings | Should -BeNullOrEmpty
        $R.Result.Checked | Should -Be 1
        $R.Result.Dropped | Should -Be 0
        @($R.Claims).Count | Should -Be 1
    }

    It 'drops <Name>, and says which claim and why' -ForEach @(
        @{ Name = 'a claim with no sentence'; Claim = 'The city invested £1.2bn.'; Quote = $null; Why = 'it gives no sentence from the document' }
        @{ Name = 'a sentence the document does not have'; Claim = 'The city spent £1.2bn running the charge.'; Quote = 'The city spent 1.2 billion pounds running the charge.'; Why = 'its sentence is not in the document' }
        @{ Name = 'a figure the sentence does not hold'; Claim = 'Running the charge took £1.4bn.'; Quote = 'Of this, 1.2 billion pounds was invested in public transport, roads and walking.'; Why = "its sentence does not hold the figure '£1.4bn'" }
        @{ Name = 'a figure in words the sentence does not hold'; Claim = 'Traffic fell by thirty percent.'; Quote = 'Traffic entering the zone fell by twenty percent in the first year.'; Why = "its sentence does not hold the figure 'thirty percent'" }
        @{ Name = 'a sum without its scale word'; Claim = 'The city collected £2.6.'; Quote = 'Over the first ten years the city collected 2.6 billion pounds.'; Why = "its sentence does not hold the figure '£2.6'" }
        @{ Name = 'the right number at the wrong scale'; Claim = 'The city invested 1.2 million pounds.'; Quote = 'Of this, 1.2 billion pounds was invested in public transport, roads and walking.'; Why = "its sentence does not hold the figure '1.2 million pounds'" }
    ) {
        $Entry = if ($null -eq $Quote) { [pscustomobject]@{ claim = $Claim } } else { [pscustomobject]@{ claim = $Claim; verbatim = $Quote } }
        $R = script:Invoke-Check @($Entry)
        @($R.Claims).Count | Should -Be 0
        $R.Result.Dropped | Should -Be 1
        ($R.Warnings -join "`n") | Should -Match ([regex]::Escape("factual_claims[0] dropped: $Why (t/3395). Claim: $Claim"))
        ($R.Warnings -join "`n") | Should -Match '1 of 1 claims with a figure were dropped'
    }

    It 'keeps a claim with no figure, and removes a sentence the document does not have' {
        $R = script:Invoke-Check @([pscustomobject]@{ claim = 'The charge is contested.'; verbatim = 'Residents have long disputed it.' }, [pscustomobject]@{ claim = 'Drivers adapted.' })
        @($R.Claims).Count | Should -Be 2
        $R.Claims[0].verbatim | Should -BeNullOrEmpty
        $R.Result.Checked | Should -Be 0
    }
}

Describe 'The check follows the request' {
    It 'asks for the sentence and checks it on another topic, not on AI' {
        $Root = Join-Path $TestDrive 'pack-a'
        Copy-Item (Join-Path $script:Repo 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a') $Root -Recurse
        $Run = {
            InModuleScope AITriad {
                $S = [pscustomobject]@{ factual_claims = @([pscustomobject]@{ claim = 'It cost 40 million.' }) }
                Invoke-FinalizeClaimSentenceCheck -SummaryObject $S -SnapshotText 'It cost 40 million.' -ThisDocId 'd' 3>$null 6>$null
                [pscustomobject]@{ Left = @($S.factual_claims).Count; Asked = (Get-AITSummaryPrompt -Name 'pov-summary-schema' 3>$null).Contains('"sentences"') }
            }
        }
        $Ai = & $Run
        $Old = $env:AI_TRIAD_DATA_ROOT
        try { $env:AI_TRIAD_DATA_ROOT = $Root; $Other = & $Run } finally { $env:AI_TRIAD_DATA_ROOT = $Old }
        $Ai.Left | Should -Be 1
        $Ai.Asked | Should -BeFalse
        $Other.Left | Should -Be 0
        $Other.Asked | Should -BeTrue
    }
}

Describe 'Camp readings are warned about, never dropped (t/3395)' {
    It 'counts readings that state, and names points that open on a pointer' {
        $Summary = [pscustomobject]@{ pov_summaries = [pscustomobject]@{ alpha = [pscustomobject]@{ key_points = @(
                        [pscustomobject]@{ point = 'London charged drivers. For the Alpha camp, this could matter.' }
                        [pscustomobject]@{ point = 'However, Milan exempted some cars. For the Alpha camp, this proves the point.' }
                        [pscustomobject]@{ point = 'These fees rose. For the Alpha camp, this might matter.' }) } } }
        $Out = InModuleScope AITriad -Parameters @{ S = $Summary } {
            param($S)
            $Warned = @()
            $N = Test-SummaryKeyPointReading -SummaryObject $S -ThisDocId 'd' 3>&1 | ForEach-Object {
                if ($_ -is [System.Management.Automation.WarningRecord]) { $Warned += $_.Message } else { $_ }
            }
            [pscustomobject]@{ Count = $N; Warnings = $Warned -join "`n" }
        }
        $Out.Count | Should -Be 1
        $Out.Warnings | Should -Match ([regex]::Escape('key_points[1] camp reading has none of would, could, may or might'))
        $Out.Warnings | Should -Match ([regex]::Escape("key_points[1] opens on 'However'"))
        $Out.Warnings | Should -Match ([regex]::Escape("key_points[2] opens on 'These'"))
        $Out.Warnings | Should -Not -Match ([regex]::Escape('key_points[0]'))
        @($Summary.pov_summaries.alpha.key_points).Count | Should -Be 3
    }
}

AfterAll { Exit-IsolatedDataRoot }
