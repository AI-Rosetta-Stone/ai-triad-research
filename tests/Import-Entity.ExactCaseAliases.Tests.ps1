# Tag: unit (t/1920)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1920: Import-Entity reads and persists the optional exact_case_aliases (a list of the record's own name or aliases that match only as written),
    refuses a flag on a surface the record does not have, and leaves records without it exactly as before.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:Prop([hashtable]$Extra = @{}) {
        $p = @{ name = 'In the Moment'; entity_type = 'event'; dolce_category = 'perdurant'; description = 'A DARPA program.'; status = 'proposed'; aliases = @('ITM program') }
        foreach ($k in $Extra.Keys) { $p[$k] = $Extra[$k] }; $p
    }
}

Describe 'Import-Entity exact_case_aliases (t/1920)' -Tag 'unit' {
    It 'is an accepted proposal field and persists as a list on a new record' {
        $tmp = Join-Path $TestDrive 'a.json'
        Import-Entity -Proposal @((script:Prop @{ exact_case_aliases = @('In the Moment') })) -Path $tmp -SkipEmbedding | Out-Null
        $e = (Get-Content -Raw $tmp | ConvertFrom-Json).entities[0]
        @($e.exact_case_aliases) | Should -Be @('In the Moment')
        (Get-Content -Raw $tmp) | Should -Match '"exact_case_aliases":\s*\[\s*"In the Moment"\s*\]'
    }
    It 'a bare string is stored as a one-element list; a record without the field gets no key' {
        $tmp = Join-Path $TestDrive 'b.json'
        Import-Entity -Proposal @((script:Prop @{ exact_case_aliases = 'ITM program' }), (script:Prop @{ name = 'Other Thing'; aliases = @() })) -Path $tmp -SkipEmbedding | Out-Null
        $es = (Get-Content -Raw $tmp | ConvertFrom-Json).entities
        (Get-Content -Raw $tmp) | Should -Match '"exact_case_aliases":\s*\[\s*"ITM program"\s*\]'
        $es[1].PSObject.Properties['exact_case_aliases'] | Should -BeNullOrEmpty
    }
    It 'an update that omits the field keeps the stored flag' {
        $tmp = Join-Path $TestDrive 'c.json'
        Import-Entity -Proposal @((script:Prop @{ exact_case_aliases = @('In the Moment') })) -Path $tmp -SkipEmbedding | Out-Null
        Import-Entity -Proposal @(@{ id = 'ent-001'; name = 'In the Moment'; description = 'Changed.'; status = 'proposed' }) -Path $tmp -SkipEmbedding | Out-Null
        @((Get-Content -Raw $tmp | ConvertFrom-Json).entities[0].exact_case_aliases) | Should -Be @('In the Moment')
    }
    It 'refuses a flag on a surface the record does not have, an empty entry and a repeat, and writes nothing' {
        foreach ($bad in @(@('Not Mine'), @(''), @('In the Moment', 'In the Moment'))) {
            $tmp = Join-Path $TestDrive ([guid]::NewGuid().ToString('N') + '.json')
            { Import-Entity -Proposal @((script:Prop @{ exact_case_aliases = $bad })) -Path $tmp -SkipEmbedding } | Should -Throw
            Test-Path $tmp | Should -BeFalse
        }
    }
    It 'compares NFC after a trim: a decomposed flag matches a precomposed name' {
        $tmp = Join-Path $TestDrive 'd.json'
        { Import-Entity -Proposal @((script:Prop @{ name = "Caf$([char]0xE9) Lab"; aliases = @(); exact_case_aliases = @("Cafe$([char]0x301) Lab ") })) -Path $tmp -SkipEmbedding } | Should -Not -Throw
    }
}
