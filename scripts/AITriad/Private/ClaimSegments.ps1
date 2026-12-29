# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1265 (r5 W1): claim-extraction spec r5, step 1 (text preparation) and 3.1 (segments and blocks), built on the
# BASELINE converter. Deterministic code only: no model call. Layout-dependent parts (geometric header removal,
# table header and caption by coordinates, page and bounding box) are not available from a baseline snapshot; the
# spec's fallbacks are used and logged (spec A3). Every parameter below is stipulated (CL spec r5, section 5).
#
#   Convert-SnapshotToSegmentStore  text + metadata  ->  { parse_version; raw_document_hash; document; blocks;
#                                                          segments; flags; log }
#   Get-ClaimSegmentEvidence        store + segment id  ->  the structural evidence code adds to a cited segment (3.1)
#
# Order (spec step 1): 1 repair encoding and join line-end hyphens, 2 remove running headers and footers (repeated-line
# fallback, logged), 3 blocks and sentences (abbreviation, decimal and citation protection; a sentence split by a page
# break is joined), 4 mark non-claim segments (headings, table of contents, bare citation lists), 5 quality flags per
# block, 6 document metadata. A segment is never deleted: the ones no model should see carry eligible = $false and a
# drop_reason, so ids stay stable and a reader can still see what was left out.

$script:ClaimSegWrapCapture = $false   # t/1493: set to $true by the review script to collect the join list; off in production
$script:ClaimSegWrapJoined = 0
$script:ClaimSegWrapEvents = $null
$script:ClaimSegPseudoPageChars   = 3000    # characters per pseudo-page when the text has no page markers
$script:ClaimSegFurnitureShare    = 0.30    # a short line on at least this share of pages is page furniture (spec 4.1.2)
$script:ClaimSegFurnitureMinPages = 3       # at least this many pages (or pseudo-pages) must carry it
$script:ClaimSegFurnitureMaxChars = 100     # a furniture line is short
$script:ClaimSegNonLetterShare    = 0.30    # quality flag: non-letter characters above this share of a block (spec 4.1.5)
$script:ClaimSegShortSegShare     = 0.30    # quality flag: more than this share of segments under four words
$script:ClaimSegShortSegMinCount  = 4       # ... judged only on blocks with at least this many segments (stipulated)
$script:ClaimSegFootnoteTail      = 10      # a numbered line among the last N lines of a page may be a footnote
$script:ClaimSegAbbreviations     = @('Mr', 'Mrs', 'Ms', 'Dr', 'Prof', 'Sr', 'Jr', 'St', 'vs', 'etc', 'al', 'cf', 'Fig', 'Figs', 'Eq', 'Sec', 'Secs', 'Art', 'Inc', 'Corp', 'Ltd', 'Co', 'Gov', 'Sen', 'Rep', 'Gen', 'Jan', 'Feb', 'Mar', 'Apr', 'Jun', 'Jul', 'Aug', 'Sept', 'Sep', 'Oct', 'Nov', 'Dec', 'approx', 'ca', 'ed', 'eds', 'vol', 'pp', 'ch', 'para')

function Get-ClaimSegDocumentStratum {
    <#
    .SYNOPSIS
        The pilot stratum of a document by CL's rule (spec A1): statutory, table_heavy, paper, report, web_article or
        transcript. The corpus has no stored document type. This is a COPY of stratum() in analyses/r5-pilot/draw.py;
        draw.py is the source of truth, change it there first.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([string]$Title = '', [string]$SourceType = '', [Parameter(Mandatory)][AllowEmptyString()][string]$Text)
    Set-StrictMode -Version Latest
    if ($SourceType -eq 'plaintext') { return 'transcript' }
    if ($SourceType -eq 'web_article') { return 'web_article' }
    $sec = [regex]::Matches($Text, '\bSec(?:tion|\.)\s+\d+', 'IgnoreCase').Count
    $def = [regex]::Matches($Text, '\b(?:means|shall mean|is defined as|are defined as)\b', 'IgnoreCase').Count
    if ($Title.Trim() -cmatch '^(?:The )?[A-Z][\w ,&\-]+ Act(?: of \d{4})?(?: \([^)]*\))?$' -and $sec -ge 4 -and $def -ge 3) { return 'statutory' }
    if ([regex]::Matches($Text, '^\s*\|.+\|\s*$', 'Multiline').Count -ge 25) { return 'table_heavy' }
    $head = $Text.Substring(0, [Math]::Min(3000, $Text.Length))
    if ($Title -match '^\d{4}\.\d{4,5}' -or $head -match '(?i)\babstract\b') { return 'paper' }
    'report'
}

