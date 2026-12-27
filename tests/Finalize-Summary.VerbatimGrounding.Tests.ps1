# Tag: summarization (t/389)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    key_points[].verbatim is kept in the source text (t/389): exact quotes stay, near quotes are snapped
    to the source's own text, and paraphrases are dropped with the key point kept.
.DESCRIPTION
    t/358 pilot 2 found verbatim quotes that aren't in the source (grounding 0.42 chunked). The guard
    uses the spec 7.2 key and snaps a quote only when the source span covers >= 0.9 of its characters.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue

    $script:Snapshot = @'
Acemoglu projects that AI will impact less than 5% of all work tasks, with a productivity increase of 0.5% over the next decade. Briggs argues that the systems are used by a human operator who keeps final control.
'@

    function New-VerbatimSummary([object[]]$Points) {
        [pscustomobject]@{
            pov_summaries = [pscustomobject]@{
                accelerationist = [pscustomobject]@{ key_points = @($Points) }
                safetyist       = [pscustomobject]@{ key_points = @() }
                skeptic         = [pscustomobject]@{ key_points = @() }
            }
        }
    }
}

Describe 'Repair-SummaryKeyPointVerbatim (t/389)' -Tag 'summarization' {

    It 'keeps an exact quote unchanged and counts nothing' {
        $Quote = 'AI will impact less than 5% of all work tasks'
        $Sum = New-VerbatimSummary @([pscustomobject]@{ point = 'p'; verbatim = $Quote })
        $R = InModuleScope AITriad -Parameters @{ S = $script:Snapshot; Sum = $Sum } {
            param($S, $Sum)
            Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-exact'
        }
        $R.Snapped | Should -Be 0
        $R.Dropped | Should -Be 0
        $Sum.pov_summaries.accelerationist.key_points[0].verbatim | Should -Be $Quote
    }

    It 'drops a near quote: a word the source does not have is not mended by a snap (t/389#56)' {
        # The model adds "the" that the source doesn't have. Storing the source's text would store words the
        # model did not give; storing the model's would store text the source lacks.
        $Near = 'AI will impact less than 5% of all the work tasks, with a productivity increase'
        $Sum = New-VerbatimSummary @([pscustomobject]@{ point = 'p'; verbatim = $Near })
        $R = InModuleScope AITriad -Parameters @{ S = $script:Snapshot; Sum = $Sum } {
            param($S, $Sum)
            Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-near' 3>$null
        }
        $R.Snapped | Should -Be 0
        $R.Dropped | Should -Be 1
    }

    It 'snaps a quote whose words are the source''s and whose layout is not: a line break and a hyphenated word' {
        $Src = "Acemoglu projects that AI will impact less than 5% of all work`r`ntasks, with a produc-`r`ntivity increase of 0.5% over the next decade."
        $Quote = 'AI will impact less than 5% of all work tasks, with a productivity increase of 0.5%'
        $Sum = New-VerbatimSummary @([pscustomobject]@{ point = 'p'; verbatim = $Quote })
        $R = InModuleScope AITriad -Parameters @{ S = $Src; Sum = $Sum } {
            param($S, $Sum)
            Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-layout' 3>$null
        }
        $R.Dropped | Should -Be 0
        $Stored = $Sum.pov_summaries.accelerationist.key_points[0].verbatim
        $Stored | Should -Be $Quote -Because 'where the match holds, the model''s own words are stored (CL t/389#64 (3))'
        $R.Snapped | Should -Be 0 -Because 'the stored text is the quote as written'
    }

    It 'drops a paraphrase quote and keeps the key point' {
        $Point = [pscustomobject]@{ point = 'Kept point'; verbatim = 'Researchers believe automation will barely touch employment in the coming years' }
        $Sum = New-VerbatimSummary @($Point)
        $R = InModuleScope AITriad -Parameters @{ S = $script:Snapshot; Sum = $Sum } {
            param($S, $Sum)
            Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-para'
        }
        $R.Dropped | Should -Be 1
        $R.Snapped | Should -Be 0
        $Kept = $Sum.pov_summaries.accelerationist.key_points[0]
        $Kept.point | Should -Be 'Kept point'
        $Kept.verbatim | Should -BeNullOrEmpty
    }

    It 'an array mixing exact, near and paraphrase spans is dropped as a whole (t/1109: all or nothing)' {
        $Exact = 'Briggs argues that the systems are used by a human operator'
        # Near: one word changed in the middle ("a" for the source's "by a"): snapped to the source's text.
        $Near = 'the systems are used by the human operator who keeps final control'
        $Para = 'people will remain in charge of the machines at all times'
        $Sum = New-VerbatimSummary @([pscustomobject]@{ point = 'p'; verbatim = @($Exact, $Near, $Para) })
        $R = InModuleScope AITriad -Parameters @{ S = $script:Snapshot; Sum = $Sum } {
            param($S, $Sum)
            Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-mix'
        }
        # The near span changes a word (t/389#56), so it fails; under t/1109 one failed span drops the whole value,
        # the exact span with it. The key point stays. The array is one quote.
        $R.Snapped | Should -Be 0
        $R.Dropped | Should -Be 1
        $R.Quotes | Should -Be 1
        $Sum.pov_summaries.accelerationist.key_points[0].verbatim | Should -BeNullOrEmpty
        $Sum.pov_summaries.accelerationist.key_points[0].point | Should -Be 'p'
    }

    It 'snaps a quote across a corrupted word (t/389#5 row 44): the source keeps its own corrupted text' {
        $Src = "We are also investing signi" + [char]0x2229 + [char]0xBC + [char]0xFC + "cantly more compute resources into monitoring."
        $Quote = 'We are also investing significantly more compute resources into monitoring.'
        $Sum = New-VerbatimSummary @([pscustomobject]@{ point = 'p'; verbatim = $Quote })
        $R = InModuleScope AITriad -Parameters @{ S = $Src; Sum = $Sum } {
            param($S, $Sum)
            Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-corrupt'
        }
        $R.Dropped | Should -Be 0
        $Stored = $Sum.pov_summaries.accelerationist.key_points[0].verbatim
        $Stored | Should -Be $Quote -Because 'the model''s own words are stored (CL t/389#64 (3))'
    }

    It 'snaps a quote across PDF-glued words (t/389#5 row 54): the source keeps its glued text' {
        $Src = 'safety monitors should be flexible, costs should rise only when inputs are difficult to assess, or when morecomputeisavailable. Toachievethis, weintroduce a method.'
        $Quote = 'or when more compute is available. To achieve this, we introduce a method.'
        $Sum = New-VerbatimSummary @([pscustomobject]@{ point = 'p'; verbatim = $Quote })
        $R = InModuleScope AITriad -Parameters @{ S = $Src; Sum = $Sum } {
            param($S, $Sum)
            Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-glue'
        }
        $R.Dropped | Should -Be 0
        $Stored = $Sum.pov_summaries.accelerationist.key_points[0].verbatim
        $Stored | Should -Be $Quote -Because 'the model''s own words are stored (CL t/389#64 (3))'
    }

    It 'a page footer repeated on every page is not matched as quote text' {
        $Footer = 'Preprint under review at the venue'
        $Src = "Body text on page 1 about models.`n$Footer`n$([char]12)Body text on page 2 about models.`n$Footer`n$([char]12)Body text on page 3 about models.`n$Footer`n"
        $Quote = $Footer
        $Sum = New-VerbatimSummary @([pscustomobject]@{ point = 'p'; verbatim = $Quote })
        $R = InModuleScope AITriad -Parameters @{ S = $Src; Sum = $Sum } {
            param($S, $Sum)
            Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-footer' 3>$null
        }
        $R.Dropped | Should -Be 1
        $Sum.pov_summaries.accelerationist.key_points[0].verbatim | Should -BeNullOrEmpty
    }

    It 'does nothing to a key point without verbatim' {
        $Sum = New-VerbatimSummary @([pscustomobject]@{ point = 'no quote' })
        $R = InModuleScope AITriad -Parameters @{ S = $script:Snapshot; Sum = $Sum } {
            param($S, $Sum)
            Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-none'
        }
        $R.Snapped | Should -Be 0
        $R.Dropped | Should -Be 0
        $Sum.pov_summaries.accelerationist.key_points[0].PSObject.Properties['verbatim'] | Should -BeNullOrEmpty
    }
}

