# Tag: ingestion (t/1265)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Claim-extraction spec r5 step 1 on the baseline converter (t/1265, W1): sentences, hyphen joins, page furniture,
    blocks, page-break joins, non-claim marks, quality flags, structural evidence, parse_version. Hand-made inputs; the
    fixtures CL writes (t/1266, format A9) are added as they land. Layout-dependent cases are not asserted here.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:Store([string]$Text, [hashtable]$Meta = @{ title = 'T'; source_type = 'pdf' }) {
        & (Get-Module AITriad) { param($t, $m) Convert-SnapshotToSegmentStore -Text $t -Metadata $m -DocId 'x' } $Text $Meta
    }
}

Describe 'Split-ClaimSegSentence' -Tag 'ingestion' {
    It '<Name>' -ForEach @(
        @{ Name = 'splits plain sentences'; In = 'One thing. Another thing! A third?'; N = 3 }
        @{ Name = 'does not split at an abbreviation'; In = 'Dr. Smith spoke with Prof. Jones about it.'; N = 1 }
        @{ Name = 'does not split inside a decimal or a dotted acronym'; In = 'It rose 3.5% in the U.S. last year. Then it fell.'; N = 2 }
        @{ Name = 'does not split at et al. or a bracketed citation'; In = 'Smith et al. found it [12]. Jones did not.'; N = 2 }
        @{ Name = 'does not split inside a parenthetical author-year citation'; In = 'It was shown (Smith et al., 2020). Others agree.'; N = 2 }
        @{ Name = 'splits before an opening quote'; In = 'He left. "We will return," she said.'; N = 2 }
    ) {
        InModuleScope AITriad -Parameters @{ In = $In; N = $N } {
            @(Split-ClaimSegSentence -Paragraph $In).Count | Should -Be $N
        }
    }
    It 'keeps the sentence text intact (protected marks are restored)' {
        InModuleScope AITriad {
            $s = @(Split-ClaimSegSentence -Paragraph 'It rose 3.5% in the U.S. last year. Then it fell.')
            $s[0] | Should -BeExactly 'It rose 3.5% in the U.S. last year.'
        }
    }
}

Describe 'Join-ClaimSegHyphenBreak' -Tag 'ingestion' {
    It 'joins a hyphenated word when the joined form occurs elsewhere, keeps the hyphen otherwise' {
        InModuleScope AITriad {
            $r = Join-ClaimSegHyphenBreak -Text "The government of the state and the govern-`nment rules apply. A well-`nknown fact."
            $r.Text | Should -Match 'the government rules'
            $r.Text | Should -Match 'well-known'
            $r.Joined | Should -Be 1
            $r.Kept | Should -Be 1
        }
    }
}

Describe 'Remove-ClaimSegPageFurniture' -Tag 'ingestion' {
    It 'removes a repeated header and page numbers across form-feed pages, keeps ordinary lines' {
        InModuleScope AITriad {
            $words = 'apples', 'bridges', 'clouds', 'dragons', 'engines', 'forests'
            $pages = 1..6 | ForEach-Object { "ACME Annual Report $_`nBody line about $($words[$_ - 1]) is unique.`n$_" }
            $r = Remove-ClaimSegPageFurniture -Text ($pages -join "`f")
            $r.PageMode | Should -Be 'form_feed'
            ($r.Pages -join "`n") | Should -Not -Match 'ACME Annual Report'
            ($r.Pages -join "`n") | Should -Match 'Body line about clouds is unique'
            @($r.Removed).Count | Should -BeGreaterThan 0
        }
    }
    It 'with no page markers uses pseudo-pages and says so; a short text is left alone' {
        InModuleScope AITriad {
            $r = Remove-ClaimSegPageFurniture -Text "Only a short text.`nTwo lines."
            $r.PageMode | Should -Be 'single'
            @($r.Removed).Count | Should -Be 0
        }
    }
    It 'never removes table rows or list items even when they repeat' {
        InModuleScope AITriad {
            $pages = 1..6 | ForEach-Object { "| a | b |`n- item`nText $_." }
            $r = Remove-ClaimSegPageFurniture -Text ($pages -join "`f")
            ($r.Pages -join "`n") | Should -Match '\| a \| b \|'
            ($r.Pages -join "`n") | Should -Match '- item'
        }
    }
}