function Join-ClaimSegHyphenBreak {
    <#
    .SYNOPSIS
        Joins a word hyphenated over a line end ("govern-" / "ment") when the joined form occurs elsewhere in the document
        (spec step 1.1; the repo has no dictionary, so "occurs elsewhere" is the only test). Otherwise the hyphen stays and
        only the line break goes. Returns { Text; Joined; Kept }.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text)
    Set-StrictMode -Version Latest
    $words = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($m in [regex]::Matches($Text, '(?<![\p{L}\-])\p{L}{3,}(?![\p{L}\-])')) { [void]$words.Add($m.Value) }
    $sb = [System.Text.StringBuilder]::new(); $pos = 0; $joined = 0; $kept = 0
    foreach ($m in [regex]::Matches($Text, '(?<a>\p{L}{2,})-[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*(?<b>\p{Ll}\p{L}*)')) {
        [void]$sb.Append($Text, $pos, $m.Index - $pos)
        $cand = $m.Groups['a'].Value + $m.Groups['b'].Value
        if ($words.Contains($cand)) { [void]$sb.Append($cand); $joined++ } else { [void]$sb.Append($m.Groups['a'].Value).Append('-').Append($m.Groups['b'].Value); $kept++ }
        $pos = $m.Index + $m.Length
    }
    [void]$sb.Append($Text, $pos, $Text.Length - $pos)
    [pscustomobject]@{ Text = $sb.ToString(); Joined = $joined; Kept = $kept }
}

function Remove-ClaimSegPageFurniture {
    <#
    .SYNOPSIS
        Removes running headers, footers and page numbers by the repeated-line fallback (spec step 1.2): a short line whose
        text, after digit normalisation, appears on at least 30% of the pages (and at least 3 pages). The baseline text has
        no coordinates, so the geometric rule is not available and the fallback is logged. Pages are the form-feed splits
        when there are two or more; otherwise pseudo-pages of 3,000 characters.
        Returns { Pages [string[]]; PageMode ('form_feed' | 'pseudo_pages' | 'single'); Removed [string[]] }.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text)
    Set-StrictMode -Version Latest
    $pages = @($Text -split "`f")
    $mode = 'form_feed'
    if ($pages.Count -lt 2) {
        $mode = 'pseudo_pages'
        $acc = [System.Text.StringBuilder]::new(); $pg = [System.Collections.Generic.List[string]]::new()
        foreach ($l in ($Text -split "`r?`n")) {
            [void]$acc.Append($l).Append("`n")
            if ($acc.Length -ge $script:ClaimSegPseudoPageChars) { $pg.Add($acc.ToString()); [void]$acc.Clear() }
        }
        if ($acc.Length -gt 0) { $pg.Add($acc.ToString()) }
        $pages = $pg.ToArray()
        if ($pages.Count -lt 2) { $mode = 'single' }
    }
    $norm = { param($l) ([regex]::Replace($l.Trim().ToLowerInvariant(), '\d+', '#') -replace '\s+', ' ') }
    # A line can be furniture only if it is short, not a table row, a list item or a heading (those repeat by design).
    $shaped = { param($l) $t = $l.Trim(); $t.Length -gt 0 -and $t.Length -le $script:ClaimSegFurnitureMaxChars -and $t -notmatch '^\|' -and $t -notmatch '^([-*+]|\d+[.)])\s+\S' -and $t -notmatch '^#{1,6}\s' }
    $furniture = [System.Collections.Generic.HashSet[string]]::new()
    if ($mode -ne 'single') {
        $count = @{}
        foreach ($p in $pages) {
            $seen = [System.Collections.Generic.HashSet[string]]::new()
            foreach ($l in ($p -split "`r?`n")) { if (& $shaped $l) { [void]$seen.Add((& $norm $l)) } }
            foreach ($k in $seen) { $count[$k] = 1 + $(if ($count.ContainsKey($k)) { $count[$k] } else { 0 }) }
        }
        $need = [Math]::Max($script:ClaimSegFurnitureMinPages, [Math]::Ceiling($script:ClaimSegFurnitureShare * $pages.Count))
        foreach ($k in $count.Keys) { if ($count[$k] -ge $need) { [void]$furniture.Add($k) } }
    }
    $removed = [System.Collections.Generic.List[string]]::new()
    $outPages = foreach ($p in $pages) {
        $kept = foreach ($l in ($p -split "`r?`n")) {
            if ((& $shaped $l) -and $furniture.Contains((& $norm $l))) { $removed.Add($l.Trim()); continue }
            $l
        }
        ($kept -join "`n")
    }
    [pscustomobject]@{ Pages = @($outPages); PageMode = $mode; Removed = @($removed | Select-Object -Unique) }
}