Describe 'Repair-SummaryKeyPointVerbatim: elided, interleaved and noisy quotes (t/389#8, t/389#11)' -Tag 'summarization' {

    BeforeAll {
        $script:Run = {
            param([string]$Src, [object]$Verbatim, [string]$Id)
            $Sum = New-VerbatimSummary @([pscustomobject]@{ point = 'p'; verbatim = $Verbatim })
            $R = InModuleScope AITriad -Parameters @{ S = $Src; Sum = $Sum; Id = $Id } {
                param($S, $Sum, $Id)
                Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId $Id 3>$null
            }
            [pscustomobject]@{ R = $R; Stored = $Sum.pov_summaries.accelerationist.key_points[0].verbatim }
        }
        $script:Long = 'Regulators in several countries have begun to ask for evaluation results before a model is released. ' +
            'Developers answer that the evaluations they run today were never designed to support a licensing decision. ' +
            'Independent auditors, for their part, say that access to the model weights is the only way to check such claims.'
    }

    It 'stores an elided quote as its segments, each a source span, with no elision mark' {
        $Quote = 'Regulators in several countries have begun to ask for evaluation results [...] access to the model weights is the only way to check such claims.'
        $Out = & $script:Run $script:Long $Quote 'doc-elide'
        $Out.R.Snapped | Should -Be 1
        $Out.R.Dropped | Should -Be 0
        $Out.R.Interleaved | Should -Be 0
        @($Out.Stored).Count | Should -Be 2
        $Out.Stored[0] | Should -Be 'Regulators in several countries have begun to ask for evaluation results'
        $Out.Stored[1] | Should -Be 'access to the model weights is the only way to check such claims.'
        foreach ($S in $Out.Stored) { $script:Long.Contains($S.TrimEnd('.')) | Should -BeTrue; $S | Should -Not -Match '\[' }
    }

    It 'treats three dots and the ellipsis character as elision marks too' {
        foreach ($Mark in '...', [string][char]0x2026) {
            $Quote = "Regulators in several countries have begun to ask for evaluation results $Mark never designed to support a licensing decision."
            $Out = & $script:Run $script:Long $Quote 'doc-elide-marks'
            $Out.R.Dropped | Should -Be 0
            @($Out.Stored).Count | Should -Be 2
            ($Out.Stored -join '|') | Should -Not -Match ([regex]::Escape($Mark))
        }
    }

    It 'drops an elided quote when the segment the source has is under 0.9 of it (t/389#50)' {
        $Quote = 'Regulators in several countries have begun to ask for evaluation results [...] and every lab has already agreed to publish them in full.'
        $Out = & $script:Run $script:Long $Quote 'doc-elide-partial'
        # t/389#50: the found segment is about half the quote; a part under 0.9 misstates the claim, so the
        # quote is dropped (it was stored under t/389#11, S23).
        $Out.R.Dropped | Should -Be 1
        $Out.Stored | Should -BeNullOrEmpty
    }

    It 'stores an elided quote that loses only a small fragment: what is kept is 0.9 of it or more (t/389#50)' {
        $Quote = 'Regulators in several countries have begun to ask for evaluation results [...] says he'
        $Out = & $script:Run $script:Long $Quote 'doc-elide-small-loss'
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be 'Regulators in several countries have begun to ask for evaluation results'
    }

    It 'drops an elided quote when no segment is in the source' {
        $Quote = 'Every lab has already agreed to publish its results in full [...] and the auditors have declared themselves entirely satisfied.'
        $Out = & $script:Run $script:Long $Quote 'doc-elide-none'
        $Out.R.Dropped | Should -Be 1
        $Out.Stored | Should -BeNullOrEmpty
    }

    It 'never keeps a fragment shorter than one run, even when the source has those words' {
        $Quote = 'the model [...] Regulators in several countries have begun to ask for evaluation results'
        $Out = & $script:Run $script:Long $Quote 'doc-elide-short'
        # The fragment is never stored; without it the rest is 0.887 of the quote, under 0.9, so the quote drops (t/389#50).
        $Out.R.Dropped | Should -Be 1
        $Out.Stored | Should -BeNullOrEmpty
    }

    It 'an elision mark inside an array element is not split: the whole array is dropped (t/1109; a single string keeps the elided-quote rules)' {
        $Verbatim = @(
            'Developers answer that the evaluations they run today',
            'Regulators in several countries have begun to ask for evaluation results [...] access to the model weights is the only way to check such claims.'
        )
        $Out = & $script:Run $script:Long $Verbatim 'doc-elide-list'
        $Out.R.Quotes | Should -Be 1
        $Out.R.Dropped | Should -Be 1
        $Out.Stored | Should -BeNullOrEmpty
    }

    It 'stores a quote as its source pieces when a two-column layout puts other text between its lines, in order' {
        # Column A is the quote's sentence; column B's lines sit between column A's lines in the snapshot.
        $Src = "Developers answer that the evaluations they run`nTable 3 reports the share of respondents in each income group`ntoday were never designed to support a licensing`nwho said they had used a chatbot in the past month, by region`ndecision, and they ask for a transition period.`n"
        $Quote = 'Developers answer that the evaluations they run today were never designed to support a licensing decision, and they ask for a transition period.'
        $Out = & $script:Run $Src $Quote 'doc-columns'
        $Out.R.Interleaved | Should -Be 1
        $Out.R.Snapped | Should -Be 0
        $Out.R.Dropped | Should -Be 0
        # Stored as the model's words for each source piece, in order: column A's three lines, none of column B's.
        $Out.Stored | Should -Be @(
            'Developers answer that the evaluations they run',
            'today were never designed to support a licensing',
            'decision, and they ask for a transition period.')
    }

    It 'stores a quote that skips sentences without an elision mark as its source pieces (CL ruling p/70#77)' {
        $Quote = 'Regulators in several countries have begun to ask for evaluation results before a model is released. Independent auditors, for their part, say that access to the model weights is the only way to check such claims.'
        $Out = & $script:Run $script:Long $Quote 'doc-skipped-sentence'
        $Out.R.Interleaved | Should -Be 1
        $Out.R.Snapped | Should -Be 0
        @($Out.Stored).Count | Should -Be 2
        $Out.Stored[0] | Should -Be 'Regulators in several countries have begun to ask for evaluation results before a model is released.'
        $Out.Stored[1] | Should -Be 'Independent auditors, for their part, say that access to the model weights is the only way to check such claims.'
    }

    It 'drops a quote whose lines are in the source out of order (CL ruling t/389#11: in order only)' {
        $Src = "decision, and they ask for a transition period of two years.`n`nDevelopers answer that the evaluations they run today were never designed to support a licensing`n`nTable 3 reports the share of respondents in each income group.`n"
        $Quote = 'Developers answer that the evaluations they run today were never designed to support a licensing decision, and they ask for a transition period of two years.'
        $Out = & $script:Run $Src $Quote 'doc-out-of-order'
        $Out.R.Interleaved | Should -Be 0
        $Out.R.Dropped | Should -Be 1
        $Out.Stored | Should -BeNullOrEmpty
    }

    It 'drops a quote whose lines are in order but spread beyond one window' {
        $Filler = (1..120 | ForEach-Object { "Paragraph $_ describes an unrelated survey question about household internet access and its wording." }) -join "`n"
        $Src = "Developers answer that the evaluations they run today`n$Filler`nwere never designed to support a licensing decision.`n$Filler`nThey ask for a transition period of two years.`n"
        $Quote = 'Developers answer that the evaluations they run today were never designed to support a licensing decision. They ask for a transition period of two years.'
        $Out = & $script:Run $Src $Quote 'doc-scattered'
        $Out.R.Dropped | Should -Be 1
        $Out.Stored | Should -BeNullOrEmpty
    }

    It 'matches the right passage when the quote opens with words that also appear later (no greedy jump)' {
        # The model put "Internal audit documents" before the quoted passage; those words occur again after it.
        $Src = 'The filings suggest that the minimum viable product goal for the feature was to have something the company could point regulators and parents to. Figure 5. Internal audit documents, Exhibit 12.'
        $Quote = 'Internal audit documents: the minimum viable product goal for the feature was to have something the company could point regulators and parents to.'
        $Best = InModuleScope AITriad -Parameters @{ S = $Src; Q = $Quote } {
            param($S, $Q)
            Find-VerbatimSnap -Source (Get-VerbatimSource -Text $S) -Quote $Q
        }
        $Src.Substring($Best.Start, $Best.End - $Best.Start) | Should -Match '^the minimum viable product goal'
        $Best.Coverage | Should -BeGreaterThan 0.75
    }

    It 'a quote whose first or last word is not a whole word of the source is dropped (t/389#47 (3); it was trimmed under t/389#20)' {
        # The source's first word is corrupted ("Xhe" for "The"): the quote's first word is not in the source.
        $Src = 'Constituents are restless. Xhe meteoric emergence of the data-center rebellion is a response to the speed and scale of building work nearby.'
        (& $script:Run $Src 'The meteoric emergence of the data-center rebellion is a response to the speed and scale of building work' 'doc-first-word-corrupt').R.Dropped | Should -Be 1
        # "constructionwork" is glued text: the quote's last word ends inside a source word.
        $Src2 = 'Constituents are restless. The meteoric emergence of the data-center rebellion is a response to the speed and scale of constructionwork nearby.'
        (& $script:Run $Src2 'The meteoric emergence of the data-center rebellion is a response to the speed and scale of construction' 'doc-last-word-glued').R.Dropped | Should -Be 1
        # A corrupted word in the middle fails too (t/389#56 (3)): storing it would store the misspelling.
        $Src3 = 'Constituents are restless. The meteoric emergence of the data-center rebelXion is a response to the speed and scale of building work nearby.'
        (& $script:Run $Src3 'The meteoric emergence of the data-center rebellion is a response to the speed and scale of building work' 'doc-mid-word-corrupt').R.Dropped | Should -Be 1
    }

    It 'a page header or a URL that the model wrote into the quote is a word of the quote: stored where the source has it, else dropped (CL t/389#88)' {
        $Header = 'Journal of Applied Policy 14(2)'
        $Body = 'Developers answer that the evaluations they run today were never designed to support a licensing decision.'
        $Src = "$Header`nRegulators have begun to ask for results.`n$([char]12)$Header`n$Body`n$([char]12)$Header`nAuditors want access to the weights.`n"
        $Quote = "Developers answer that the evaluations they run today $Header https://example.org/vol14/issue2 were never designed to support a licensing decision."
        # The header line and the URL are not in the passage, so what would be stored lacks words the model wrote.
        $Out = & $script:Run $Src $Quote 'doc-header-url'
        $Out.R.Dropped | Should -Be 1
        $Out.Stored | Should -BeNullOrEmpty
        # A URL the source has in the passage is quoted with it and kept as written.
        $WithUrl = "The report is at https://example.org/vol14/issue2 and regulators have begun to ask for the evaluation results of each lab.`n"
        $Kept = & $script:Run $WithUrl 'The report is at https://example.org/vol14/issue2 and regulators have begun to ask for the evaluation results of each lab.' 'doc-url-in-source'
        $Kept.R.Dropped | Should -Be 0
        "$($Kept.Stored)" | Should -Match 'https://example\.org/vol14/issue2'
        # The same quote without the URL: the source has other text between the quote's two parts, so it is
        # stored as two pieces, each the model's words (the interleaved class), never as one passage.
        $Skipped = & $script:Run $WithUrl 'The report is at and regulators have begun to ask for the evaluation results of each lab.' 'doc-url-left-out'
        $Skipped.R.Interleaved | Should -Be 1
        @($Skipped.Stored).Count | Should -Be 2
        # A header the source has between two lines of the passage, and the model did not write, is stepped over.
        $Clean = & $script:Run $Src $Body 'doc-header-source-only'
        $Clean.R.Dropped | Should -Be 0
    }

    It 'counts the quotes it examined' {
        $Sum = New-VerbatimSummary @(
            [pscustomobject]@{ point = 'p'; verbatim = 'Developers answer that the evaluations they run today' },
            [pscustomobject]@{ point = 'q'; verbatim = 'A sentence the source does not have at all, about something else.' })
        $R = InModuleScope AITriad -Parameters @{ S = $script:Long; Sum = $Sum } {
            param($S, $Sum)
            Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-count' 3>$null
        }
        $R.Quotes | Should -Be 2
        $R.Dropped | Should -Be 1
    }

    It 'decides 40 near quotes against a 300,000-character snapshot in under 20 seconds' {
        $Sentences = 1..3500 | ForEach-Object { "Sentence $_ of the report says that group $($_ * 7) answered question $($_ * 3) with option $($_ % 5) in wave $($_ % 11)." }
        $Src = $Sentences -join ' '
        $Src.Length | Should -BeGreaterThan 300000
        $Quotes = 1..40 | ForEach-Object { ($Sentences[$_ * 70] -replace 'answered', 'had answered') }
        # One key point per quote: an array of more than 4 spans is rejected outright (t/1109).
        $Sum = New-VerbatimSummary @($Quotes | ForEach-Object { [pscustomobject]@{ point = 'p'; verbatim = $_ } })
        $Sw = [System.Diagnostics.Stopwatch]::StartNew()
        $R = InModuleScope AITriad -Parameters @{ S = $Src; Sum = $Sum } {
            param($S, $Sum)
            Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-speed' 3>$null
        }
        $Sw.Stop()
        # Each quote adds a word the source lacks, so each is placed and then dropped (t/389#56); the test is the time.
        $R.Dropped | Should -Be 40
        $Sw.Elapsed.TotalSeconds | Should -BeLessThan 20
    }

    It 'a repeated page header inside the sentence is not quote text: the quote is kept as written, and a changed word still fails' {
        $Header = 'Journal of Applied Policy 14(2)'
        $Src = "$Header`nRegulators have begun to ask for results.`n$([char]12)$Header`nDevelopers answer that the evaluations they run today`n$([char]12)$Header`nwere never designed to support a licensing decision.`n"
        $Quote = 'Developers answer that the evaluations they run today were never designed to support a licensing decision.'
        $Out = & $script:Run $Src $Quote 'doc-header-inside'
        # The header line is blanked in the working copy, so the quote's words stand together there.
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be $Quote
        # The same quote with one word changed ("the" for "a") leaves a word of the model's unstored: dropped (CL t/389#86).
        $Changed = & $script:Run $Src 'Developers answer that the evaluations they run today were never designed to support the licensing decision.' 'doc-header-inside-changed'
        $Changed.R.Dropped | Should -Be 1
    }

    It 'other text inside the sentence makes the quote interleaved, even when the span is short' {
        $Src = 'Developers answer that the evaluations they run today (see Table 3 overleaf) were never designed to support a licensing decision and say so in every filing they make to the regulator.'
        $Quote = 'Developers answer that the evaluations they run today were never designed to support a licensing decision and say so in every filing they make to the regulator!'
        $Out = & $script:Run $Src $Quote 'doc-insert-inside'
        $Out.R.Interleaved | Should -Be 1
        $Out.R.Snapped | Should -Be 0
        $Out.Stored | Should -Be @(
            'Developers answer that the evaluations they run today',
            'were never designed to support a licensing decision and say so in every filing they make to the regulator!')
    }

    It 'an elided quote with one interleaved segment is counted as interleaved, not snapped' {
        $Src = "Regulators in several countries have begun to ask for evaluation results before release.`nDevelopers answer that the evaluations they run`nTable 3 reports the share of respondents in each income group`ntoday were never designed to support a licensing decision.`n"
        $Quote = 'Regulators in several countries have begun to ask for evaluation results [...] Developers answer that the evaluations they run today were never designed to support a licensing decision.'
        $Out = & $script:Run $Src $Quote 'doc-elide-interleaved'
        $Out.R.Interleaved | Should -Be 1
        $Out.R.Snapped | Should -Be 0
        $Out.Stored | Should -Be @(
            'Regulators in several countries have begun to ask for evaluation results',
            'Developers answer that the evaluations they run',
            'today were never designed to support a licensing decision.')
    }

    It 'a word split by a hyphenated line break with other text after it cannot be stored, so the quote is dropped (t/389#20 I13, t/389#86)' {
        $Src = "Why has predicting downstream capabilities of fron- ijcnn55064.2022.9891914. URL http://dx.doi.org`ntier ai models with scale remained elusive?, 2024a. /10.1109/IJCNN55064.2022.9891914.`n"
        $Quote = 'Why has predicting downstream capabilities of frontier ai models with scale remained elusive?, 2024a.'
        # "frontier" is "fron-" on one line and "tier" on the next with another column's text between: neither
        # half is a word, so the model's word would be left out of what is stored. That is a left-out word.
        $Out = & $script:Run $Src $Quote 'doc-hyphen'
        $Out.R.Dropped | Should -Be 1
        $Out.Stored | Should -BeNullOrEmpty
        $Why = InModuleScope AITriad -Parameters @{ S = $Src; Q = $Quote } {
            param($S, $Q)
            $script:VerbatimDiag.Clear()
            $null = Resolve-VerbatimQuote -Source (Get-VerbatimSource -Text $S) -Quote $Q
            @($script:VerbatimDiag.ToArray())
        }
        $Why | Should -Contain 'unstored model word (interleaved)'
    }

    It 'drops a quote when the pieces that can be stored cover less than 0.9 of it (t/389#20)' {
        # A hyphenated break costs the quote its longest word, so what can be stored covers 38 of 53 letters.
        $Src = "The committee adopted interna- (see the annex for the full list of members)`ntionally recognised standards (2024).`n"
        $Quote = 'The committee adopted internationally recognised standards.'
        $Out = & $script:Run $Src $Quote 'doc-low-stored'
        $Out.R.Dropped | Should -Be 1
        $Out.Stored | Should -BeNullOrEmpty
    }

    It 'a repeated one-word line is document text, not a page header (t/389#20, S07)' {
        $Src = "Pretrained`nML libraries`nor packages`nembedded`nwith`nmalicious`npayloads`ncould`ncorrupt`ndispatch or`nmonitoring`nsystems at`nscale.`n`nPretrained`nmodels reused.`n`nMonitoring`ncosts rise.`n`nPretrained`nweights.`n`nmonitoring`ngaps.`n"
        $Quote = 'Pretrained ML libraries or packages embedded with malicious payloads could corrupt dispatch or monitoring systems at scale.'
        $Out = & $script:Run $Src $Quote 'doc-sidebar'
        $Out.R.Snapped | Should -Be 0
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be $Quote
    }

    It 'finds in-order sentences about 1,800 letters apart (t/389#20, D03)' {
        $Filler = (1..22 | ForEach-Object { "Paragraph $_ describes an unrelated survey question about household internet access and its wording." }) -join "`n"
        $Src = "Developers answer that the evaluations they run today were never designed for this.`n$Filler`nThey ask for a transition period of two full years before any licence is required.`n"
        $Quote = 'Developers answer that the evaluations they run today were never designed for this. They ask for a transition period of two full years before any licence is required.'
        $Out = & $script:Run $Src $Quote 'doc-far'
        $Out.R.Interleaved | Should -Be 1
        @($Out.Stored).Count | Should -Be 2
    }

    It 'matches across HTML tags and a spaced ellipsis; a bracket the model adds does not excuse a changed capital (t/389#20, #97)' {
        $Src = 'As the report says, <figcaption><b>AI Danger:</b> Lazy overreliance on AI. Go hybrid instead.</figcaption> However, more capable models may come with greater risk. Other text here. In short, future models may pose catastrophic risks as capabilities improve.'
        $Out = & $script:Run $Src 'AI Danger: Lazy overreliance on AI. Go hybrid instead.' 'doc-html'
        $Out.R.Dropped | Should -Be 0
        # A spaced ellipsis is an elision mark: the quote is two segments, and the mark is not stored. A bracketed
        # letter is read as the letter, so "[f]uture" is the source's "future".
        $Out2 = & $script:Run $Src 'However, more capable models may come with greater risk. . . . [f]uture models may pose catastrophic risks as capabilities improve.' 'doc-spaced'
        $Out2.R.Dropped | Should -Be 0
        @($Out2.Stored).Count | Should -Be 2
        ($Out2.Stored -join '|') | Should -Not -Match '\. \. \.'
        # The model writes "[F]uture" where the source has "future": the capital is the model's change, and its own
        # bracket does not excuse it (CL t/389#97). The second segment fails, and the first alone is not 0.9 of the quote.
        $Out3 = & $script:Run $Src 'However, more capable models may come with greater risk. . . . [F]uture models may pose catastrophic risks as capabilities improve.' 'doc-spaced-capital'
        $Out3.R.Dropped | Should -Be 1
    }

    It 'a label and the chart values printed on their own lines after it are not a passage (p/70#93, sample 5 D18)' {
        # The source prints them in this order, so the words match exactly. It is still a label and two
        # cells, not a sentence.
        $Label = 'Skills gaps in the labour market'
        $Src = "ECONOMY GLOBAL`n`n$Label`n`n72%`n`n63%`n`n47%`n`n46%`n`nGrowing`n`nMore text about the survey of employers.`n"
        $Out = & $script:Run $Src "$Label 72% 63%" 'doc-chart-label'
        $Out.R.Dropped | Should -Be 1
        $Out.Stored | Should -BeNullOrEmpty
    }

    It 'the chart-label rule holds with CRLF line ends, as the corpus snapshots have (p/70#93)' {
        $Label = 'Skills gaps in the labour market'
        $Src = "ECONOMY GLOBAL`r`n`r`n$Label`r`n`r`n72%`r`n`r`n63%`r`n`r`n47%`r`n`r`n46%`r`n`r`nGrowing`r`n`r`nMore text about the survey of employers.`r`n"
        $Out = & $script:Run $Src "$Label 72% 63%" 'doc-chart-label-crlf'
        $Out.R.Dropped | Should -Be 1
        $Out.Stored | Should -BeNullOrEmpty
    }

    It 'a label and its one value on the next line are kept whole: the figure is never cut out (t/389#40 (1), F02)' {
        $Src = "Risks students report`r`n`r`nGetting biased results`r`n`r`n32%`r`n`r`nGetting inaccurate results`r`n`r`n51%`r`n`r`nMore text about the survey of students.`r`n"
        $Out = & $script:Run $Src 'Getting biased results (32%)' 'doc-label-value'
        $Out.R.Dropped | Should -Be 0
        $Out.R.Snapped | Should -Be 0
        $Out.R.Interleaved | Should -Be 0
        $Out.Stored | Should -Be 'Getting biased results (32%)'
    }

    It 'prose that ends with its figure on a line of its own is kept whole, figure included (t/389#40 (1))' {
        $Prose = 'Employers surveyed expect that skills gaps in the labour market will hinder their transformation over the next five years'
        $Src = "Some other text about the survey.`n`n$Prose`n`n63%`n`nMore text about the survey of employers.`n"
        $Out = & $script:Run $Src "$Prose 63%" 'doc-prose-figure'
        $Out.R.Dropped | Should -Be 0
        $Out.R.Interleaved | Should -Be 0
        $Out.Stored | Should -Be "$Prose 63%"
    }

    It 'quote text that goes on after a figure line is a chart row, not a passage (t/389#40 (1), F06)' {
        $Src = "Labour-market churn`r`n`r`nFive-year structural labour-force churn`r`n`r`n97%`r`n`r`nGlobal 39%`r`n`r`nSkill disruption`r`n`r`nMore text about the survey of employers.`r`n"
        $Out = & $script:Run $Src 'Five-year structural labour-force churn 97% Global 39%' 'doc-chart-row'
        $Out.R.Dropped | Should -Be 1
        $Out.Stored | Should -BeNullOrEmpty
    }

    It 'a page number between two lines of the quote is not matched and not stored: the quote is kept as written, one piece (t/389#40 (2), F01)' {
        $Src = "Lermen, Simon, Charlie Rogers-Smith, and Jeffrey Ladish (Oct. 2023). LoRA Fine-Tuning`r`nEfficiently Undoes Safety Training in Llama 2-Chat 70B. arXiv. DOI: 10.48550/arXi`r`n`r`n91`r`n`r`n$([char]12)v.2310.20624. URL: http://arxiv.org/abs/2310.20624 (visited on 01/13/2024).`r`n"
        $Quote = 'Lermen, Simon, Charlie Rogers-Smith, and Jeffrey Ladish (Oct. 2023). LoRA Fine-Tuning Efficiently Undoes Safety Training in Llama 2-Chat 70B. arXiv. DOI: 10.48550/arXi v.2310.20624.'
        $Out = & $script:Run $Src $Quote 'doc-page-number-marker'
        $Out.R.Dropped | Should -Be 0
        $Out.R.Interleaved | Should -Be 0
        $Out.Stored | Should -Be $Quote
        "$($Out.Stored)" | Should -Not -Match '91'
    }

    It 'an elided quote whose segments are close together in the source is kept as its segments (t/389#40 (4))' {
        $A = 'Developers answer that the evaluations they run today were never designed for licensing.'
        $B = 'Auditors therefore ask for access to the weights and to the training data.'
        $Src = "$A A short sentence sits between the two in the source. $B`n"
        $Out = & $script:Run $Src "$A [...] $B" 'doc-elision-near'
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be @($A, $B)
    }

    It 'an elided quote that joins text more than 1,000 letters apart is dropped (t/389#40 (4), F07)' {
        $A = 'Developers answer that the evaluations they run today were never designed for licensing.'
        $B = 'Auditors therefore ask for access to the weights and to the training data.'
        $Filler = (1..40 | ForEach-Object { "Unrelated sentence number $_ about some other matter entirely." }) -join ' '
        $Src = "$A $Filler $B`n"
        $Out = & $script:Run $Src "$A [...] $B" 'doc-elision-far'
        $Out.R.Dropped | Should -Be 1
        $Out.Stored | Should -BeNullOrEmpty
    }

    It 'a list numeral on a line of its own is a word of the quote, not a chart value (t/389#42, G05)' {
        $Src = "We recommend that you:`r`n`r`n1.`r`n`r`nInventory AI assets across your organization. You cannot govern what you do not know.`r`n`r`n2.`r`n`r`nAssign an owner for each system.`r`n"
        $Quote = 'We recommend that you: 1. Inventory AI assets across your organization. You cannot govern what you do not know.'
        $Out = & $script:Run $Src $Quote 'doc-list-numeral'
        $Out.R.Dropped | Should -Be 0
        $Out.R.Interleaved | Should -Be 0
        $Out.Stored | Should -Be $Quote
    }

    It 'one page number between two sentences of an elided quote is still running prose; a chart is not (t/389#47 (1))' {
        $A = 'Developers answer that the evaluations they run today were never designed for licensing.'
        $B = 'Auditors therefore ask for access to the weights and to the training data.'
        $Prose = 'A full line of running prose that carries on over the page break without ending its sentence in'
        # One bare page number between prose lines: kept.
        $One = & $script:Run "$A $Prose`r`n`r`n17`r`n`r`nthe next page, where the paragraph goes on for a while. $B`r`n" "$A [...] $B" 'doc-elision-page-number'
        $One.R.Dropped | Should -Be 0
        $One.Stored | Should -Be @($A, $B)
        # Two numbers-only lines, or a value that is not a bare number: a chart.
        (& $script:Run "$A`r`n`r`n64%`r`n`r`n39%`r`n`r`nSome text between the two.`r`n$B`r`n" "$A [...] $B" 'doc-elision-two-numbers').R.Dropped | Should -Be 1
        (& $script:Run "$A $Prose`r`n`r`n64%`r`n`r`nthe next page. $B`r`n" "$A [...] $B" 'doc-elision-percent').R.Dropped | Should -Be 1
        # Two footnote markers on one line inside a sentence are still one numbers-only line of bare numbers (J10).
        (& $script:Run "$A It was documented in an election where generative AI`r`n`r`n5 5`r`n`r`nrobocalls aimed to discourage voters. $B`r`n" "$A [...] $B" 'doc-elision-footnote-markers').R.Dropped | Should -Be 0
    }

    It 'a page number with the running header beside it is one page boundary, not a chart (t/389#47, H06)' {
        $A = 'A significant amount of recent work has focused on the AI alignment problem, broadly defined.'
        $B = 'Broadly, our proposal can be thought of as contributing to better alignment with law and policy.'
        $Head = 'Foundation Models and Fair Use'
        $Body = (1..3 | ForEach-Object { "Text of page $_ that runs on for a full line of ordinary prose here.`r`n`r`n$_`r`n`r`n$Head`r`n`r`nA PREPRINT`r`n`r`n" }) -join ''
        $Src = $Body + "$A Hendrycks et al. provide a survey of the unsolved challenges that remain in AI`r`n`r`n27`r`n`r`n$Head`r`n`r`nA PREPRINT`r`n`r`nSafety, including alignment. $B`r`n"
        $Out = & $script:Run $Src "$A [...] $B" 'doc-elision-running-header'
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be @($A, $B)
    }

    It 'a doubly damaged quote mark at the end of the model''s quote is a quote mark, not a letter (t/389#50, i406)' {
        $Src = "I am excited about the mundane tasks being automated`r`n`r`nby AI.$([char]0x00F6)`r`n`r`nMore text follows here.`r`n"
        $Quote = "I am excited about the mundane tasks being automated by AI.$([char]0x00C3)$([char]0x00B6)"
        $Out = & $script:Run $Src $Quote 'doc-double-mojibake'
        $Out.R.Dropped | Should -Be 0
    }

    It 'the quote''s last word printed after a footnote in mid-sentence is found; the quote is stored as written (t/389#52 (1))' {
        $Body = 'This Article expands on the debate as AI entities become an even more integral part of our commercial'
        $Note = '25. For more on this Act, see Section IV.C.3 of the earlier discussion.'
        $Src = "$Body`r`n`r`n$Note`r`n`r`nlives.26 Thus, the solution is a new framework.`r`n"
        $Out = & $script:Run $Src "$Body lives." 'doc-footnote-between'
        $Out.R.Dropped | Should -Be 0
        $Out.R.Interleaved | Should -Be 0
        $Out.Stored | Should -Be "$Body lives."
        # Not when the text between is long (over 500 letters), or does not start with a footnote number.
        $Long = '25. ' + (('A long footnote sentence that goes on about other cases and statutes. ' * 10).Trim())
        (& $script:Run "$Body`r`n`r`n$Long`r`n`r`nlives.26 Thus.`r`n" "$Body lives." 'doc-footnote-long').R.Dropped | Should -Be 1
        (& $script:Run "$Body`r`n`r`nSome other paragraph of the text.`r`n`r`nlives.26 Thus.`r`n" "$Body lives." 'doc-not-footnote').R.Dropped | Should -Be 1
    }

    It 'a one-piece snapped quote must be the model''s words: a left-out word or a damaged source word fails (t/389#54 (2), #56 (3))' {
        $Src = "Taking note of this trend, Meta CEO Mark Zuckerberg expects that a lot of the code`r`nin apps will be built by AI in 2025, as reported.`r`n"
        # The model left out "Meta CEO" and marked nothing.
        (& $script:Run $Src 'Taking note of this trend, Mark Zuckerberg expects that a lot of the code in apps will be built by AI in 2025' 'doc-snap-deletion').R.Dropped | Should -Be 1
        # The model's words are the source's; only the line break differs: stored (the words match exactly).
        $Same = & $script:Run $Src 'Taking note of this trend, Meta CEO Mark Zuckerberg expects that a lot of the code in apps will be built by AI in 2025' 'doc-snap-same-words'
        $Same.R.Dropped | Should -Be 0
        # A word damaged in the source ("bilt"): not stored as the misspelling, and not replaced by the model's.
        $Bad = $Src.Replace('built', 'bilt')
        (& $script:Run $Bad 'Taking note of this trend, Meta CEO Mark Zuckerberg expects that a lot of the code in apps will be built by AI in 2025' 'doc-snap-damaged-word').R.Dropped | Should -Be 1
    }

    It 'footnote references glued inside a passage come out of the stored piece; digits the model wrote stay (t/389#56 (1))' {
        $Src = "Developers warn of serious harms.12 Regulators have begun to ask for the evaluation results,7 and auditors`r`nwant access to the weights by 2027.`r`n"
        $Refs = & $script:Run $Src 'Developers warn of serious harms. Regulators have begun to ask for the evaluation results, and auditors want access to the weights by 2027' 'doc-snap-glued-refs'
        $Refs.R.Dropped | Should -Be 0
        $Refs.Stored | Should -Be 'Developers warn of serious harms. Regulators have begun to ask for the evaluation results, and auditors want access to the weights by 2027'
        # The model copied the reference "12" into its quote: that one stays, the other still comes out.
        $Kept = & $script:Run $Src 'Developers warn of serious harms.12 Regulators have begun to ask for the evaluation results, and auditors want access to the weights by 2027' 'doc-snap-kept-ref'
        $Kept.R.Dropped | Should -Be 0
        "$($Kept.Stored)" | Should -Match 'harms\.12 Regulators'
        "$($Kept.Stored)" | Should -Not -Match 'results,7'
    }

    It 'digits-only extra text is a reference wherever it sits; a year and digits the model wrote are not (t/389#61 (1))' {
        $Quote = 'This is a practical problem rather than a fundamental issue. AI unpredictability does not undermine liability, and Aquilian liability performs a two-fold function once the model has been trained.'
        $Src = "This is a practical problem rather than a fundamental issue. 252 AI unpredictability does not undermine liability, and Aquilian liability18-performs a two-fold function once the model has been trained [8]. By monitoring it.`r`n"
        $Out = & $script:Run $Src $Quote 'doc-ref-anywhere'
        $Out.R.Dropped | Should -Be 0
        "$($Out.Stored)" | Should -Not -Match '252|18|\[8\]'
        # A four-digit number is not a reference: the source has a year the quote lacks, so a word is left out.
        $Src2 = "Regulators have begun to ask for the evaluation results in 2024 and auditors want access to the weights of the model.`r`n"
        (& $script:Run $Src2 'Regulators have begun to ask for the evaluation results in and auditors want access to the weights of the model.' 'doc-year-not-ref').R.Dropped | Should -Be 1
    }

    It 'extra text on lines of its own splits the piece: stored as two pieces, the stray line is not stored (t/389#61 (2))' {
        $A = 'I suggest that a much faster rate of sustained annual growth'
        $B = 'may be possible once these systems are widely deployed across the economy.'
        $Src = "Earlier text. $A`r`nContents`r`n$B More text.`r`n"
        $Out = & $script:Run $Src "$A $B" 'doc-extra-line'
        $Out.R.Dropped | Should -Be 0
        $Out.R.Interleaved | Should -Be 1
        $Out.Stored | Should -Be @($A, $B)
        # Chart cells on lines of their own inside the passage.
        $Src2 = "Earlier text. $A`r`n51`r`n33`r`n15`r`n$B More text.`r`n"
        $Cells = & $script:Run $Src2 "$A $B" 'doc-extra-cells'
        $Cells.R.Dropped | Should -Be 0
        # The cells are digits only, so they are references under (1): taken out, and the passage stays one piece.
        "$($Cells.Stored)" | Should -Match 'annual growth\s+may be possible'
        "$($Cells.Stored)" | Should -Not -Match '\d'
        # The same word inside a line of the passage's own prose is a word the model left out.
        (& $script:Run "Earlier text. $A Contents $B More text.`r`n" "$A $B" 'doc-extra-inline').R.Dropped | Should -Be 1
    }

    It 'mojibake in the model''s own quote is folded, and a converter symbol in the source is blanked (t/389#61 (3))' {
        $Src = "Students fear being left behind if they don't use AI tools in their studies, and the firm would comply with DMCA $([char]0x00BA)1202 in its strictest form.`r`n"
        # The model's quote carries a doubly damaged apostrophe: a-circumflex, euro sign, trade mark sign.
        $Quote = "Students fear being left behind if they don$([char]0x00E2)$([char]0x20AC)$([char]0x2122)t use AI tools in their studies, and the firm would comply with DMCA 1202 in its strictest form."
        $Out = & $script:Run $Src $Quote 'doc-quote-mojibake'
        $Out.R.Dropped | Should -Be 0
    }

    It 'the a-acute that is a no-break space, between two letters, matches as a space; the model''s words are stored (t/389#63 (1), #64 (3))' {
        $Nb = [string][char]0x00E1
        $Src = "Evaluators describe a${Nb}pattern termed sandbagging that has been observed in several of the recent model evaluations.`r`n"
        $Out = & $script:Run $Src 'Evaluators describe a pattern termed sandbagging that has been observed in several of the recent model evaluations.' 'doc-nbsp-between'
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be 'Evaluators describe a pattern termed sandbagging that has been observed in several of the recent model evaluations.'
        # A real a-acute that the model also wrote is a letter of the word and must match as one.
        $Src2 = "The report from Panam${Nb}city describes how regulators have begun to ask for the evaluation results of each lab.`r`n"
        (& $script:Run $Src2 "The report from Panam${Nb}city describes how regulators have begun to ask for the evaluation results of each lab." 'doc-real-a-acute').R.Dropped | Should -Be 0
    }

    It 'a source word that lost a ligature fails, and is named as its own class (t/389#63 (2))' {
        $Src = "A central barrier to e?ective AI agent security monitoring is doctrinal, and the reporting ?elds are not standardized across regimes.`r`n"
        $Quote = 'A central barrier to effective AI agent security monitoring is doctrinal, and the reporting fields are not standardized across regimes.'
        $Diag = InModuleScope AITriad -Parameters @{ S = $Src; Q = $Quote } {
            param($S, $Q)
            $script:VerbatimDiag.Clear()
            $R = Resolve-VerbatimQuote -Source (Get-VerbatimSource -Text $S) -Quote $Q
            [pscustomobject]@{ Decision = $R.Decision; Diag = @($script:VerbatimDiag.ToArray()) }
        }
        $Diag.Decision | Should -Be 'dropped'
        $Diag.Diag | Should -Contain 'word differs: lost ligature (one piece)'
    }

    It 'the quote''s first word before a reference is part of the passage (t/389#63, edge-word check)' {
        $Src = "D. Causation`r`n`r`nCausation 344 poses a significant challenge in applying tort law to harm caused by AI agents. 345 This difficulty is pronounced.`r`n"
        $Out = & $script:Run $Src 'Causation poses a significant challenge in applying tort law to harm caused by AI agents.' 'doc-head-across-ref'
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be 'Causation poses a significant challenge in applying tort law to harm caused by AI agents.'
    }

    It 'a ligature character the converter kept matches the quote''s letters (NFKC on the source, t/389#64 (1))' {
        $Fi = [string][char]0xFB01; $Ff = [string][char]0xFB00
        $Src = "The o${Ff}icial report found that arti${Fi}cial systems were classi${Fi}ed by e${Ff}ect, and that the ${Fi}rst ${Fi}ndings were con${Fi}rmed.`r`n"
        $Quote = 'The official report found that artificial systems were classified by effect, and that the first findings were confirmed.'
        $Out = & $script:Run $Src $Quote 'doc-nfkc'
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be $Quote
        # The map from the folded letters back to the text: a piece that starts on a folded word starts at that word.
        $At = InModuleScope AITriad -Parameters @{ S = $Src } {
            param($S)
            $Source = Get-VerbatimSource -Text $S
            $P = $Source.Chars.IndexOf('firstfindings', [System.StringComparison]::Ordinal)
            @{ Start = (Get-VerbatimTextOffset -Source $Source -Position $P); Next = (Get-VerbatimTextOffset -Source $Source -Position ($P + 5)) }
        }
        $Src.Substring($At.Start, 4) | Should -Be "${Fi}rst"
        $Src.Substring($At.Next, 7) | Should -Be "${Fi}ndings"
    }

    It 'a space is never deleted: a source space inside a word of the quote fails it (t/389#64 (2))' {
        $Fi = [string][char]0xFB01
        $Src = "Evaluators say that arti ${Fi} cial systems were tested by the lab before the release of the model to the public.`r`n"
        $Quote = 'Evaluators say that artificial systems were tested by the lab before the release of the model to the public.'
        $Diag = InModuleScope AITriad -Parameters @{ S = $Src; Q = $Quote } {
            param($S, $Q)
            $script:VerbatimDiag.Clear()
            $R = Resolve-VerbatimQuote -Source (Get-VerbatimSource -Text $S) -Quote $Q
            [pscustomobject]@{ Decision = $R.Decision; Diag = @($script:VerbatimDiag.ToArray()) }
        }
        $Diag.Decision | Should -Be 'dropped'
        $Diag.Diag | Should -Contain 'source splits a word (one piece)'
        # White-space runs count as one space, and a word broken over a line end with a hyphen is one word.
        $Src2 = "Evaluators say that   artificial systems were`r`ntested by the lab before the re-`r`nlease of the model to the public.`r`n"
        $Out = & $script:Run $Src2 $Quote 'doc-space-runs'
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be $Quote
        # The padding left by a repaired mojibake mark is not a space of the source: "EU's" with a damaged apostrophe is one word.
        $Apos = [string][char]0x393 + [char]0xC7 + [char]0xD6
        $Src4 = "Regulators range from the EU${Apos}s precautionary approach to the lighter rules that other states have adopted.`r`n"
        (& $script:Run $Src4 'Regulators range from the EUs precautionary approach to the lighter rules that other states have adopted.' 'doc-mojibake-padding').R.Dropped | Should -Be 0
        # A hyphen where the source has a space is not a deleted space.
        $Src3 = "Evaluators say that the long term effects were tested by the lab before the release of the model.`r`n"
        (& $script:Run $Src3 'Evaluators say that the long-term effects were tested by the lab before the release of the model.' 'doc-hyphen-for-space').R.Dropped | Should -Be 0
    }

    It 'a hyphen, one space and a lower-case letter in the source is a flattened line-end break; a capital after it is not (t/994)' {
        $Quote = 'Evaluators say that intrinsically safe systems were tested by the lab before the release of the model.'
        $Src = "Evaluators say that in- trinsically safe systems were tested by the lab before the release of the model.`r`n"
        $Out = & $script:Run $Src $Quote 'doc-hyphen-space'
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be $Quote
        # Two spaces, or a capital after the gap, is not a break: the glued quote is still dropped.
        $Src2 = "Evaluators say that in-  trinsically safe systems were tested by the lab before the release of the model.`r`n"
        (& $script:Run $Src2 $Quote 'doc-hyphen-two-spaces').R.Dropped | Should -Be 1
        $Src3 = "Evaluators say that in- Trinsically safe systems were tested by the lab before the release of the model.`r`n"
        (& $script:Run $Src3 $Quote 'doc-hyphen-space-capital').R.Dropped | Should -Be 1
        # A spaced dash ('word - lower') is a dash between words, not a hyphen break: the pattern is anchored to the gap's start (Quality p/43#212).
        $Src4 = "Evaluators say that in - trinsically safe systems were tested by the lab before the release of the model.`r`n"
        (& $script:Run $Src4 $Quote 'doc-spaced-dash').R.Dropped | Should -Be 1
    }

    It 'source words printed with no space between them: stored as the model wrote them, and counted (t/389#64 (2))' {
        $Src = 'costs should rise only when inputs are difficult to assess, or when morecomputeisavailable. Toachievethis, weintroduce a method.'
        $Quote = 'or when more compute is available. To achieve this, we introduce a method.'
        $Got = InModuleScope AITriad -Parameters @{ S = $Src; Q = $Quote } {
            param($S, $Q)
            $script:VerbatimDiag.Clear()
            $R = Resolve-VerbatimQuote -Source (Get-VerbatimSource -Text $S) -Quote $Q
            $Kept = [pscustomobject]@{ Decision = $R.Decision; Texts = @($R.Texts); Diag = @($script:VerbatimDiag.ToArray()) }
            $script:VerbatimNoSpaceDeletion = 'both'
            try { $Strict = (Resolve-VerbatimQuote -Source (Get-VerbatimSource -Text $S) -Quote $Q).Decision } finally { $script:VerbatimNoSpaceDeletion = 'source' }
            [pscustomobject]@{ Kept = $Kept; Strict = $Strict }
        }
        $Got.Kept.Decision | Should -Be 'snapped'
        $Got.Kept.Texts | Should -Be @($Quote)
        $Got.Kept.Diag | Should -Contain 'source glues words, stored'
        $Got.Strict | Should -Be 'dropped' -Because 'the switch set to both fails glued source words too'
    }

    It 'the a-acute no-break space at a word''s start or end matches as a space, but not at the quote''s own start or end (t/389#67 (1))' {
        $Nb = [string][char]0x00E1
        $Rest = 'termed sandbagging that has been observed in several of the recent model evaluations'
        $Quote = "Evaluators describe a pattern $Rest."
        # word start (after a space), and word end (before a line end)
        (& $script:Run "Evaluators describe a ${Nb}pattern $Rest.`r`n" $Quote 'doc-nbsp-word-start').Stored | Should -Be $Quote
        (& $script:Run "Evaluators describe a${Nb}`r`npattern $Rest.`r`n" $Quote 'doc-nbsp-word-end').Stored | Should -Be $Quote
        # the quote's own start and end: the quote has no space there, so the character still fails it
        # (before a capital the character has been blanked as a space since t/389#20, so the case is a lowercase word)
        (& $script:Run "They say that ${Nb}evaluators describe a pattern $Rest.`r`n" "evaluators describe a pattern $Rest." 'doc-nbsp-quote-start').R.Dropped | Should -Be 1
        (& $script:Run "Evaluators describe a pattern $Rest${Nb} and more.`r`n" "Evaluators describe a pattern $Rest" 'doc-nbsp-quote-end').R.Dropped | Should -Be 1
        # a real a-acute the model wrote stays a letter
        $Src = "The report from Panam${Nb} describes how regulators have begun to ask for the evaluation results of each lab.`r`n"
        (& $script:Run $Src "The report from Panam${Nb} describes how regulators have begun to ask for the evaluation results of each lab." 'doc-real-a-acute-end').R.Dropped | Should -Be 0
        (& $script:Run $Src 'The report from Panam describes how regulators have begun to ask for the evaluation results of each lab.' 'doc-a-acute-not-written').Stored |
            Should -Be 'The report from Panam describes how regulators have begun to ask for the evaluation results of each lab.' -Because 'at a word end the character reads as the converter''s space'
    }

    It 'pieces of an interleaved quote are stored as the model''s words, cut at the pieces (t/389#64 (3))' {
        InModuleScope AITriad {
            $Q = 'The lab said: "we tested it (twice)," and then released the $5 model. Nobody objected.'
            $L = (ConvertTo-EvidenceKey -Quote $Q) -replace ' ', ''
            $A = $L.IndexOf('andthen'); $B = $L.IndexOf('nobody')
            Get-VerbatimQuoteCut -Quote $Q -QuoteLetters $L -From 0 -To $A | Should -Be 'The lab said: "we tested it (twice),"'
            Get-VerbatimQuoteCut -Quote $Q -QuoteLetters $L -From $A -To $B | Should -Be 'and then released the $5 model.'
            Get-VerbatimQuoteCut -Quote $Q -QuoteLetters $L -From $L.IndexOf('5model') -To $B | Should -Be '$5 model.'
            Get-VerbatimQuoteCut -Quote $Q -QuoteLetters $L -From $B -To $L.Length | Should -Be 'Nobody objected.'
            Get-VerbatimQuoteCut -Quote $Q -QuoteLetters $L -From -1 -To 5 | Should -BeNullOrEmpty
        }
    }

    Context 'case (CL t/389#70, #72): matching lower-cases both sides, so a case-only difference is judged apart' {
        BeforeAll {
            $script:Decide = {
                param($Src, $Quote)
                InModuleScope AITriad -Parameters @{ S = $Src; Q = $Quote } {
                    param($S, $Q)
                    $script:VerbatimDiag.Clear()
                    $R = Resolve-VerbatimQuote -Source (Get-VerbatimSource -Text $S) -Quote $Q
                    [pscustomobject]@{ Decision = $R.Decision; Texts = @($R.Texts); Diag = @($script:VerbatimDiag.ToArray()) }
                }
            }
            $script:CaseSrc = "In the report, our internal leak rate was measured by the lab before the release of the model.`r`n`r`nINTRODUCTION TO THE METHOD`r`n`r`nThe method rests on three assumptions about the evaluation. A model is tested twice.`r`n"
        }

        It 'the first letter of the quote may differ in case, in a quote kept as written' {
            $R = & $script:Decide $script:CaseSrc 'Our internal leak rate was measured by the lab before the release of the model.'
            $R.Decision | Should -Be 'exact'
            $R.Diag | Should -Contain 'case: first letter of the quote, permitted'
        }

        It 'a case difference anywhere else fails a quote kept as written' {
            $R = & $script:Decide $script:CaseSrc 'our Internal leak rate was measured by the lab before the release of the model.'
            $R.Decision | Should -Be 'dropped'
            $R.Diag | Should -Contain 'case differs (as written)'
            $R.Diag | Should -Contain 'case word: internal | Internal'
        }

        It 'a source word in capitals may be written in any capitalisation; lower case and others are counted apart' {
            $Lower = & $script:Decide $script:CaseSrc 'introduction to the method'
            $Lower.Decision | Should -Be 'exact'
            $Lower.Diag | Should -Contain 'case: capitals in the source, lower case in the quote, permitted'
            $Title = & $script:Decide $script:CaseSrc 'Introduction to the Method'
            $Title.Decision | Should -Be 'exact'
            $Title.Diag | Should -Contain 'case: capitals in the source, other capitalisation in the quote, permitted'
        }

        It 'a one-letter source word in capitals does not permit a lower-case letter' {
            $R = & $script:Decide $script:CaseSrc 'The method rests on three assumptions about the evaluation. a model is tested twice.'
            $R.Decision | Should -Be 'dropped'
        }

        It 'the same quote with the source''s case has nothing to report' {
            $R = & $script:Decide $script:CaseSrc 'our internal leak rate was measured by the lab before the release of the model.'
            $R.Decision | Should -Be 'exact'
            @($R.Diag | Where-Object { $_ -match '^case' }).Count | Should -Be 0
        }

        It 'only the first segment of an elided quote begins the quote; the model''s own bracket does not excuse a changed capital' {
            $R = & $script:Decide $script:CaseSrc 'Our internal leak rate was measured by the lab [...] A Model is tested twice.'
            $R.Decision | Should -Be 'dropped' -Because 'the second segment has a capital the source lacks'
            $B = & $script:Decide $script:CaseSrc 'Our internal leak rate was measured by the lab [...] [t]he method rests on three assumptions about the evaluation.'
            $B.Decision | Should -Be 'dropped' -Because 'the source has "The"; a bracket the model added does not excuse the lower case (CL t/389#97)'
            $B.Diag | Should -Contain 'case differs at the start of a later segment or piece'
            # The same segment with the source's capital is kept.
            (& $script:Decide $script:CaseSrc 'Our internal leak rate was measured by the lab [...] The method rests on three assumptions about the evaluation.').Decision | Should -Not -Be 'dropped'
        }

        It 'the rule holds for a stored snap: a line break mends, a changed capital fails' {
            $Src = "Evaluators say that the systems were tested`r`nby the lab before the release of the model to the public.`r`n"
            (& $script:Decide $Src 'Evaluators say that the systems were tested by the lab before the release of the model to the public.').Decision | Should -Be 'exact'
            $Src2 = "Evaluators say that the sys-`r`ntems were tested by the lab before the release of the model to the public.`r`n"
            (& $script:Decide $Src2 'evaluators say that the systems were tested by the lab before the release of the model to the public.').Decision | Should -Be 'snapped'
            $R = & $script:Decide $Src2 'Evaluators say that the Systems were tested by the lab before the release of the model to the public.'
            $R.Decision | Should -Be 'dropped'
            $R.Diag | Should -Contain 'case differs (one piece)'
        }
    }

    Context 'CL t/389#74: extra lines with the model''s own digits, glued sidebar words, numeral lists, case on every path' {
        BeforeAll {
            $script:Decide74 = {
                param($Src, $Quote)
                InModuleScope AITriad -Parameters @{ S = $Src; Q = $Quote } {
                    param($S, $Q)
                    $script:VerbatimDiag.Clear()
                    $R = Resolve-VerbatimQuote -Source (Get-VerbatimSource -Text $S) -Quote $Q
                    [pscustomobject]@{ Decision = $R.Decision; Texts = @($R.Texts); Diag = @($script:VerbatimDiag.ToArray()) }
                }
            }
        }

        It 'the source has a segment only when a run of 12 of its letters is in the snapshot (Test-VerbatimRunInSource, CL t/389#103, #110)' {
            $Src = "Regulators have begun to ask for evaluation results before release.`n`nMuch later in the document, auditors adopted the standard.`n"
            $Run = { param($S, $Seg) InModuleScope AITriad -Parameters @{ S = $S; Seg = $Seg } { param($S, $Seg) Test-VerbatimRunInSource -Source (Get-VerbatimSource -Text $S) -Segment $Seg } }
            # 'evaluationresults' is 17 letters of the source, in a segment that otherwise is not there.
            & $Run $Src 'Nobody disputed the evaluation results at the hearing' | Should -BeTrue
            # The run may be anywhere in the snapshot, not near the rest of the quote.
            & $Run $Src 'Everyone agreed that they adopted the standard gladly' | Should -BeTrue
            # Eleven letters of the source ('thestandard') and no twelve: the source does not have it.
            & $Run $Src 'Nobody at all objected to the standard' | Should -BeFalse
            # A segment shorter than twelve letters has no run to find, even when it is in the source whole.
            & $Run $Src 'the standard' | Should -BeFalse
            # Case, punctuation and white space are not part of a run.
            & $Run $Src 'EVALUATION, results!' | Should -BeTrue
        }

        It 'a piece whose spaces and case cannot be checked is dropped, not stored (CL p/70#193)' {
            # The source breaks a word over a line end, so the quote is not exact and goes through the piece
            # walk. The two readings of a piece never disagree in practice (no corpus quote takes this
            # branch), so the disagreement is forced here by a mocked gap reading.
            $Src = "Regulators in several countries have begun to ask for evalu-`nation results before a model is released to the public.`n"
            $Quote = 'Regulators in several countries have begun to ask for evaluation results before a model is released to the public.'
            $Normal = & $script:Decide74 $Src $Quote
            $Normal.Decision | Should -Be 'snapped'
            $Forced = InModuleScope AITriad -Parameters @{ S = $Src; Q = $Quote } {
                param($S, $Q)
                Mock Get-VerbatimWordGap { [pscustomobject]@{ Letters = 'not the same letters'; Cased = 'not the same letters'; Any = [bool[]]::new(21); Space = [bool[]]::new(21) } }
                $script:VerbatimDiag.Clear()
                $R = Resolve-VerbatimQuote -Source (Get-VerbatimSource -Text $S) -Quote $Q
                [pscustomobject]@{ Decision = $R.Decision; Texts = @($R.Texts); Diag = @($script:VerbatimDiag.ToArray()) }
            }
            $Forced.Decision | Should -Be 'dropped'
            @($Forced.Texts).Count | Should -Be 0
            $Forced.Diag | Should -Contain 'space check not run: letters differ between the two readings'
            $Forced.Diag | Should -Contain 'space and case not checked (one piece)'
        }

        It 'a modifier letter for an apostrophe or a quote mark matches the mark; the stored text keeps the model''s characters (CL p/70#178)' {
            $Mod = [string][char]0x02BC; $ModQuote = [string][char]0x02EE
            $Class = 'modifier letter matched as its mark (U+02BC, U+02EE)'
            $Plain = "Assess how a company's computing resources are governed across its business units and report the gaps."
            $WithMod = $Plain.Replace("'", $Mod)
            # The PDF's text has the modifier letter; the model wrote an apostrophe.
            $A = & $script:Decide74 "$WithMod`n" $Plain
            $A.Decision | Should -Not -Be 'dropped'
            ($A.Texts -join ' ') | Should -BeExactly $Plain
            $A.Diag | Should -Contain $Class
            # Both have the modifier letter (a quote restored from the same snapshot): stored as written.
            $B = & $script:Decide74 "$WithMod`n" $WithMod
            $B.Decision | Should -Not -Be 'dropped'
            ($B.Texts -join ' ') | Should -BeExactly $WithMod
            $B.Diag | Should -Contain $Class
            # The model wrote the modifier letter and the source has an apostrophe: kept, and not rewritten.
            $C = & $script:Decide74 "$Plain`n" $WithMod
            $C.Decision | Should -Not -Be 'dropped'
            ($C.Texts -join ' ') | Should -BeExactly $WithMod
            $C.Diag | Should -Contain $Class
            # The double-quote form, around a quoted phrase.
            $SrcQ = "The auditors called the result a ${ModQuote}material weakness${ModQuote} in the controls over model release decisions.`n"
            $D = & $script:Decide74 $SrcQ 'The auditors called the result a "material weakness" in the controls over model release decisions.'
            $D.Decision | Should -Not -Be 'dropped'
            $D.Diag | Should -Contain $Class
            # Neither side has one: the class is not counted.
            $E = & $script:Decide74 "$Plain`n" $Plain
            $E.Decision | Should -Be 'exact'
            $E.Diag | Should -Not -Contain $Class
            # It is one mark for its equal, not a wildcard: a different word still fails.
            $F = & $script:Decide74 "$WithMod`n" ($Plain.Replace("company's", "companies"))
            $F.Decision | Should -Be 'dropped'
        }

        # t/695: the copy made for storing keeps a modifier letter (a letter), the matching copy has the mark (not a
        # letter). The stored-letter index used to run one ahead per such character, so a quote stored as pieces was cut
        # in the wrong place. CL found it by reading (p/70#189); Quality asked for a test that reaches this path (#2).
        It 'a quote with a modifier letter stored as pieces is cut in the right place (t/695)' {
            $Mod = [string][char]0x02BC
            $Src = "A company${Mod}s computing resources are governed across its business units.`n`nSidebar words that intrude here`n`nand the gaps are reported to the board each year.`n"
            # Interleaved: the sidebar is not in the quote; the quote has the modifier letter as the source does.
            $Quote = "A company${Mod}s computing resources are governed across its business units and the gaps are reported to the board each year."
            $A = & $script:Decide74 $Src $Quote
            $A.Decision | Should -Be 'interleaved'
            @($A.Texts).Count | Should -Be 2
            $A.Texts[0] | Should -BeExactly "A company${Mod}s computing resources are governed across its business units"
            $A.Texts[1] | Should -BeExactly 'and the gaps are reported to the board each year.'
            # The audit class is counted on the pieces path too (Quality p/43#179): without the
            # Add-VerbatimModifierLetterDiag call on that path, these assertions fail.
            $Class = 'modifier letter matched as its mark (U+02BC, U+02EE)'
            $A.Diag | Should -Contain $Class
            # A quote with an apostrophe against the same source: the folded copy is the stored copy, as before.
            $B = & $script:Decide74 $Src $Quote.Replace($Mod, "'")
            $B.Texts[0] | Should -BeExactly "A company's computing resources are governed across its business units"
            $B.Texts[1] | Should -BeExactly 'and the gaps are reported to the board each year.'
            # Snapped across a hyphenated line break: nothing is cut off the end.
            $H = & $script:Decide74 "A company${Mod}s computing resources are governed across its busi-`nness units and the gaps are reported to the board each year.`n" $Quote
            $H.Decision | Should -Be 'snapped'
            ($H.Texts -join ' ') | Should -BeExactly "A company${Mod}s computing resources are governed across its business units and the gaps are reported to the board each year."
            $H.Diag | Should -Contain $Class
            # The double-quote letter too, and two letters in one quote.
            $Q = [string][char]0x02EE
            $S2 = "The ${Q}material weakness${Q} at the company${Mod}s units was reported.`n`nSidebar words that intrude here`n`nand the board asked for a full review of the controls.`n"
            $Quote2 = "The ${Q}material weakness${Q} at the company${Mod}s units was reported and the board asked for a full review of the controls."
            $C = & $script:Decide74 $S2 $Quote2
            $C.Texts[0] | Should -BeExactly "The ${Q}material weakness${Q} at the company${Mod}s units was reported"
            $C.Texts[1] | Should -BeExactly 'and the board asked for a full review of the controls.'
            $C.Diag | Should -Contain $Class
            # An elided quote takes the per-segment path, which counts the class on its own (Quality p/43#179).
            $E = & $script:Decide74 "A company${Mod}s computing resources are governed across its business units, and the gaps are reported to the board each year.`n" "A company${Mod}s computing resources are governed [...] the gaps are reported to the board each year."
            $E.Decision | Should -Not -Be 'dropped'
            $E.Diag | Should -Contain $Class
        }

        It 'the matching copy has the length of the snapshot with modifier letters folded, one character for one (t/695)' {
            $Mod = [string][char]0x02BC; $Q = [string][char]0x02EE
            $Text = "The company${Mod}s ${Q}plan${Q} is here.`n"
            $Len = InModuleScope AITriad -Parameters @{ T = $Text } { param($T) $S = Get-VerbatimSource -Text $T; [pscustomobject]@{ Work = $S.Work.Length; Text = $S.Text.Length } }
            $Len.Work | Should -Be $Len.Text
        }

        It 'a failure writing the modifier-letter audit note is a WARN and never a throw (t/695)' {
            # The note is looked up in the source only when the quote has no modifier letter of its own; a lookup that
            # throws must not escape into the decision that called it (it would drop a good quote).
            $Out = InModuleScope AITriad {
                Mock Remove-VerbatimQuoteNoise { 'plain' }
                Mock Find-VerbatimSnap { [pscustomobject]@{ Start = 0; End = 99 } }
                $Src = [pscustomobject]@{ HasModifierLetters = $true; Text = 'short' }
                $script:VerbatimDiag.Clear()
                $Threw = $false
                $W = @()
                try { $W = @(Add-VerbatimModifierLetterDiag -Source $Src -Quote 'plain' -Texts @('plain') 3>&1 | ForEach-Object { "$_" }) } catch { $Threw = $true }
                [pscustomobject]@{ Threw = $Threw; Warn = ($W -join "`n"); Diag = @($script:VerbatimDiag.ToArray()) }
            }
            $Out.Threw | Should -BeFalse
            $Out.Warn | Should -Match 'modifier-letter audit note could not be written'
            $Out.Diag.Count | Should -Be 0
        }

        It 'a label on a line of its own splits the piece when the quote has digits of its own after it' {
            $Src = "Foxconn, the largest contract electronics`n`nDemo`n`nmanufacturer, reported July revenue that`n`nexceeded 900 billion New Taiwan dollars for the first`n`ntime, a 54 percent year-over-year increase.`n"
            $R = & $script:Decide74 $Src 'Foxconn, the largest contract electronics manufacturer, reported July revenue that exceeded 900 billion New Taiwan dollars for the first time, a 54 percent year-over-year increase.'
            $R.Decision | Should -Be 'interleaved'
            $R.Texts | Should -Be @('Foxconn, the largest contract electronics', 'manufacturer, reported July revenue that exceeded 900 billion New Taiwan dollars for the first time, a 54 percent year-over-year increase.')
            $R.Diag | Should -Contain 'split at extra line'
        }

        It 'two extra stretches in one piece both split it; an extra word inside a line still fails' {
            $Src = "Regulators in several countries have begun to ask`n`nDemo`n`nfor evaluation results before a model is released,`n`nVolume 30, Issue 2`n`nand developers answer that the tests were never designed for it.`n"
            $R = & $script:Decide74 $Src 'Regulators in several countries have begun to ask for evaluation results before a model is released, and developers answer that the tests were never designed for it.'
            $R.Decision | Should -Be 'interleaved'
            @($R.Texts).Count | Should -Be 3
            ($R.Texts -join ' ') | Should -Not -Match 'Demo|Volume'
            $Src2 = "Regulators in several countries have recently begun to ask for evaluation results before a model is released.`n"
            (& $script:Decide74 $Src2 'Regulators in several countries have begun to ask for evaluation results before a model is released.').Decision | Should -Be 'dropped'
        }

        It 'the extra stretch is laid on its own line when its letters could be read two ways' {
            $Src = "Foxconn is the largest contract electronics man`n`nmany`n`nmanufacturer in the world and reported record revenue for the month of July.`n"
            $R = & $script:Decide74 $Src 'Foxconn is the largest contract electronics man manufacturer in the world and reported record revenue for the month of July.'
            $R.Decision | Should -Be 'interleaved'
            ($R.Texts -join ' ') | Should -Not -Match 'many'
        }

        It 'a sidebar word glued to the end of a line splits the piece there' {
            $Src = "When a corporation breaches a duty, the corporation`ncouldLaw`nbe held liable or its employee, if the employee acted outside the scope of authority.`n"
            $R = & $script:Decide74 $Src 'When a corporation breaches a duty, the corporation could be held liable or its employee, if the employee acted outside the scope of authority.'
            $R.Decision | Should -Be 'interleaved'
            $R.Diag | Should -Contain 'split at a sidebar word glued to the line end'
            ($R.Texts -join ' ') | Should -Not -Match 'Law'
            # A capital inside a line with the quote's words after it is not a sidebar word.
            $Src2 = "When a corporation breaches a duty, the corporation couldLaw be held liable or its employee, if the employee acted outside the scope.`n"
            (& $script:Decide74 $Src2 'When a corporation breaches a duty, the corporation could be held liable or its employee, if the employee acted outside the scope.').Decision | Should -Be 'dropped'
        }

        It 'a parenthesised list of numerals is a reference; a single year in parentheses is not' {
            $Src = "However, benchmarks significantly vary in quality and scope (998, 1003), and it can be difficult to judge their validity.`n"
            $R = & $script:Decide74 $Src 'However, benchmarks significantly vary in quality and scope, and it can be difficult to judge their validity.'
            $R.Decision | Should -Be 'snapped'
            $R.Diag | Should -Contain 'reference digits removed'
            $Kept = & $script:Decide74 $Src 'However, benchmarks significantly vary in quality and scope (998, 1003), and it can be difficult to judge their validity.'
            $Kept.Decision | Should -Be 'exact'
            $Year = "However, benchmarks significantly vary in quality and scope (2024), and it can be difficult to judge their validity.`n"
            (& $script:Decide74 $Year 'However, benchmarks significantly vary in quality and scope, and it can be difficult to judge their validity.').Decision | Should -Be 'dropped'
        }

        It 'the case rule runs on a quote stored across a page-marker line' {
            $A = 'Regulators in several countries have begun to ask for evaluation results before'
            $B = 'a model is released to the public, and developers answer that the tests were not designed for it.'
            $Src = "Opening text of the page that runs on for a line.`r`n`r`n$A`r`n`r`n27`r`n`r`n$B`r`n"
            $Same = & $script:Decide74 $Src "$A $B"
            $Same.Decision | Should -Not -Be 'dropped'
            @($Same.Diag | Where-Object { $_ -match 'case not checked' }).Count | Should -Be 0
            $Changed = & $script:Decide74 $Src "$A $($B -replace 'developers', 'Developers')"
            $Changed.Decision | Should -Be 'dropped'
            $Changed.Diag | Should -Contain 'case word: developers | Developers'
        }

        It 'a footnote symbol read as a letter and glued to a name is a reference mark (CL t/389#76)' {
            $Sec = [string][char]0xBA; $Dag = [string][char]0xE7
            $Src = "Irina Bejan, Khoa Nguyen, Ishan Mishra$Sec, Koen van der Veen, Kyoko Eng, Lacey Strahm, Madhava Jay, Logan Graham$Dag,`nMatei Simtinica, and Peter Smith, Secure enclaves for AI evaluation, OpenMined, 2025.`n"
            $R = & $script:Decide74 $Src 'Irina Bejan, Khoa Nguyen, Ishan Mishra, Koen van der Veen, Kyoko Eng, Lacey Strahm, Madhava Jay, Logan Graham, Matei Simtinica, and Peter Smith, Secure enclaves for AI evaluation, OpenMined, 2025.'
            $R.Decision | Should -Be 'snapped'
            $R.Diag | Should -Contain 'footnote symbol removed' -Because 'these are counted as their own class (t/389#78)'
            # A c-cedilla the model wrote stays a letter of the word.
            $Src2 = "The report by Fran${Dag}ois Dupont and Bar$Dag, the second author, describes how regulators have begun to ask for the results.`n"
            (& $script:Decide74 $Src2 "The report by Fran${Dag}ois Dupont and Bar$Dag, the second author, describes how regulators have begun to ask for the results.").Decision | Should -Be 'exact'
        }

        It 'list items on lines of their own, joined by the model with commas, are not a passage (CL t/389#76)' {
            $Src = "WHICH OPEN APPROACHES ARE MOST CRITICAL?`r`n`r`nOpen source software`r`n`r`nOpen data`r`n`r`nOpen standards`r`n`r`nOpen governance`r`n`r`nMore text of the report follows here.`r`n"
            $R = & $script:Decide74 $Src 'Open source software, Open data, Open standards, Open governance'
            $R.Decision | Should -Be 'dropped'
            $R.Diag | Should -Contain 'list join (as written)'
            # The same words as the source prints them, and a sentence whose commas are the source's, are kept.
            $Src2 = "The approaches are open source software, open data, open standards`r`nand open governance, as the survey of the members shows.`r`n"
            (& $script:Decide74 $Src2 'The approaches are open source software, open data, open standards and open governance, as the survey of the members shows.').Decision | Should -Be 'exact'
            # A sentence that only wraps onto the next lines is not a list, whatever commas the model added (t/389#78).
            $Wrap = "Regulators have begun to ask for evaluation results`r`nand developers answer that the tests were never designed for it`r`nbut auditors want access to the weights before any release.`r`n"
            (& $script:Decide74 $Wrap 'Regulators have begun to ask for evaluation results, and developers answer that the tests were never designed for it, but auditors want access to the weights before any release.').Decision | Should -Be 'exact'
            # Item lines without a blank line between them, each beginning with a capital, are a list.
            $Tight = "The checklist covers:`r`nIntended purpose and use cases`r`nGuardrails preventing prohibited uses`r`nData governance and training data sources`r`nMore text follows here.`r`n"
            (& $script:Decide74 $Tight 'Intended purpose and use cases, Guardrails preventing prohibited uses, Data governance and training data sources').Decision | Should -Be 'dropped'
            # One comma of the model's at a line break is not a list join.
            $Src3 = "Regulators have begun to ask for evaluation results`r`nand developers answer that the tests were never designed for it.`r`n"
            (& $script:Decide74 $Src3 'Regulators have begun to ask for evaluation results, and developers answer that the tests were never designed for it.').Decision | Should -Be 'exact'
        }

        It 'a thin space read as three letters is white space, in the source and in a quote that copied it (t/389#84)' {
            $Thin = [string][char]0x393 + [char]0xC7 + [char]0xEB
            $Dash = [string][char]0x393 + [char]0xC7 + [char]0xF6
            $Src = "Modern informatics systems are neat, on the verge of providing a form of immortality, and pure or at least clean$Thin$Dash${Thin}all unobtainable in the biosphere.`n"
            $R = & $script:Decide74 $Src 'Modern informatics systems are neat, on the verge of providing a form of immortality, and pure or at least clean - all unobtainable in the biosphere.'
            $R.Decision | Should -Not -Be 'dropped'
            $Copied = & $script:Decide74 $Src "Modern informatics systems are neat, on the verge of providing a form of immortality, and pure or at least clean$Thin$Dash${Thin}all unobtainable in the biosphere."
            $Copied.Decision | Should -Not -Be 'dropped'
        }

        It 'a short fragment of the model''s words that cannot be stored fails the quote (CL t/389#86)' {
            $Src = "Five states have passed regulations that apply only to minors.`n`nFigure 3`n`nWyoming and`n`nSource: survey`n`nOhio are the only states yet to implement any form of intimate deepfake regulation.`n"
            $R = & $script:Decide74 $Src 'Five states have passed regulations that apply only to minors. Wyoming and Ohio are the only states yet to implement any form of intimate deepfake regulation.'
            $R.Decision | Should -Be 'dropped' -Because 'Wyoming and is too short to be stored as a piece, and without it the last piece says something else'
            $R.Diag | Should -Contain 'unstored model word (interleaved)'
            # With nothing between the lines the same words are one passage and are kept.
            $Plain = "Five states have passed regulations that apply only to minors. Wyoming and`nOhio are the only states yet to implement any form of intimate deepfake regulation.`n"
            (& $script:Decide74 $Plain 'Five states have passed regulations that apply only to minors. Wyoming and Ohio are the only states yet to implement any form of intimate deepfake regulation.').Decision | Should -Not -Be 'dropped'
        }

        It 'a misread ligature the model copied is stored as the model wrote it; a damaged mark is stored repaired (CL t/389#90)' {
            $Fi = [string][char]0x2229 + [char]0xBC + [char]0xFC      # the bytes of the fi ligature read in code page 437
            $Src = "We found that the model's stated con${Fi}dence was shaped by a bias to continue down a path once it is chosen.`n`nPage 4`n`nIt also tends to disregard evidence that it has already committed harmful actions.`n"
            # The model copied the damaged ligature. The quote matches, and the damaged letters are what is stored.
            $Copied = & $script:Decide74 $Src "We found that the model's stated con${Fi}dence was shaped by a bias to continue down a path once it is chosen."
            $Copied.Decision | Should -Not -Be 'dropped'
            ($Copied.Texts -join ' ') | Should -Match ([regex]::Escape("con${Fi}dence")) -Because 'letters are stored as the model wrote them'
            ($Copied.Texts -join ' ') | Should -Not -Match 'confidence'
            # The same across a page-number line, stored as the model's words.
            $Two = & $script:Decide74 $Src "We found that the model's stated con${Fi}dence was shaped by a bias to continue down a path once it is chosen. It also tends to disregard evidence that it has already committed harmful actions."
            $Two.Decision | Should -Not -Be 'dropped'
            ($Two.Texts -join ' ') | Should -Match ([regex]::Escape("con${Fi}dence"))
            # The model wrote the word correctly: stored as written, with no damage.
            $Right = & $script:Decide74 $Src "We found that the model's stated confidence was shaped by a bias to continue down a path once it is chosen."
            $Right.Decision | Should -Not -Be 'dropped'
            ($Right.Texts -join ' ') | Should -Match 'confidence'
            # A doubly damaged closing quote mark is a mark: stored repaired, and counted.
            $Src2 = "I am excited about the mundane tasks being automated`r`n`r`nby AI.$([char]0x00F6)`r`n`r`nMore text follows here.`r`n"
            $Mark = & $script:Decide74 $Src2 "I am excited about the mundane tasks being automated by AI.$([char]0x00C3)$([char]0x00B6)"
            $Mark.Decision | Should -Not -Be 'dropped'
            ($Mark.Texts -join ' ') | Should -Not -Match ([string][char]0x00C3)
            $Mark.Diag | Should -Contain 'damaged marks in the quote stored repaired'
        }

        It 'in an elided quote, a segment the source has with a changed word fails the whole quote; a segment the source lacks is left out (CL t/389#99)' {
            # A long first segment, so that it alone holds 0.9 of the quote and only the rule decides.
            $A = 'Regulators in several countries have begun to ask for evaluation results before a model is released to the public, and the developers say that the tests they run today were never designed to support such a decision. The committee heard evidence from eleven laboratories over four days, and its report sets out what each of them measures, how often, and who is allowed to see the results. It recommends that the results be filed with the regulator within thirty days of each evaluation, and that a summary be published once the model is on sale'
            $B = 'Auditors want access to the model weights before any public release'
            $Src = "$A. $B. Later, the committee adopted the standard.`n"
            # The second segment is in the source with one word changed ("total" for "model"). Left out at the
            # model's mark, the rest would read as an accurate partial quote. The whole quote fails.
            $Changed = & $script:Decide74 $Src "$A. [...] $($B -replace 'model', 'total')."
            $Changed.Decision | Should -Be 'dropped'
            $Changed.Diag | Should -Contain 'elided quote: a segment is in the source but not as written'
            # A segment changed near its start is not placed at 0.9, but a run of 12 of its letters is in the
            # source: it is a misquote, not an absent segment, and fails the quote too (CL t/389#103).
            $Partly = & $script:Decide74 $Src "$A. [...] $($B -replace 'want', 'wish')."
            $Partly.Decision | Should -Be 'dropped'
            $Partly.Diag | Should -Contain 'elided quote: a segment is partly in the source'
            # A second segment the source does not have at all is left out, and the rest holds 0.9 of the quote.
            $Absent = & $script:Decide74 $Src "$A. [...] Nobody objected at all."
            $Absent.Decision | Should -Not -Be 'dropped'
            @($Absent.Texts).Count | Should -Be 1
            # The test is a run of 12 letters, not any match (t/389#110): this segment's last 11 letters
            # ("the standard") are in the source and no run of 12 is, so the source does not have it.
            $Tail = & $script:Decide74 $Src "$A. [...] Nobody at all objected to the standard."
            $Tail.Decision | Should -Not -Be 'dropped'
            @($Tail.Texts).Count | Should -Be 1
            $Tail.Diag | Should -Not -Contain 'elided quote: a segment is partly in the source'
            # The rule's limit: a segment under 12 letters has no run to find, so a short misquote is left out
            # like an absent segment ("Later, they adopted it" is not in the source; "Later, no" is 7 letters).
            $Short = & $script:Decide74 $Src "$A. [...] Later, no."
            $Short.Decision | Should -Not -Be 'dropped'
            @($Short.Texts).Count | Should -Be 1
            # Both segments as the source has them: kept as two quotes.
            $Both = & $script:Decide74 $Src "$A. [...] $B."
            $Both.Decision | Should -Not -Be 'dropped'
            @($Both.Texts).Count | Should -Be 2
        }

        It 'one quote the matcher cannot decide is dropped with a WARN and does not fail the summary; a non-text entry is dropped with a WARN' {
            $Src = "Regulators in several countries have begun to ask for evaluation results before a model is released.`n"
            $Good = 'Regulators in several countries have begun to ask for evaluation results before a model is released.'
            # One key point per entry: an array holding a bad span is dropped as a whole (t/1109).
            $Sum = New-VerbatimSummary @(
                [pscustomobject]@{ point = 'p'; verbatim = $Good },
                [pscustomobject]@{ point = 'q'; verbatim = 'A quote the matcher will throw on, standing in for a defect.' },
                [pscustomobject]@{ point = 'r'; verbatim = 42 })
            $Out = InModuleScope AITriad -Parameters @{ S = $Src; Sum = $Sum } {
                param($S, $Sum)
                # One mock with no filter: a filtered mock alone has no default, so Pester refuses the other
                # quote's call ("No mock ... matched") and the good quote was dropped too (t/779).
                $script:RealResolve = Get-Command Resolve-VerbatimQuote -CommandType Function
                Mock Resolve-VerbatimQuote -MockWith {
                    if ($Quote -like 'A quote the matcher will throw on*') { throw 'boom' }
                    & $script:RealResolve @PesterBoundParameters
                }
                $all = @(Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-throw' 3>&1)
                [pscustomobject]@{
                    R        = @($all | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[-1]
                    Warnings = @($all | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { "$_" })
                }
            }
            $Out.R.Quotes | Should -Be 3
            $Out.R.Dropped | Should -Be 2
            @($Sum.pov_summaries.accelerationist.key_points[0].verbatim) | Should -Be @($Good)
            $Sum.pov_summaries.accelerationist.key_points[1].verbatim | Should -BeNullOrEmpty
            ($Out.Warnings -join "`n") | Should -Match 'could not be checked against the snapshot \(boom\)'
            ($Out.Warnings -join "`n") | Should -Match 'verbatim entry dropped: it is a Int32, not text'
        }

        It 'a letter the source has in brackets is a marked change; a case drop at a later segment''s start is counted apart' {
            $Src = "The court held that `"[i]ndividual citizens may have a hard time finding out who they should turn to`" in such cases. Later text follows here for the second part.`n"
            $R = & $script:Decide74 $Src 'The court held that Individual citizens may have a hard time finding out who they should turn to'
            $R.Decision | Should -Not -Be 'dropped'
            $R.Diag | Should -Contain 'case: letter the source has in brackets, permitted'
            $L = & $script:Decide74 $Src 'The court held that [...] Later Text follows here for the second part.'
            $L.Decision | Should -Be 'dropped'
            $L2 = & $script:Decide74 $Src 'The court held that [...] Citizens may have a hard time finding out who they should turn to'
            $L2.Decision | Should -Be 'dropped'
            $L2.Diag | Should -Contain 'case differs at the start of a later segment or piece'
        }
    }

    It 'an interleaved piece with a word the model left out, with no elision mark, fails the quote (t/389#52 (4), i37)' {
        # Two-column layout: a line of the other column sits between the quote's two halves, and the source
        # has "Meta CEO" where the model wrote only the name.
        $Src = "Taking note of this trend, Meta CEO Mark Zuckerberg expects that a lot of the code will be built by AI in 2025`r`n`r`nOffice of Population Health, New York City Health and Hospitals, a line of the other column here`r`n`r`nwhile Salesforce CEO Marc Benioff proclaims that Salesforce will no longer hire software engineers.`r`n"
        $Quote = 'Taking note of this trend, Mark Zuckerberg expects that a lot of the code will be built by AI in 2025 while Salesforce CEO Marc Benioff proclaims that Salesforce will no longer hire software engineers.'
        (& $script:Run $Src $Quote 'doc-piece-deletion').R.Dropped | Should -Be 1
        # The same layout with the model's words equal to the source's: stored as its two pieces.
        $Src2 = $Src.Replace('Meta CEO Mark', 'Mark')
        $Ok = & $script:Run $Src2 $Quote 'doc-piece-no-deletion'
        $Ok.R.Dropped | Should -Be 0
        $Ok.R.Interleaved | Should -Be 1
    }

    It 'a footnote reference glued to the quote''s first or last word is not part of the word (t/389#47 (3))' {
        # "125Large-scale" and "SMEs3": the reference number is glued on by the converter. The quote's words are
        # whole words of the source, so the edge rule does not reject it; the stored text is the source's.
        $Src = "Earlier text ends here.125Large-scale AI training is highly resource`r`nintensive and needs caps and subsidized insurance for SMEs3 (Figure 2).`r`n"
        $Out = & $script:Run $Src 'Large-scale AI training is highly resource intensive and needs caps and subsidized insurance for SMEs.' 'doc-glued-footnote'
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be 'Large-scale AI training is highly resource intensive and needs caps and subsidized insurance for SMEs.'
    }

    It 'a snapped quote whose first or last word is not the source''s is dropped, not stored with the source''s word (t/389#47 (3), H07)' {
        $Src = "Brundage et al., Towards Publicly Accountable Frontier LLMs: Building an External Scrutiny Ecosystem under the ASPIRE Framework for audits.`r`n"
        # The model wrote "Toward"; the source has "Towards".
        (& $script:Run $Src 'Toward Publicly Accountable Frontier LLMs: Building an External Scrutiny Ecosystem under the ASPIRE Framework' 'doc-first-word').R.Dropped | Should -Be 1
        # The model changed the last word.
        (& $script:Run $Src 'Publicly Accountable Frontier LLMs: Building an External Scrutiny Ecosystem under the ASPIRE Frameworks' 'doc-last-word').R.Dropped | Should -Be 1
        # A changed word in the middle fails as well (t/389#56 (3)).
        (& $script:Run $Src 'Publicly Accountable Frontier LLMs: Building the External Scrutiny Ecosystem under the ASPIRE Framework' 'doc-mid-word').R.Dropped | Should -Be 1
    }

    It 'two bibliography entries joined by an ellipsis are not one passage (t/389#45 (a), G08, H04, H10)' {
        $E1 = 'Nathan E. Sanders and Bruce Schneier, AI Will Write Complex Laws, Lawfare, January 16, 2025'
        $E2 = 'Agencia Brasil, Brazilian City Enacts an Ordinance That Was Written by ChatGPT, AP News, January 11, 2025'
        # A numbered entry: the next entry's number starts a paragraph in the gap.
        (& $script:Run "116 $E1, https://www.example.org/article.`r`n`r`n117 $E2.`r`n" "$E1... $E2" 'doc-bib-number').R.Dropped | Should -Be 1
        # Number and period, then an author with initials.
        $F1 = 'Evaluating Large Language Models Capability to Launch Fully Automated Spear Phishing Campaigns'
        $F2 = 'Conversational AI: The Convergence of Language Models and Customer Service in Practice'
        $Src = "349. F. Heiding, S. Lermen, $F1, arXiv (2024).`r`n`r`n350. E. Hermann, S. Puntoni, $F2, Journal (2025).`r`n"
        (& $script:Run $Src "$F1... $F2" 'doc-bib-number-period').R.Dropped | Should -Be 1
        # No number: an entry that starts with an author and initials.
        $Src2 = "Heiding, F., Lermen, S. $F1. arXiv, 2024.`r`n`r`nHermann, E., Puntoni, S. $F2. Journal, 2025.`r`n"
        (& $script:Run $Src2 "$F1... $F2" 'doc-bib-author').R.Dropped | Should -Be 1
        # A bracketed tag.
        $Src3 = "[industry] OpenAI, $F1 (2025).`r`n`r`n[industry] Oracle, $F2 (2025).`r`n"
        (& $script:Run $Src3 "$F1... $F2" 'doc-bib-tag').R.Dropped | Should -Be 1
    }

    It 'sentences of running prose joined by an ellipsis are kept, across a paragraph break and a footnote reference (t/389#45, H01, H03)' {
        $A = 'Developers answer that the evaluations they run today were never designed for licensing.'
        $B = 'Auditors therefore ask for access to the weights and to the training data.'
        $Out = & $script:Run "$A`r`n`r`nSystem forces human approval of agent actions by default.`r`n`r`n$B`r`n" "$A [...] $B" 'doc-elision-paragraphs'
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be @($A, $B)
        $A2 = 'Insurers argue that the impracticability of pricing such risk is the central obstacle'
        $Out2 = & $script:Run "$A2.180`r`n`r`nAccording to this argument, $B`r`n" "$A2 [...] $B" 'doc-elision-footnote-ref'
        $Out2.R.Dropped | Should -Be 0
    }

    It 'a ligature whose bytes were misread in the snapshot still matches the word (t/389#45, H06)' {
        $Bad = "A signi$([char]0x2229)$([char]0x00BC)$([char]0x00FC)cant amount of recent work has focused on the AI alignment problem, broadly de$([char]0x2229)$([char]0x00BC)$([char]0x00FC)ned."
        $Quote = "A signi$([char]0xFB01)cant amount of recent work has focused on the AI alignment problem, broadly de$([char]0xFB01)ned."
        $Out = & $script:Run "Alignment. $Bad More text follows here.`r`n" $Quote 'doc-ligature-mojibake'
        $Out.R.Dropped | Should -Be 0
        "$($Out.Stored)" | Should -Match '^A signi' -Because 'the first word must not be trimmed off the stored text'
    }

    It 'a segment whose text occurs before and after the previous segment is placed after it (t/389#42 (2))' {
        $A = 'Developers answer that the evaluations they run today were never designed for licensing.'
        $B = 'Auditors therefore ask for access to the weights and to the training data.'
        # B is printed first in an abstract, then again after A in the body.
        $Src = "$B An abstract sentence follows it here.`r`n`r`nThe body begins. $A A short sentence sits between them. $B`r`n"
        $Out = & $script:Run $Src "$A [...] $B" 'doc-elision-later-occurrence'
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be @($A, $B)
    }

    It 'an elided quote whose segments are out of source order, or two page breaks apart, is dropped (t/389#40 (4), t/389#47)' {
        $A = 'Developers answer that the evaluations they run today were never designed for licensing.'
        $B = 'Auditors therefore ask for access to the weights and to the training data.'
        (& $script:Run "$B Some text between. $A`n" "$A [...] $B" 'doc-elision-order').R.Dropped | Should -Be 1
        # One page break inside a paragraph is still running prose (t/389#47 (1)); two are not.
        (& $script:Run "$A`n$([char]12)$B`n" "$A [...] $B" 'doc-elision-pagebreak').R.Dropped | Should -Be 0
        (& $script:Run "$A`n$([char]12)A page of other text.`n$([char]12)$B`n" "$A [...] $B" 'doc-elision-two-pagebreaks').R.Dropped | Should -Be 1
    }

    It 'a figure inside a line of prose is part of the passage' {
        $Prose = 'Employers report that 63% of firms see skills gaps in the labour market as the main barrier.'
        $Src = "Some other text.`n`n$Prose`n`nMore text about the survey of employers.`n"
        $Out = & $script:Run $Src $Prose 'doc-inline-figure'
        $Out.R.Dropped | Should -Be 0
        $Out.R.Snapped | Should -Be 0
        $Out.R.Interleaved | Should -Be 0
        $Out.Stored | Should -Be $Prose
    }

    It 'a numbered paragraph after a blank line is not a figure line' {
        $Src = "The framework has two commitments, stated in the first section of the text.`n`n1. Developers will publish their evaluation results before deployment.`n"
        $Quote = 'The framework has two commitments, stated in the first section of the text. 1. Developers will publish their evaluation results before deployment.'
        $Out = & $script:Run $Src $Quote 'doc-numbered'
        $Out.R.Dropped | Should -Be 0
        $Out.R.Interleaved | Should -Be 0
        $Out.Stored | Should -Be $Quote
    }

    It 'a line that repeats away from any page boundary is document text, not a header (t/389#30)' {
        # A row label printed in every section: no form feed and no page-number line next to it.
        $Label = 'Skills gaps in the labour market'
        $Src = "$Label`n72% 63%`nOther barriers to transformation`n$Label`n51% 40%`nMore text about the survey.`n$Label`n"
        $Out = & $script:Run $Src "$Label 72% 63%" 'doc-row-label'
        $Out.R.Dropped | Should -Be 0
        $Out.R.Snapped | Should -Be 0
        $Out.Stored | Should -Be "$Label 72% 63%"
    }

    It 'a repeated line next to a page-number line is a header even with no form feed' {
        $Header = 'Journal of Applied Policy 14(2)'
        $Src = "Developers answer that the evaluations they run today`n$Header`nPage 2 of 9`nwere never designed to support a licensing decision.`n$Header`nPage 3 of 9`nOther text.`n$Header`nPage 4 of 9`n"
        $Out = & $script:Run $Src 'Developers answer that the evaluations they run today were never designed to support a licensing decision.' 'doc-page-number'
        $Out.R.Dropped | Should -Be 0
        ($Out.Stored -join ' ') | Should -Not -Match 'Journal'
        ($Out.Stored -join ' ') | Should -Not -Match 'Page 2'
        ($Out.Stored -join ' ') | Should -Match '^Developers answer that the evaluations they run today were never designed to support a licensing decision'
        # A part cut at a header is checked letter for letter like any piece: one changed word ("the" for "a")
        # fails the quote. Before, such parts had no place in the quote and were not compared.
        $Changed = & $script:Run $Src 'Developers answer that the evaluations they run today were never designed to support the licensing decision.' 'doc-page-number-changed'
        $Changed.R.Dropped | Should -Be 1
    }

    It 'a one- or two-word repeated line is never a header: a quote across it is stored as pieces' {
        $Src = "Lawmakers should enforce existing laws to prohibit`nErik Torenberg`n`nharms and punish bad actors in every case.`n" + (("More text $([guid]::NewGuid().ToString('N')).`n$([char]12)Erik Torenberg`n") * 6)
        $Quote = 'Lawmakers should enforce existing laws to prohibit harms and punish bad actors in every case.'
        $Out = & $script:Run $Src $Quote 'doc-short-header'
        $Out.R.Interleaved | Should -Be 1
        $Out.Stored | Should -Be @('Lawmakers should enforce existing laws to prohibit', 'harms and punish bad actors in every case.')
    }

    It 'leaves code in angle brackets alone: only HTML tags are blanked' {
        $Src = 'The listing declares std::vector<int> to_activate; before the loop that fills it.'
        $Out = & $script:Run $Src 'std::vector<int> to_activate;' 'doc-code'
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be 'std::vector<int> to_activate;'
    }

    It 'a short line repeated six times away from any page boundary is text, not a header (t/389#24)' {
        # "Yes" is a table label: it repeats, but no header or page number is next to it.
        $Rows = (1..7 | ForEach-Object { "Question $_ about the survey wording for this group.`nYes`n" }) -join ''
        $Src = "The respondents were asked whether they agreed.`nYes`nwas the answer most of them gave to the interviewer.`n$Rows"
        $Quote = 'The respondents were asked whether they agreed. Yes was the answer most of them gave to the interviewer.'
        $Out = & $script:Run $Src $Quote 'doc-table-label'
        $Out.R.Snapped | Should -Be 0
        $Out.R.Interleaved | Should -Be 0
        $Out.R.Dropped | Should -Be 0
        $Out.Stored | Should -Be $Quote
    }

    It 'gives up both halves of a word split by a hyphen at a line end (t/389#24, I25)' {
        $Src = "downward pressure on code quality, https://www. gitclear. com/cod- pooling for proxy caching`ning on copilot data shows ais downward pressure on code quality/, https://github.com/sup`n"
        $Quote = 'downward pressure on code quality, https://www. gitclear. com/cod- ing on copilot data shows ais downward pressure on code quality/'
        $Sum = New-VerbatimSummary @([pscustomobject]@{ point = 'p'; verbatim = $Quote })
        $Texts = InModuleScope AITriad -Parameters @{ S = $Src; Q = $Quote } {
            param($S, $Q)
            $Source = Get-VerbatimSource -Text $S
            @((Find-VerbatimSnap -Source $Source -Quote $Q).Pieces | ForEach-Object { $S.Substring($_.Start, $_.End - $_.Start) })
        }
        $Texts[0] | Should -Match 'gitclear\. com$'
        $Texts[1] | Should -Match '^on copilot data shows'
    }

    It 'does not store a piece that runs across markdown table cells (t/389#24, I04)' {
        $Src = "The data is often`n|     | sourced | without | explicit | user consent |`n| --- | --- | --- | --- | --- |`nand this raises ethical and privacy concerns for everyone involved.`n"
        $Quote = 'The data is often sourced without explicit user consent and this raises ethical and privacy concerns for everyone involved.'
        $Out = & $script:Run $Src $Quote 'doc-table-cells'
        foreach ($S in @($Out.Stored)) { $S | Should -Not -Match '\|' }
    }

    It 'reads the mojibake no-break space next to a symbol as a space (t/389#24, D27)' {
        $Src = 'OpenAI, A' + [char]0xE1 + '$50 Million Fund to Build with Communities (2025); the announcement.'
        $Out = & $script:Run $Src 'OpenAI, A $50 Million Fund to Build with Communities (2025)' 'doc-mojibake-space'
        $Out.R.Dropped | Should -Be 0
    }
}

Describe 'the drop WARN carries the full quote and the first mismatch position (t/991)' -Tag 'summarization' {
    BeforeAll {
        $script:Snap991 = "The court held that individual citizens may have a hard time finding out who they should turn to in such cases. Later text follows here for the second part.`n"
        function script:Invoke-Drop991([string]$Quote) {
            $Sum = New-VerbatimSummary @([pscustomobject]@{ point = 'p'; verbatim = $Quote })
            InModuleScope AITriad -Parameters @{ S = $script:Snap991; Sum = $Sum } {
                param($S, $Sum)
                $all = @(Repair-SummaryKeyPointVerbatim -SummaryObject $Sum -SnapshotText $S -ThisDocId 'doc-991' 3>&1)
                [pscustomobject]@{
                    R        = @($all | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[-1]
                    Warnings = @($all | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { "$_" })
                }
            }
        }
    }

    It 'a quote that breaks after a matching start: the WARN has the FULL text (longer than the old 100-character preview) and the exact index' {
        $Good = 'individual citizens may have a hard time'
        $Quote = "$Good totally invented words follow now and they go on for a long while so that this quote is well over one hundred characters long indeed"
        $Quote.Length | Should -BeGreaterThan 120
        $Out = Invoke-Drop991 $Quote
        $Out.R.Dropped | Should -Be 1
        $W = ($Out.Warnings -join "`n")
        $W | Should -Match 'dropped, not in the snapshot as written'
        $W.Contains($Quote) | Should -BeTrue -Because 'the whole quote is in the warning'
        $Letters = ($Good -replace '[^a-z0-9]', '').Length
        $Total = ($Quote.ToLowerInvariant() -replace '[^a-z0-9]', '').Length
        $W | Should -Match "first mismatch at character $($Good.Length + 1) of $($Quote.Length): $Letters of $Total letters match"
        $W | Should -Match "near '.*time totally"
    }

    It 'a quote joined from two passages: the warning shows the good start, the break and the good ending found elsewhere' {
        $Quote = 'individual citizens may have a hard time and then something else entirely who they should turn to in such cases'
        $Out = Invoke-Drop991 $Quote
        $W = ($Out.Warnings -join "`n")
        $W | Should -Match 'first mismatch at character 41 of'
        $W | Should -Match 'the last \d+ letters are in the snapshot elsewhere'
    }

    It 'a quote that is nowhere in the snapshot reports only a trivial few letters matched from the start and still carries the full text' {
        $Quote = 'Zebras are known to gallop across the savannah at remarkable speed during the dry season every year'
        $Out = Invoke-Drop991 $Quote
        $Out.R.Dropped | Should -Be 1
        $W = ($Out.Warnings -join "`n")
        $W.Contains($Quote) | Should -BeTrue
        $W | Should -Match 'first mismatch at character [0-4] of \d+: [0-4] of \d+ letters match'
    }

    It 'a kept quote warns nothing about a mismatch (clean arm)' {
        $Out = Invoke-Drop991 'individual citizens may have a hard time finding out who they should turn to'
        $Out.R.Dropped | Should -Be 0
        ($Out.Warnings -join "`n") | Should -Not -Match 'first mismatch'
    }

    It 'the preview is still used for snapped quotes (only the drop WARN changed)' {
        $Source = InModuleScope AITriad -Parameters @{ S = $script:Snap991 } { param($S) Get-VerbatimSource -Text $S }
        $M = InModuleScope AITriad -Parameters @{ Src = $Source } { param($Src) Get-VerbatimMismatchInfo -Source $Src -Quote 'individual citizens may have a hard time finding out who they should turn to' }
        $M.PrefixLetters | Should -Be $M.QuoteLetters
        $M.SuffixLetters | Should -Be $M.QuoteLetters
    }

    It 'Format-VerbatimMismatch: a quote whose letters all occur in order says it failed another check (t/974)' {
        $Out = InModuleScope AITriad -Parameters @{ S = $script:Snap991 } { param($S)
            $Src = Get-VerbatimSource -Text $S
            Format-VerbatimMismatch -Source $Src -Quote 'individual citizens may have a hard time finding out who they should turn to'
        }
        $Out | Should -Match 'all \d+ letters occur in the snapshot in order, so it failed another check'
        $Out | Should -Not -Match 'first mismatch at character'
    }

    It 'Format-VerbatimMismatch: a failure while computing is reported in the text, never thrown (t/974)' {
        $Out = InModuleScope AITriad {
            Format-VerbatimMismatch -Source ([pscustomobject]@{ NotASource = 1 }) -Quote 'Some quote that cannot be located anywhere'
        }
        $Out | Should -Match 'first mismatch not computed: '
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
