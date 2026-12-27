# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/698: the ligature shape rule in the quote guard (VerbatimGrounding.ps1). A '?' an old conversion wrote for a
    ligature ("de?ned") is read as fi, fl, ff, ffi or ffl only when exactly one candidate makes a word the same
    snapshot spells in full. Rule and pre-registration: CL p/70#220, #223; oracle 0 wrong in 451 fills (t/698#8).
#>

BeforeDiscovery {
    $script:Oracle = (Get-Content (Join-Path $PSScriptRoot 'fixtures' 'ligature-shape-oracle.json') -Raw | ConvertFrom-Json).cases
}

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue

    function Invoke-Fill([string]$Text, [string[]]$Words) {
        InModuleScope AITriad -Parameters @{ T = $Text; W = $Words } {
            param($T, $W)
            $V = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
            foreach ($X in @($W)) { if ($X) { [void]$V.Add($X.ToLowerInvariant()) } }
            Get-VerbatimLigatureFill -Text $T -Vocabulary $V
        }
    }
    function New-VerbatimSummary([string]$Quote) {
        [pscustomobject]@{
            pov_summaries = [pscustomobject]@{
                accelerationist = [pscustomobject]@{ key_points = @([pscustomobject]@{ point = 'p'; verbatim = $Quote }) }
                safetyist       = [pscustomobject]@{ key_points = @() }
                skeptic         = [pscustomobject]@{ key_points = @() }
            }
        }
    }
    function Invoke-Guard([string]$Snapshot, [string]$Quote) {
        $Sum = New-VerbatimSummary $Quote
        $R = InModuleScope AITriad -Parameters @{ S = $Snapshot; Sum = $Sum } {
            param($S, $Sum)
            Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-t698' 3>$null
        }
        [pscustomobject]@{ Result = $R; Stored = $Sum.pov_summaries.accelerationist.key_points[0].verbatim }
    }
}

Describe 'Get-VerbatimLigatureFill (t/698 shape rule)' -Tag 'summarization' {

    It 'fills fi when the snapshot spells the word in full' {
        $R = Invoke-Fill 'the de?ned roles' @('defined')
        $R.Fills | Should -Be 1
        $R.Text | Should -Be ('the de' + [char]0xFB01 + 'ned roles')
        $R.Words | Should -Be @('defined')
    }

    It 'tries all five candidates: e?cient is ffi, not fi' {
        (Invoke-Fill 'an e?cient method' @('efficient')).Text | Should -Be ('an e' + [char]0xFB03 + 'cient method')
    }

    It 'keeps the text the same length' {
        $T = 'signi?cant and con?icts and o?ce'
        $R = Invoke-Fill $T @('significant', 'conflicts', 'office')
        $R.Fills | Should -Be 3
        $R.Text.Length | Should -Be $T.Length
    }

    It 'leaves the ? when two candidates make a word (ambiguous)' {
        $R = Invoke-Fill 'a ba?e here' @('bafie', 'bafle')
        $R.Fills | Should -Be 0
        $R.Text | Should -Be 'a ba?e here'
    }

    It 'leaves the ? when no candidate makes a word the snapshot has' {
        (Invoke-Fill 'Sta?czak wrote' @('defined')).Fills | Should -Be 0
    }

    It 'does not fire on a real question mark, a ? at a word start, or before a capital' {
        (Invoke-Fill 'Is it? no. ?nancial. word?The' @('financial', 'itfino')).Fills | Should -Be 0
    }

    It 'does nothing with an empty vocabulary or no ?' {
        (Invoke-Fill 'de?ned' @()).Fills | Should -Be 0
        (Invoke-Fill 'defined' @('defined')).Fills | Should -Be 0
    }

    It 'oracle case <source>: <context>' -ForEach $script:Oracle {
        $R = Invoke-Fill $_.text @($_.vocabulary)
        if ($null -eq $_.expect) {
            $R.Fills | Should -Be 0 -Because "the oracle says '$($_.truth)' and the rule must not fill"
        } else {
            $R.Fills | Should -Be 1
            $R.Words[0] | Should -Be $_.expect
            # The fill agrees with the oracle's true character.
            $_.expect | Should -BeLike ('*' + $_.truth + '*')
        }
    }
}

