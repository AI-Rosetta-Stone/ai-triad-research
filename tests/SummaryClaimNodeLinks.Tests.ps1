# Tag: ingestion (t/3389)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/3389: a factual claim's node links are checked like a key point's node.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psd1') -Force -WarningAction SilentlyContinue
}

Describe 'Node links on factual claims' {
    It 'moves a superseded id to its survivor, drops an unknown one, and says so' {
        InModuleScope AITriad {
            Mock Get-TaxonomyNodeIdSet {
                $s = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
                foreach ($i in 'acc-beliefs-001', 'acc-beliefs-002', 'pol-001') { [void]$s.Add($i) }
                , $s
            }
            Mock ConvertTo-SurvivorNodeId { if ($Id -eq 'skp-beliefs-050') { 'acc-beliefs-002' } else { $Id } }
            Mock Write-Host { }
            $claim = [pscustomobject]@{ claim = 'c'; linked_taxonomy_nodes = @('skp-beliefs-050', 'acc-beliefs-999', 'pol-001', 'acc-beliefs-002') }
            $none = [pscustomobject]@{ claim = 'd' }
            $sum = [pscustomobject]@{ pov_summaries = [pscustomobject]@{}; factual_claims = @($claim, $none); unmapped_concepts = @() }
            $warned = @(Move-HallucinatedNodeIdsToUnmapped -SummaryObject $sum 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object Message)
            $claim.linked_taxonomy_nodes | Should -Be @('acc-beliefs-002', 'pol-001')
            @($sum.factual_claims).Count | Should -Be 2
            ($warned -join "`n") | Should -Match '1 superseded id\(s\) moved to their survivor, 1 unknown id\(s\) dropped: factual_claims\[0\]/acc-beliefs-999'
        }
    }
}
