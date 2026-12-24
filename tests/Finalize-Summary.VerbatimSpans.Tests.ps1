# Tag: summarization (t/1109)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    key_points[].verbatim may be an array of 2 to 4 spans (t/1109): each span is verified on its own, with no
    gap limit between spans, and the value is all or nothing.
.DESCRIPTION
    CL spec t/1109#2. A single string with elision marks keeps the elided-quote rules of t/389 (transition).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue

    function script:New-Filler([int]$From, [int]$Count) {
        (($From..($From + $Count - 1)) | ForEach-Object { "Filler sentence number $_ discusses unrelated matters at some length." }) -join ' '
    }

    $script:SpanA = 'Regulators in several countries have begun to ask for evaluation results before a model is released.'
    $script:SpanB = 'Developers answer that the evaluations they run today were never designed to support a licensing decision.'
    $script:SpanC = 'Auditors report that independent access to model internals remains rare outside the largest laboratories.'
    # A and B are about 7,000 letters apart (no gap limit between spans); C follows B closely.
    $script:Doc = "Introduction`n`n$($script:SpanA) $(script:New-Filler 1 120) $($script:SpanB) $(script:New-Filler 200 4) $($script:SpanC)`n"

    function script:Invoke-Spans([object]$Verbatim, [string]$Snapshot = $script:Doc) {
        $Kp = [pscustomobject]@{ point = 'Sentence one. Sentence two.'; verbatim = $Verbatim }
        $Sum = [pscustomobject]@{
            pov_summaries = [pscustomobject]@{
                accelerationist = [pscustomobject]@{ key_points = @($Kp) }
                safetyist       = [pscustomobject]@{ key_points = @() }
                skeptic         = [pscustomobject]@{ key_points = @() }
            }
        }
        InModuleScope AITriad -Parameters @{ S = $Snapshot; Sum = $Sum } {
            param($S, $Sum)
            $all = @(Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-1109' 3>&1)
            $Kp = $Sum.pov_summaries.accelerationist.key_points[0]
            [pscustomobject]@{
                R        = @($all | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[-1]
                Warnings = (@($all | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { "$_" }) -join "`n")
                Kp       = $Kp
                Verbatim = $Kp.verbatim
                Spans    = $(if ($Kp.PSObject.Properties['verbatim_spans']) { @($Kp.verbatim_spans) } else { $null })
            }
        }
    }
}

Describe 'verbatim as an array of spans (t/1109)' -Tag 'summarization' {

    It 'a single string span is unchanged: kept as written, no span record' {
        $O = script:Invoke-Spans $script:SpanA
        $O.R.Dropped | Should -Be 0
        $O.Verbatim | Should -Be $script:SpanA
        $O.Spans | Should -BeNullOrEmpty
    }

    It 'two spans far apart (no gap limit) are both kept, as separate strings, with outcome and positions' {
        $O = script:Invoke-Spans @($script:SpanA, $script:SpanB)
        $O.R.Dropped | Should -Be 0
        $O.R.Quotes | Should -Be 1 -Because 'a multi-span value is one quote'
        @($O.Verbatim) | Should -Be @($script:SpanA, $script:SpanB)
        $O.Spans.Count | Should -Be 2
        $O.Spans[0].outcome | Should -Be 'exact'
        $O.Spans[1].outcome | Should -Be 'exact'
        $O.Spans[0].start | Should -Be $script:Doc.IndexOf($script:SpanA)
        $O.Spans[1].start | Should -Be $script:Doc.IndexOf($script:SpanB)
        ($O.Spans[1].start - $O.Spans[0].end) | Should -BeGreaterThan 1000 -Because 'the old elided-quote limit does not apply to spans'
    }

    It 'three spans are kept in the order given' {
        $O = script:Invoke-Spans @($script:SpanA, $script:SpanB, $script:SpanC)
        $O.R.Dropped | Should -Be 0
        @($O.Verbatim).Count | Should -Be 3
        $O.Warnings | Should -BeNullOrEmpty
    }

    It 'a span that needed a snap is recorded as snapped, and the array is counted as snapped' {
        $Src = "Intro`n`nRegulators in several countries have begun to ask for evaluation re-`nsults before a model is released. $(script:New-Filler 1 30) $($script:SpanB)`n"
        $O = script:Invoke-Spans @($script:SpanA, $script:SpanB) $Src
        $O.R.Dropped | Should -Be 0
        $O.R.Snapped | Should -Be 1
        $O.Spans[0].outcome | Should -Be 'snapped'
        $O.Spans[1].outcome | Should -Be 'exact'
    }

    It 'a single string joined with an elision mark keeps today''s elided-quote rules: close segments are kept as segments, far ones are dropped' {
        $Close = "$($script:SpanA) Another short sentence sits between them here. $($script:SpanB)"
        $Near = script:Invoke-Spans "$($script:SpanA) ... $($script:SpanB)" "Intro`n`n$Close`n"
        $Near.R.Dropped | Should -Be 0
        $Near.R.Snapped | Should -Be 1
        @($Near.Verbatim) | Should -Be @($script:SpanA, $script:SpanB)
        $Far = script:Invoke-Spans "$($script:SpanA) ... $($script:SpanB)"
        $Far.R.Dropped | Should -Be 1 -Because 'the single-string elision gap limit is unchanged'
        $Far.Verbatim | Should -BeNullOrEmpty
    }

    It 'out-of-order spans are a WARN, not a drop: both are kept' {
        $O = script:Invoke-Spans @($script:SpanB, $script:SpanA)
        $O.R.Dropped | Should -Be 0
        @($O.Verbatim) | Should -Be @($script:SpanB, $script:SpanA)
        $O.Warnings | Should -Match 'span 1 stands before span 0'
    }

    It 'spans more than 30,000 letters apart are a WARN, kept' {
        $Src = "Intro`n`n$($script:SpanA) $(script:New-Filler 1 700) $($script:SpanB)`n"
        $O = script:Invoke-Spans @($script:SpanA, $script:SpanB) $Src
        $O.R.Dropped | Should -Be 0
        @($O.Verbatim).Count | Should -Be 2
        $O.Warnings | Should -Match 'letters apart, more than 30000'
    }

    It 'a duplicate span is rejected: the whole verbatim goes, the key point stays' {
        $O = script:Invoke-Spans @($script:SpanA, $script:SpanA)
        $O.R.Dropped | Should -Be 1
        $O.Verbatim | Should -BeNullOrEmpty
        $O.Kp.point | Should -Be 'Sentence one. Sentence two.'
        $O.Warnings | Should -Match 'is the same passage as'
    }

    It 'an overlapping span is rejected' {
        $Inner = 'have begun to ask for evaluation results before a model is released'
        $O = script:Invoke-Spans @($script:SpanA, $Inner)
        $O.R.Dropped | Should -Be 1
        $O.Verbatim | Should -BeNullOrEmpty
        $O.Warnings | Should -Match 'overlaps'
    }

    It 'a span shorter than 20 letters or digits is rejected' {
        $O = script:Invoke-Spans @($script:SpanA, 'Developers answer')
        $O.R.Dropped | Should -Be 1
        $O.Verbatim | Should -BeNullOrEmpty
        $O.Warnings | Should -Match 'span 1 \(0-based\) of 2 is rejected, it holds 16 letters'
    }

    It 'more than 4 spans is rejected' {
        $O = script:Invoke-Spans @($script:SpanA, $script:SpanB, $script:SpanC, $script:SpanA, $script:SpanB)
        $O.R.Dropped | Should -Be 1
        $O.Verbatim | Should -BeNullOrEmpty
        $O.Warnings | Should -Match 'more than the 4 allowed'
    }

    It 'an empty array is rejected with a WARN' {
        $O = script:Invoke-Spans @()
        $O.R.Dropped | Should -Be 1
        $O.Verbatim | Should -BeNullOrEmpty
        $O.Warnings | Should -Match 'the array is empty'
    }

    It 'a non-string element (<Name>) rejects the whole array' -ForEach @(
        @{ Name = 'number'; Value = 42; Type = 'Int32' }
        @{ Name = 'null'; Value = $null; Type = 'null' }
        @{ Name = 'object'; Value = ([pscustomobject]@{ a = 1 }); Type = 'PSCustomObject' }
    ) {
        $O = script:Invoke-Spans @($script:SpanA, $Value)
        $O.R.Dropped | Should -Be 1
        $O.Verbatim | Should -BeNullOrEmpty
        $O.Warnings | Should -Match "it is a $Type, not text"
    }

    It 'a join mark in an element is not split: <Where> is rejected' -ForEach @(
        @{ Where = 'at the start'; Text = '... Developers answer that the evaluations they run today were never designed'; Match = 'begins with a join mark' }
        @{ Where = 'at the end'; Text = 'Developers answer that the evaluations they run today were never designed [...]'; Match = 'ends with a join mark' }
        @{ Where = 'in the middle'; Text = 'Developers answer that the evaluations ... support a licensing decision.'; Match = 'holds a join mark' }
        @{ Where = 'as the ellipsis character'; Text = "Developers answer that the evaluations they run today$([char]0x2026)were never designed"; Match = 'holds a join mark' }
        @{ Where = 'as spaced dots'; Text = 'Developers answer that the evaluations . . . were never designed to support'; Match = 'holds a join mark' }
    ) {
        $O = script:Invoke-Spans @($script:SpanA, $Text)
        $O.R.Dropped | Should -Be 1
        $O.Verbatim | Should -BeNullOrEmpty
        $O.Warnings | Should -Match $Match
    }

    It 'a span that is only a heading is rejected' {
        $Src = "Intro`n`nThe Global Regulatory Landscape for Frontier Models`n`n$($script:SpanA) $(script:New-Filler 1 5)`n"
        $O = script:Invoke-Spans @($script:SpanA, 'The Global Regulatory Landscape for Frontier Models') $Src
        $O.R.Dropped | Should -Be 1
        $O.Verbatim | Should -BeNullOrEmpty
        $O.Warnings | Should -Match 'it is only a heading'
    }

    It 'a span that is only a caption is rejected' {
        $Src = "Intro`n`n$($script:SpanA)`nFigure 3. Share of laboratories that grant outside audit access`n$(script:New-Filler 1 5)`n"
        $O = script:Invoke-Spans @($script:SpanA, 'Figure 3. Share of laboratories that grant outside audit access') $Src
        $O.R.Dropped | Should -Be 1
        $O.Warnings | Should -Match 'it is only a caption or figure label'
    }

    It 'a full sentence on a line of its own is not a heading' {
        $Src = "Intro`n`n$($script:SpanA)`n`n$($script:SpanB)`n"
        $O = script:Invoke-Spans @($script:SpanA, $script:SpanB) $Src
        $O.R.Dropped | Should -Be 0
        @($O.Verbatim).Count | Should -Be 2
    }

    It 'any failed span drops all of them, names the span index and carries the t/991 mismatch detail' {
        $Bad = 'Developers answer that the evaluations they run today were entirely invented by the model here'
        $O = script:Invoke-Spans @($script:SpanA, $Bad)
        $O.R.Dropped | Should -Be 1
        $O.Verbatim | Should -BeNullOrEmpty
        $O.Spans | Should -BeNullOrEmpty
        $O.Kp.point | Should -Be 'Sentence one. Sentence two.'
        $O.Warnings | Should -Match 'span 1 \(0-based\) of 2 is rejected, it is not in the snapshot as written'
        $O.Warnings.Contains($Bad) | Should -BeTrue
        $O.Warnings | Should -Match 'first mismatch at character'
    }

    It 'a first span that fails drops a good second span too' {
        $O = script:Invoke-Spans @('Regulators in several countries have begun to ask nobody for anything at all', $script:SpanB)
        $O.R.Dropped | Should -Be 1
        $O.Verbatim | Should -BeNullOrEmpty
        $O.Warnings | Should -Match 'span 0 \(0-based\) of 2 is rejected'
    }

    It 'a 1-element array collapses to a string' {
        $O = script:Invoke-Spans @(, $script:SpanA)
        $O.R.Dropped | Should -Be 0
        # Not `Should -BeOfType [string]` on the pipeline value: a 1-element String[] unrolls to its String there, so that
        # passes with or without the collapse (Quality's fault injection, t/1112). Ask the stored value's own type.
        $O.Kp.verbatim.GetType().Name | Should -Be 'String'
        $O.Verbatim | Should -Be $script:SpanA
        $O.Spans | Should -BeNullOrEmpty
    }

    It 'a span that is in the snapshot in order but with other text inside is counted as interleaved, not snapped (arrays)' {
        $Inter = 'Developers answer that the evaluations they run today were never designed to support a licensing decision and say so in every filing they make to the regulator!'
        $Src = "Intro`n`n$($script:SpanA) $(script:New-Filler 1 30) Developers answer that the evaluations they run today (see Table 3 overleaf) were never designed to support a licensing decision and say so in every filing they make to the regulator.`n"
        $O = script:Invoke-Spans @($script:SpanA, $Inter) $Src
        $O.R.Dropped | Should -Be 0
        $O.R.Interleaved | Should -Be 1
        $O.R.Snapped | Should -Be 0
        $O.Spans[0].outcome | Should -Be 'exact'
        $O.Spans[1].outcome | Should -Be 'interleaved'
        $O.Warnings | Should -Match 'not as one passage'
    }

    It 'a span with no placed position is skipped by the overlap and order checks with a WARN, not silently' {
        $W = InModuleScope AITriad {
            $Placed = @(
                [pscustomobject]@{ Start = 10; End = 50 },
                [pscustomobject]@{ Start = $null; End = $null },
                [pscustomobject]@{ Start = 80; End = 120 })
            (Get-VerbatimSpanPlacementFault -Source ([pscustomobject]@{ Text = ('x' * 200) }) -Placed $Placed).Warnings
        }
        @($W).Count | Should -Be 1
        @($W)[0] | Should -Match 'span 1 could not be placed'
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