Describe 'Convert-SnapshotToSegmentStore' -Tag 'ingestion' {
    It 'joins a hard wrap inside a list item into that item, but not into a following list item or paragraph' {
        $t = "The aims are:`n`n- reduce the burden on the`n`nsmall firms that cannot afford it`n- second item ends here.`n`nNext paragraph."
        $s = script:Store $t
        $items = @($s.segments | Where-Object { $_.kind -eq 'list_item' } | ForEach-Object { $_.text })
        $items.Count | Should -Be 2
        $items[0] | Should -Be 'reduce the burden on the small firms that cannot afford it'
        @($s.log | Where-Object { $_ -like 'hard-wrap joins: 1 *' }).Count | Should -Be 1
    }
    It 'does not merge a page number (digits only) into prose, nor one URL line into the next' {
        $t = "Text before the page number ends without a stop`nand carries on a second line`n248`n`nlower case text after the number.`n`nSee https://example.org/a/very/long/path`n`nhttps://example.org/second"
        $s = script:Store $t
        @($s.log | Where-Object { $_ -like 'hard-wrap joins:*' }).Count | Should -Be 0
    }
    It 'does not join across a table-like break (tab or run of spaces) even when the next line is lower case' {
        $t = "Region`tShare of total`n`nnorth`t12 percent`n`nQuarter figures   rose steadily`n`nnext line is lower case."
        $s = script:Store $t
        @($s.log | Where-Object { $_ -like 'hard-wrap joins:*' }).Count | Should -Be 0
    }
    It 'does not join after a footnote-marked sentence end, after a heading-like line, or before a table-like line; joins a hyphen wrap' {
        $t = "Competition drives the rule.2`n`nlowercase start after a footnote-marked end stays a new paragraph.`n`nGovernance of Foundation Models`n`nlowercase after a heading-like line must not join.`n`nThe pro-`n`ncompetitive effect of pro-competitive rules is pro-`n`ncompetitive."
        $s = script:Store $t
        $texts = @($s.segments | ForEach-Object { $_.text })
        ($texts | Where-Object { $_ -like 'Competition drives the rule.2*lowercase*' }).Count | Should -Be 0
        ($texts | Where-Object { $_ -like 'Governance of Foundation Models*lowercase*' }).Count | Should -Be 0
        ($texts | Where-Object { $_ -like '*pro-competitive*' }).Count | Should -BeGreaterThan 0
        @($texts | Where-Object { $_ -like 'The pro-' -or $_ -eq 'competitive.' }).Count | Should -Be 0
    }
    It 'joins a blank line that is only a PDF hard wrap (t/1493): one sentence stays one segment; headings, list items and table rows are never joined' {
        $t = "# Findings`n`nThe regulator proposed a rule for the growing class of intangible`n`ngoods and services across the sector, which firms oppose.`n`nSecond real paragraph starts here. It ends properly.`n`nThe following apply:`n`n- first item runs on`n`n- second item`n`nA line that stops without a stop`n`n| A | B |`n| --- | --- |`n| 1 | 2 |`n`nThe next paragraph is capitalised."
        $s = script:Store $t
        $texts = @($s.segments | ForEach-Object { $_.text })
        ($texts | Where-Object { $_ -like 'The regulator proposed a rule for the growing class of intangible goods and services across the sector, which firms oppose.' }).Count | Should -Be 1
        ($texts | Where-Object { $_ -eq 'goods and services across the sector, which firms oppose.' }).Count | Should -Be 0
        ($texts | Where-Object { $_ -eq 'first item runs on' -or $_ -like '- first*' -or $_ -like 'first item*' }).Count | Should -BeGreaterThan 0
        ($texts | Where-Object { $_ -like '*second item*' }).Count | Should -Be 1
        ($texts | Where-Object { $_ -eq 'A line that stops without a stop' }).Count | Should -Be 1
        @($s.segments | Where-Object { $_.kind -eq 'heading' }).Count | Should -Be 1
        @($s.log | Where-Object { $_ -like 'hard-wrap joins: 1 *' }).Count | Should -Be 1
        foreach ($g in @($s.segments)) { $s.canonical_text.Substring($g.start, $g.end - $g.start) | Should -BeExactly $g.text }
    }
    It 'normalises the text to NFC before offsets are assigned, so every segment span indexes the canonical text' {
        $dec = 'Caf' + [char]0x65 + [char]0x301 + ' rules apply. Second sentence here.'
        $s = script:Store ($dec)
        $s.canonical_text.IsNormalized([System.Text.NormalizationForm]::FormC) | Should -BeTrue
        $s.canonical_text | Should -Match 'Café'
        foreach ($g in @($s.segments)) { $s.canonical_text.Substring($g.start, $g.end - $g.start) | Should -BeExactly $g.text }
        @($s.log) -contains 'normalised to NFC' | Should -BeTrue
    }
    It 'builds headings, a heading path, sentences, a list, a table and ids in reading order' {
        $t = "# 4 Obligations`n`n## 4.2 Disclosure`n`nFirms must disclose. Critics disagree.`n`nThe following apply:`n`n- first`n- second`n`nTable 1: Shares`n`n| Sector | Share |`n| --- | --- |`n| Finance | 40 |"
        $s = script:Store $t
        @($s.segments).Count | Should -Be 9
        ($s.segments.id -join ',') | Should -Be 's1,s2,s3,s4,s5,s6,s7,s8,s9'
        $s.segments[2].heading_path | Should -Be '4 Obligations > 4.2 Disclosure'
        @($s.segments | Where-Object kind -eq 'heading' | Where-Object eligible).Count | Should -Be 0
        @($s.segments | Where-Object kind -eq 'list_item').Count | Should -Be 2
        @($s.segments | Where-Object kind -eq 'table_row').Count | Should -Be 1
    }
    It 'gives every segment start and end offsets into the canonical text (t/1412)' {
        $t = "# 4 Obligations`n`nFirms must disclose. Critics disagree. Dr. Smith (Smith et al., 2020) replied.`n`nThe following apply:`n`n- first`n- second`n`nTable 1: Shares`n`n| Sector | Share |`n| --- | --- |`n| Finance | 40 |`n`nCaf`u{e9} r`u{e9}sum`u{e9} `u{1F600} emoji sentence."
        $s = script:Store $t
        $s.canonical_text.Length | Should -BeGreaterThan 0
        foreach ($g in $s.segments) {
            $g.end | Should -BeGreaterThan $g.start
            $s.canonical_text.Substring($g.start, $g.end - $g.start) | Should -BeExactly $g.text
        }
        $s.canonical_sha256 | Should -Match '^[0-9a-f]{64}$'
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($s.canonical_text)
        (-join ([System.Security.Cryptography.SHA256]::HashData($bytes) | ForEach-Object { $_.ToString('x2') })) | Should -Be $s.canonical_sha256
        # segments do not overlap and are in order
        for ($i = 1; $i -lt @($s.segments).Count; $i++) { $s.segments[$i].start | Should -BeGreaterOrEqual $s.segments[$i - 1].end }
    }
    It 'pins the canonical layout: a golden string, its offsets and its sha256 (t/1412)' {
        # sentences of a paragraph joined by one space, other segments by one newline, blocks by a blank line, list marker stripped
        $s = script:Store ([string]::Join("`n", '# Head', '', 'One. Two.', '', '- item a', '- item b', '', 'Last par.'))
        $s.canonical_text | Should -BeExactly "Head`n`nOne. Two.`n`nitem a`nitem b`n`nLast par."
        ($s.segments | ForEach-Object { "$($_.id) $($_.start)-$($_.end)" }) -join ',' | Should -Be 's1 0-4,s2 6-10,s3 11-15,s4 17-23,s5 24-30,s6 32-41'
        $s.canonical_sha256 | Should -Be '261e5f72f2a63d2f2308f96354c54a8fcb305a22648a5eebc9c53a0640078a2b'
    }
    It 'counts offsets in UTF-16 code units: an emoji (a surrogate pair) before a sentence shifts the next offset by 2, not 1' {
        $s = script:Store "Smile `u{1F600} here. Next one."
        $s.segments[0].end | Should -Be ("Smile `u{1F600} here.".Length)
        $s.segments[0].end | Should -Be 14                     # 'Smile ' 6 + 2 units + ' here.' 6
        $s.segments[1].start | Should -Be 15
        $s.canonical_text.Substring($s.segments[1].start, $s.segments[1].end - $s.segments[1].start) | Should -BeExactly 'Next one.'
    }
    It 'attaches structural evidence by code: table header and caption, list lead-in' {
        $t = "Table 1: Shares`n`n| Sector | Share (%) |`n| --- | --- |`n| Finance | 40 |`n`nThe following apply:`n`n- first`n- second"
        $s = script:Store $t
        $row = @($s.segments | Where-Object kind -eq 'table_row')[0]
        $ev = & (Get-Module AITriad) { param($st, $id) Get-ClaimSegmentEvidence -Store $st -SegmentId $id } $s $row.id
        $ev.Header | Should -Contain '| Sector | Share (%) |'
        $ev.Caption | Should -Be 'Table 1: Shares'
        $li = @($s.segments | Where-Object kind -eq 'list_item')[0]
        $ev2 = & (Get-Module AITriad) { param($st, $id) Get-ClaimSegmentEvidence -Store $st -SegmentId $id } $s $li.id
        $ev2.LeadIn | Should -Be 'The following apply:'
    }
    It 'marks references, table-of-contents lines and bare URLs as not eligible, with a reason' {
        $t = "# Contents`n`nIntroduction ........ 3`n`n# Body`n`nA real claim is made here.`n`n# References`n`nSmith, J. (2020). A paper. Journal.`n`n# After`n`nhttps://example.org/x"
        $s = script:Store $t
        ($s.segments | Where-Object { $_.drop_reason -eq 'table_of_contents' }).Count | Should -BeGreaterThan 0
        ($s.segments | Where-Object { $_.drop_reason -eq 'citation_list' }).Count | Should -BeGreaterThan 0
        ($s.segments | Where-Object { $_.drop_reason -eq 'bare_url' }).Count | Should -Be 1
        (@($s.segments | Where-Object { $_.text -like 'A real claim*' })[0]).eligible | Should -BeTrue
    }
    It 'joins a sentence split by a page break, and flags one that cannot be joined' {
        $joined = script:Store "First page ends mid sentence and`fcontinues on the next page. Next one."
        (@($joined.segments | Where-Object kind -eq 'sentence')[0]).text | Should -Match 'mid sentence and continues on the next page\.$'
        $unjoined = script:Store "First page ends mid sentence and`fThe next page starts a new sentence."
        @($unjoined.flags | Where-Object { $_.flags -contains 'page_break_unjoined' }).Count | Should -Be 1
    }
    It 'flags a block that is mostly non-letters, and one made of very short segments' {
        $s = script:Store "#### ---- 12 34 56 ---- >>> 99 88 ----`n`nOk. No. Hi. Yo. Up. On."
        $names = @($s.flags | ForEach-Object { $_.flags }) -join ','
        $names | Should -Match 'non_letter_share'
        $names | Should -Match 'short_segments'
    }
    It 'logs the fallbacks it took (no coordinates, no page markers, reading order not evaluated)' {
        $s = script:Store "Just text."
        ($s.log -join ' ') | Should -Match 'geometric rule unavailable'
        ($s.log -join ' ') | Should -Match 'no_page_markers'
        ($s.log -join ' ') | Should -Match 'reading order: not evaluated'
    }
    It 'parse_version is stable for the same text and changes when a segment changes' {
        $a = script:Store "One. Two."
        $b = script:Store "One. Two."
        $c = script:Store "One. Three."
        $a.parse_version | Should -Be $b.parse_version
        $a.parse_version | Should -Not -Be $c.parse_version
        $a.raw_document_hash | Should -Be $b.raw_document_hash
    }
    It 'repairs cp437 encoding damage before segmenting (the same inverse as on every model read)' {
        # U+2019 stored as U+00C6 (cp1252-as-cp437), with enough typographic evidence for the gate.
        $ae = [string][char]0x00C6
        $t = "The firm${ae}s plan is clear. It${ae}s also bold. We${ae}ll see. They${ae}re ready."
        $s = script:Store $t
        ($s.segments.text -join ' ') | Should -Not -Match $ae
        ($s.log -join ' ') | Should -Match 'encoding repaired'
    }
    It 'stratum follows the pilot rule: web_article, transcript, statutory, paper, report' {
        InModuleScope AITriad {
            Get-ClaimSegDocumentStratum -SourceType 'web_article' -Text 'x' | Should -Be 'web_article'
            Get-ClaimSegDocumentStratum -SourceType 'plaintext' -Text 'x' | Should -Be 'transcript'
            Get-ClaimSegDocumentStratum -Title 'Abstract algebra notes' -Text 'plain' | Should -Be 'report'
            Get-ClaimSegDocumentStratum -Title 'x' -Text 'Abstract. We study things.' | Should -Be 'paper'
            $law = 'Sec. 1 text. Section 2 text. Sec. 3. Section 4. "A" means x. "B" means y. "C" means z.'
            Get-ClaimSegDocumentStratum -Title 'Algorithmic Accountability Act of 2022' -Text $law | Should -Be 'statutory'
        }
    }

    # CL's review requests on #5965 (p/70#342).
    It 'splits after a lower-case or plain "no." but not inside "No. 5" (abbreviations are exact case, No only before a digit)' {
        InModuleScope AITriad {
            @(Split-ClaimSegSentence -Paragraph 'I said no. Then it stopped.').Count | Should -Be 2
            @(Split-ClaimSegSentence -Paragraph 'Bill No. 5 applies here. Next sentence.').Count | Should -Be 2
            @(Split-ClaimSegSentence -Paragraph 'See the ed. note. Then more.').Count | Should -Be 2
        }
    }
    It 'logs the removed furniture lines (first 20 and the count), not only the count' {
        $w = 'apples', 'bridges', 'clouds', 'dragons', 'engines', 'forests'
        $pages = 1..6 | ForEach-Object { "ACME Annual Report $_`nBody text about $($w[$_ - 1]) in prose.`n$_" }
        $s = script:Store ($pages -join "`f")
        ($s.log -join ' ') | Should -Match 'furniture removed \(first \d+ of \d+\)'
        ($s.log -join ' ') | Should -Match 'ACME Annual Report 1'
    }
    It 'finds a table caption that follows the table, and flags a table with no header row' {
        $after = script:Store "| A | B |`n| --- | --- |`n| 1 | 2 |`n`nTable 2: Totals by year`n`nThen text."
        $blk = @($after.blocks | Where-Object kind -eq 'table')[0]
        $blk.caption | Should -Not -BeNullOrEmpty
        $noHeader = script:Store "| 1 | 2 |`n| 3 | 4 |"
        @($noHeader.flags | Where-Object { $_.flags -contains 'table_no_header' }).Count | Should -Be 1
    }
}

