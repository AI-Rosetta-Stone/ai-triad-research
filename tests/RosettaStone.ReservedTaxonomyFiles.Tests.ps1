# Tag: unit (t/2222, platform separation phase 2)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The RosettaStone validator's reserved taxonomy file names are the list in lib/topic/schema.ts (RESERVED_TAXONOMY_FILES), name for name.
.DESCRIPTION
    The shared vectors pin the behaviour for the names they list; this pins the LIST itself, so a name added on one side cannot be missed on the other.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1') -Force -WarningAction SilentlyContinue
}

Describe 'reserved taxonomy file names (t/2222)' -Tag 'unit' {
    It 'the PowerShell list equals RESERVED_TAXONOMY_FILES in schema.ts' {
        $ts = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'topic' 'schema.ts')
        $block = ($ts -split 'export const RESERVED_TAXONOMY_FILES', 2)[1]
        $block = ($block -split '\]\);', 2)[0]
        $fromTs = @([regex]::Matches($block, "name: '([^']+)'") | ForEach-Object { $_.Groups[1].Value.ToLowerInvariant() }) | Sort-Object
        $fromPs = @(InModuleScope RosettaStone { $script:RSTopicReservedTaxonomyFiles }) | ForEach-Object { $_.ToLowerInvariant() } | Sort-Object
        $fromTs.Count | Should -BeGreaterThan 15
        $fromPs | Should -Be $fromTs
    }
}
