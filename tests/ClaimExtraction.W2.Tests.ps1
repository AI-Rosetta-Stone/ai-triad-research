# Tag: ingestion (t/1268, t/1266)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Claim extraction r5, W2 deterministic parts (t/1268): metadata line, definitions, windows (steps 2, 3), wire expansion,
    hard checks, flags, overlap de-dup (steps 4 code part, 5), and the code-checkable steps of CL's A9 fixtures
    (research/comp-linguist/analyses/r5-fixtures; t/1266). Steps 4 fixtures need a model and are not run here.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:FixtureDir = Join-Path $PSScriptRoot '..' 'research' 'comp-linguist' 'analyses' 'r5-fixtures'
    function script:Fx([string]$Id) { Get-Content -Raw -LiteralPath (Join-Path $script:FixtureDir "$Id.json") | ConvertFrom-Json }
    function script:In([scriptblock]$Block, [object[]]$ArgumentList = @()) { & (Get-Module AITriad) $Block @ArgumentList }
}

Describe 'Metadata line and definitions (step 2)' -Tag 'ingestion' {
    It 'builds the metadata line from the fields present' {
        In { Get-ClaimMetadataLine @{ title = 'Clinic Access Report'; author = 'Clinic Access Group'; date = '2024'; type = 'report' } } |
            Should -Be 'Title: Clinic Access Report; Author: Clinic Access Group; Date: 2024; Type: report'
        In { Get-ClaimMetadataLine @{ title = 'T'; author = ''; date = $null } } | Should -Be 'Title: T'
    }
    It 'finds a definition and injects it verbatim for a window that uses the term (fixture ref-defined-term)' {
        $fx = Fx 'ref-defined-term'
        $r = In { param($f)
            $defs = Find-ClaimDefinitions -Segments $f.segments
            Select-ClaimDefinitions -Definitions $defs -WindowText $f.segments[1].text
        } @($fx)
        @($r.Definitions).Count | Should -Be 1
        $r.Definitions[0].term | Should -Be $fx.expect.definitions_injected[0]
        $r.Definitions[0].text | Should -Be $fx.segments[0].text
        $r.Definitions[0].segment | Should -Be 's60'
    }
    It 'finds a definition as the snapshots hold it: U+FFFD quote marks, doubled spaces, and the unquoted "The term X means" form (line from the Algorithmic Accountability Act)' {
        $f = [string][char]0xFFFD
        $line = "(2) AUTOMATED DECISION SYSTEM.${f}The term ${f}${f}automated  decision system${f}${f} means any system that makes a decision."
        $d = In { param($l) Find-ClaimDefinitions -Segments @([pscustomobject]@{ id = 's9'; text = $l }) } @($line)
        @($d).Count | Should -Be 1
        $d[0].term | Should -Be 'automated decision system'
        $d[0].text | Should -Be $line
        $u = In { Find-ClaimDefinitions -Segments @([pscustomobject]@{ id = 's1'; text = 'In this Act, the term critical decision means a decision about housing.' }) }
        $u[0].term | Should -Be 'critical decision'
        @(In { Find-ClaimDefinitions -Segments @([pscustomobject]@{ id = 's2'; text = 'Clinics keep records of visits.' }) }).Count | Should -Be 0
    }
    It 'matches a defined term as a whole word (AI does not match inside maintain)' {
        $d = @([pscustomobject]@{ term = 'AI'; segment = 's1'; text = '"AI" means a machine-based system.' })
        @((In { param($d) (Select-ClaimDefinitions -Definitions $d -WindowText 'Providers maintain records.').Definitions } @(, $d))).Count | Should -Be 0
        @((In { param($d) (Select-ClaimDefinitions -Definitions $d -WindowText 'Providers of AI shall register.').Definitions } @(, $d))).Count | Should -Be 1
    }
    It 'does not inject a definition whose term is absent, and caps by tokens with the dropped term reported' {
        $r = In {
            $defs = @([pscustomobject]@{ term = 'alpha'; segment = 's1'; text = ('x' * 800) }, [pscustomobject]@{ term = 'beta'; segment = 's2'; text = ('y' * 800) }, [pscustomobject]@{ term = 'gamma'; segment = 's3'; text = 'z' })
            Select-ClaimDefinitions -Definitions $defs -WindowText 'alpha and beta'
        }
        @($r.Definitions).Count | Should -Be 1
        $r.Truncated | Should -Be @('beta')
    }
}

