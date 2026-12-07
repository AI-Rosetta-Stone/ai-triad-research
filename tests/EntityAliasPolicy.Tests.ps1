# Tag: ingestion (t/1411)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1411: the PowerShell entity matchers follow lib/entities/aliasPolicy.json and reproduce Shared Lib's parity fixtures
    (lib/entities/aliasPolicyFixtures.json, also run by the TypeScript scanner). The indexer path (Add-EmiAliasEntries,
    Get-EmiContainerScan, Add-EmiNonOverlappingCandidates) must give exactly the fixture quotes in order; the claim resolver
    (Get-EntityAliasEntry, Resolve-ClaimEntityRef, first match per entity) must link exactly the entities the fixture matches.
    The policy is read from the file in the repo, never from a copy.
#>

# Discovery-time: -ForEach needs the cases before BeforeAll runs.
$script:Cases = @(([System.IO.File]::ReadAllText((Join-Path $PSScriptRoot '..' 'lib' 'entities' 'aliasPolicyFixtures.json')) | ConvertFrom-Json).cases | ForEach-Object { @{ Name = $_.name; Case = $_ } })

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:M([scriptblock]$Block, [object[]]$Args2 = @()) { & (Get-Module AITriad) $Block @Args2 }
    $script:Fixtures = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot '..' 'lib' 'entities' 'aliasPolicyFixtures.json')) | ConvertFrom-Json
}

Describe 'Entity alias policy (t/1411)' -Tag 'ingestion' {
    It 'reads the shared policy file and the fixture set has the 8 cases' {
        $script:Fixtures.cases.Count | Should -Be 8
        $p = script:M { Get-EntityAliasPolicy }
        $p.CommonWords | Should -Contain 'capital'
        $p.ExactCase | Should -Contain 'GPT'
        $file = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot '..' 'lib' 'entities' 'aliasPolicy.json')) | ConvertFrom-Json
        @($p.CommonWords).Count | Should -Be @($file.commonWords).Count
    }

    It 'modes follow the policy: common word and exactCase list exact, multi-word and ordinary insensitive, a stop surface never' {
        $modes = script:M {
            $pol = [pscustomobject]@{ Version = 1; CommonWords = @('capital'); ExactCase = @('GPT'); Stop = @('AI') }
            [ordered]@{ capital = (Get-EntityAliasMode -Surface 'Capital' -Policy $pol); gpt = (Get-EntityAliasMode -Surface 'GPT' -Policy $pol); gpt2 = (Get-EntityAliasMode -Surface 'gpt' -Policy $pol)
                multi = (Get-EntityAliasMode -Surface 'Capital markets' -Policy $pol); plain = (Get-EntityAliasMode -Surface 'Pentagon' -Policy $pol); stop = (Get-EntityAliasMode -Surface 'AI' -Policy $pol); empty = (Get-EntityAliasMode -Surface '  ' -Policy $pol) }
        }
        $modes.capital | Should -Be 'exact_case'; $modes.gpt | Should -Be 'exact_case'; $modes.gpt2 | Should -Be 'insensitive'
        $modes.multi | Should -Be 'insensitive'; $modes.plain | Should -Be 'insensitive'; $modes.stop | Should -Be 'stop'; $modes.empty | Should -Be 'stop'
    }

    It 'indexer path reproduces fixture <Name>' -ForEach $script:Cases {
        $got = script:M {
            param($Entities, $Text)
            $aliases = [System.Collections.Generic.List[object]]::new()
            Add-EmiAliasEntries -Entities $Entities -Status @('approved') -AliasEntries $aliases
            $containers = [ordered]@{ 'c1' = $Text.Normalize([System.Text.NormalizationForm]::FormC) }
            $scan = Get-EmiContainerScan -Containers $containers -AliasEntries $aliases
            $accepted = [System.Collections.Generic.List[object]]::new()
            Add-EmiNonOverlappingCandidates -Candidates $scan['c1'].Candidates -Accepted $accepted
            @($accepted | Sort-Object -Property @{ Expression = 'Offset' } | ForEach-Object { "$($_.EntityRef)|$($_.Quote)" })
        } @(@($Case.entities), $Case.text)
        $want = @($Case.quotes | ForEach-Object { "$($_.ref)|$($_.quote)" })
        $got | Should -Be $want
    }

    It 'claim resolver links exactly the entities fixture <Name> matches' -ForEach $script:Cases {
        $refs = script:M {
            param($Entities, $Text)
            $entries = @(Get-EntityAliasEntry -Entities $Entities -Status @('approved'))
            @(Resolve-ClaimEntityRef -Text $Text -AliasEntries $entries | ForEach-Object { $_.ref } | Sort-Object)
        } @(@($Case.entities), $Case.text)
        $want = @($Case.quotes | ForEach-Object { $_.ref } | Sort-Object -Unique)
        @($refs) | Should -Be $want
    }

    It 'a missing policy file is an error, not a silent all-insensitive default' {
        { script:M { Get-EntityAliasPolicy -Path (Join-Path ([System.IO.Path]::GetTempPath()) 'no-such-aliasPolicy.json') } } | Should -Throw '*No alias policy file*'
    }
}
