# Tag: unit (t/1973 slice 21)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Get-DocumentPovClassification takes its camp list (prompt, schema enum, valid filter, fallbacks) from the active topic's manifest (t/1973 slice 21).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
}

AfterAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'Get-DocumentPovClassification camps from the topic (t/1973 slice 21)' -Tag 'unit' {
    BeforeAll {
        Mock Get-AIModelKeyStatus -ModuleName AITriad { [pscustomobject]@{ HasKey = $true } }
    }

    It 'built-in pack: prompt and enum name the three camps; the answer is filtered to them plus situations' {
        $script:Seen = $null
        Mock Invoke-AIApi -ModuleName AITriad {
            $script:Seen = @{ Prompt = $Prompt; Schema = $ResponseSchema }
            [pscustomobject]@{ Text = '{"perspectives":["safetyist","skeptic","bogus"]}' }
        }
        $r = InModuleScope AITriad { Get-DocumentPovClassification -QueryText 'some text' -ApiKey 'k' }
        @($r) -join ',' | Should -BeExactly 'safetyist,skeptic,situations'
        $script:Seen.Prompt | Should -Match 'values from: "accelerationist", "safetyist", "skeptic"\.'
        @($script:Seen.Schema.properties.perspectives.items.enum) -join ',' | Should -BeExactly 'accelerationist,safetyist,skeptic'
    }

    It 'a renamed pack: its camps are offered and accepted, the old names are not, and the fallbacks are its camps plus situations' {
        Mock Get-TopicNodePrefixMap -ModuleName AITriad { @{ PovByGlob = [ordered]@{}; PrefixByPov = @{}; CampKeys = @('red', 'blue'); CampPrefixes = @('rd', 'bl') } }
        $script:Seen = $null
        Mock Invoke-AIApi -ModuleName AITriad {
            $script:Seen = @{ Prompt = $Prompt; Schema = $ResponseSchema }
            [pscustomobject]@{ Text = '{"perspectives":["blue","accelerationist"]}' }
        }
        $r = InModuleScope AITriad { Get-DocumentPovClassification -QueryText 'some text' -ApiKey 'k' }
        @($r) -join ',' | Should -BeExactly 'blue,situations'
        $script:Seen.Prompt | Should -Match 'values from: "red", "blue"\.'
        @($script:Seen.Schema.properties.perspectives.items.enum) -join ',' | Should -BeExactly 'red,blue'
        Mock Invoke-AIApi -ModuleName AITriad { throw 'down' }
        @(InModuleScope AITriad { Get-DocumentPovClassification -QueryText 'x' -ApiKey 'k' }) -join ',' | Should -BeExactly 'red,blue,situations'
        Mock Get-AIModelKeyStatus -ModuleName AITriad { [pscustomobject]@{ HasKey = $false } }
        @(InModuleScope AITriad { Get-DocumentPovClassification -QueryText 'x' -ApiKey '' }) -join ',' | Should -BeExactly 'red,blue,situations'
    }
}