Describe 'Segmenter rules pinned (Quality p/43#337)' -Tag 'ingestion' {
    It 'furniture: 40% of 10 pages removes a short repeated line, 20% keeps it, and a line over 100 characters is never furniture' {
        InModuleScope AITriad {
            $words = 'apples', 'bridges', 'clouds', 'dragons', 'engines', 'forests', 'glaciers', 'harbors', 'islands', 'jungles'
            $long = 'This repeated line is deliberately longer than one hundred characters so that the furniture cap must keep it in place on every page.'
            $four = 1..10 | ForEach-Object { "Unique $($words[$_ - 1]) text.`n$(if ($_ -le 4) { 'Shared Header' })`n$(if ($_ -le 2) { 'Rare Header' })`n$long" }
            $r = Remove-ClaimSegPageFurniture -Text ($four -join "`f")
            $all = $r.Pages -join "`n"
            $all | Should -Not -Match 'Shared Header'
            $all | Should -Match 'Rare Header'
            ([regex]::Matches($all, 'deliberately longer than one hundred')).Count | Should -Be 10
        }
    }
    It 'short segments: more than 30% under four words is flagged, 25% is not' {
        $flagged = script:Store 'Ok. No. This sentence is long enough to count here. Another long enough sentence appears.'
        @($flagged.flags | Where-Object { $_.flags -contains 'short_segments' }).Count | Should -Be 1
        $clean = script:Store 'Ok. This sentence is long enough to count here. Another long enough sentence appears. A fourth sentence is also long enough.'
        @($clean.flags | Where-Object { $_.flags -contains 'short_segments' }).Count | Should -Be 0
    }
    It 'abbreviations, acronyms, initials and bracketed citations do not end a sentence' {
        InModuleScope AITriad {
            @(Split-ClaimSegSentence -Paragraph 'Mrs. Lee spoke at the U.S. embassy. Then she left.').Count | Should -Be 2
            @(Split-ClaimSegSentence -Paragraph 'See Fig. 3 for details of the U.K. case. Next point.').Count | Should -Be 2
            @(Split-ClaimSegSentence -Paragraph 'J. R. Smith agreed [12]. Others did not [3, 4].').Count | Should -Be 2
        }
    }
    It 'every reference-like section heading drops its segments: references, bibliography, works cited, sources, endnotes' {
        foreach ($h in 'Bibliography', 'Works Cited', 'Sources', 'Endnotes', 'Further reading') {
            $s = script:Store "# $h`n`nSmith, J. (2020). A paper. Journal of Things."
            (@($s.segments | Where-Object { $_.kind -eq 'sentence' } | Where-Object { $_.drop_reason -eq 'citation_list' })).Count | Should -BeGreaterThan 0
        }
    }
    It 'a page break after a finished sentence is not joined, even when the next page starts in lower case' {
        $s = script:Store "The first page ends here.`fnext page begins in lower case."
        @($s.segments | Where-Object kind -eq 'sentence').Count | Should -Be 2
        @($s.flags | Where-Object { $_.flags -contains 'page_break_unjoined' }).Count | Should -Be 0
    }
    It 'a numbered line near the end of a page is a footnote; a "1." list item is a list item; the footnote attaches to the cited segment on its own page only' {
        $pageOne = "Body text with a marker.[1] More text here that goes on.`n`n1 The footnote text for page one.`f"
        $pageTwo = "Another page.[1] Its own sentence follows.`n`n1 A different footnote for page two."
        $s = script:Store ($pageOne + $pageTwo)
        @($s.segments | Where-Object kind -eq 'footnote').Count | Should -Be 2
        $cited = @($s.segments | Where-Object { $_.kind -eq 'sentence' -and $_.page -eq 2 -and $_.text -like '*Another page*' })[0]
        $ev = & (Get-Module AITriad) { param($st, $id) Get-ClaimSegmentEvidence -Store $st -SegmentId $id } $s $cited.id
        $ev.Footnotes | Should -Be @('A different footnote for page two.')
        $list = script:Store "Page text.`n`n1. a real list item`n2. another one`f"
        @($list.segments | Where-Object kind -eq 'footnote').Count | Should -Be 0
        @($list.segments | Where-Object kind -eq 'list_item').Count | Should -Be 2
    }
    It 'a table that is only a header and a separator (no data rows) does not crash step 1 (found on the pilot sample)' {
        $st = script:Store "Intro paragraph here.`n`n| Item | Value |`n|---|---|`n`nAfter the table."
        @($st.segments).Count | Should -BeGreaterThan 0
    }
    It 'stratum thresholds: 25 table rows is table_heavy and 24 is not; 4 section references and 3 definitions make an act statutory, 3 references do not' {
        InModuleScope AITriad {
            $rows = { param($n) (1..$n | ForEach-Object { "| a$_ | b |" }) -join "`n" }
            Get-ClaimSegDocumentStratum -Title 'x' -Text (& $rows 25) | Should -Be 'table_heavy'
            Get-ClaimSegDocumentStratum -Title 'x' -Text (& $rows 24) | Should -Be 'report'
            $defs = '"A" means x. "B" means y. "C" means z.'
            Get-ClaimSegDocumentStratum -Title 'Test Act of 2022' -Text ("Sec. 1. Sec. 2. Sec. 3. Sec. 4. $defs") | Should -Be 'statutory'
            Get-ClaimSegDocumentStratum -Title 'Test Act of 2022' -Text ("Sec. 1. Sec. 2. Sec. 3. $defs") | Should -Be 'report'
        }
    }
}

