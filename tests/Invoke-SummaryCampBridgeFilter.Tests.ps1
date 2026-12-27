# Tag: unit (t/4742)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/4742 (CL spec t/4600#6): the mechanical camp-bridge post-check. Fixtures C03/C07 (bad, must be
    caught) and C02/C04 (genuine, must not be caught) are drawn verbatim from CL's 90-item blind-
    labelled corpus (analyses/t4603-camp-bridge/label_sheet.json + labels.json) so the shipped regex
    matches the calibration it was validated against, not a re-derivation of it.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue
}

Describe 'Test-CampBridgeConstruction (t/4600#6 regex family)' -Tag 'unit' {

    It 'catches a "From a <camp> perspective" bridge (corpus C07, labelled unsupported)' {
        InModuleScope AITriad {
            $Text = "The document disputes that frontier AI risks are inherently irreversible in ways that render post-hoc governance insufficient. From a safetyist perspective, this understates catastrophic tail risk."
            Test-CampBridgeConstruction -Text $Text | Should -Not -BeNullOrEmpty
        }
    }

    It 'catches an "aligns with the <camp>" bridge (corpus C03, labelled stretched)' {
        InModuleScope AITriad {
            $Text = "The document highlights how corporate apology rhetoric functions as a form of coercive communication that stifles deliberation and protects power. This aligns with the safetyist concern that powerful actors evade accountability."
            Test-CampBridgeConstruction -Text $Text | Should -Not -BeNullOrEmpty
        }
    }

    It 'catches a "<camp> would support" bridge' {
        InModuleScope AITriad {
            Test-CampBridgeConstruction -Text 'Accelerationists would support this finding because it reduces compliance overhead.' | Should -Not -BeNullOrEmpty
        }
    }

    It 'catches the degenerate "does not engage with <camp>" non-point' {
        InModuleScope AITriad {
            Test-CampBridgeConstruction -Text 'The document does not engage with skeptic concerns about deployment speed.' | Should -Not -BeNullOrEmpty
        }
    }

    It 'does not catch a genuine on-topic point with no camp name at all (corpus C04)' {
        InModuleScope AITriad {
            $Text = "The document argues against weakening Section 230 protections, suggesting that such efforts create perverse incentives and harmful unintended consequences. It maintains that Section 230 enables platform moderation at scale."
            Test-CampBridgeConstruction -Text $Text | Should -BeNullOrEmpty
        }
    }

    It 'does not catch a genuine point naming a camp as plain subject matter, not as the bridge (corpus C02 baseline + an added camp mention)' {
        InModuleScope AITriad {
            # A camp name appearing as ordinary subject matter -- not as the camp-naming-as-subject
            # construction the regex family targets -- must not false-positive.
            $Text = "The document acknowledges that certain code structures possess inherent complexity. Both accelerationists and safetyists have cited similar maintainability concerns in public comment letters."
            Test-CampBridgeConstruction -Text $Text | Should -BeNullOrEmpty
        }
    }

    It 'catches the deictic camp-verb form (t/1082): <camp> <verb> these/this/such/the findings' {
        InModuleScope AITriad {
            foreach ($Text in @(
                'Skeptics point to these limitations as evidence that the benchmarks overstate progress.',
                'Accelerationists view these hurdles as temporary engineering problems.',
                'Safetyists can cite these findings when arguing for evaluation requirements.',
                "Skeptic's regard for this study is low because the sample is small.",
                'Accelerationists advocate for such flexibility in deployment rules.',
                'Safetyists stress these results in public statements.')) {
                Test-CampBridgeConstruction -Text $Text | Should -Not -BeNullOrEmpty -Because $Text
            }
        }
    }

    It 'does not catch a document-attributed sentence that names a camp with the same verbs but no deictic (t/1082 negative arms)' {
        InModuleScope AITriad {
            foreach ($Text in @(
                'The authors describe a systematic failure of AI evaluation, which skeptics view as a systematic failure of AI progress claims.',
                'Accelerationists favor deploying frontier models early.',
                'Safetyist principles demand pre-deployment testing.',
                'Skeptics see little evidence of recursive self-improvement in the data.',
                'Skeptics warn that the benchmarks overstate progress.',
                'Safetyists fear that models will deceive evaluators.',
                'Skeptics see that the results are weak.')) {
                Test-CampBridgeConstruction -Text $Text | Should -BeNullOrEmpty -Because $Text
            }
        }
    }

    It 'returns null for empty or whitespace text' {
        InModuleScope AITriad {
            Test-CampBridgeConstruction -Text '' | Should -BeNullOrEmpty
            Test-CampBridgeConstruction -Text '   ' | Should -BeNullOrEmpty
            Test-CampBridgeConstruction -Text $null | Should -BeNullOrEmpty
        }
    }
}

