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

    It 'writes the point and quote from the sentences, adding the one that answers them, and no camp reading' {
        $r = Convert '{"pov_summaries":{"builder":{"key_points":[{"taxonomy_node_id":"n-1","stance":"x","sentences":["[S1]"],"other_side":[],"reading":"test charges before expanding them","point":"the model''s own words"}]}}}'
        $p = $r.Reply.pov_summaries.builder.key_points[0]
        $p.verbatim | Should -BeExactly ($script:Doc.Substring($script:Doc.IndexOf('The charge'), $script:Doc.IndexOf('the start.') + 10 - $script:Doc.IndexOf('The charge')))
        $p.point | Should -BeExactly 'The charge cut traffic in the central zone by about 18% during its first year. However, congestion returned to earlier levels within a few years of the start. (Section: London)'
        $p.PSObject.Properties.Name | Should -Not -Contain 'camp_reading'
        $p.PSObject.Properties.Name | Should -Not -Contain 'reading'
        $p.excerpt_context | Should -BeExactly 'London'
        $p.sentence_ids | Should -Be @('S1', 'S2')
        $p.PSObject.Properties.Name | Should -Not -Contain 'sentences'
        $p.stance | Should -Be 'x'
        $r.Stat.Added | Should -Be 1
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

    It 'counts a quote folded in from another chunk, and drops the quote, not its point, over the limit' {
        $got = InModuleScope AITriad {
            $text = (1..100 | ForEach-Object { "w$_" }) -join ' '
            $units = 1..3 | ForEach-Object { [pscustomobject]@{ Id = "S$_"; Section = "Part $_"; Text = 'one two three four five six seven eight' } }
            $summary = [pscustomobject]@{
                pov_summaries  = [pscustomobject]@{ builder = [pscustomobject]@{ key_points = @(
                            [pscustomobject]@{ sentence_ids = @('S1'); evidence_spans = @([pscustomobject]@{ sentence_ids = @('S2') }) }) } }
                factual_claims = @([pscustomobject]@{ sentence_ids = @('S1'); evidence_spans = @([pscustomobject]@{ sentence_ids = @('S3') }) })
            }
            $limit = Limit-CopiedText -Summary $summary -Units $units -Text $text
            $point = $summary.pov_summaries.builder.key_points[0]
            @{ Limit = $limit; Kept = @($point.evidence_spans).Count; ClaimKept = @($summary.factual_claims[0].evidence_spans).Count
                Missing = @(Get-UncoveredSection -Sections 'Part 1', 'Part 2', 'Part 3' -Summary $summary -Units $units) }
        }
        $got.Limit.Words | Should -Be 16
        $got.Kept | Should -Be 1
        $got.ClaimKept | Should -Be 0
        $got.Limit.QuotesDropped | Should -Be 1
        $got.Limit.Dropped | Should -Be 0
        $got.Missing | Should -Be @('Part 3')    # a folded quote covers its section
    }

    It 'keeps the sentence ids of a folded point or claim as a list' {
        $got = InModuleScope AITriad {
            @{ Point = (New-CmKeyPointSpan ([pscustomobject]@{ point = 'p'; sentence_ids = @('S2') })) | ConvertTo-Json -Compress
                Claim = (New-CmClaimSpan ([pscustomobject]@{ claim = 'c'; sentence_ids = @('S3') })) | ConvertTo-Json -Compress }
        }
        $got.Point | Should -BeLike '*"sentence_ids":`["S2"`]*'
        $got.Claim | Should -BeLike '*"sentence_ids":`["S3"`]*'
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

Describe 'Where a copied passage is cut (t/3395#48)' -Tag 'unit', 'topic' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        function script:Convert([string]$Text, [string]$Json, [string]$Title = '') {
            InModuleScope AITriad -Parameters @{ T = $Text; J = $Json; N = $Title } { param($T, $J, $N)
                $reply = $J | ConvertFrom-Json
                $stat = Convert-SentenceReply -Reply $reply -Units (Get-SentenceUnit -Text $T).Units -Text $T -CampLabels @{ builder = 'Builder' } -Title $N
                [pscustomobject]@{ Reply = $reply; Stat = $stat }
            }
        }
        $script:Body = "## tolls`n`nThe scheme was opened by the council of Leeds in the spring.`nThe agency collects the charge at every entry point each day.`nOf this, a large share pays for running the collection system itself.`n"
    }

    It 'brings in the sentence before when no name is in sight, and writes the title beside the section' {
        $r = Convert $script:Body '{"pov_summaries":{"builder":{"key_points":[{"sentences":["S2"],"other_side":[]}]}}}' 'Road charges'
        $p = $r.Reply.pov_summaries.builder.key_points[0]
        $p.sentence_ids | Should -Be @('S1', 'S2')
        $p.point | Should -BeLike '*(Document: Road charges; Section: tolls)'
        $r.Stat.NameWords | Should -BeGreaterThan 5
    }

    It 'reads ''Of this'' as pointing back' {
        (Convert $script:Body '{"pov_summaries":{"builder":{"key_points":[{"sentences":["S3"],"other_side":[]}]}}}').Reply.pov_summaries.builder.key_points[0].sentence_ids | Should -Contain 'S2'
    }

    It 'replaces a claim label that names a place or a number the sentences do not' {
        $r = Convert $script:Body '{"factual_claims":[{"sentences":["S1"],"claim_label":"York opened the scheme"},{"sentences":["S1"],"claim_label":"Council opened the scheme"}]}'
        $r.Reply.factual_claims[0].claim_label | Should -BeExactly 'tolls: The scheme was opened by the council of'
        $r.Reply.factual_claims[1].claim_label | Should -BeExactly 'Council opened the scheme'
        $r.Stat.LabelsReplaced | Should -Be 1
        $r.Reply.factual_claims[0].claim_label_source | Should -Be 'code'
        $r.Reply.factual_claims[1].PSObject.Properties.Name | Should -Not -Contain 'claim_label_source'
    }

    It 'asks once more about a long section that got nothing, and saves what comes back' {
        $got = InModuleScope AITriad {
            $words = (1..30 | ForEach-Object { "Entry $_ records the weather and the tide table." }) -join ' '
            $text = "## North`n`nOutput rose with each new turbine design.`n`n## South`n`n$words"
            $units = (Get-SentenceUnit -Text $text).Units
            $context = @{ Text = $text; Title = ''; Units = $units; Labels = @{ builder = 'Builder' }; Sections = @('South'); Stat = New-CopiedStat; Explained = [System.Collections.Generic.List[object]]::new() }
            $summary = [pscustomobject]@{ pov_summaries = [pscustomobject]@{} ; factual_claims = @() }
            $again = Get-SentenceFollowUp -Context $context -Summary $summary
            $script:Id = ($units | Where-Object Section -EQ 'South' | Where-Object Selectable | Select-Object -First 1).Id
            Mock Invoke-AIApi { [pscustomobject]@{ Text = "{`"pov_summaries`":{`"builder`":{`"key_points`":[{`"sentences`":[`"$script:Id`"],`"other_side`":[]}]}}}"; Backend = 'stub' } }
            $null = Invoke-SentenceFollowUp -Context $context -Summary $summary -Prompt $again.Text -SystemInstruction 's' -Model 'gemini-3.5-flash-lite' -ApiKey 'k' -Temperature 0 -MaxTokens 100 -DocId 'd'
            [pscustomobject]@{ Asked = $again.Text; Summary = $summary; After = Get-SentenceFollowUp -Context $context -Summary $summary }
        }
        $got.Asked | Should -Match '## South\n\[S\d+\] Entry 1'
        $got.Asked | Should -Not -Match 'turbine'
        @($got.Summary.pov_summaries.builder.key_points).Count | Should -Be 1
        $got.After | Should -BeNullOrEmpty
    }

    It 'lists every long section with no point for the reviewer, the model''s reason marked as the model''s' {
        $notes = InModuleScope AITriad {
            $context = @{ Text = 'one two'; Units = @(); Tables = 2; Sections = @('South', 'West'); Stat = New-CopiedStat; Explained = [System.Collections.Generic.List[object]]::new() }
            $context.Explained.Add([pscustomobject]@{ section = 'South'; reason = 'no camp bearing' })
            $summary = [pscustomobject]@{ pov_summaries = [pscustomobject]@{}; factual_claims = @() }
            Complete-SentenceSummary -Context $context -Summary $summary -DocId 'd' 3>$null 6>$null
            $summary.review_notes
        }
        @($notes.sections_not_covered.section) | Should -Be @('South', 'West')
        @($notes.sections_not_covered.model_reason) | Should -Be @('no camp bearing', $null)
        $notes.tables_skipped | Should -Be 2
        $notes.left_out_over_copy_limit | Should -Be 0
    }
}