Describe 'Pseudo-page boundary inside a paragraph (t/1493 follow-up, CL p/70#449)' -Tag 'ingestion' {
    It 'one long sentence wrapped over many single-newline lines stays one segment across the 3,000-character pseudo-page boundary' {
        $lines = 1..120 | ForEach-Object { "w" + [string]([char](97 + ($_ % 26))) + [string]([char](97 + [int][Math]::Floor($_ / 26))) + " opens one very long running sentence that never stops for a full stop" }
        $t = ($lines -join "`n") + " and finally ends here.`n`nNext paragraph."
        $s = script:Store $t
        $one = @($s.segments | Where-Object { $_.kind -eq 'sentence' -and $_.text -like 'w*ends here.' })
        $one.Count | Should -Be 1
        @($s.segments | Where-Object { $_.kind -eq 'sentence' }).Count | Should -Be 2
        @($s.log | Where-Object { $_ -like '*pseudo_pages*' }).Count | Should -BeGreaterThan 0
    }
    It 'a real blank line at a pseudo-page boundary still ends the paragraph (control)' {
        $lines = 1..60 | ForEach-Object { "f" + [string]([char](97 + ($_ % 26))) + [string]([char](97 + [int][Math]::Floor($_ / 26))) + " opens the first paragraph that never stops for a full stop" }
        $t = ($lines -join "`n") + "`n`n" + ((1..60 | ForEach-Object { "G" + [string]([char](97 + ($_ % 26))) + [string]([char](97 + [int][Math]::Floor($_ / 26))) + " opens the second paragraph that never stops either" }) -join "`n") + " and ends.`n"
        $s = script:Store $t
        @($s.segments | Where-Object { $_.kind -eq 'sentence' }).Count | Should -BeGreaterThan 1
    }
}