Describe 'Opposing key points with the document as subject are kept; a camp-voice gloss is trimmed (t/2399, CL rule t2399-rule.md)' -Tag 'unit' {
    BeforeAll {
        $script:Genuine1 = 'The document explicitly opposes the accelerationist view that safety rules protect big tech monopolies, by arguing that compliance costs fall on small labs.'
        $script:Genuine2 = 'The report challenges the core accelerationist belief that compute scaling is the primary driver of progress, by highlighting AlphaFold, a system that made its gains with modest compute.'
        $script:Genuine3 = 'The author strongly rejects the broader current accelerationist narrative that deregulation alone produces safe systems.'
        $script:Implicit = 'The document implicitly opposes the accelerationist desire to make AI a public utility if that utility is discriminatory, by showing that race-adjusted algorithms deny care.'
        $script:Bridge1 = 'Market dynamics are actively undermining the safetyist goal of slowing frontier deployment.'
        $script:Bridge2 = 'This contradicts the safetyist approach to staged release.'
        $script:Bridge3 = 'From a safetyist perspective, the argument understates tail risk.'
    }
    It 'the genuine document-subject forms (verbs, adverbs and up to three modifier words) are kept for opposed and strongly_opposed' {
        InModuleScope AITriad -Parameters @{ G = @($script:Genuine1, $script:Genuine2, $script:Genuine3) } { param($G)
            foreach ($t in $G) {
                (Get-CampBridgeVerdict -Text $t -Stance 'opposed').Action | Should -Be 'Keep' -Because $t
                (Get-CampBridgeVerdict -Text $t -Stance 'strongly_opposed').Action | Should -Be 'Keep' -Because $t
                Test-CampBridgeConstruction -Text $t -Stance 'opposed' | Should -BeNullOrEmpty
            }
        }
    }
    It 'a sentence that says implicit/implicitly is never exempt (CL read: the stretched content-to-camp template), while other -ly adverbs are' {
        InModuleScope AITriad -Parameters @{ T = $script:Implicit } { param($T)
            (Get-CampBridgeVerdict -Text $T -Stance 'opposed').Action | Should -Be 'Drop'
            Test-CampBridgeConstruction -Text $T -Stance 'strongly_opposed' | Should -Not -BeNullOrEmpty
            (Get-CampBridgeVerdict -Text ($T -replace 'implicitly', 'actively') -Stance 'opposed').Action | Should -Be 'Keep'
            (Get-CampBridgeVerdict -Text 'The document has an implicit stance. The document challenges the safetyist view that safety measures are always bypassable by determined users of open weights.' -Stance 'opposed').Action | Should -Be 'Keep'
        }
    }
    It 'the added verbs (characterize, critique, criticize, frame, express skepticism about) are exempt for the document subject' {
        InModuleScope AITriad {
            foreach ($t in 'The document characterizes the accelerationist belief in unregulated scaling as reckless.', 'The paper critiques the safetyist premise that interventions scale.', 'The report criticizes the skeptic dismissal of tail risk as complacent.', 'The author frames the accelerationist argument as a distraction.', 'The study expresses skepticism about the safetyist claim of imminent takeover.') {
                (Get-CampBridgeVerdict -Text $t -Stance 'opposed').Action | Should -Be 'Keep' -Because $t   # these verbs are not in pattern 3, so they were never dropped by it; the exemption list is the subset the document may use
            }
        }
    }
    It 'pattern 5 is not the noun phrase "the accelerationist claim", but still the verb forms' {
        InModuleScope AITriad {
            Test-CampBridgeConstruction -Text 'The document tests the accelerationist claim that compute drives progress against three benchmarks.' | Should -BeNullOrEmpty
            Test-CampBridgeConstruction -Text 'Accelerationists claim that compute drives progress.' | Should -Not -BeNullOrEmpty
            Test-CampBridgeConstruction -Text 'The accelerationist claims that compute drives progress.' | Should -Not -BeNullOrEmpty
            Test-CampBridgeConstruction -Text 'Skeptics argue this is a significant gap.' | Should -Not -BeNullOrEmpty
        }
    }
    It 'the exemption covers pattern 3 only: a document-subject sentence that ALSO trips pattern 5, 2, 1 or 7 in the same sentence is still dropped (Quality t/2399)' {
        InModuleScope AITriad {
            $same = @(
                'The document rejects the accelerationist view, and skeptics would argue that it understates risk.'                    # pattern 2 / 5 in the same sentence
                'The document challenges the safetyist premise, which is how a skeptic would see it, and from a safetyist perspective it fails.'  # pattern 1
                'The report disputes the accelerationist claim while skeptics point to these findings as proof of a gap.'              # pattern 7 (deictic)
            )
            foreach ($t in $same) { (Get-CampBridgeVerdict -Text $t -Stance 'opposed').Action | Should -Be 'Drop' -Because $t }
        }
    }
    It 'the sentence splitter does not split after an abbreviation (U.S., Dr., e.g., vs.)' {
        InModuleScope AITriad {
            @(Split-CampBridgeSentence -Text 'The U.S. Congress passed it. Dr. Smith, e.g. a lawyer, objected vs. the bill. Done.').Count | Should -Be 3
        }
    }
    It 'the minimum of 20 words after a trim is exact: 19 words drops the point, 20 keeps the trimmed text' {
        InModuleScope AITriad {
            $head = 'The document disputes the accelerationist view that'   # 7 words
            $gloss = ' Skeptics argue this is a significant gap.'
            $w19 = $head + ' ' + ((1..12 | ForEach-Object { 'w' }) -join ' ') + '.'
            $w20 = $head + ' ' + ((1..13 | ForEach-Object { 'w' }) -join ' ') + '.'
            @($w19 -split '\s+').Count | Should -Be 19
            @($w20 -split '\s+').Count | Should -Be 20
            (Get-CampBridgeVerdict -Text ($w19 + $gloss) -Stance 'opposed').Action | Should -Be 'Drop'
            $v = Get-CampBridgeVerdict -Text ($w20 + $gloss) -Stance 'opposed'
            $v.Action | Should -Be 'Trim'
            $v.Text | Should -BeExactly $w20
        }
    }
    It 't/2407: a stance-verb sentence with the document as subject plus a later camp-voice or deictic bridge sentence is TRIMMED, not dropped' {
        InModuleScope AITriad {
            $a = 'The document argues against the safetyist push for strict liability schemes because they require judges to feign omniscience about the unseen, and it holds that iterative engineering and markets reveal the consequences of AI better than a single institutional verdict.'
            $t0 = "$a This directly opposes the safetyist intention to use strict liability as a tool for ensuring human control."
            $v0 = Get-CampBridgeVerdict -Text $t0 -Stance 'opposed'
            $v0.Action | Should -Be 'Trim'
            $v0.Text | Should -BeExactly $a
            $b = 'The document sharply opposes the acceleration of core AI capabilities by demanding an immediate pause on frontier development, condemning multi-billion-dollar scaling efforts as absurd and dangerous.'
            $t15 = "$b From an accelerationist perspective, this demand represents a severe form of innovation stagnation. The document acknowledges that industry leaders previously made conditional commitments to pause scaling and insists that they be honoured."
            $v15 = Get-CampBridgeVerdict -Text $t15 -Stance 'strongly_opposed'
            $v15.Action | Should -Be 'Trim'
            $v15.Text | Should -Not -Match 'From an accelerationist'
            $v15.Text | Should -BeLike 'The document sharply opposes*'
        }
    }
    It 't/2407 (CL read of #7769): a descriptive document sentence (notes, highlights, acknowledges, warns that, argues that) is NOT a stance, so it cannot justify a trim' {
        InModuleScope AITriad {
            foreach ($t in 'The document notes that judges should resist strict liability schemes because they require them to feign omniscience about the unseen consequences of AI.',
                           'The document highlights that iterative engineering and markets are better suited to reveal the consequences of AI than a single institutional verdict could ever be.',
                           'The author warns that judges should resist strict liability schemes because they require them to feign omniscience about the unseen consequences of AI.',
                           'The document argues that iterative engineering and markets are better suited to reveal the consequences of AI than a single institutional verdict could ever be.') {
                Test-CampBridgeDocAssertionSentence -Sentence $t | Should -BeFalse -Because $t
                (Get-CampBridgeVerdict -Text "$t This directly opposes the safetyist intention to use strict liability." -Stance 'opposed').Action | Should -Be 'Drop' -Because $t
            }
            foreach ($t in 'The document rejects the accelerationist view.', 'The author sharply disputes the safetyist premise.', 'The report critiques the skeptic dismissal of tail risk.', 'The study warns against the accelerationist approach.', 'The essay dismisses the safety concerns.', 'The text argues against the accelerationist plan.') {
                Test-CampBridgeDocAssertionSentence -Sentence $t | Should -BeTrue -Because $t
            }
            # CL read of seed 2402: a real stance verb whose object is NOT the camp's position (a policy, a model, an institution) does not qualify
            foreach ($t in "The document critiques the EU's pivot away from a liability-first approach.", "The document criticizes the strategy of expanding copyright law to make scraping illegal.", "The document critiques the 'New Deficit Model' of regulation.") {
                Test-CampBridgeDocAssertionSentence -Sentence $t | Should -BeFalse -Because $t
            }
        }
    }
    It 't/2407: the broadened trim gate still needs an OPPOSING stance, a document-subject sentence and 20 words left; the bridge sentence alone, or any other stance, is dropped as before' {
        InModuleScope AITriad {
            $a = 'The author warns that judges should resist strict liability schemes because they require them to feign omniscience about the unseen. The document argues that iterative engineering and markets are better suited to reveal the consequences of AI than a single institutional verdict.'
            $t = "$a This directly opposes the safetyist intention to use strict liability."
            (Get-CampBridgeVerdict -Text $t -Stance 'aligned').Action | Should -Be 'Drop'
            (Get-CampBridgeVerdict -Text $t).Action | Should -Be 'Drop'
            (Get-CampBridgeVerdict -Text 'This directly opposes the safetyist intention to use strict liability as a tool for control.' -Stance 'opposed').Action | Should -Be 'Drop'
            (Get-CampBridgeVerdict -Text 'The author warns about X. This directly opposes the safetyist intention to use strict liability.' -Stance 'opposed').Action | Should -Be 'Drop'
            (Get-CampBridgeVerdict -Text "Markets are better at this than courts, which is a broad claim with many parts that nobody has tested against real cases so far in any serious way. This directly opposes the safetyist intention." -Stance 'opposed').Action | Should -Be 'Drop'
        }
    }
    It 't/2407 (Quality): the document-assertion sentence must be CLEAN: a bridge sentence that starts with a report subject cannot justify a trim' {
        InModuleScope AITriad {
            $filler = 'Markets are better at revealing the consequences of new technology than any single institutional verdict, which is a broad claim with many parts that nobody has tested against real cases in any serious way so far.'
            $t = "The report says skeptics argue this is a significant gap. $filler"
            (Get-CampBridgeVerdict -Text $t -Stance 'opposed').Action | Should -Be 'Drop'
        }
    }
    It 't/2407 (Quality): a sentence that says implicit does not count as the document-assertion sentence' {
        InModuleScope AITriad {
            $a = 'The document implicitly rejects the safetyist view of strict liability as a tool of control that judges should resist because it requires them to feign omniscience about the unseen consequences of new technology.'
            $t = "$a This directly opposes the safetyist intention to use strict liability."
            (Get-CampBridgeVerdict -Text $t -Stance 'opposed').Action | Should -Be 'Drop'
            $explicit = ($a -replace 'implicitly ', '') + ' This directly opposes the safetyist intention to use strict liability.'
            (Get-CampBridgeVerdict -Text $explicit -Stance 'opposed').Action | Should -Be 'Trim'
        }
    }
    It 't/2407 (Quality): "The text of the bill ..." is not a document-subject sentence (subject plus "of")' {
        InModuleScope AITriad {
            Test-CampBridgeDocAssertionSentence -Sentence 'The text of the bill runs to two hundred pages and covers every sector.' | Should -BeFalse
            Test-CampBridgeDocAssertionSentence -Sentence 'The text argues against the safetyist position on strict liability.' | Should -BeTrue
        }
    }
    It 'the three bridge forms are dropped, for any stance' {
        InModuleScope AITriad -Parameters @{ B = @($script:Bridge1, $script:Bridge2, $script:Bridge3) } { param($B)
            foreach ($t in $B) {
                (Get-CampBridgeVerdict -Text $t -Stance 'opposed').Action | Should -Be 'Drop' -Because $t
                (Get-CampBridgeVerdict -Text $t -Stance 'aligned').Action | Should -Be 'Drop' -Because $t
            }
        }
    }
    It 'the same document-subject sentence with a non-opposing stance, or with no stance, is NOT exempt' {
        InModuleScope AITriad -Parameters @{ T = $script:Genuine1 } { param($T)
            (Get-CampBridgeVerdict -Text $T -Stance 'aligned').Action | Should -Be 'Drop'
            (Get-CampBridgeVerdict -Text $T -Stance 'strongly_aligned').Action | Should -Be 'Drop'
            (Get-CampBridgeVerdict -Text $T).Action | Should -Be 'Drop'
            Test-CampBridgeConstruction -Text $T | Should -Not -BeNullOrEmpty
        }
    }
    It 'a later camp-voice gloss is trimmed and the document-assertion sentence kept (20 or more words left); the count is reported' {
        InModuleScope AITriad -Parameters @{ G = $script:Genuine2 } { param($G)
            $t = "$G Skeptics argue this is a significant gap in the literature."
            $v = Get-CampBridgeVerdict -Text $t -Stance 'opposed'
            $v.Action | Should -Be 'Trim'
            $v.Text | Should -BeExactly $G
            $s = [PSCustomObject]@{ pov_summaries = [PSCustomObject]@{
                accelerationist = [PSCustomObject]@{ key_points = @([PSCustomObject]@{ point = $t; stance = 'opposed' }) }
                safetyist = [PSCustomObject]@{ key_points = @() }; skeptic = [PSCustomObject]@{ key_points = @() } } }
            $st = @{ Trimmed = 0 }
            $d = Invoke-SummaryCampBridgeFilter -SummaryObject $s -ThisDocId 'd' -PovTags @('safetyist', 'skeptic') -Stats $st 3>$null
            $d | Should -Be 0
            $st['Trimmed'] | Should -Be 1
            $s.pov_summaries.accelerationist.key_points[0].point | Should -BeExactly $G
        }
    }
    It 'fewer than 20 words left after the trim: the whole point is dropped as before' {
        InModuleScope AITriad {
            $t = 'The document opposes the skeptic view. Skeptics argue this is a significant gap in the literature.'
            (Get-CampBridgeVerdict -Text $t -Stance 'opposed').Action | Should -Be 'Drop'
        }
    }
    It 'a point with no document-subject sentence is never trimmed, only dropped' {
        InModuleScope AITriad -Parameters @{ B = $script:Bridge1 } { param($B)
            $t = "$B The market is moving fast and the pace of releases keeps accelerating across every major lab, with each release shipping weeks after the previous one. Skeptics argue this is a significant gap."
            (Get-CampBridgeVerdict -Text $t -Stance 'opposed').Action | Should -Be 'Drop'
        }
    }
    It 'the filter keeps a genuine opposed point of an untagged camp and drops the bridge points next to it' {
        InModuleScope AITriad -Parameters @{ G = $script:Genuine1; B = $script:Bridge1 } { param($G, $B)
            $s = [PSCustomObject]@{ pov_summaries = [PSCustomObject]@{
                accelerationist = [PSCustomObject]@{ key_points = @(
                    [PSCustomObject]@{ point = $G; stance = 'opposed' }
                    [PSCustomObject]@{ point = $B; stance = 'opposed' }
                    [PSCustomObject]@{ point = 'From a safetyist perspective, this is risky.'; stance = 'aligned' }) }
                safetyist = [PSCustomObject]@{ key_points = @() }; skeptic = [PSCustomObject]@{ key_points = @() } } }
            $d = Invoke-SummaryCampBridgeFilter -SummaryObject $s -ThisDocId 'd' -PovTags @('safetyist', 'skeptic') 3>$null
            $d | Should -Be 2
            @($s.pov_summaries.accelerationist.key_points).Count | Should -Be 1
            $s.pov_summaries.accelerationist.key_points[0].point | Should -BeLike 'The document explicitly opposes*'
        }
    }
    It 'model_info carries camp_bridge_trimmed (default 0)' {
        InModuleScope AITriad {
            (New-SummaryModelInfo -Model 'gemini-3.5-flash-lite' -Temperature 0.1 -TaxonomyJson '[]' -ChunkCount 0 -FireStats $null)['camp_bridge_trimmed'] | Should -Be 0
            (New-SummaryModelInfo -Model 'gemini-3.5-flash-lite' -Temperature 0.1 -TaxonomyJson '[]' -ChunkCount 0 -FireStats $null -CampBridgeTrimmed 4)['camp_bridge_trimmed'] | Should -Be 4
        }
    }
}

