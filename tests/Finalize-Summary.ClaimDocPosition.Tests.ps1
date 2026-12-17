# Tag: summary (t/2399)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Finalize-Summary checks a factual claim's doc_position against the four schema words (t/2399, TL t/2394#36 item 2).
.DESCRIPTION
    On data main 15 of 8,466 claims held a value outside supports | disputes | neutral | qualifies
    ('historical' and 'timeless' leak from temporal_scope, 'qualified' from evidence_criteria.specificity).
    The conflict log used to map them to 'neutral' without saying so. Now: case and padding are normalised,
    'qualified' becomes 'qualifies' (Comp-Linguist p/140#782), and any other value WARNs, keeps 'neutral' and
    saves the model's raw value in doc_position_raw. A claim with no doc_position is left alone here.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

Describe 'Repair-SummaryFactualClaims validates doc_position (t/2399)' -Tag 'summary' {

    It 'leaves the four schema words alone, with no WARN' {
        InModuleScope AITriad {
            $s = '{"factual_claims":[{"doc_position":"supports"},{"doc_position":"disputes"},{"doc_position":"neutral"},{"doc_position":"qualifies"}]}' | ConvertFrom-Json
            $w = @(Repair-SummaryFactualClaims -SummaryObject $s -SchemaErrors ([System.Collections.Generic.List[string]]::new()) 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
            @($w).Count | Should -Be 0
            @($s.factual_claims.doc_position) | Should -Be @('supports', 'disputes', 'neutral', 'qualifies')
        }
    }

    It "normalises 'qualified' to 'qualifies' and fixes case and padding, with no WARN and no doc_position_raw" {
        InModuleScope AITriad {
            $s = '{"factual_claims":[{"doc_position":"qualified"},{"doc_position":" Supports "},{"doc_position":"DISPUTES"}]}' | ConvertFrom-Json
            $w = @(Repair-SummaryFactualClaims -SummaryObject $s -SchemaErrors ([System.Collections.Generic.List[string]]::new()) 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
            @($w).Count | Should -Be 0
            @($s.factual_claims.doc_position) | Should -Be @('qualifies', 'supports', 'disputes')
            $s.factual_claims[0].PSObject.Properties['doc_position_raw'] | Should -BeNullOrEmpty
        }
    }

    It 'an out-of-enum value WARNs once per claim, keeps neutral and saves the raw value (no silent map)' {
        InModuleScope AITriad {
            $s = '{"factual_claims":[{"doc_position":"historical"},{"doc_position":"supports"},{"doc_position":"timeless"}]}' | ConvertFrom-Json
            $w = @(Repair-SummaryFactualClaims -SummaryObject $s -SchemaErrors ([System.Collections.Generic.List[string]]::new()) 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
            @($w).Count | Should -Be 2
            "$($w[0])" | Should -Match "factual_claims\[0\] has doc_position 'historical'"
            "$($w[1])" | Should -Match "factual_claims\[2\] has doc_position 'timeless'"
            $s.factual_claims[0].doc_position | Should -BeExactly 'neutral'
            $s.factual_claims[0].doc_position_raw | Should -BeExactly 'historical'
            $s.factual_claims[1].doc_position | Should -BeExactly 'supports'
            $s.factual_claims[1].PSObject.Properties['doc_position_raw'] | Should -BeNullOrEmpty
        }
    }

    It 'handles a dictionary claim, and leaves a claim with no doc_position or a null one alone' {
        InModuleScope AITriad {
            $s = @{ factual_claims = @(@{ doc_position = 'precise' }, @{ claim = 'no stance' }, @{ doc_position = $null }) }
            $w = @(Repair-SummaryFactualClaims -SummaryObject $s -SchemaErrors ([System.Collections.Generic.List[string]]::new()) 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
            @($w).Count | Should -Be 1
            $s.factual_claims[0].doc_position | Should -BeExactly 'neutral'
            $s.factual_claims[0].doc_position_raw | Should -BeExactly 'precise'
            $s.factual_claims[1].ContainsKey('doc_position') | Should -BeFalse
            $s.factual_claims[2].doc_position | Should -BeNullOrEmpty
        }
    }
}