function Split-ClaimSegSentence {
    <#
    .SYNOPSIS
        Splits a paragraph into sentences (spec step 1.3) with abbreviation, decimal, initial and citation protection.
        A split is a sentence-final mark (. ! ?) followed by optional closing quote or bracket, white space and a capital,
        digit or opening quote. Returns string[].
    #>
    [CmdletBinding()]
    [OutputType([string[]])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Paragraph)
    Set-StrictMode -Version Latest
    $p = ($Paragraph -replace '\s+', ' ').Trim()
    if ($p.Length -eq 0) { return @() }
    $dot = [string][char]0xE000; $qm = [string][char]0xE001; $ex = [string][char]0xE002
    $mask = { param($m) $m.Value.Replace('.', $dot).Replace('?', $qm).Replace('!', $ex) }
    $abbr = ($script:ClaimSegAbbreviations | ForEach-Object { [regex]::Escape($_) }) -join '|'
    $p = [regex]::Replace($p, '(?<=\d)\.(?=\d)', $dot)                                                    # 3.5, 1.2.3
    $p = [regex]::Replace($p, "(?<![\p{L}])(?:$abbr)\.", $mask)                                          # Dr. Fig. et al. (exact case: 'ed.' is not 'Ed.')
    $p = [regex]::Replace($p, '(?<![\p{L}])Nos?\.(?=\s*\d)', $mask)                                         # No. 5, Nos. 5-7 (not 'No. Then')
    $p = [regex]::Replace($p, '(?<![\p{L}])\p{Lu}\.(?=\s*\p{Lu}\.|\s+\p{Lu}\p{Ll})', $mask)                # initials: J. R. Smith
    $p = [regex]::Replace($p, '(?<![\p{L}])(?:\p{L}\.){2,}', $mask)                                        # U.S., e.g., i.e.
    $p = [regex]::Replace($p, '\[[^\]\r\n]{1,40}\]', $mask)                                                # [12], [Smith 2020]
    $p = [regex]::Replace($p, '\((?:[^()\r\n]{1,60}\d{4}[a-z]?[^()\r\n]{0,20})\)', $mask)                  # (Smith et al., 2020)
    $parts = [regex]::Split($p, '(?<=[.!?]["\u201D\u2019'')\]]?)\s+(?=["\u201C\u2018(\[]?[\p{Lu}\d])')
    foreach ($s in $parts) { $t = $s.Replace($dot, '.').Replace($qm, '?').Replace($ex, '!').Trim(); if ($t.Length -gt 0) { $t } }
}

function Test-ClaimSegNonClaimLine {
    # Table-of-contents entry: a dot-leader line. (A "title   12" line cannot be told apart here: paragraph white space is
    # collapsed before this test, so the Contents-heading rule in Convert-SnapshotToSegmentStore catches those.)
    param([string]$Line)
    $Line -match '\.{4,}\s*\d{1,4}\s*$'
}

