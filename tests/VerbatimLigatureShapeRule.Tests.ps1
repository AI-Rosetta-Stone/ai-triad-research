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

    It 'keeps a quote with de?ned against a snapshot repaired to defined, stored as the model wrote it' {
        $G = Invoke-Guard 'Many groups now operate with defined roles and affiliate programs. The defined roles matter.' 'Many groups now operate with de?ned roles and a?liate programs'
        $G.Result.Dropped | Should -Be 0
        $G.Stored | Should -Be 'Many groups now operate with de?ned roles and a?liate programs'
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