Describe 'Get-VerbatimLigatureVocabulary (t/698)' -Tag 'summarization' {

    It 'counts words spelled in full, a kept ligature character and its cp437 mojibake, never a word with a ?' {
        $Text = 'defined ' + 'e' + [char]0xFB00 + 'ect ' + 'signi' + [char]0x2229 + [char]0xBC + [char]0xFC + 'cant de?ned'
        $V = InModuleScope AITriad -Parameters @{ T = $Text } { param($T) Get-VerbatimLigatureVocabulary -Text $T }
        $V.Contains('defined') | Should -BeTrue
        $V.Contains('effect') | Should -BeTrue
        $V.Contains('significant') | Should -BeTrue
        $V.Contains('dened') | Should -BeFalse
    }
}

Describe 'Quote guard with the shape rule (t/698)' -Tag 'summarization' {

    It 'keeps a quote with de?ned against a snapshot repaired to defined, and stores the fill as letters (CL p/70#230)' {
        $G = Invoke-Guard 'Many groups now operate with defined roles and affiliate programs. The defined roles matter.' 'Many groups now operate with de?ned roles and a?liate programs'
        $G.Result.Dropped | Should -Be 0
        $G.Result.Snapped | Should -Be 1
        $G.Stored | Should -BeExactly 'Many groups now operate with defined roles and affiliate programs'
    }

    # CL p/70#232 (c): the state of the 23 stored quotes in the 52 files until the part 2 write has run. The stored
    # form must not depend on whether the write has run: it is the letters either way.
    It 'quote de?ned against a snapshot that still holds de?ned: kept, stored as letters (CL p/70#232 c)' {
        $G = Invoke-Guard 'Many groups now operate with de?ned roles and a?liate programs. Roles are defined by the group, and affiliate programs grow.' 'Many groups now operate with de?ned roles and a?liate programs'
        $G.Result.Dropped | Should -Be 0
        $G.Result.Snapped | Should -Be 1
        $G.Stored | Should -BeExactly 'Many groups now operate with defined roles and affiliate programs'
    }

    It 'the same quote gives the same stored text before and after the write (CL p/70#232)' {
        $Q = 'Many groups now operate with de?ned roles and a?liate programs'
        $Before = Invoke-Guard 'Many groups now operate with de?ned roles and a?liate programs. Roles are defined by the group, and affiliate programs grow.' $Q
        $After = Invoke-Guard 'Many groups now operate with defined roles and affiliate programs. Roles are defined by the group, and affiliate programs grow.' $Q
        $Before.Stored | Should -BeExactly $After.Stored
        $Before.Stored | Should -BeExactly 'Many groups now operate with defined roles and affiliate programs'
    }

    It 'a quote snapped or interleaved from a source span that still has the ? stores the letters, not the source''s ? (CL p/70#232)' {
        # Interleaved: a sidebar sits between the two halves in the source, which still holds de?ned.
        $Src = "Many groups now operate with de?ned roles and a?liate programs across regions.`n`nSidebar words that intrude here`n`nand the board reviews each de?ned role every year. Roles are defined; affiliate programs grow.`n"
        $Q = 'Many groups now operate with de?ned roles and a?liate programs across regions and the board reviews each de?ned role every year.'
        $G = Invoke-Guard $Src $Q
        $G.Result.Dropped | Should -Be 0
        $G.Result.Interleaved | Should -Be 1
        $Texts = @($G.Stored)
        $Texts.Count | Should -Be 2
        ($Texts -join ' ') | Should -Not -Match '\?'
        $Texts[0] | Should -BeExactly 'Many groups now operate with defined roles and affiliate programs across regions'
        $Texts[1] | Should -BeExactly 'and the board reviews each defined role every year.'
        # Snapped across a hyphenated line break, source still has the ?.
        $Src2 = "Many groups now operate with de?ned roles and a?liate pro-`ngrams across regions every year. Roles are defined; affiliate programs grow.`n"
        $G2 = Invoke-Guard $Src2 'Many groups now operate with de?ned roles and a?liate programs across regions every year.'
        $G2.Result.Dropped | Should -Be 0
        $G2.Stored | Should -BeExactly 'Many groups now operate with defined roles and affiliate programs across regions every year.'
    }

    It 'stores a ? the gate did not fill unchanged' {
        $G = Invoke-Guard 'We saw Sta?czak report on the defined roles of each group.' 'We saw Sta?czak report on the defined roles of each group'
        $G.Result.Dropped | Should -Be 0
        $G.Result.Snapped | Should -Be 0
        $G.Stored | Should -BeExactly 'We saw Sta?czak report on the defined roles of each group'
    }

    It 'stores a filled quote and an unfilled ? side by side: only the filled one becomes letters' {
        $G = Invoke-Guard 'Sta?czak notes that defined roles matter for each group.' 'Sta?czak notes that de?ned roles matter for each group'
        $G.Stored | Should -BeExactly 'Sta?czak notes that defined roles matter for each group'
    }

    It 'keeps the model''s ? under VerbatimLigatureShapeStore as-written (audit mode)' {
        InModuleScope AITriad { $script:VerbatimLigatureShapeStore = 'as-written' }
        try {
            $G = Invoke-Guard 'Many groups now operate with defined roles and programs.' 'Many groups now operate with de?ned roles'
            $G.Stored | Should -BeExactly 'Many groups now operate with de?ned roles'
        }
        finally { InModuleScope AITriad { $script:VerbatimLigatureShapeStore = 'letters' } }
    }

    It 'writes one VerbatimDiag entry per fill, source and quote, so fills per document can be counted (CL p/70#230)' {
        $null = Invoke-Guard 'Roles are de?ned here. Many groups now operate with defined roles and a?liate programs. Our affiliate programs grow.' 'Many groups now operate with de?ned roles and a?liate programs'
        $Diag = InModuleScope AITriad { @($script:VerbatimDiag) }
        $Fills = @($Diag | Where-Object { $_ -like "ligature '?' filled by the shape rule: *" })
        @($Fills | Where-Object { $_ -like '*: source *' }).Count | Should -Be 2
        @($Fills | Where-Object { $_ -like '*: quote *' }).Count | Should -Be 2
        $Fills | Should -Contain "ligature '?' filled by the shape rule: quote defined (fi)"
        $Fills | Should -Contain "ligature '?' filled by the shape rule: quote affiliate (ffi)"
    }

    It 'keeps a quote with defined against a snapshot that still has de?ned, when the snapshot spells it elsewhere' {
        $G = Invoke-Guard 'Many groups now operate with de?ned roles. Roles are defined by the group.' 'Many groups now operate with defined roles'
        $G.Result.Dropped | Should -Be 0
        $G.Stored | Should -Be 'Many groups now operate with defined roles'
    }

    It 'matches a quote holding the ligature character against plain letters (NFKC fold, CL p/70#228)' {
        $Q = 'Many groups now operate with de' + [char]0xFB01 + 'ned roles'
        $G = Invoke-Guard 'Many groups now operate with defined roles and programs.' $Q
        $G.Result.Dropped | Should -Be 0
    }

    It 'still drops a quote whose ? stands for a word the snapshot does not have' {
        $G = Invoke-Guard 'Many groups now operate with defined roles and programs.' 'Many groups now operate with re?ned roles'
        $G.Result.Dropped | Should -Be 1
    }

    It 'with the rule off, the de?ned quote against a defined snapshot drops (the red arm)' {
        InModuleScope AITriad { $script:VerbatimLigatureShapeRule = $false }
        try {
            $G = Invoke-Guard 'Many groups now operate with defined roles and affiliate programs. The defined roles matter.' 'Many groups now operate with de?ned roles and a?liate programs'
            $G.Result.Dropped | Should -Be 1
        }
        finally { InModuleScope AITriad { $script:VerbatimLigatureShapeRule = $true } }
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
