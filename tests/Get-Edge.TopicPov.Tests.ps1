# Tag: taxonomy (t/1973 slice 20)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Get-Edge's node-to-POV map (for -CrossPov / -SourcePov / -TargetPov) is built from the active topic's camp files, not from four literal file names (t/1973 slice 20).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Tax = Join-Path $TestDrive 'tax'
    New-Item -ItemType Directory -Path $script:Tax -Force | Out-Null
    @{ _schema_version = '1.0.0'; edges = @(
        @{ source = 'r-1'; target = 'b-1'; type = 'SUPPORTS'; confidence = 0.9 }   # red -> blue: crosses camps
        @{ source = 'r-1'; target = 'r-2'; type = 'SUPPORTS'; confidence = 0.9 }   # red -> red
        @{ source = 'a-1'; target = 'a-2'; type = 'SUPPORTS'; confidence = 0.9 }   # nodes of a file this topic does not name: both 'unknown'
    ) } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $script:Tax 'edges.json')
    @{ nodes = @(@{ id = 'r-1' }, @{ id = 'r-2' }) } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $script:Tax 'red-file.json')
    @{ nodes = @(@{ id = 'b-1' }) } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $script:Tax 'blue-file.json')
    @{ nodes = @(@{ id = 'a-1' }, @{ id = 'a-2' }) } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $script:Tax 'accelerationist.json')
    $script:TaxForMock = $script:Tax
    Mock Get-TaxonomyDir { $script:TaxForMock } -ModuleName AITriad
}

AfterAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'Get-Edge -CrossPov follows the topic''s camp files (t/1973 slice 20)' -Tag 'taxonomy' {
    It 'a topic whose camps are red and blue: the red-to-blue edge crosses, red-to-red does not, and a file the topic does not name is unknown' {
        Mock Get-TopicPovFileMapForRead -ModuleName AITriad { [ordered]@{ red = 'red-file.json'; blue = 'blue-file.json' } }
        $cross = @(Get-Edge -CrossPov $true)
        @($cross | ForEach-Object Source) -join ',' | Should -BeExactly 'r-1'
        @($cross | ForEach-Object Target) -join ',' | Should -BeExactly 'b-1'
        $same = @(Get-Edge -CrossPov $false)
        @($same | ForEach-Object Source) -join ',' | Should -BeExactly 'r-1,a-1' -Because 'red-to-red, and unknown-to-unknown (accelerationist.json is not this topic''s file)'
    }

    It 'the built-in pack still reads the four literal files' {
        Mock Get-TopicPovFileMapForRead -ModuleName AITriad { [ordered]@{ accelerationist = 'accelerationist.json'; safetyist = 'safetyist.json'; skeptic = 'skeptic.json'; situations = 'situations.json' } }
        @(Get-Edge -CrossPov $true).Count | Should -Be 0 -Because 'with only accelerationist.json present, a-1 and a-2 share a camp and the other edges touch unknown nodes (unknown vs unknown is not a cross)'
        @(Get-Edge -CrossPov $false).Count | Should -Be 3
    }
}
