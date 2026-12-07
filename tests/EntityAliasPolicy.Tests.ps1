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
    It 'reads the shared policy file and the fixture set is non-trivial' {
        $script:Fixtures.cases.Count | Should -BeGreaterOrEqual 9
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

    It 'a stop-listed surface gets no alias entry and no hit in the indexer, and no entry or link in the claim resolver (the other surface of the entity still matches)' {
        $res = script:M {
            $path = Join-Path (Join-Path (Join-Path $script:RepoRoot 'lib') 'entities') 'aliasPolicy.json'
            # the policy cache is keyed by path and file time: seed it with a policy whose stop list holds 'Noise Word'
            $script:EntityAliasPolicyCache = @{ Path = $path; Stamp = (Get-Item -LiteralPath $path).LastWriteTimeUtc.Ticks
                Policy = [pscustomobject]@{ Version = 1; CommonWords = @(); ExactCase = @(); Stop = @('Noise Word') } }
            try {
                $ents = @([pscustomobject]@{ id = 'ent-s'; name = 'Real Name'; aliases = @('Noise Word'); status = 'approved' })
                $text = 'The Real Name and the Noise Word both appear; noise word again.'
                $aliases = [System.Collections.Generic.List[object]]::new()
                Add-EmiAliasEntries -Entities $ents -Status @('approved') -AliasEntries $aliases
                $scan = Get-EmiContainerScan -Containers ([ordered]@{ c1 = $text }) -AliasEntries $aliases
                $acc = [System.Collections.Generic.List[object]]::new(); Add-EmiNonOverlappingCandidates -Candidates $scan['c1'].Candidates -Accepted $acc
                $entries = @(Get-EntityAliasEntry -Entities $ents -Status @('approved'))
                $links = @(Resolve-ClaimEntityRef -Text 'Only the Noise Word appears here.' -AliasEntries $entries)
                $linksReal = @(Resolve-ClaimEntityRef -Text 'The Real Name appears here.' -AliasEntries $entries)
                [pscustomobject]@{ IndexerEntries = $aliases.Count; IndexerQuotes = @($acc | ForEach-Object Quote); ResolverEntries = $entries.Count; ResolverSurfaces = @($entries | ForEach-Object Surface); StopLinks = $links.Count; RealLinks = $linksReal.Count }
            }
            finally { $script:EntityAliasPolicyCache = $null }
        }
        $res.IndexerEntries | Should -Be 1 -Because 'only Real Name gets an entry'
        @($res.IndexerQuotes) | Should -Be @('Real Name')
        $res.ResolverEntries | Should -Be 1
        @($res.ResolverSurfaces) | Should -Be @('Real Name')
        $res.StopLinks | Should -Be 0
        $res.RealLinks | Should -Be 1
    }

    It 'a missing policy file is an error, not a silent all-insensitive default' {
        { script:M { Get-EntityAliasPolicy -Path (Join-Path ([System.IO.Path]::GetTempPath()) 'no-such-aliasPolicy.json') } } | Should -Throw '*No alias policy file*'
    }
}
