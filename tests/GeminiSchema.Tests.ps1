# Tag: ai
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    ConvertTo-GeminiSchema turns a JSON-Schema type list (['string','null']) into one type plus nullable:true (t/1412; Gemini rejects a list with HTTP 400).
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AIEnrich.psm1') -Force -WarningAction SilentlyContinue
    # t/2094: AIEnrich is imported alone here, so register a no-op default call logger (the backend will refuse unlogged calls).
    Set-AIDefaultCallLogger -Logger { param($RetryCount, $Status, $Context) }
    function script:Conv([hashtable]$S) { & (Get-Module AIEnrich) { param($x) ConvertTo-GeminiSchema -Schema $x } $S }
}

Describe 'ConvertTo-GeminiSchema type lists' -Tag 'ai' {
    It 'maps ["string","null"] to STRING with nullable, also nested in properties and items' {
        $r = script:Conv @{ type = 'object'; properties = @{ d = @{ type = @('string', 'null') }; a = @{ type = 'array'; items = @{ type = @('null', 'integer') } } } }
        $r.properties.d.type | Should -Be 'STRING'
        $r.properties.d.nullable | Should -BeTrue
        $r.properties.a.items.type | Should -Be 'INTEGER'
        $r.properties.a.items.nullable | Should -BeTrue
    }
    It 'leaves a plain type string unchanged and not nullable' {
        $r = script:Conv @{ type = 'number' }
        $r.type | Should -Be 'NUMBER'
        $r.ContainsKey('nullable') | Should -BeFalse
    }
    It 'refuses a list with two non-null types' {
        { script:Conv @{ type = @('string', 'integer') } } | Should -Throw '*exactly one non-null*'
    }
}