Describe 'Windows (step 3)' -Tag 'ingestion' {
    BeforeAll {
        function script:Segs([int]$N, [string]$Heading = 'A', [int]$Chars = 40) {
            1..$N | ForEach-Object { [pscustomobject]@{ id = "s$_"; kind = 'sentence'; text = ('w' * $Chars); heading_path = $Heading } }
        }
    }
    It 'owns every segment exactly once, within the token cap, with three context segments each side' {
        $w = In { param($s) New-ClaimWindows -Segments $s -MaxTokens 50 } @(, (Segs 20))
        @($w).Count | Should -BeGreaterThan 1
        $owned = @($w | ForEach-Object { $_.owned })
        $owned.Count | Should -Be 20
        ($owned | Select-Object -Unique).Count | Should -Be 20
        foreach ($x in $w) { $x.tokens | Should -BeLessOrEqual 50 }
        @($w[1].context_before).Count | Should -Be 3
        @($w[0].context_before).Count | Should -Be 0
        @($w[-1].context_after).Count | Should -Be 0
        # context is never owned by the same window
        @($w[1].context_before | Where-Object { $_ -in @($w[1].owned) }).Count | Should -Be 0
    }
    It 'packs by paragraph: a window does not close mid-paragraph, and warns when one unit exceeds the limit' {
        $p1 = 1..4 | ForEach-Object { [pscustomobject]@{ id = "a$_"; kind = 'sentence'; text = ('w' * 40); heading_path = 'A'; block = 'p1' } }
        $p2 = 1..4 | ForEach-Object { [pscustomobject]@{ id = "b$_"; kind = 'sentence'; text = ('w' * 40); heading_path = 'A'; block = 'p2' } }
        $w = In { param($s) New-ClaimWindows -Segments $s -MaxTokens 50 3>$null } @(, @($p1 + $p2))
        @($w).Count | Should -Be 2
        ($w[0].owned -join ',') | Should -Be 'a1,a2,a3,a4'
        $one = @([pscustomobject]@{ id = 'z1'; kind = 'sentence'; text = ('w' * 200); heading_path = 'A' })
        $warn = In { param($s) New-ClaimWindows -Segments $s -MaxTokens 20 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } } @(, $one)
        @($warn).Count | Should -BeGreaterThan 0
    }
    It 'starts a new window at a heading-path change' {
        $s = @(Segs 2 'A') + @(Segs 2 'B' | ForEach-Object { $_.id = "b$($_.id)"; $_ })
        $w = In { param($s) New-ClaimWindows -Segments $s } @(, $s)
        @($w).Count | Should -Be 2
        $w[1].heading_path | Should -Be 'B'
    }
    It 'keeps a list whole even when it exceeds the cap' {
        $s = 1..6 | ForEach-Object { [pscustomobject]@{ id = "s$_"; kind = 'list_item'; text = ('w' * 80); heading_path = 'A'; block = 'b1' } }
        $w = In { param($s) New-ClaimWindows -Segments $s -MaxTokens 40 } @(, $s)
        @($w).Count | Should -Be 1
        @($w[0].owned).Count | Should -Be 6
    }
    It 'splits a table larger than a window by rows and repeats header and caption in each part (fixture struct-table-split-across-windows)' {
        $fx = Fx 'struct-table-split-across-windows'
        $w = In { param($f) New-ClaimWindows -Segments $f.segments -MaxTokens 12 } @($fx)
        @($w).Count | Should -BeGreaterThan 1
        foreach ($x in $w) {
            $x.table_header | Should -Be 'Item | Value'
            $x.table_caption | Should -Be 'Table 9'
        }
        (@($w | ForEach-Object { $_.owned }) -join ',') | Should -Be 's31,s32,s33'
        $text = In { param($x, $segs) Format-ClaimWindowSegments -Window $x -Segments $segs } @($w[0], $fx.segments)
        $text | Should -Match '^Table 9\nItem \| Value\n\[s31\]'
    }
}

