# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'A summary whose words code copies (t/3437)' -Tag 'unit', 'topic' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        $script:Doc = @'
## London

The charge cut traffic in the central zone by about **18%** during its first year.
However, congestion returned to earlier levels within a few years of the start.
Transport for London blamed roadworks for most of the delays that drivers saw.
The fare structure of the scheme was left unchanged throughout that whole period.
'@ -replace "`r", ''
        function script:Convert([string]$Json) {
            InModuleScope AITriad -Parameters @{ T = $script:Doc; J = $Json } { param($T, $J)
                $units = (Get-SentenceUnit -Text $T).Units
                $reply = $J | ConvertFrom-Json
                $stat = Convert-SentenceReply -Reply $reply -Units $units -Text $T -CampLabels @{ builder = 'Builder' }
                [pscustomobject]@{ Reply = $reply; Stat = $stat; Units = $units }
            }
        }
    }

    It 'marks each sentence that may be chosen' {
        $marked = InModuleScope AITriad -Parameters @{ T = $script:Doc } { param($T) Add-SentenceMarker -Text $T -Units (Get-SentenceUnit -Text $T).Units }
        $marked | Should -Match '## London\n\n\[S1\] The charge'
        $marked | Should -Match '\n\[S2\] However'
        ($marked -replace '\[S\d+\] ', '') | Should -BeExactly $script:Doc
    }

    It 'writes the point, quote and reason from the sentences, adding the one that answers them' {
        $r = Convert '{"pov_summaries":{"builder":{"key_points":[{"taxonomy_node_id":"n-1","stance":"x","sentences":["[S1]"],"other_side":[],"reading":"test charges before expanding them","point":"the model''s own words"}]}}}'
        $p = $r.Reply.pov_summaries.builder.key_points[0]
        $p.verbatim | Should -BeExactly ($script:Doc.Substring($script:Doc.IndexOf('The charge'), $script:Doc.IndexOf('the start.') + 10 - $script:Doc.IndexOf('The charge')))
        $p.point | Should -BeExactly 'The charge cut traffic in the central zone by about 18% during its first year. However, congestion returned to earlier levels within a few years of the start. (Section: London) For the Builder camp, this could be a reason to test charges before expanding them.'
        $p.camp_reading | Should -BeExactly 'For the Builder camp, this could be a reason to test charges before expanding them.'
        $p.excerpt_context | Should -BeExactly 'London'
        $p.sentence_ids | Should -Be @('S1', 'S2')
        $p.PSObject.Properties.Name | Should -Not -Contain 'sentences'
        $p.stance | Should -Be 'x'
        $r.Stat.Added | Should -Be 1
    }

    It 'refuses a reason with <Case> and keeps the point' -ForEach @(
        @{ Case = 'another verb'; Reading = 'argue that charges work' }
        @{ Case = 'a new number'; Reading = 'require a 40% cut' }
        @{ Case = 'a new name'; Reading = 'study the results from Singapore' }
    ) {
        $r = Convert "{`"pov_summaries`":{`"builder`":{`"key_points`":[{`"sentences`":[`"S3`"],`"other_side`":[],`"reading`":`"$Reading`"}]}}}"
        $p = $r.Reply.pov_summaries.builder.key_points[0]
        $p.PSObject.Properties.Name | Should -Not -Contain 'camp_reading'
        $p.point | Should -BeExactly 'Transport for London blamed roadworks for most of the delays that drivers saw. (Section: London)'
        @($r.Stat.ReadingsRefused).Count | Should -Be 1
    }

    It 'drops and counts a point whose sentences cannot be used, and writes a claim as the sentences' {
        $r = Convert '{"pov_summaries":{"builder":{"key_points":[{"sentences":["S99"]},{"sentences":[]},{"sentences":["S1","S2","S3","S4"]}]}},"factual_claims":[{"claim":"Invented.","claim_label":"c","sentences":["S4"]}]}'
        @($r.Reply.pov_summaries.builder.key_points).Count | Should -Be 0
        @($r.Stat.Dropped).Count | Should -Be 3
        $r.Reply.factual_claims[0].claim | Should -BeExactly 'The fare structure of the scheme was left unchanged throughout that whole period.'
        $r.Reply.factual_claims[0].claim_label | Should -Be 'c'
    }

    It 'flags a name the model added to its proposition' {
        $r = Convert '{"pov_summaries":{"builder":{"key_points":[{"sentences":["S3"],"other_side":[],"canonical_proposition":"Roadworks in Stockholm cause delays"}]}}}'
        @($r.Stat.Unsourced) | Should -Be @('canonical_proposition (Stockholm)')
        @($r.Reply.pov_summaries.builder.key_points).Count | Should -Be 1
    }

    It 'keeps the copied text within the limit, one point per section first' {
        $got = InModuleScope AITriad {
            $words = 1..100 | ForEach-Object { "w$_" }
            $text = $words -join ' '
            $units = 1..4 | ForEach-Object { [pscustomobject]@{ Id = "S$_"; Section = $(if ($_ -le 2) { 'A' } else { 'B' }); Text = 'one two three four five six seven eight' } }
            $summary = [pscustomobject]@{
                pov_summaries  = [pscustomobject]@{ builder = [pscustomobject]@{ key_points = @(
                            [pscustomobject]@{ name = 'a1'; extraction_confidence = 0.9; sentence_ids = @('S1') }
                            [pscustomobject]@{ name = 'a2'; extraction_confidence = 0.8; sentence_ids = @('S2') }
                            [pscustomobject]@{ name = 'b1'; extraction_confidence = 0.1; sentence_ids = @('S3') }) } }
                factual_claims = @([pscustomobject]@{ sentence_ids = @('S1') }, [pscustomobject]@{ sentence_ids = @('S4') })
            }
            $limit = Limit-CopiedText -Summary $summary -Units $units -Text $text
            @{ Limit = $limit; Names = @($summary.pov_summaries.builder.key_points.name); Claims = @($summary.factual_claims).Count }
        }
        $got.Limit.Limit | Should -Be 20
        $got.Names | Should -Be @('a1', 'b1')
        $got.Claims | Should -Be 1     # the claim that repeats a kept sentence costs nothing
        $got.Limit.Dropped | Should -Be 2
    }

    It 'names the long sections that have neither a point nor an allowed reason' {
        $got = InModuleScope AITriad {
            $long = (1..150 | ForEach-Object { 'word' }) -join ' '
            $units = @(foreach ($s in 'A', 'B', 'C', 'D') { [pscustomobject]@{ Id = "S$s"; Section = $s; Text = $(if ($s -eq 'D') { 'short' } else { $long }) } })
            $summary = [pscustomobject]@{ factual_claims = @([pscustomobject]@{ sentence_ids = @('SA') }) }
            $sections = @(Get-CoverageSection -Units $units)
            @{ Sections = $sections; Missing = @(Get-UncoveredSection -Sections $sections -Summary $summary -Units $units -Explained @(
                        [pscustomobject]@{ section = 'B'; reason = 'No camp bearing' }, [pscustomobject]@{ section = 'C'; reason = 'too long' })) }
        }
        $got.Sections | Should -Be @('A', 'B', 'C')
        $got.Missing | Should -Be @('C')
    }
}
