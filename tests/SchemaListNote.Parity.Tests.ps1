# Tag: unit (t/2213)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    AITriad's Get-TopicSchemaListNote and RosettaStone's Get-RSSchemaListNote say the same words for every PowerShell version (t/2213).
.DESCRIPTION
    The two private functions are copies: AITriad may not call RosettaStone's private functions, and RosettaStone never calls AITriad. This test
    keeps the copies from drifting. It pins the exact note (leading space included) before 7.6 and the empty string from 7.6, for both modules,
    and checks the two answers are equal at each version, including the boundary.
#>

BeforeAll {
    # Both modules are imported -Force from this checkout: AITriad loads RosettaStone at import (t/2075), but only once per session, so a
    # RosettaStone already in the session would otherwise be the one tested.
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1') -Force
    $script:Note = ' (PowerShell 7.4 and 7.5 may report only the first schema problem; 7.6 and later list them all)'
}

Describe 'the schema-list note has one wording in AITriad and RosettaStone (t/2213)' -Tag 'unit' {
    It 'at <V>: both modules answer <Expect>' -ForEach @(
        @{ V = '7.4.0'; Expect = 'the note' }, @{ V = '7.4.22'; Expect = 'the note' }, @{ V = '7.5.4'; Expect = 'the note' },
        @{ V = '7.5.999'; Expect = 'the note' }, @{ V = '7.6'; Expect = 'nothing' }, @{ V = '7.6.0'; Expect = 'nothing' }, @{ V = '7.7.1'; Expect = 'nothing' }
    ) {
        $ai = InModuleScope AITriad -Parameters @{ V = [version]$V } { param($V) Get-TopicSchemaListNote -Version $V }
        $rs = InModuleScope RosettaStone -Parameters @{ V = [version]$V } { param($V) Get-RSSchemaListNote -Version $V }
        $want = if ($Expect -eq 'the note') { $script:Note } else { '' }
        $ai | Should -BeExactly $want
        $rs | Should -BeExactly $want
        $ai | Should -BeExactly $rs
    }

    It 'with no -Version both modules answer for the running PowerShell, and agree' {
        $ai = InModuleScope AITriad { Get-TopicSchemaListNote }
        $rs = InModuleScope RosettaStone { Get-RSSchemaListNote }
        $ai | Should -BeExactly $rs
        $ai | Should -BeExactly $(if ($PSVersionTable.PSVersion -lt [version]'7.6') { $script:Note } else { '' })
    }
}
