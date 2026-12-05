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
}
