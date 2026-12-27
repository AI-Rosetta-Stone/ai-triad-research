# Tag: unit (t/3575)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $null = Enter-IsolatedDataRoot
    . (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'Add-TextHistoryEntry.ps1')
    . (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'Private' 'Add-RSTextHistoryEntry.ps1')

    function script:New-TestNode {
        '{"id":"acc-bel-001","label":"l","description":"d","graph_attributes":{"testing_figures":{"entries_counted":2},"debate_tested":{"record":[]}}}' | ConvertFrom-Json
    }
    function script:Add-Entry([string]$Which, $Node, [string]$Field, [string]$Source) {
        if ($Which -eq 'AITriad') { Add-TextHistoryEntry -Node $Node -Field $Field -Value 'new' -Source $Source }
        else { Add-RSTextHistoryEntry -Node $Node -Field $Field -Value 'new' -Source $Source -Now ([datetime]'2026-12-27') }
    }
}

AfterAll { Exit-IsolatedDataRoot }

Describe 'testing_figures on a text change (<Which>)' -ForEach @(@{ Which = 'AITriad' }, @{ Which = 'RosettaStone' }) -Tag 'unit' {

    It 'drops the stored figures when the description changes, and keeps the other attributes' {
        $node = New-TestNode
        Add-Entry $Which $node 'description' 'batch_audit'
        $node.graph_attributes.PSObject.Properties['testing_figures'] | Should -BeNullOrEmpty
        $node.graph_attributes.PSObject.Properties['debate_tested'] | Should -Not -BeNullOrEmpty
        @($node.description_history).Count | Should -Be 1
    }

    It 'keeps them for <Field> from source <Source>' -ForEach @(
        @{ Field = 'label'; Source = 'batch_audit' }
        @{ Field = 'description'; Source = 'initial' }
    ) {
        $node = New-TestNode
        Add-Entry $Which $node $Field $Source
        $node.graph_attributes.testing_figures.entries_counted | Should -Be 2
    }

    It 'does nothing extra for a node without graph_attributes' {
        $node = '{"id":"x","description":"d"}' | ConvertFrom-Json
        { Add-Entry $Which $node 'description' 'interactive' } | Should -Not -Throw
    }
}
