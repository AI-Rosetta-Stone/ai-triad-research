# Tag: unit (t/1973 slice 23)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Get-GraphNode reads the active topic's camp files, named by its manifest, not four literal file names (t/1973 slice 23). Show-GraphOverview, Get-ConflictEvolution,
    Export-TaxonomyToGraph and Invoke-GraphQuery got the same one-line loop change (same helper, same shape); only Get-GraphNode is pinned here, the others need a graph
    database or an AI call to run end to end.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Tax = Join-Path $TestDrive 'tax'
    New-Item -ItemType Directory -Path $script:Tax -Force | Out-Null
    @{ nodes = @(@{ id = 'r-1'; label = 'Red one'; description = 'd' }) } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $script:Tax 'red-file.json')
    @{ nodes = @(@{ id = 'b-1'; label = 'Blue one'; description = 'd' }) } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $script:Tax 'blue-file.json')
    # A literal-name file that the renamed topic does NOT name: the old code would have read it.
    @{ nodes = @(@{ id = 'a-1'; label = 'Old camp node'; description = 'd' }) } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $script:Tax 'accelerationist.json')
    $script:TaxForMock = $script:Tax
    Mock Get-TaxonomyDir -ModuleName AITriad { $script:TaxForMock }
    Mock Get-TopicPovFileMapForRead -ModuleName AITriad { [ordered]@{ red = 'red-file.json'; blue = 'blue-file.json' } }
}

AfterAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'graph commands read the topic''s camp files (t/1973 slice 23)' -Tag 'unit' {
    It 'Get-GraphNode finds a node of a renamed camp file and reports the camp key as its pov' {
        $r = Get-GraphNode -Id 'b-1' -WarningAction SilentlyContinue 6>$null
        $r | Should -Not -BeNullOrEmpty
        $n = @($r.nodes)[0]
        $n.id | Should -BeExactly 'b-1'
        $n.pov | Should -BeExactly 'blue'
    }
    It 'Get-GraphNode does not read a literal-name file the topic does not name' {
        $r = Get-GraphNode -Id 'a-1' -WarningAction SilentlyContinue 6>$null 5>$null
        @($r).Count | Should -Be 0
    }
}