Describe 'The chunked path on a new topic (t/3437)' -Tag 'unit', 'topic' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        $script:OldRoot = $env:AI_TRIAD_DATA_ROOT
        $env:AI_TRIAD_DATA_ROOT = Join-Path $TestDrive 'pack-a'
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a') -Destination $env:AI_TRIAD_DATA_ROOT -Recurse
        $filler = (1..30 | ForEach-Object { "Site log entry $_ records the weather, the crew on duty and the tide table." }) -join ' '
        $script:LongDoc = "## North`n`nOutput rose with each new turbine design.`n`n$filler`n`n## South`n`nThe harbour landing silted after dredging.`n`n$filler"

        $script:Run = InModuleScope AITriad -Parameters @{ T = $script:LongDoc; Dir = $TestDrive } { param($T, $Dir)
            $script:Doc = $T
            $script:Asked = [System.Collections.Generic.List[string]]::new()
            $script:Saved = $null
            $script:ContextRotStages = @()
            Mock Read-SnapshotForModel { $script:Doc }
            Mock Split-DocumentChunks { $at = $Text.IndexOf('## South'); @($Text.Substring(0, $at).Trim(), $Text.Substring($at)) }
            Mock Get-RelevantTaxonomyNodes { $null }
            Mock Invoke-BatchEmbeddings { @{} }
            Mock Get-TextEmbedding { $null }
            Mock Invoke-AIApi {
                $script:Asked.Add($Prompt)
                # Each part's reply names the sentence that part holds.
                $id = [regex]::Match($Prompt, '\[(S\d+)\] (?:Output rose|The harbour landing)').Groups[1].Value
                $camp = if ($script:Asked.Count -eq 1) { 'builder' } else { 'steward' }
                $reply = @{ pov_summaries = @{ $camp = @{ key_points = @(@{ sentences = @($id); other_side = @(); reading = 'study this further'; taxonomy_node_id = $null; category = 'Beliefs' }) } }; factual_claims = @(@{ sentences = @($id); claim_label = 'a claim' }); unmapped_concepts = @() }
                [pscustomobject]@{ Text = ($reply | ConvertTo-Json -Depth 10); Backend = 'stub'; Truncated = $false; Usage = $null }
            }
            Mock Finalize-Summary { $script:Saved = $SummaryObject; @{ Success = $true } }
            $null = Invoke-ChunkedSummary -Doc @{ DocId = 'd'; PovTags = @('builder', 'steward'); Meta = [pscustomobject]@{ title = 'T'; pov_tags = @('builder', 'steward'); topic_tags = @('t') }; SnapshotFile = 's.md' } -ApiKey 'k' -Model 'gemini-3.5-flash-lite' -Temperature 0.1 `
                -TaxonomyVersion 'v1' -TaxonomyJson '{}' -SystemPromptTemplate 'SYS' -OutputSchema '{}' -SummariesDir $Dir -Now '2026-01-01' 3>$null 6>$null
            [pscustomobject]@{ Asked = $script:Asked.ToArray(); Saved = $script:Saved }
        }
    }
    AfterAll { $env:AI_TRIAD_DATA_ROOT = $script:OldRoot }

    It 'numbers the sentences once over the whole document, so each part has its own numbers' {
        @($script:Run.Asked).Count | Should -Be 2
        $first = @([regex]::Matches($script:Run.Asked[0], '\[S(\d+)\] ') | ForEach-Object { [int]$_.Groups[1].Value })
        $second = @([regex]::Matches($script:Run.Asked[1], '\[S(\d+)\] ') | ForEach-Object { [int]$_.Groups[1].Value })
        ($second | Measure-Object -Minimum).Minimum | Should -BeGreaterThan ($first | Measure-Object -Maximum).Maximum
    }

    It 'says there is nothing to quote, before any call, for a document of headings and tables (t/3455)' {
        InModuleScope AITriad {
            { Get-SentenceSummaryContext -SnapshotText "# Fees`n`n| City | Fee |`n|---|---|`n| Leeds | 12 |`n" -Title 'Fee table' } |
                Should -Throw '*Fee table*no sentence that can be quoted*'
        }
    }

    It 'saves copied points and claims from both parts' {
        $b = $script:Run.Saved.pov_summaries.builder.key_points[0]
        $s = $script:Run.Saved.pov_summaries.steward.key_points[0]
        $b.verbatim | Should -BeExactly 'Output rose with each new turbine design.'
        $s.point | Should -BeExactly 'The harbour landing silted after dredging. (Document: T; Section: South)'
        @($script:Run.Saved.factual_claims.claim) | Should -Be @('Output rose with each new turbine design.', 'The harbour landing silted after dredging.')
        "$($script:Run.Saved | ConvertTo-Json -Depth 20)" | Should -Not -Match 'sections_without_points|"other_side"|"sentences"|\[S\d+\]'
    }
}
