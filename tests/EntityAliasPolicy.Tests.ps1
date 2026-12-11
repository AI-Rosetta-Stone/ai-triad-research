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

Describe 'Entity alias mask patterns (t/1721)' -Tag 'ingestion' {
    BeforeAll {
        $script:Pol = script:M {
            $id = '(?<![\p{L}\p{N}_])(?:acc|saf|skp|cc)-[a-z]+-[0-9]{3,}(?![\p{L}\p{N}_])'
            [pscustomobject]@{ Version = 1; CommonWords = @(); ExactCase = @('SAF'); Stop = @(); MaskPatterns = @($id); MaskRegexes = @([regex]::new($id, 'IgnoreCase, CultureInvariant')) }
        }
    }
    It 'replaces every match with the same number of U+0001 characters and leaves the rest alone' {
        $t = 'see SAF and saf-beliefs-039 or CC-desires-12 and ACC-intentions-004.'
        $m = script:M { param($T, $P) Get-EntityMaskedText -Text $T -Policy $P } @($t, $script:Pol)
        $m.Length | Should -Be $t.Length
        $m | Should -Be ('see SAF and ' + ([string][char]1 * 'saf-beliefs-039'.Length) + ' or CC-desires-12 and ' + ([string][char]1 * 'ACC-intentions-004'.Length) + '.')
    }
    It 'with no maskPatterns the text is unchanged' {
        $m = script:M { Get-EntityMaskedText -Text 'saf-beliefs-039' -Policy ([pscustomobject]@{ MaskRegexes = @() }) }
        $m | Should -Be 'saf-beliefs-039'
    }
    It 'the scanner does not match an alias inside a node id, and still matches it outside, quote from the original text' {
        $got = script:M {
            param($Pol)
            $ents = @([pscustomobject]@{ id = 'ent-161'; status = 'approved'; name = 'SAF'; aliases = @('SAF') })
            $aliases = [System.Collections.Generic.List[object]]::new()
            Add-EmiAliasEntries -Entities $ents -Status @('approved') -AliasEntries $aliases
            $global:T1721Pol = $Pol
            Mock Get-EntityAliasPolicy { $global:T1721Pol }
            try {
                $text = 'Under saf-beliefs-039 the SAF wording applies.'
                $scan = Get-EmiContainerScan -Containers ([ordered]@{ c1 = $text }) -AliasEntries $aliases
                @($scan['c1'].Candidates | Sort-Object Offset -Unique | ForEach-Object { "$($_.Offset)|$($_.Quote)" })
            } finally { Remove-Variable T1721Pol -Scope Global -ErrorAction SilentlyContinue }
        } @($script:Pol)
        $got | Should -Be @('26|SAF')
    }
}

Describe 'Entity alias needsContext (t/1721)' -Tag 'ingestion' {
    BeforeAll {
        $script:Pol2 = [pscustomobject]@{ Version = 1; CommonWords = @(); ExactCase = @(); Stop = @(); MaskRegexes = @(); NeedsContext = @([pscustomobject]@{ Surface = 'C4'; Window = 10; Words = @('explosive') }) }
    }
    It 'keeps a surface with no rule, drops a ruled hit with no context word, keeps it with one inside the window' {
        $r = script:M {
            param($P)
            $t = 'plastic explosive c4 here'      # 'explosive' ends 1 char before c4
            [ordered]@{
                noRule = (Test-EntityContextOk -Surface 'Other' -Offset 0 -Length 2 -LowerMasked 'zzz' -Policy $P)
                inside = (Test-EntityContextOk -Surface 'C4' -Offset 18 -Length 2 -LowerMasked $t -Policy $P)
                none   = (Test-EntityContextOk -Surface 'C4' -Offset 0 -Length 2 -LowerMasked 'c4 alone in a long sentence' -Policy $P)
                outside = (Test-EntityContextOk -Surface 'C4' -Offset 30 -Length 2 -LowerMasked ('explosive' + (' ' * 20) + 'x' * 1 + ' c4') -Policy $P)
            }
        } @(,$script:Pol2)
        $r.noRule | Should -BeTrue; $r.inside | Should -BeTrue; $r.none | Should -BeFalse
    }
    It 'a word must lie fully inside the window (one starting exactly window before counts)' {
        $r = script:M {
            param($P)
            $pad = ' ' * 10
            $ok = Test-EntityContextOk -Surface 'C4' -Offset 10 -Length 2 -LowerMasked ('explosive'.PadRight(10) + 'c4') -Policy $P   # word starts at 0 = offset - window
            $no = Test-EntityContextOk -Surface 'C4' -Offset 11 -Length 2 -LowerMasked ('explosive'.PadRight(10) + ' c4') -Policy $P   # starts at 0 < offset - window
            @($ok, $no)
        } @(,$script:Pol2)
        $r[0] | Should -BeTrue; $r[1] | Should -BeFalse
    }
}

