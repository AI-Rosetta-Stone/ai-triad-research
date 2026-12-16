# Tag: unit (t/1973 slice 17)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Test-TaxonomyDataPresent: the launchers' "is the data there?" check follows the active topic's first camp file (t/1973 slice 17).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Dir = Join-Path $TestDrive 'tax'
    New-Item -ItemType Directory -Path $script:Dir -Force | Out-Null
}

AfterAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'Test-TaxonomyDataPresent' -Tag 'unit' {
    It 'built-in pack: false until accelerationist.json exists, then true' {
        InModuleScope AITriad -Parameters @{ D = $script:Dir } {
            param($D)
            Test-TaxonomyDataPresent -TaxonomyDir $D | Should -BeFalse
            Set-Content -LiteralPath (Join-Path $D 'skeptic.json') -Value '{}'
            Test-TaxonomyDataPresent -TaxonomyDir $D | Should -BeFalse -Because 'only the first camp file counts'
            Set-Content -LiteralPath (Join-Path $D 'accelerationist.json') -Value '{}'
            Test-TaxonomyDataPresent -TaxonomyDir $D | Should -BeTrue
        }
    }

    It 'another topic checks its own first camp file, not accelerationist.json' {
        Mock Get-TopicPovFileMapForRead -ModuleName AITriad { [ordered]@{ alpha = 'Alpha.json'; beta = 'beta.json' } }
        InModuleScope AITriad -Parameters @{ D = $script:Dir } {
            param($D)
            Test-TaxonomyDataPresent -TaxonomyDir $D | Should -BeFalse -Because 'accelerationist.json is there but this topic names Alpha.json'
            Set-Content -LiteralPath (Join-Path $D 'Alpha.json') -Value '{}'
            Test-TaxonomyDataPresent -TaxonomyDir $D | Should -BeTrue
        }
    }

    It 'a topic with no camps, an empty directory name, or a missing directory is "no data"' {
        InModuleScope AITriad -Parameters @{ D = $script:Dir } {
            param($D)
            Test-TaxonomyDataPresent -TaxonomyDir '' | Should -BeFalse
            Test-TaxonomyDataPresent -TaxonomyDir (Join-Path $D 'nope') | Should -BeFalse
        }
        Mock Get-TopicPovFileMapForRead -ModuleName AITriad { [ordered]@{} }
        InModuleScope AITriad -Parameters @{ D = $script:Dir } {
            param($D)
            Test-TaxonomyDataPresent -TaxonomyDir $D | Should -BeFalse
        }
    }
}