Describe 'Wire expansion' -Tag 'ingestion' {
    It 'expands keys and fills the defaults' {
        $c = In { Expand-ClaimWire ([pscustomobject]@{ p = 'X.'; e = @('s1'); t = 'emp' }) }
        $c.type | Should -Be 'empirical'; $c.speech_act | Should -Be 'assertion'; $c.attribution | Should -Be 'document'; @($c.unresolved).Count | Should -Be 0
        $d = In { Expand-ClaimWire ([pscustomobject]@{ p = 'Critics argue X.'; e = @('s7'); t = 'norm'; s = 'hyp'; a = 'rep_disputed'; u = @('this') }) }
        $d.type | Should -Be 'normative'; $d.speech_act | Should -Be 'hypothetical'; $d.attribution | Should -Be 'reported_disputed'; $d.unresolved | Should -Be @('this')
    }
    It 'refuses an unknown non-empty s, a or a non-list u (an off-schema attribution must not become the document''s own claim)' {
        { In { Expand-ClaimWire ([pscustomobject]@{ p = 'X'; e = @('s1'); t = 'emp'; a = 'rep_agrees' }) } } | Should -Throw
        { In { Expand-ClaimWire ([pscustomobject]@{ p = 'X'; e = @('s1'); t = 'emp'; a = 'reported' }) } } | Should -Throw
        { In { Expand-ClaimWire ([pscustomobject]@{ p = 'X'; e = @('s1'); t = 'emp'; s = 'question' }) } } | Should -Throw
        { In { Expand-ClaimWire ([pscustomobject]@{ p = 'X'; e = @('s1'); t = 'emp'; u = 'this' }) } } | Should -Throw
    }
    It 'refuses a claim missing a required field' {
        { In { Expand-ClaimWire ([pscustomobject]@{ p = 'X'; t = 'emp' }) } } | Should -Throw
        { In { Expand-ClaimWire ([pscustomobject]@{ p = 'X'; e = @('s1'); t = 'bogus' }) } } | Should -Throw
    }
}

Describe 'Hard checks (step 5)' -Tag 'ingestion' {
    BeforeAll {
        function script:Check($Fx, [string]$Prop, [string[]]$Ids = @('s1')) {
            In { param($f, $p, $ids)
                $by = @{}; foreach ($s in $f.segments) { $by[[string]$s.id] = $s }
                Test-ClaimHardChecks -Claim ([pscustomobject]@{ proposition = $p; evidence = $ids }) -SegmentsById $by -OwnedIds @($f.segments | ForEach-Object { [string]$_.id })
            } @($Fx, $Prop, $Ids)
        }
    }
    It 'rejects "10 percent" where the evidence says percentage points, and accepts the right unit (fixture num-percent-vs-points)' {
        $fx = Fx 'num-percent-vs-points'
        (Check $fx $fx.expect.hard_check_rejects[0]).Passed | Should -BeFalse
        (Check $fx $fx.expect.hard_check_rejects[0]).Failures[0].Check | Should -Be 'numeral_in_evidence'
        (Check $fx 'Missed visits fell by 10 percentage points, from 40% to 30%.').Passed | Should -BeTrue
    }
    It 'flags but does not reject a dropped denominator word (fixture num-denominator)' {
        $fx = Fx 'num-denominator'
        (Check $fx $fx.expect.hard_check_flags_not_rejects[0]).Passed | Should -BeTrue
    }
    It 'treats 1.5 million and 1,500,000 as the same numeral' {
        $fx = [pscustomobject]@{ segments = @([pscustomobject]@{ id = 's1'; text = 'About 1.5 million people were affected.' }) }
        (Check $fx '1,500,000 people were affected.').Passed | Should -BeTrue
        (Check $fx '1.5 billion people were affected.').Passed | Should -BeFalse
    }
    It 'normalises thousands separators and number formats' {
        $fx = [pscustomobject]@{ segments = @([pscustomobject]@{ id = 's1'; text = 'The study covered 2,000 clinics and 3.50 percent of visits.' }) }
        (Check $fx '2000 clinics were covered, and 3.5% of visits.').Passed | Should -BeTrue
        (Check $fx '2,500 clinics were covered.').Passed | Should -BeFalse
    }
    It 'fails a cited id that does not exist, and a claim with no owned cited id' {
        $fx = [pscustomobject]@{ segments = @([pscustomobject]@{ id = 's1'; text = 'A.' }) }
        (Check $fx 'A.' @('s9')).Failures.Check | Should -Contain 'cited_id_exists'
        $r = In { Test-ClaimHardChecks -Claim ([pscustomobject]@{ proposition = 'A.'; evidence = @('s1') }) -SegmentsById @{ s1 = [pscustomobject]@{ id = 's1'; text = 'A.' } } -OwnedIds @('s2') }
        $r.Failures.Check | Should -Contain 'cited_id_owned'
    }
}