function ConvertTo-ClaimSegBlocks {
    <#
    .SYNOPSIS
        Splits the cleaned page texts into blocks (spec 3.1): heading, paragraph, list, table, footnote. A paragraph
        broken by a page break is joined when the next page starts with a lower-case letter and the paragraph does not end
        a sentence; otherwise the paragraph carries the flag page_break_unjoined. Returns an ordered list of
        { kind; page; lines [string[]]; flags [string[]]; level (heading) }.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyString()][AllowEmptyCollection()][string[]]$Pages, [Parameter(Mandatory)][bool]$HasPages)
    Set-StrictMode -Version Latest
    $blocks = [System.Collections.Generic.List[object]]::new()
    $para = $null; $list = $null; $table = $null
    $listWrap = $false
    $pageNo = 0
    foreach ($page in $Pages) {
        $pageNo++
        $pg = if ($HasPages) { $pageNo } else { $null }
        $lines = @($page -split "`r?`n")
        # A pseudo-page (no page markers: a split every 3,000 characters) ends with the newline that terminated its last line. That is not a blank line;
        # counting it closed a paragraph at every pseudo-page boundary, so a sentence spanning one was cut in two (t/1493 follow-up, CL p/70#449).
        if (-not $HasPages -and $lines.Count -gt 1 -and $lines[$lines.Count - 1] -eq '') { $lines = @($lines[0..($lines.Count - 2)]) }
        $tailStart = [Math]::Max(0, $lines.Count - $script:ClaimSegFootnoteTail)
        for ($i = 0; $i -lt $lines.Count; $i++) {
            $l = $lines[$i]; $t = $l.Trim()
            $isBlank = $t.Length -eq 0
            if ($isBlank) {
                # the same wrap inside a list item (the item does not end a sentence and the next line is lower-case running text)
                if ($null -ne $list -and $null -eq $para -and $null -eq $table) {
                    $item = [string]$list.lines[$list.lines.Count - 1]
                    $itemCore = $item -replace '(?<=[.!?:;"\u201D\u2019)\]])\s*(?:\[\^?\d{1,3}\]|\^?\d{1,3}|[\u00B9\u00B2\u00B3\u2070-\u2079]+)$', ''
                    if ($itemCore -notmatch '[.!?:;]["\u201D\u2019'')\]]?$' -and $item -notmatch '\t|\s{3,}') {
                        $nx2 = $null
                        for ($j = $i + 1; $j -lt $lines.Count; $j++) { if ($lines[$j].Trim().Length -gt 0) { $nx2 = $lines[$j]; break } }
                        if ($null -ne $nx2 -and $nx2.Trim() -cmatch '^\p{Ll}' -and $nx2.Trim() -notmatch '^(?:[-*+\u2022]|\d{1,3}[.)]|\(?[a-z]\))\s+\S' -and $nx2.Trim() -notmatch '^(?:\||https?://|www\.)' -and $nx2 -notmatch '\t|\s{3,}\S') {
                            $script:ClaimSegWrapJoined++; $listWrap = $true
                            if ($script:ClaimSegWrapCapture) { $script:ClaimSegWrapEvents.Add([pscustomobject]@{ before = $item; after = $nx2.Trim() }) }
                            continue
                        }
                    }
                }
                # t/1493: a PDF snapshot has a blank line at every hard line wrap. A paragraph that does not end a sentence stays open across the blank line
                # when the next non-blank line of the page starts in lower case and is not a list item, table row or heading (those start with a marker).
                if ($null -ne $para -and $null -eq $list -and $null -eq $table) {
                    $lastLine = $para.lines[$para.lines.Count - 1]
                    # a footnote mark after the full stop ("competition.2", "competition.[2]") does not hide the sentence end
                    $core = $lastLine -replace '(?<=[.!?:;"\u201D\u2019)\]])\s*(?:\[\^?\d{1,3}\]|\^?\d{1,3}|[\u00B9\u00B2\u00B3\u2070-\u2079]+)$', ''
                    $tableLike = $lastLine -match '\t|\s{3,}' -or $lastLine.Trim() -match '^\d{1,4}$'   # a digits-only line is a page number
                    $headingLike = $para.lines.Count -eq 1 -and $lastLine.Length -le 80 -and $lastLine -cmatch "^(?:[\p{Lu}\d][\p{L}\d'&:,\-]*|of|the|and|for|in|on|to|a|an|or|with|by)(?: (?:[\p{Lu}\d][\p{L}\d'&:,\-]*|of|the|and|for|in|on|to|a|an|or|with|by))*$"
                    if ($core -notmatch '[.!?:;]["\u201D\u2019'')\]]?$' -and -not $tableLike -and -not $headingLike) {
                        $nx = $null
                        for ($j = $i + 1; $j -lt $lines.Count; $j++) { if ($lines[$j].Trim().Length -gt 0) { $nx = $lines[$j]; break } }
                        if ($null -ne $nx -and $nx.Trim() -cmatch '^\p{Ll}' -and $nx.Trim() -notmatch '^(?:[-*+\u2022]|\d{1,3}[.)]|\(?[a-z]\))\s+\S' -and $nx.Trim() -notmatch '^\|' -and $nx.Trim() -notmatch '^(?:https?://|www\.)' -and $nx -notmatch '\t|\s{3,}\S') {
                            $script:ClaimSegWrapJoined++
                            if ($script:ClaimSegWrapCapture) { $script:ClaimSegWrapEvents.Add([pscustomobject]@{ before = $lastLine; after = $nx.Trim() }) }   # for the review list (t/1493), off in production
                            continue
                        }
                    }
                }
                if ($null -ne $para) { $blocks.Add($para); $para = $null }; if ($null -ne $list) { $blocks.Add($list); $list = $null }; if ($null -ne $table) { $blocks.Add($table); $table = $null }; continue }
            if ($t -match '^(?<h>#{1,6})\s+(?<txt>.+)$') {
                if ($null -ne $para) { $blocks.Add($para); $para = $null }; if ($null -ne $list) { $blocks.Add($list); $list = $null }; if ($null -ne $table) { $blocks.Add($table); $table = $null }
                $blocks.Add([pscustomobject]@{ kind = 'heading'; page = $pg; lines = @($Matches['txt'].Trim()); flags = @(); level = $Matches['h'].Length }); continue
            }
            if ($t -match '^\|.*\|$') {
                if ($null -ne $para) { $blocks.Add($para); $para = $null }; if ($null -ne $list) { $blocks.Add($list); $list = $null }
                if ($null -eq $table) { $table = [pscustomobject]@{ kind = 'table'; page = $pg; lines = [System.Collections.Generic.List[string]]::new(); flags = @(); level = 0 } }
                $table.lines.Add($t); continue
            }
            if ($null -ne $table) { $blocks.Add($table); $table = $null }
            if ($HasPages -and $i -ge $tailStart -and $t -match '^(?:\[\^?\d{1,3}\]:?|\^\d{1,3}|\d{1,2})\s+\S' -and $t -notmatch '^\d+[.)]\s') {
                if ($null -ne $para) { $blocks.Add($para); $para = $null }; if ($null -ne $list) { $blocks.Add($list); $list = $null }
                $blocks.Add([pscustomobject]@{ kind = 'footnote'; page = $pg; lines = @($t); flags = @(); level = 0 }); continue
            }
            if ($t -match '^(?:[-*+\u2022]|\d{1,3}[.)]|\(?[a-z]\))\s+\S') {
                if ($null -ne $para) { $blocks.Add($para); $para = $null }
                if ($null -eq $list) { $list = [pscustomobject]@{ kind = 'list'; page = $pg; lines = [System.Collections.Generic.List[string]]::new(); flags = @(); level = 0 } }
                $list.lines.Add($t); continue
            }
            if ($listWrap -and $null -ne $list) { $list.lines[$list.lines.Count - 1] += ' ' + $t; $listWrap = $false; continue }
            if ($null -ne $list -and $l -match '^\s{2,}\S') { $list.lines[$list.lines.Count - 1] += ' ' + $t; continue }   # continuation of an item
            if ($null -ne $list) { $blocks.Add($list); $list = $null }
            if ($null -eq $para) { $para = [pscustomobject]@{ kind = 'paragraph'; page = $pg; lines = [System.Collections.Generic.List[string]]::new(); flags = @(); level = 0 } }
            $para.lines.Add($t)
        }
        # End of page: a paragraph left open may continue on the next page; decided when the next page's first line is seen.
        if ($HasPages) {
            if ($null -ne $table) { $blocks.Add($table); $table = $null }
            if ($null -ne $list) { $blocks.Add($list); $list = $null }
        }
        if ($null -ne $para -and $HasPages) {
            $last = $para.lines[$para.lines.Count - 1]
            $endsSentence = $last -match '[.!?:;]["\u201D\u2019'')\]]?$'
            $nextFirst = $null
            if ($pageNo -lt $Pages.Count) { $nextFirst = (@($Pages[$pageNo] -split "`r?`n") | Where-Object { $_.Trim().Length -gt 0 } | Select-Object -First 1) }
            if ($null -ne $nextFirst -and -not $endsSentence -and $nextFirst.Trim() -cmatch '^\p{Ll}') { $para.flags = @($para.flags) + 'page_joined' }   # stays open: the next page appends to it
            else {
                if (-not $endsSentence) { $para.flags = @($para.flags) + 'page_break_unjoined' }
                $blocks.Add($para); $para = $null
            }
        }
    }
    if ($null -ne $table) { $blocks.Add($table) }
    if ($null -ne $list) { $blocks.Add($list) }
    if ($null -ne $para) { $blocks.Add($para) }
    , $blocks
}

