# Tag: summarization (t/1146)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/1146 (CL spec, t/1129 rule met): a WARN-only guard when sentence 1 of a key_point's point carries a number that is
# in none of its quote's spans. It never drops, edits or stores anything.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue

    function script:Invoke-S1([object[]]$Kps) {
        $Sum = [pscustomobject]@{
            pov_summaries = [pscustomobject]@{
                accelerationist = [pscustomobject]@{ key_points = @($Kps) }
                safetyist       = [pscustomobject]@{ key_points = @() }
                skeptic         = [pscustomobject]@{ key_points = @() }
            }
        }
        $Before = $Sum | ConvertTo-Json -Depth 10
        InModuleScope AITriad -Parameters @{ Sum = $Sum } {
            param($Sum)
            $all = @(Measure-SummarySentenceOneNumber -SummaryObject $Sum -ThisDocId 'doc-1146' 3>&1)
            [pscustomobject]@{
                R        = @($all | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[-1]
                Warnings = (@($all | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { "$_" }) -join "`n")
            }
        } | ForEach-Object { $_ | Add-Member -NotePropertyName Unchanged -NotePropertyValue (($Sum | ConvertTo-Json -Depth 10) -eq $Before) -PassThru }
    }
    function script:Kp([string]$Point, [object]$Verbatim) { [pscustomobject]@{ point = $Point; verbatim = $Verbatim } }
}

Describe 'sentence splitting for the number check (t/1146)' -Tag 'summarization' {
    It 'does not split after U.S. or 42 U.S.C.' {
        InModuleScope AITriad {
            Get-SentenceOne 'The U.S. Congress passed 42 U.S.C. 1983 in 1871. A second sentence follows.' | Should -Be 'The U.S. Congress passed 42 U.S.C. 1983 in 1871.'
        }
    }
    It 'does not split after e.g., Dr. or a single capital letter, and splits at a period before a capital' {
        InModuleScope AITriad {
            Get-SentenceOne 'Firms, e.g. Acme Inc. and Dr. Smith, grew 40%. Then they stopped.' | Should -Be 'Firms, e.g. Acme Inc. and Dr. Smith, grew 40%.'
            Get-SentenceOne 'Plan B. Costs rose 12%. More.' | Should -Be 'Plan B. Costs rose 12%.'
        }
    }
    It 'splits after a word that merely ends in an abbreviation (global, p, vs): the abbreviation must start a word' {
        InModuleScope AITriad {
            Get-SentenceOne 'The policy is global. It affects 40 firms.' | Should -Be 'The policy is global.'
            Get-SentenceOne 'Costs rose in step. It affects 40 firms.' | Should -Be 'Costs rose in step.'
            Get-SentenceOne 'Trade grew in the Gulf, not abroad vs. at home.' | Should -Be 'Trade grew in the Gulf, not abroad vs. at home.'
        }
    }
    It 'returns the whole text when there is no split' {
        InModuleScope AITriad { Get-SentenceOne 'One sentence only' | Should -Be 'One sentence only' }
    }
}

Describe 'Measure-SummarySentenceOneNumber (t/1146)' -Tag 'summarization' {
    It 'flags a number in sentence 1 that the quote lacks, naming it, and changes nothing' {
        $O = script:Invoke-S1 @((script:Kp 'Spending reached 59.3% of the total. Other detail.' 'Spending was a large share of the total, the paper says.'))
        $O.R.Checked | Should -Be 1
        $O.R.Flagged | Should -Be 1
        $O.Warnings | Should -Match 'key_points\[0\] sentence 1 of the point has number\(s\) not in its quote: 59\.3'
        $O.Unchanged | Should -BeTrue
    }
    It 'does not flag a number that is only in the quote''s other span' {
        $O = script:Invoke-S1 @((script:Kp 'Revenue grew 1,250 units. Detail.' @('Early on, little happened here at all.', 'Later it reached 1250 units across the region.')))
        $O.R.Flagged | Should -Be 0
        $O.Warnings | Should -BeNullOrEmpty
    }
    It 'does not flag a year, a one-digit count, or a number that differs only in comma form or a trailing %' {
        (script:Invoke-S1 @((script:Kp 'In 2024 there were 3 reports. Detail.' 'Nothing numeric in this passage of the quote itself.'))).R.Flagged | Should -Be 0
        (script:Invoke-S1 @((script:Kp 'It cost 12,000 dollars. Detail.' 'The cost was 12000 dollars in the end.'))).R.Flagged | Should -Be 0
        (script:Invoke-S1 @((script:Kp 'Share was 45%. Detail.' 'The share reached 45 across all groups.'))).R.Flagged | Should -Be 0
    }
    It 'flags a one-digit number with a decimal point or a percent sign' {
        (script:Invoke-S1 @((script:Kp 'Growth was 7%. Detail.' 'Growth was substantial across the board in that period.'))).R.Flagged | Should -Be 1
        (script:Invoke-S1 @((script:Kp 'The ratio was 1.5. Detail.' 'The ratio was substantial in that period overall.'))).R.Flagged | Should -Be 1
    }
    It 'checks only sentence 1: a missing number in sentence 2 is not flagged' {
        $O = script:Invoke-S1 @((script:Kp 'The study found a trend. It covered 480 firms.' 'The study found a trend over many years.'))
        $O.R.Flagged | Should -Be 0
    }
    It 'skips a key_point with no quote or no point, and counts only the checked ones' {
        $O = script:Invoke-S1 @((script:Kp 'Has 99 items. X.' $null), (script:Kp '' 'Quote text with 99 here.'), (script:Kp 'Has 99 items. X.' 'Quote without it.'))
        $O.R.Checked | Should -Be 1
        $O.R.Flagged | Should -Be 1
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