Describe 'Hard-wrap join guards, one test each (t/1475, Quality p/43#487)' -Tag 'ingestion' {
    BeforeAll {
        function script:Joins([string]$Text) {
            $s = script:Store $Text
            $m = @($s.log | Where-Object { $_ -like 'hard-wrap joins: *' })
            if ($m.Count -eq 0) { 0 } else { [int](($m[0] -replace '^hard-wrap joins: (\d+) .*$', '$1')) }
        }
    }
    It 'control: an open paragraph followed by a lower-case line joins' {
        script:Joins "The rule that applies to firms and`n`nregulators alike was adopted." | Should -Be 1
    }
    It 'paragraph: a tab in the last line blocks the join' {
        script:Joins "Region`tfigures rose and`n`nregulators alike was adopted." | Should -Be 0
    }
    It 'paragraph: a list marker on the next line (a) item) blocks the join' {
        script:Joins "The rule that applies to firms and`n`na) regulators alike was adopted." | Should -Be 0
    }
    It 'paragraph: a URL or www next line blocks the join' {
        script:Joins "The rule that applies to firms and`n`nhttps://example.org/path is cited." | Should -Be 0
        script:Joins "The rule that applies to firms and`n`nwww.example.org is cited." | Should -Be 0
    }
    It 'paragraph: a tab or a run of spaces inside the next line blocks the join' {
        script:Joins "The rule that applies to firms and`n`nregulators`tfigures were adopted." | Should -Be 0
        script:Joins "The rule that applies to firms and`n`nregulators   figures were adopted." | Should -Be 0
    }
    It 'paragraph: an upper-case next line never joins (the lower-case test is case-sensitive)' {
        script:Joins "The rule that applies to firms and`n`nRegulators alike was adopted." | Should -Be 0
    }
    It 'heading guard needs a single-line paragraph: a two-line paragraph whose last line looks like a title still joins' {
        script:Joins "First line of running text`nGovernance of Foundation Models`n`nlowercase tail continues." | Should -Be 1
    }
    It 'heading guard stops at 80 characters: a longer title-case line joins' {
        $long = 'Governance Of Foundation Models And The Regulation Of Intangible Goods And Services In The Sector Today'
        $long.Length | Should -BeGreaterThan 80
        script:Joins "$long`n`nlowercase tail continues." | Should -Be 1
        script:Joins "Governance of Foundation Models`n`nlowercase tail continues." | Should -Be 0
    }
    It 'list item: an item that ends a sentence does not take a lower-case next line' {
        script:Joins "The aims are:`n`n- reduce the burden on firms.`n`nlowercase line follows." | Should -Be 0
    }
    It 'list item: a tab in the item blocks the join' {
        script:Joins "The aims are:`n`n- reduce`tthe burden on the`n`nsmall firms that cannot afford it." | Should -Be 0
    }
    It 'list item: a footnote mark after the full stop does not hide the sentence end' {
        script:Joins "The aims are:`n`n- reduce the burden on firms.2`n`nlowercase line follows." | Should -Be 0
    }
    It 'list item: marker, URL, www and tab next lines block the join' {
        foreach ($next in 'a) small firms', 'https://example.org/x', 'www.example.org', "small`tfirms") {
            script:Joins "The aims are:`n`n- reduce the burden on the`n`n$next" | Should -Be 0
        }
        script:Joins "The aims are:`n`n- reduce the burden on the`n`nsmall firms that cannot afford it." | Should -Be 1
    }
    It 'list item: the wrap flag resets, so the next plain paragraph is not appended to the item' {
        $s = script:Store "The aims are:`n`n- reduce the burden on the`n`nsmall firms that cannot afford it`nPlain next paragraph."
        $items = @($s.segments | Where-Object { $_.kind -eq 'list_item' } | ForEach-Object { $_.text })
        $items.Count | Should -Be 1
        $items[0] | Should -Not -BeLike '*Plain next*'
        @($s.segments | Where-Object { $_.text -like 'Plain next paragraph*' }).Count | Should -Be 1
    }
}

Describe 'Pseudo-page boundary line (Quality p/8#366 survivors, t/1271 #6222 follow-up)' -Tag 'ingestion' {
    It 'real form-feed pages are not trimmed: the newline that ends a real page is a blank line, so a lower-case first line of the next page starts a new paragraph (a pseudo-page would be joined)' {
        $t = "Alpha paragraph that does not stop`n`fbeta continues on the next page and ends here."
        $s = script:Store $t
        $texts = @($s.segments | Where-Object { $_.kind -eq 'sentence' } | ForEach-Object { $_.text })
        $texts.Count | Should -Be 2
        $texts[0] | Should -Be 'Alpha paragraph that does not stop'
        $texts[1] | Should -Be 'beta continues on the next page and ends here.'
    }
    It 'a document that is only a newline, or one empty page, builds an empty store without error' {
        foreach ($t in "`n", '', "`f") {
            { script:Store $t } | Should -Not -Throw
            @((script:Store $t).segments | Where-Object { $_.kind -eq 'sentence' }).Count | Should -Be 0
        }
    }
}