Describe 'Claim resolver mask and needsContext (t/1721)' -Tag 'ingestion' {
    BeforeAll {
        # a seeded policy (the cache is keyed by path and file time, as in the stop-list test): two mask patterns, SAF and C4 exact-case, a C4 context rule
        function script:ResolveWith([string[]]$Texts) {
            script:M {
                param($Texts)
                $path = Join-Path (Join-Path (Join-Path $script:RepoRoot 'lib') 'entities') 'aliasPolicy.json'
                $prior = $script:EntityAliasPolicyCache
                $node = '(?<![\p{L}\p{N}_])(?:acc|saf|skp|cc)-[a-z]+-[0-9]{3,}(?![\p{L}\p{N}_])'
                $sit = '(?<![\p{L}\p{N}_])sit-[0-9]{3,}(?![\p{L}\p{N}_])'
                $ro = [System.Text.RegularExpressions.RegexOptions]::IgnoreCase -bor [System.Text.RegularExpressions.RegexOptions]::CultureInvariant
                $script:EntityAliasPolicyCache = @{ Path = $path; Stamp = (Get-Item -LiteralPath $path).LastWriteTimeUtc.Ticks
                    Policy = [pscustomobject]@{ Version = 1; CommonWords = @(); ExactCase = @('SAF', 'C4'); Stop = @(); MaskPatterns = @($node, $sit)
                        MaskRegexes = @([regex]::new($node, $ro), [regex]::new($sit, $ro))
                        NeedsContext = @([pscustomobject]@{ Surface = 'C4'; Window = 20; Words = @('explosive') }) } }
                try {
                    $ents = @([pscustomobject]@{ id = 'ent-saf'; name = 'SAF'; aliases = @(); status = 'approved' },
                        [pscustomobject]@{ id = 'ent-c4'; name = 'C4'; aliases = @(); status = 'approved' },
                        [pscustomobject]@{ id = 'ent-sit'; name = 'Situation Twelve'; aliases = @('sit'); status = 'approved' },
                        [pscustomobject]@{ id = 'ent-ids'; name = 'Beliefs Thirty'; aliases = @('beliefs'); status = 'approved' })
                    $entries = @(Get-EntityAliasEntry -Entities $ents -Status @('approved'))
                    foreach ($t in $Texts) { , @(@(Resolve-ClaimEntityRef -Text $t -AliasEntries $entries) | ForEach-Object { $_.ref }) }
                }
                finally { $script:EntityAliasPolicyCache = $prior }
            } @(,$Texts)
        }
    }
    It 'an alias that occurs only inside a node id or a situation id links nothing (exact-case SAF and insensitive beliefs, both patterns)' {
        $r = @(script:ResolveWith @('see saf-beliefs-039 and sit-012 here', 'see SAF-BELIEFS-039 only'))
        @($r[0]) | Should -HaveCount 0
        @($r[1]) | Should -HaveCount 0
    }
    It 'outside an id the same aliases still link' {
        $r = @(script:ResolveWith @('see saf-beliefs-039; the SAF and the beliefs apply'))
        @($r[0]) | Should -Contain 'ent-saf'
        @($r[0]) | Should -Contain 'ent-ids'
    }
    It 'needsContext through the resolver: the first C4 hit has no context word, the second has one, so the entity still links; with none it does not' {
        $r = @(script:ResolveWith @('C4 alone, and much later in this long sentence with plenty of filler words, the explosive C4 appears', 'C4 alone, and C4 again, nothing else'))
        @($r[0]) | Should -Contain 'ent-c4'
        @($r[1]) | Should -Not -Contain 'ent-c4'
    }
}

