# Tag: unit (t/1973 slice 22)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The -POV tab completers of Get-Tax, Get-PovLineage and Get-IntellectualLineage offer the active topic's buckets (t/1973 slice 22), not four literals.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    function script:Get-Completions([string]$Cmd, [string]$Word) {
        $attr = @((Get-Command $Cmd).Parameters['POV'].Attributes | Where-Object { $_ -is [System.Management.Automation.ArgumentCompleterAttribute] })[0]
        @(& $attr.ScriptBlock $Cmd 'POV' $Word)
    }
}

AfterAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'POV tab completers follow the topic (t/1973 slice 22)' -Tag 'unit' {
    It '<Cmd>: the built-in pack offers the three camps and situations, filtered by the word typed' -ForEach @(@{ Cmd = 'Get-Tax' }, @{ Cmd = 'Get-PovLineage' }, @{ Cmd = 'Get-IntellectualLineage' }) {
        (script:Get-Completions $Cmd '') -join ',' | Should -BeExactly 'accelerationist,safetyist,skeptic,situations'
        (script:Get-Completions $Cmd 'sk') -join ',' | Should -BeExactly 'skeptic'
        (script:Get-Completions $Cmd 'x') -join ',' | Should -BeExactly ''
    }
    It '<Cmd>: a renamed topic offers its own buckets, not the old names' -ForEach @(@{ Cmd = 'Get-Tax' }, @{ Cmd = 'Get-PovLineage' }, @{ Cmd = 'Get-IntellectualLineage' }) {
        Mock Get-TopicPovFileMapForRead -ModuleName AITriad { [ordered]@{ red = 'red.json'; blue = 'blue.json'; places = 'places.json' } }
        (script:Get-Completions $Cmd '') -join ',' | Should -BeExactly 'red,blue,places'
        (script:Get-Completions $Cmd 'b') -join ',' | Should -BeExactly 'blue'
    }
}