Describe 'Flags (step 5, hints only)' -Tag 'ingestion' {
    It '<Name>' -ForEach @(
        @{ Name = 'negation dropped'; Ev = 'The trial found no effect on overtime.'; P = 'The trial found an effect on overtime.'; Flag = 'negation_dropped' }
        @{ Name = 'negation added'; Ev = 'The trial found an effect.'; P = 'The trial did not find an effect.'; Flag = 'negation_added' }
        @{ Name = 'modal upgrade'; Ev = 'Reminders may reduce overtime.'; P = 'Reminders will reduce overtime.'; Flag = 'modal_upgrade' }
        @{ Name = 'evidence verb upgrade'; Ev = 'The data suggest a link.'; P = 'The data prove a link.'; Flag = 'evidence_verb_upgrade' }
        @{ Name = 'quantifier upgrade'; Ev = 'Some clinics improved.'; P = 'All clinics improved.'; Flag = 'quantifier_upgrade' }
        @{ Name = 'single study generalised'; Ev = 'In one study, reminders worked.'; P = 'Reminders work.'; Flag = 'single_study_generalised' }
        @{ Name = 'pointing word'; Ev = 'Reminders work.'; P = 'They work well.'; Flag = 'pointing_word_start' }
    ) {
        $f = In { param($e, $p) Get-ClaimFlags -Claim ([pscustomobject]@{ proposition = $p }) -EvidenceText $e } @($Ev, $P)
        @($f) | Should -Contain $Flag
    }
    It 'raises nothing for a faithful paraphrase' {
        @(In { Get-ClaimFlags -Claim ([pscustomobject]@{ proposition = 'Reminders may reduce staff overtime.' }) -EvidenceText 'They may also reduce staff overtime.' }).Count | Should -Be 0
    }
}

Describe 'Overlap de-duplication (step 4)' -Tag 'ingestion' {
    It 'keeps the earlier window''s claim when evidence overlaps and similarity is at least 0.88; keeps both otherwise' {
        $claims = @(
            [pscustomobject]@{ window_index = 1; proposition = 'later'; evidence = @('s5') }
            [pscustomobject]@{ window_index = 0; proposition = 'earlier'; evidence = @('s5', 's4') }
            [pscustomobject]@{ window_index = 1; proposition = 'other'; evidence = @('s9') }
        )
        $r = In { param($c) Remove-ClaimOverlapDuplicates -Claims $c -Similarity { param($a, $b) 0.9 } } @(, $claims)
        @($r.Kept.proposition | Sort-Object) | Should -Be @('earlier', 'other')
        $r.Dropped[0].dropped.proposition | Should -Be 'later'
        # t/4472: the numbers must agree, and the attribution must be equal, before a claim is dropped
        $nums = @(
            [pscustomobject]@{ window_index = 0; proposition = 'Asian adults (57%) say AI will help them'; evidence = @('s1'); attribution = 'document' }
            [pscustomobject]@{ window_index = 1; proposition = 'Asian adults (36%) say AI will help them'; evidence = @('s1'); attribution = 'document' }
        )
        @((In { param($c) (Remove-ClaimOverlapDuplicates -Claims $c -Similarity { param($a, $b) 0.99 }).Kept } @(, $nums))).Count | Should -Be 2
        $attr = @(
            [pscustomobject]@{ window_index = 0; proposition = 'Critics argue X.'; evidence = @('s1'); attribution = 'reported_disputed' }
            [pscustomobject]@{ window_index = 1; proposition = 'Critics argue X.'; evidence = @('s1'); attribution = 'reported_endorsed' }
        )
        @((In { param($c) (Remove-ClaimOverlapDuplicates -Claims $c -Similarity { param($a, $b) 0.99 }).Kept } @(, $attr))).Count | Should -Be 2
        $r2 = In { param($c) Remove-ClaimOverlapDuplicates -Claims $c -Similarity { param($a, $b) 0.5 } } @(, $claims)
        @($r2.Kept).Count | Should -Be 3
    }
}

Describe 'Overlap de-duplication: same window' -Tag 'ingestion' {
    It 'never drops a claim against another claim of the SAME window (Quality survivor, p/43#350)' {
        $same = @(
            [pscustomobject]@{ window_index = 0; proposition = 'First.'; evidence = @('s1'); attribution = 'document' }
            [pscustomobject]@{ window_index = 0; proposition = 'First, restated.'; evidence = @('s1'); attribution = 'document' }
        )
        $r = In { param($c) Remove-ClaimOverlapDuplicates -Claims $c -Similarity { param($a, $b) 0.99 } } @(, $same)
        @($r.Kept).Count | Should -Be 2
        @($r.Dropped).Count | Should -Be 0
    }
}

Describe 'A9 fixtures are well-formed' -Tag 'ingestion' {
    It '<Id> has the A9 fields' -ForEach @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot '..' 'research' 'comp-linguist' 'analyses' 'r5-fixtures') -Filter *.json | ForEach-Object { @{ Id = $_.BaseName; Path = $_.FullName } }) {
        $f = Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json
        $f.id | Should -Be $Id
        foreach ($k in 'label', 'step', 'requires_layout_converter', 'metadata', 'heading_path', 'segments', 'expect') { $f.PSObject.Properties.Name | Should -Contain $k }
        @($f.segments).Count | Should -BeGreaterThan 0
    }
}