Describe 'Invoke-SummaryCampBridgeFilter (t/4742)' -Tag 'unit' {

    It 'drops a bridging key_point from an untagged camp and reports the count' {
        InModuleScope AITriad {
            $SummaryObject = [PSCustomObject]@{
                pov_summaries = [PSCustomObject]@{
                    accelerationist = [PSCustomObject]@{ key_points = @(
                        [PSCustomObject]@{ point = 'From a safetyist perspective, this understates catastrophic tail risk.'; category = 'Beliefs' }
                        [PSCustomObject]@{ point = 'The document states regulatory compliance costs delayed deployment by 14 months.'; category = 'Beliefs' }
                    ) }
                    safetyist = [PSCustomObject]@{ key_points = @() }
                    skeptic   = [PSCustomObject]@{ key_points = @() }
                }
            }
            # Document is tagged safetyist/skeptic only -- accelerationist is untagged.
            $Dropped = Invoke-SummaryCampBridgeFilter -SummaryObject $SummaryObject -ThisDocId 'test-doc' -PovTags @('safetyist', 'skeptic')
            $Dropped | Should -Be 1
            @($SummaryObject.pov_summaries.accelerationist.key_points).Count | Should -Be 1
            $SummaryObject.pov_summaries.accelerationist.key_points[0].point | Should -Match 'regulatory compliance'
        }
    }

    It 'never filters a tagged camp, even with bridging text' {
        InModuleScope AITriad {
            $SummaryObject = [PSCustomObject]@{
                pov_summaries = [PSCustomObject]@{
                    accelerationist = [PSCustomObject]@{ key_points = @(
                        [PSCustomObject]@{ point = 'From a safetyist perspective, this understates catastrophic tail risk.'; category = 'Beliefs' }
                    ) }
                    safetyist = [PSCustomObject]@{ key_points = @() }
                    skeptic   = [PSCustomObject]@{ key_points = @() }
                }
            }
            # accelerationist IS tagged here -- the bridging text must survive untouched.
            $Dropped = Invoke-SummaryCampBridgeFilter -SummaryObject $SummaryObject -ThisDocId 'test-doc' -PovTags @('accelerationist')
            $Dropped | Should -Be 0
            @($SummaryObject.pov_summaries.accelerationist.key_points).Count | Should -Be 1
        }
    }

    It 'filters nothing when PovTags is empty (every camp counts as tagged, same convention as Test-SummaryDensity)' {
        InModuleScope AITriad {
            $SummaryObject = [PSCustomObject]@{
                pov_summaries = [PSCustomObject]@{
                    accelerationist = [PSCustomObject]@{ key_points = @(
                        [PSCustomObject]@{ point = 'From a safetyist perspective, this understates catastrophic tail risk.'; category = 'Beliefs' }
                    ) }
                    safetyist = [PSCustomObject]@{ key_points = @() }
                    skeptic   = [PSCustomObject]@{ key_points = @() }
                }
            }
            $Dropped = Invoke-SummaryCampBridgeFilter -SummaryObject $SummaryObject -ThisDocId 'test-doc' -PovTags @()
            $Dropped | Should -Be 0
            @($SummaryObject.pov_summaries.accelerationist.key_points).Count | Should -Be 1
        }
    }

    It 'sums drops across multiple untagged camps' {
        InModuleScope AITriad {
            $SummaryObject = [PSCustomObject]@{
                pov_summaries = [PSCustomObject]@{
                    accelerationist = [PSCustomObject]@{ key_points = @(
                        [PSCustomObject]@{ point = 'Accelerationists would support this because it cuts friction.'; category = 'Beliefs' }
                    ) }
                    safetyist = [PSCustomObject]@{ key_points = @(
                        [PSCustomObject]@{ point = 'This aligns with the safetyist concern about accountability.'; category = 'Beliefs' }
                    ) }
                    skeptic   = [PSCustomObject]@{ key_points = @() }
                }
            }
            $Dropped = Invoke-SummaryCampBridgeFilter -SummaryObject $SummaryObject -ThisDocId 'test-doc' -PovTags @('skeptic')
            $Dropped | Should -Be 2
        }
    }
}

Describe 'New-SummaryModelInfo camp_bridge_dropped field (t/4742)' -Tag 'unit' {

    It 'defaults to 0 when not passed' {
        InModuleScope AITriad {
            $Info = New-SummaryModelInfo -Model 'gemini-3.5-flash-lite' -Temperature 0.1 -TaxonomyJson '[]' -ChunkCount 0 -FireStats $null
            $Info['camp_bridge_dropped'] | Should -Be 0
        }
    }

    It 'records the dropped count when passed' {
        InModuleScope AITriad {
            $Info = New-SummaryModelInfo -Model 'gemini-3.5-flash-lite' -Temperature 0.1 -TaxonomyJson '[]' -ChunkCount 0 -FireStats $null -CampBridgeDropped 3
            $Info['camp_bridge_dropped'] | Should -Be 3
        }
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