function ConvertTo-ClaimSegmentId {
    param([int]$N) "s$N"
}

function Convert-SnapshotToSegmentStore {
    <#
    .SYNOPSIS
        Spec r5 step 1: a snapshot's text to a segment store (blocks, segments with stable ids, quality flags, metadata),
        on the baseline converter. No model call. See the file header for the order of the steps.
    .PARAMETER Text
        The snapshot text as stored (the wrapper up to the first '---' rule is metadata and is not segmented). Encoding
        damage is repaired (Repair-SnapshotMojibake) and inline data URIs are stripped, as Read-SnapshotForModel does.
    .PARAMETER Metadata
        Optional hashtable: title, author, date, source_type. Missing title and date are read from the snapshot wrapper.
    .OUTPUTS
        [pscustomobject] { parse_version; raw_document_hash; document; blocks; segments; flags; log }
        parse_version is the sha256 of the ordered segment ids, kinds and texts, so an unchanged parse keeps its version.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text, [hashtable]$Metadata = @{}, [string]$DocId = '', [string]$RawDocumentHash = '')
    Set-StrictMode -Version Latest
    $log = [System.Collections.Generic.List[string]]::new()
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $hex = { param([string]$s) -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($s)) | ForEach-Object { $_.ToString('x2') }) }
    $rawHash = if ($RawDocumentHash) { $RawDocumentHash } else { & $hex $Text }

    # Wrapper: our own header up to and including the first '---' rule line. Title and date come from it when not given.
    $head = ''; $body = $Text
    $rule = [regex]::Match($Text, '\r?\n---\r?\n')
    if ($rule.Success) { $head = $Text.Substring(0, $rule.Index); $body = $Text.Substring($rule.Index + $rule.Length) }
    $title = if ($Metadata.ContainsKey('title')) { [string]$Metadata['title'] } elseif ($head -match '(?m)^\s*Title\s*:\s*(.+)$') { $Matches[1].Trim() } else { '' }
    $date  = if ($Metadata.ContainsKey('date')) { [string]$Metadata['date'] } elseif ($head -match '(?m)^\s*Captured\s*:\s*(\S+)') { $Matches[1] } else { '' }

    # 1. Encoding repair (the same lossless inverse as on every model read), data URIs, hyphen joins.
    $rep = Repair-SnapshotMojibake -Text $body
    if ($rep.Variant -ne 'none') { $log.Add("encoding repaired: $($rep.Variant)") }
    $clean = (Remove-MarkdownDataUri -Text $rep.Text).Text
    $tail = Remove-PrintedTeaserTail -Text $clean   # a cut from the end, so no kept offset moves (t/3406)
    if ($tail.StrippedChars -gt 0) {
        $clean = $tail.Text
        $log.Add("teasers cut from printed page $($tail.FirstPage): $($tail.StrippedChars) chars")
        Write-Warning "Convert-SnapshotToSegmentStore: cut $($tail.StrippedChars) chars of teasers for other articles, from printed page $($tail.FirstPage) on, from '$DocId'; the file on disk is unchanged (t/3406)."
    }
    # NFC before any offset is assigned (t/1412 pilot defect): the entity and vocabulary bridges work on the NFC form, so spans, claims and bridge offsets only agree when the canonical text is NFC.
    if (-not $clean.IsNormalized([System.Text.NormalizationForm]::FormC)) { $clean = $clean.Normalize([System.Text.NormalizationForm]::FormC); $log.Add('normalised to NFC') }
    $hy = Join-ClaimSegHyphenBreak -Text $clean
    if ($hy.Joined + $hy.Kept -gt 0) { $log.Add("hyphen breaks: $($hy.Joined) joined, $($hy.Kept) kept (joined form not found elsewhere in the document)") }

    # 2. Running headers and footers: repeated-line fallback (no coordinates on the baseline parse), logged.
    $fur = Remove-ClaimSegPageFurniture -Text $hy.Text
    $log.Add("furniture: geometric rule unavailable (no coordinates); repeated-line fallback, page mode $($fur.PageMode); $(@($fur.Removed).Count) distinct line(s) removed")
    if (@($fur.Removed).Count -gt 0) {
        $shown = @($fur.Removed | Select-Object -First 20 | ForEach-Object { '"' + $_ + '"' }) -join ' | '
        $log.Add("furniture removed (first $([Math]::Min(20, @($fur.Removed).Count)) of $(@($fur.Removed).Count)): $shown")
    }
    if ($fur.PageMode -ne 'form_feed') { $log.Add('no_page_markers: page numbers are null') }
    $log.Add('reading order: not evaluated (needs layout)')

    # 3. Blocks, then sentences.
    $hasPages = $fur.PageMode -eq 'form_feed'
    $script:ClaimSegWrapJoined = 0
    if ($script:ClaimSegWrapCapture) { $script:ClaimSegWrapEvents = [System.Collections.Generic.List[object]]::new() }
    $blocks = ConvertTo-ClaimSegBlocks -Pages @($fur.Pages) -HasPages $hasPages
    if ($script:ClaimSegWrapJoined -gt 0) { $log.Add("hard-wrap joins: $($script:ClaimSegWrapJoined) paragraph break(s) inside a sentence joined") }
    $outBlocks = [System.Collections.Generic.List[object]]::new()
    $segs = [System.Collections.Generic.List[object]]::new()
    $path = [System.Collections.Generic.List[string]]::new()
    $n = 0; $bi = 0; $skipSection = $false; $inToc = $false
    $newSeg = {
        param($block, $kind, $text, $extra)
        $script:__n++
        $o = [ordered]@{ id = "s$($script:__n)"; kind = $kind; page = $block.page; bbox = $null; text_original = $text; text = $text
            heading_path = ($path -join ' > '); block = $block.id; eligible = $true; drop_reason = $null }
        foreach ($k in $extra.Keys) { $o[$k] = $extra[$k] }
        [pscustomobject]$o
    }
    $script:__n = 0
    foreach ($b in $blocks) {
        $bi++; $b | Add-Member -NotePropertyName id -NotePropertyValue "b$bi" -Force
        switch ($b.kind) {
            'heading' {
                $txt = [string]$b.lines[0]
                while ($path.Count -ge $b.level) { $path.RemoveAt($path.Count - 1) }
                while ($path.Count -lt $b.level - 1) { $path.Add('') }
                $path.Add($txt)
                $skipSection = $txt -match '(?i)^\W*(references|bibliography|works cited|sources|further reading|endnotes)\W*$'
                $inToc = $txt -match '(?i)^\W*(table of )?contents\W*$'
                $s = & $newSeg $b 'heading' $txt @{}; $s.eligible = $false; $s.drop_reason = 'heading'; $segs.Add($s)
                $outBlocks.Add([ordered]@{ id = $b.id; kind = 'heading'; page = $b.page; segments = @($s.id); flags = @(); level = $b.level })
            }
            'paragraph' {
                $text = ($b.lines -join ' ')
                $sents = @(Split-ClaimSegSentence -Paragraph $text)
                $ids = @()
                foreach ($st in $sents) {
                    $s = & $newSeg $b 'sentence' $st @{}
                    if ($skipSection) { $s.eligible = $false; $s.drop_reason = 'citation_list' }
                    elseif ($inToc -or (Test-ClaimSegNonClaimLine -Line $st)) { $s.eligible = $false; $s.drop_reason = 'table_of_contents' }
                    elseif ($st -match '^\W*(https?://|www\.|doi:)\S+\W*$') { $s.eligible = $false; $s.drop_reason = 'bare_url' }
                    $segs.Add($s); $ids += $s.id
                }
                $outBlocks.Add([ordered]@{ id = $b.id; kind = 'paragraph'; page = $b.page; segments = $ids; flags = @($b.flags) })
            }
            'list' {
                $ids = @(); $lead = $null
                if ($outBlocks.Count -gt 0) { $prev = $outBlocks[$outBlocks.Count - 1]; if ($prev.kind -eq 'paragraph' -and @($prev.segments).Count -gt 0) { $lead = @($prev.segments)[-1] } }
                foreach ($li in $b.lines) {
                    $text = ($li -replace '^(?:[-*+\u2022]|\d{1,3}[.)]|\(?[a-z]\))\s+', '').Trim()
                    $s = & $newSeg $b 'list_item' $text @{}
                    if ($skipSection) { $s.eligible = $false; $s.drop_reason = 'citation_list' }
                    $segs.Add($s); $ids += $s.id
                }
                $outBlocks.Add([ordered]@{ id = $b.id; kind = 'list'; page = $b.page; segments = $ids; flags = @($b.flags); lead_in = $lead })
            }
            'table' {
                $rows = @($b.lines); $hdr = @(); $dataRows = @()
                $sep = -1
                for ($r = 0; $r -lt $rows.Count; $r++) { if ($rows[$r] -match '^\|\s*:?-{2,}') { $sep = $r; break } }
                if ($sep -ge 1) { $hdr = @($rows[0..($sep - 1)]); $dataRows = if ($sep + 1 -le $rows.Count - 1) { @($rows[($sep + 1)..($rows.Count - 1)] | Where-Object { $_ }) } else { @() } }   # a header and separator with no data rows: a descending range would index past the end else { $dataRows = $rows }
                # Caption: the segment just before or after the table whose text begins Table/Figure N.
                $caption = $null
                if ($outBlocks.Count -gt 0 -and $segs.Count -gt 0) { $prev = $outBlocks[$outBlocks.Count - 1]; if ($prev.kind -eq 'paragraph' -and @($prev.segments).Count -gt 0) { $ps = $segs[$segs.Count - 1]; if ($ps.text -cmatch '^(?:Table|Figure|Fig\.)\s*\d+') { $caption = $ps.id } } }
                $ids = @()
                foreach ($row in $dataRows) { $s = & $newSeg $b 'table_row' $row @{ row = $ids.Count + 1 }; if ($skipSection) { $s.eligible = $false; $s.drop_reason = 'citation_list' }; $segs.Add($s); $ids += $s.id }
                $outBlocks.Add([ordered]@{ id = $b.id; kind = 'table'; page = $b.page; segments = $ids; flags = @($b.flags); header_rows = $hdr; caption = $caption })
            }
            'footnote' {
                $text = $b.lines[0]
                $mark = ''; $body2 = $text
                if ($text -match '^(?:\[\^?(?<n>\d{1,3})\]:?|\^(?<n>\d{1,3})|(?<n>\d{1,2}))\s+(?<t>.+)$') { $mark = $Matches['n']; $body2 = $Matches['t'] }
                $s = & $newSeg $b 'footnote' $body2 @{ footnote_mark = $mark }
                $segs.Add($s)
                $outBlocks.Add([ordered]@{ id = $b.id; kind = 'footnote'; page = $b.page; segments = @($s.id); flags = @(); mark = $mark })
            }
        }
    }
    $script:__n = 0

    $segById = @{}
    foreach ($sg in $segs) { $segById[$sg.id] = $sg }
    # A table caption often FOLLOWS the table: when none came before, take the next block's first segment if it reads
    # "Table N" / "Figure N". A table with no separator row has no header rows: flag it (it is not silent).
    for ($k = 0; $k -lt $outBlocks.Count; $k++) {
        $ob = $outBlocks[$k]
        if ($ob.kind -ne 'table') { continue }
        if (-not $ob.caption -and $k + 1 -lt $outBlocks.Count) {
            $nx = $outBlocks[$k + 1]
            if (@($nx.segments).Count -gt 0) { $cs = $segById[@($nx.segments)[0]]; if ($cs.text -cmatch '^(?:Table|Figure|Fig\.)\s*\d+') { $ob.caption = $cs.id } }
        }
        if (@($ob.header_rows).Count -eq 0) { $ob.flags = @($ob.flags) + 'table_no_header' }
    }

    # 4/5. Quality flags per block (spec 4.1.5).
    foreach ($ob in $outBlocks) {
        if ($ob.kind -in @('heading', 'table', 'footnote')) { continue }
        $bs = @($ob.segments | ForEach-Object { $segById[$_] })
        $joinedText = ($bs | ForEach-Object { $_.text }) -join ' '
        $nonSpace = ($joinedText -replace '\s', '').Length
        if ($nonSpace -gt 0) {
            $letters = ([regex]::Matches($joinedText, '\p{L}')).Count
            if (($nonSpace - $letters) / $nonSpace -gt $script:ClaimSegNonLetterShare) { $ob.flags = @($ob.flags) + 'non_letter_share' }
        }
        if ($bs.Count -ge $script:ClaimSegShortSegMinCount) {
            $short = @($bs | Where-Object { ($_.text -split '\s+').Count -lt 4 }).Count
            if ($short / $bs.Count -gt $script:ClaimSegShortSegShare) { $ob.flags = @($ob.flags) + 'short_segments' }
        }
    }
    foreach ($ob in $outBlocks) { foreach ($sid in $ob.segments) { $segById[$sid] | Add-Member -NotePropertyName flags -NotePropertyValue @($ob.flags) -Force } }

    # 5b. Canonical text and segment offsets (t/1412, TL ruling t/1408#3a). The canonical text is the segmenter's post-repair
    # document text: every segment's text in order, a single space between the sentences of a paragraph, a newline between
    # other segments, a blank line between blocks. A segment's start and end are UTF-16 character offsets into it, so
    # canonical.Substring(start, end - start) equals segment.text. Segments of every kind get offsets (ineligible ones too).
    $canon = [System.Text.StringBuilder]::new()
    foreach ($ob in $outBlocks) {
        if (@($ob.segments).Count -eq 0) { continue }
        if ($canon.Length -gt 0) { [void]$canon.Append("`n`n") }
        $first = $true
        foreach ($sid in $ob.segments) {
            $sg = $segById[$sid]
            if (-not $first) { [void]$canon.Append($(if ($ob.kind -eq 'paragraph') { ' ' } else { "`n" })) }
            $first = $false
            $sg | Add-Member -NotePropertyName start -NotePropertyValue $canon.Length -Force
            [void]$canon.Append([string]$sg.text)
            $sg | Add-Member -NotePropertyName end -NotePropertyValue $canon.Length -Force
        }
    }
    $canonicalText = $canon.ToString()

    # 6. Document metadata and the parse version.
    $docType = Get-ClaimSegDocumentStratum -Title $title -SourceType $(if ($Metadata.ContainsKey('source_type')) { [string]$Metadata['source_type'] } else { '' }) -Text $clean
    $verText = ($segs | ForEach-Object { "$($_.id)`t$($_.kind)`t$($_.text)" }) -join "`n"
    $parseVersion = & $hex $verText
    $author = if ($Metadata.ContainsKey('author')) { [string]$Metadata['author'] } else { '' }
    [pscustomobject]@{
        doc_id            = $DocId
        parse_version     = $parseVersion
        raw_document_hash = $rawHash
        canonical_sha256  = (& $hex $canonicalText)
        canonical_text    = $canonicalText
        converter         = 'baseline'
        document          = [pscustomobject]@{ title = $title; author = $author; date = $date; type = $docType; page_mode = $fur.PageMode }
        blocks            = @($outBlocks | ForEach-Object { [pscustomobject]$_ })
        segments          = @($segs)
        flags             = @($outBlocks | Where-Object { @($_.flags).Count -gt 0 } | ForEach-Object { [pscustomobject]@{ block = $_.id; flags = @($_.flags) } })
        log               = @($log)
    }
}