Describe 'exact_case_aliases (t/1920)' -Tag 'ingestion' {
    BeforeAll {
        $script:Scan = {
            param($Entities, $Text)
            $aliases = [System.Collections.Generic.List[object]]::new()
            Add-EmiAliasEntries -Entities $Entities -Status @('approved') -AliasEntries $aliases
            $scan = Get-EmiContainerScan -Containers ([ordered]@{ c1 = $Text.Normalize([System.Text.NormalizationForm]::FormC) }) -AliasEntries $aliases
            $acc = [System.Collections.Generic.List[object]]::new(); Add-EmiNonOverlappingCandidates -Candidates $scan['c1'].Candidates -Accepted $acc
            @($acc | Sort-Object -Property @{ Expression = 'Offset' } | ForEach-Object { "$($_.EntityRef)|$($_.Quote)" })
        }
        $script:Text = 'In the Moment is a DARPA program; she lives in the moment.'
        function script:Ent([object]$Flags) {
            $e = [pscustomobject]@{ id = 'ent-560'; name = 'In the Moment'; aliases = @(); status = 'approved' }
            if ($PSBoundParameters.ContainsKey('Flags')) { $e | Add-Member -NotePropertyName exact_case_aliases -NotePropertyValue $Flags }
            $e
        }
    }
    It 'a flagged surface matches only as written: the program is marked, the everyday phrase is not' {
        $got = script:M $script:Scan @(@((script:Ent @('In the Moment'))), $script:Text)
        $got | Should -Be @('ent-560|In the Moment')
    }
    It 'absent, null and empty flags change nothing: both spellings are marked (the general policy)' {
        foreach ($flags in @($null, @())) {
            $got = script:M $script:Scan @(@((script:Ent $flags)), $script:Text)
            $got | Should -Be @('ent-560|In the Moment', 'ent-560|in the moment')
        }
        $none = [pscustomobject]@{ id = 'ent-560'; name = 'In the Moment'; aliases = @(); status = 'approved' }
        (script:M $script:Scan @(@($none), $script:Text)) | Should -Be @('ent-560|In the Moment', 'ent-560|in the moment')
    }
    It 'compares in NFC after a trim, and a flag on another surface does not affect this one' {
        $e = [pscustomobject]@{ id = 'ent-9'; name = 'Café Lab'; aliases = @('Cafe Lab'); status = 'approved'; exact_case_aliases = @("Cafe\u0301 Lab".Replace('\u0301', [string][char]0x0301) + ' ') }
        $got = script:M $script:Scan @(@($e), 'Café Lab and café lab and Cafe Lab and cafe lab')
        $got | Should -Be @('ent-9|Café Lab', 'ent-9|Cafe Lab', 'ent-9|cafe lab')
    }
    It 'the stop list still wins over a flag' {
        $m = script:M { $pol = [pscustomobject]@{ Version = 1; CommonWords = @(); ExactCase = @(); Stop = @('Stopword') }; New-EntityAliasMatcher -Surface 'Stopword' -Policy $pol -ExactCaseAliases @('Stopword') }
        $m | Should -BeNullOrEmpty
    }
    It 'Test-EntityExactCaseAlias and the matcher mode: listed insensitive surface becomes exact_case, unlisted stays insensitive' {
        $r = script:M {
            $pol = [pscustomobject]@{ Version = 1; CommonWords = @(); ExactCase = @(); Stop = @() }
            [pscustomobject]@{ T = (Test-EntityExactCaseAlias -Surface 'In the Moment' -ExactCaseAliases @('in the moment')); T2 = (Test-EntityExactCaseAlias -Surface ' In the Moment ' -ExactCaseAliases @('In the Moment')); T3 = (Test-EntityExactCaseAlias -Surface 'x' -ExactCaseAliases $null)
                Listed = (New-EntityAliasMatcher -Surface 'In the Moment' -Policy $pol -ExactCaseAliases @('In the Moment')).Mode; Unlisted = (New-EntityAliasMatcher -Surface 'In the Moment' -Policy $pol -ExactCaseAliases @('Other')).Mode }
        }
        $r.T | Should -BeFalse; $r.T2 | Should -BeTrue; $r.T3 | Should -BeFalse
        $r.Listed | Should -Be 'exact_case'; $r.Unlisted | Should -Be 'insensitive'
    }
    It 'the claim resolver honours the flag too' {
        $r = script:M {
            param($e) $entries = @(Get-EntityAliasEntry -Entities @($e)); [pscustomobject]@{ Mode = ($entries | Select-Object -First 1).Mode }
        } @((script:Ent @('In the Moment')))
        $r.Mode | Should -Be 'exact_case'
    }

    It 'Test-EntityExactCaseAlias compares in NFC on BOTH sides: a decomposed surface matches a composed alias, and a decomposed alias matches a composed surface' {
        $r = script:M {
            $comp = "Caf$([char]0xE9) Lab"; $decomp = "Cafe$([char]0x301) Lab"
            [pscustomobject]@{ SurfDecomp = (Test-EntityExactCaseAlias -Surface $decomp -ExactCaseAliases @($comp)); AliasDecomp = (Test-EntityExactCaseAlias -Surface $comp -ExactCaseAliases @($decomp))
                Case = (Test-EntityExactCaseAlias -Surface $comp.ToLowerInvariant() -ExactCaseAliases @($comp)) }
        }
        $r.SurfDecomp | Should -BeTrue
        $r.AliasDecomp | Should -BeTrue
        $r.Case | Should -BeFalse -Because 'case for case: a lowercase surface is not the flagged one'
    }
    It 'New-EntityAliasMatcher with no -ExactCaseAliases leaves a surface insensitive (the parameter defaults to nothing, not to a listed surface)' {
        $m = script:M { $pol = [pscustomobject]@{ Version = 1; CommonWords = @(); ExactCase = @(); Stop = @() }; [pscustomobject]@{ X = (New-EntityAliasMatcher -Surface 'x' -Policy $pol).Mode; Plain = (New-EntityAliasMatcher -Surface 'In the Moment' -Policy $pol).Mode } }
        $m.X | Should -Be 'insensitive'
        $m.Plain | Should -Be 'insensitive'
    }
}
