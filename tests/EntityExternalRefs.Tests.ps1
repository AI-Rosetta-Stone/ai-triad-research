# Tag: unit (t/1696)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

$script:Cases = @((Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'entities' '__fixtures__' 'external-refs-cases.json') | ConvertFrom-Json -AsHashtable).validate | ForEach-Object { @{ Name = $_.name; Case = $_ } })

Describe 'Get-EntityExternalRefIssue: the shared vectors (t/1696)' -Tag 'unit' {
    It 'vector: <Name>' -ForEach $script:Cases {
        $c = $Case
        $got = InModuleScope AITriad -Parameters @{ C = $c } {
            param($C)
            if (-not $C.ContainsKey('refs')) { Get-EntityExternalRefIssue -Absent } else { Get-EntityExternalRefIssue -Refs $C.refs }
        }
        @($got | ForEach-Object Code) | Should -Be @($c.expectedCodes) -Because ($c.name)
        if ($c.ContainsKey('expectedIndexes')) { @($got | ForEach-Object Index) | Should -Be @($c.expectedIndexes) }
    }
    It 'the vector file has the 45 validate cases the TypeScript validator is tested with' {
        @((Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'entities' '__fixtures__' 'external-refs-cases.json') | ConvertFrom-Json).validate).Count | Should -Be 45
    }
}

Describe 'Import-Entity -ExternalRef and external_refs validation (t/1696)' -Tag 'unit' {
    BeforeAll {
        function script:Prop([hashtable]$Extra = @{}) {
            $p = @{ name = 'Some Thing'; entity_type = 'artifact'; dolce_category = 'non-agentive-functional-artifact'; description = 'A thing.' }
            foreach ($k in $Extra.Keys) { $p[$k] = $Extra[$k] }
            $p
        }
        function script:Stored([string]$Path) { Get-Content -Raw $Path | ConvertFrom-Json }
    }
    It 'adds the links to a new proposal, trimmed, as { label; url }' {
        $tmp = Join-Path $TestDrive "x-new-$(New-Guid).json"
        $null = Import-Entity -Proposal @((script:Prop)) -ExternalRef @(@{ label = ' Wikipedia '; url = ' https://en.wikipedia.org/wiki/Thing ' }, @{ label = 'Site'; url = 'http://example.org/a' }) -Path $tmp -SkipEmbedding
        $e = @((script:Stored $tmp).entities)[0]
        @($e.external_refs).Count | Should -Be 2
        $e.external_refs[0].label | Should -Be 'Wikipedia'; $e.external_refs[0].url | Should -Be 'https://en.wikipedia.org/wiki/Thing'
        $e.external_refs[1].url | Should -Be 'http://example.org/a'
    }
    It 'adds a link on an approval, and a rerun with the same address adds nothing' {
        $tmp = Join-Path $TestDrive "x-app-$(New-Guid).json"
        $id = (Import-Entity -Proposal @((script:Prop @{ status = 'approved' })) -ExternalRef @(@{ label = 'One'; url = 'https://example.org/one' }) -Path $tmp -SkipEmbedding).Id
        $null = Import-Entity -Proposal @(@{ id = $id }) -ExternalRef @(@{ label = 'One again'; url = 'HTTPS://Example.org/one' }, @{ label = 'Two'; url = 'https://example.org/two' }) -Path $tmp -SkipEmbedding
        $e = @((script:Stored $tmp).entities)[0]
        $e.status | Should -Be 'approved'
        @($e.external_refs | ForEach-Object url) | Should -Be @('https://example.org/one', 'https://example.org/two')
        $null = Import-Entity -Proposal @(@{ id = $id }) -ExternalRef @(@{ label = 'Two'; url = 'https://example.org/two' }) -Path $tmp -SkipEmbedding
        @((script:Stored $tmp).entities)[0].external_refs.Count | Should -Be 2
    }
    It 'a proposal that carries its own external_refs is validated, and a valid list is stored' {
        $tmp = Join-Path $TestDrive "x-own-$(New-Guid).json"
        $null = Import-Entity -Proposal @((script:Prop @{ external_refs = @(@{ label = 'A'; url = 'https://example.org/a' }) })) -Path $tmp -SkipEmbedding
        @((script:Stored $tmp).entities)[0].external_refs[0].url | Should -Be 'https://example.org/a'
    }
    It 'refuses <Why> and writes nothing' -ForEach @(
        @{ Why = 'a javascript: address'; Refs = @(@{ label = 'x'; url = 'javascript:alert(1)' }); Code = 'url_scheme' }
        @{ Why = 'credentials in the address'; Refs = @(@{ label = 'x'; url = 'https://user:pw@example.org/' }); Code = 'url_credentials' }
        @{ Why = 'a blank label'; Refs = @(@{ label = ' '; url = 'https://example.org/' }); Code = 'label_missing' }
        @{ Why = 'a duplicate address'; Refs = @(@{ label = 'a'; url = 'https://example.org/'}, @{ label = 'b'; url = 'https://EXAMPLE.org' }); Code = 'duplicate_url' }
        @{ Why = 'six links'; Refs = @(1..6 | ForEach-Object { @{ label = "l$_"; url = "https://example.org/$_" } }); Code = 'too_many' }
    ) {
        $tmp = Join-Path $TestDrive "x-bad-$(New-Guid).json"
        { Import-Entity -Proposal @((script:Prop)) -ExternalRef $Refs -Path $tmp -SkipEmbedding } | Should -Throw "*$Code*"
        if (Test-Path $tmp) { @((script:Stored $tmp).entities).Count | Should -Be 0 }
        { Import-Entity -Proposal @((script:Prop @{ external_refs = $Refs })) -Path $tmp -SkipEmbedding } | Should -Throw "*$Code*"
        if (Test-Path $tmp) { @((script:Stored $tmp).entities).Count | Should -Be 0 }
    }
    It 'adding past the limit to a stored record is refused and the record keeps its links' {
        $tmp = Join-Path $TestDrive "x-lim-$(New-Guid).json"
        $id = (Import-Entity -Proposal @((script:Prop @{ external_refs = @(1..5 | ForEach-Object { @{ label = "l$_"; url = "https://example.org/$_" } }) })) -Path $tmp -SkipEmbedding).Id
        { Import-Entity -Proposal @(@{ id = $id }) -ExternalRef @(@{ label = 'six'; url = 'https://example.org/6' }) -Path $tmp -SkipEmbedding } | Should -Throw '*too_many*'
        @((script:Stored $tmp).entities)[0].external_refs.Count | Should -Be 5
    }
    It '-ExternalRef with more than one proposal in the call is refused' {
        $tmp = Join-Path $TestDrive "x-two-$(New-Guid).json"
        { Import-Entity -Proposal @((script:Prop), (script:Prop @{ name = 'Other' })) -ExternalRef @(@{ label = 'a'; url = 'https://example.org/' }) -Path $tmp -SkipEmbedding } | Should -Throw '*ONE proposal*'
    }
    It 'an update with no external_refs and no -ExternalRef leaves the stored links alone' {
        $tmp = Join-Path $TestDrive "x-keep-$(New-Guid).json"
        $id = (Import-Entity -Proposal @((script:Prop)) -ExternalRef @(@{ label = 'One'; url = 'https://example.org/one' }) -Path $tmp -SkipEmbedding).Id
        $null = Import-Entity -Proposal @(@{ id = $id; description = 'Edited.' }) -Path $tmp -SkipEmbedding
        @((script:Stored $tmp).entities)[0].external_refs[0].url | Should -Be 'https://example.org/one'
    }
}