function Get-ClaimSegmentEvidence {
    <#
    .SYNOPSIS
        The structural evidence code adds when a claim cites a segment (spec 3.1): a table row gets the table's header rows
        and caption; a list item gets its lead-in; a segment with a footnote marker gets the matched footnote.
        Returns { Segment; Header [string[]]; Caption; LeadIn; Footnotes [string[]] } (absent parts are null or empty).
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)]$Store, [Parameter(Mandatory)][string]$SegmentId)
    Set-StrictMode -Version Latest
    $seg = @($Store.segments | Where-Object { $_.id -eq $SegmentId }) | Select-Object -First 1
    if ($null -eq $seg) { throw (New-ActionableError -AsErrorRecord -Goal 'Attach structural evidence to a cited segment' -Problem "Segment '$SegmentId' is not in the store." -Location 'ClaimSegments.ps1: Get-ClaimSegmentEvidence' -NextSteps @('Cite only ids from this store', 'Check that parse_version matches the run')) }
    $blk = @($Store.blocks | Where-Object { $_.id -eq $seg.block }) | Select-Object -First 1
    $header = @(); $caption = $null; $lead = $null; $foot = @()
    if ($blk.kind -eq 'table') {
        $header = @($blk.header_rows)
        if ($blk.caption) { $caption = (@($Store.segments | Where-Object { $_.id -eq $blk.caption }) | Select-Object -First 1).text }
    }
    if ($blk.kind -eq 'list' -and $blk.lead_in) { $lead = (@($Store.segments | Where-Object { $_.id -eq $blk.lead_in }) | Select-Object -First 1).text }
    $marks = @([regex]::Matches($seg.text, '\[\^?(\d{1,3})\]|\^(\d{1,3})|(?<=[\p{L}.,;:)])(\d{1,2})(?=\s|$)') | ForEach-Object { foreach ($g in 1..3) { if ($_.Groups[$g].Success) { $_.Groups[$g].Value } } })
    if ($marks.Count -gt 0) {
        $foot = @($Store.segments | Where-Object { $_.kind -eq 'footnote' -and $_.page -eq $seg.page -and $marks -contains $_.footnote_mark } | ForEach-Object { $_.text })
    }
    [pscustomobject]@{ Segment = $seg; Header = $header; Caption = $caption; LeadIn = $lead; Footnotes = $foot }
}
