# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3437 (design t/3395 (c)): the document's sentences, numbered, so the summary model picks them and code copies
# them. Unlike Split-ClaimSegSentence, which rewrites white space, every unit keeps its position in the source: each
# piece of a unit is an exact substring. A sentence broken by a page header or footnote has two or more pieces.
# Deterministic; no model call.

$script:SentenceUnitMinLetters = 20    # the shortest quote the verbatim checks keep (VerbatimSpanMinLetters)

# Starts of lines that are never prose.
$script:SentenceUnitHeadingMark  = '^(#{1,6}\s+\S|=+ .+ =+$)'
$script:SentenceUnitBulletMark   = '^([-*+\u2022\u25AA\u25CF\u25E6\uF0B7\uF0A7]|\d{1,2}[.)])\s+'
$script:SentenceUnitFootnoteMark = '^\d{1,3}\s+(?=[\p{Lu}\p{Nd}"\u201C])'

function Get-SentenceUnitLine {
    # The source's lines with their offsets, each marked blank, furniture, toc, table, footnote, heading or body.
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text)
    Set-StrictMode -Version Latest
    $Lines = [System.Collections.Generic.List[object]]::new()
    foreach ($M in [regex]::Matches($Text, '[^\r\n\f]+|(?<=\n)(?=\r?\n)')) {
        $T = $M.Value.Trim()
        $Lines.Add([pscustomobject]@{ Start = $M.Index + ($M.Value.Length - $M.Value.TrimStart().Length); Text = $T; Kind = $(if ($T) { 'body' } else { 'blank' }) })
    }

    # HTML comments and the header an import writes on top of a saved document are not the document's words.
    $Comments = @([regex]::Matches($Text, '(?s)<!--.*?-->'))
    foreach ($L in $Lines) {
        $Inside = @($Comments | Where-Object { $L.Start -ge $_.Index -and $L.Start + $L.Text.Length -le $_.Index + $_.Length }).Count
        if ($L.Text -and ($Inside -or $L.Text -match '^>\s*\*\*(Snapshot captured|Source|Type):\*\*')) { $L.Kind = 'furniture' }
    }

    # Running headers, footers and page numbers: a short line that repeats, digits aside, many times.
    $Seen = @{}
    foreach ($L in $Lines) { if ($L.Text -and $L.Text.Length -le 80) { $K = $L.Text -replace '\d+', '#'; $Seen[$K] = 1 + [int]$Seen[$K] } }
    foreach ($L in $Lines) {
        if (-not $L.Text -or $L.Kind -eq 'furniture') { continue }
        if ($L.Text -match '^\d{1,4}$' -or $L.Text -notmatch '[\p{L}\p{Nd}]') { $L.Kind = 'furniture' }
        elseif ($L.Text.Length -le 80 -and $Seen[($L.Text -replace '\d+', '#')] -ge 4 -and $L.Text -notmatch $script:SentenceUnitBulletMark -and $L.Text -notmatch $script:SentenceUnitHeadingMark -and $L.Text -notmatch '^\d{1,3}\s+Ibid\b') { $L.Kind = 'furniture' }
        elseif ($L.Text -match '\.{4,}\s*\d{1,4}$') { $L.Kind = 'toc' }
        elseif ($L.Text -match '^\|') { $L.Kind = 'table' }
        elseif ($L.Text -match $script:SentenceUnitHeadingMark) { $L.Kind = 'heading' }
    }

    # A table that lost its pipes in conversion (PDF text) is loose cells. From its "Table N." caption to the next
    # block of prose (three lines or more, mostly wide, not its Source or Notes) every line belongs to the table.
    $InTable = $false
    for ($I = 0; $I -lt $Lines.Count; $I++) {
        $L = $Lines[$I]
        if ($L.Kind -in 'toc', 'furniture', 'blank') { continue }
        if (-not $InTable) {
            if ($L.Text -cmatch '^Table\s+\d+[a-z]?[.:]' -and ($I -eq 0 -or $Lines[$I - 1].Kind -ne 'body')) { $InTable = $true; $L.Kind = 'table' }
            continue
        }
        $J = $I; while ($J + 1 -lt $Lines.Count -and $Lines[$J + 1].Kind -in 'body', 'heading') { $J++ }
        $Block = @($Lines[$I..$J])
        if ($Block.Count -ge 3 -and $Block[0].Text -notmatch '^(Source|Note)s?\b' -and @($Block | Where-Object { $_.Text.Length -ge 60 }).Count * 2 -gt $Block.Count) { $InTable = $false }
        else { foreach ($B in $Block) { $B.Kind = 'table' } }
        $I = $J
    }

    # Footnotes: a line starting with the next footnote number, and everything after it up to the next blank line or
    # page furniture. Order is required: a wrapped line can start "23 U.S.C." and must stay prose.
    $InNote = $false; $Next = 1
    foreach ($L in $Lines) {
        if ($L.Text -match '^\((continued\.\.\.|\.\.\.continued)\)$') { $InNote = $L.Text[1] -eq '.'; $L.Kind = 'footnote'; continue }   # a note carried over the page
        if ($L.Kind -ne 'body') { $InNote = $false; continue }
        if ($L.Text -cmatch $script:SentenceUnitFootnoteMark) {
            $Number = [int]($L.Text -replace '\D.*$', '')
            if ($Number -ge $Next -and $Number -le $Next + 2) { $InNote = $true; $Next = $Number + 1 }
        }
        if ($InNote) { $L.Kind = 'footnote' }
    }

    # An unmarked heading: one or two short lines on their own, starting with a capital, with no end punctuation.
    for ($I = 0; $I -lt $Lines.Count; $I++) {
        if ($Lines[$I].Kind -ne 'body' -or ($I -gt 0 -and $Lines[$I - 1].Kind -eq 'body')) { continue }
        $J = $I; while ($J + 1 -lt $Lines.Count -and $Lines[$J + 1].Kind -eq 'body') { $J++ }
        $Block = @($Lines[$I..$J])
        if ($Block.Count -le 2 -and $Block[0].Text -cmatch '^["\u201C]?\p{Lu}' -and $Block[0].Text -notmatch $script:SentenceUnitBulletMark -and
            $Block[-1].Text -notmatch '[.!?:;,]["\u201D'')\]]?\d{0,3}$' -and (($Block.Text -join ' ').Length -le 100)) {
            foreach ($L in $Block) { $L.Kind = 'heading' }
        }
        $I = $J
    }

    # In a hard-wrapped document (PDF text) a heading often has its text on the very next line. It shows as a line
    # far shorter than the wrap width that neither ends a sentence nor runs on into the next line.
    $Widths = @($Lines | Where-Object Kind -EQ 'body' | ForEach-Object { $_.Text.Length } | Sort-Object)
    $Wrap = if ($Widths.Count) { $Widths[[int][Math]::Floor($Widths.Count * 0.75)] } else { 0 }
    if ($Wrap -ge 60 -and $Wrap -le 130) {
        for ($I = 0; $I + 1 -lt $Lines.Count; $I++) {
            $L = $Lines[$I]
            if ($L.Kind -eq 'body' -and $Lines[$I + 1].Kind -eq 'body' -and ($I -eq 0 -or $Lines[$I - 1].Kind -ne 'body') -and
                $L.Text.Length -le 0.6 * $Wrap -and $L.Text -cmatch '^["\u201C]?\p{Lu}' -and $L.Text -notmatch $script:SentenceUnitBulletMark -and
                $L.Text -notmatch '[.!?:;,-]["\u201D'')\]]?\d{0,3}$' -and $L.Text -notmatch '\b(a|an|and|as|at|by|for|from|in|of|on|or|that|the|to|with)$' -and
                $Lines[$I + 1].Text -cmatch '^["\u201C]?\p{Lu}') { $L.Kind = 'heading' }
        }
    }
    , $Lines.ToArray()
}

function Get-SentenceUnitParagraph {
    # Body lines grouped into paragraphs. A paragraph that stops mid-sentence carries on past blank lines, page
    # furniture and footnotes when the next body line starts in lower case (a page or column break).
    param([Parameter(Mandatory)][object[]]$Lines)
    Set-StrictMode -Version Latest
    $Out = [System.Collections.Generic.List[object]]::new()
    $Path = [System.Collections.Generic.List[object]]::new()    # open headings: { Level; Title }
    $Para = $null; $Gap = $false; $Page = $false; $Tables = 0; $InTable = $false
    foreach ($L in $Lines) {
        if ($L.Kind -eq 'table') { if (-not $InTable) { $Tables++ }; $InTable = $true; $Gap = $true; continue }
        if ($L.Kind -notin 'blank', 'furniture') { $InTable = $false }
        if ($L.Kind -in 'furniture', 'footnote') { $Page = $true }
        if ($L.Kind -in 'blank', 'furniture', 'footnote', 'toc') { $Gap = $true; continue }
        if ($L.Kind -eq 'heading') {
            $Level = 2
            if ($L.Text -match '^(#{1,6}|=+)') { $Level = $Matches[1].Length }
            while ($Path.Count -and $Path[$Path.Count - 1].Level -ge $Level) { $Path.RemoveAt($Path.Count - 1) }
            $Path.Add([pscustomobject]@{ Level = $Level; Title = ($L.Text -replace '^[#=\s]+|[#=\s]+$|(?<=\p{L})\d{1,3}$', '') })
            $Para = $null; $Gap = $false; $Page = $false
            continue
        }
        $Bullet = $L.Text -match $script:SentenceUnitBulletMark
        $Carries = $Para -and -not $Bullet -and (-not $Gap -or
            ($Para.Lines[$Para.Lines.Count - 1].Text -notmatch '[.!?:]["\u201D'')\]]?\d{0,3}$' -and ($Page -or $L.Text -cmatch '^[\p{Ll}\d(]')))
        if (-not $Carries) {
            $Para = [pscustomobject]@{ Lines = [System.Collections.Generic.List[object]]::new(); Section = @($Path | ForEach-Object { $_.Title }) -join ' > '; List = [bool]$Bullet }
            $Out.Add($Para)
        }
        $Para.Lines.Add($L); $Gap = $false; $Page = $false
    }
    [pscustomobject]@{ Paragraphs = $Out.ToArray(); Tables = $Tables }
}

function Get-SentenceUnitMask {
    # The text with the full stops that do not end a sentence replaced, one character for one, so offsets hold.
    param([Parameter(Mandatory)][string]$Text)
    Set-StrictMode -Version Latest
    $Dot = [string][char]0xE000
    $Mask = { param($m) $m.Value.Replace('.', $Dot).Replace('?', $Dot).Replace('!', $Dot) }
    $Abbr = (@($script:ClaimSegAbbreviations) + @('No', 'Nos', 'Stat', 'Pub', 'Cir', 'v', 'Appx', 'Rept') | ForEach-Object { [regex]::Escape($_) }) -join '|'
    $T = [regex]::Replace($Text, '(?<=\d)(?<!\b(?:19|20)\d\d(?=\.\d{1,3}\s+\p{Lu}))\.(?=\d)', $Dot)
    $T = [regex]::Replace($T, "(?<![\p{L}])(?:$Abbr)\.", $Mask)
    $T = [regex]::Replace($T, '(?<![\p{L}])(?:\p{L}\.){2,}(?!\s+(?:The|This|These|It|In|However|But)\b)', $Mask)
    $T = [regex]::Replace($T, '(?<![\p{L}])\p{Lu}\.(?=\s*\p{Lu}\.|\s+\p{Lu}\p{Ll})', $Mask)
    [regex]::Replace($T, '\[[^\]\r\n]{1,40}\]|\((?:[^()]{1,60}\d{4}[a-z]?[^()]{0,20})\)', $Mask)
}

function Get-SentenceUnit {
    <#
    .SYNOPSIS
        Numbers a document's sentences (S1, S2...) with their positions in the source.
    .OUTPUTS
        { Units; Tables }. A unit is { Id; Paragraph; Section; List; Pieces = [{ Start; Length }]; Text; Selectable;
        Reason; Lead (the id of a list item's lead-in) }. Text is the pieces joined with white space collapsed; each piece is Source.Substring(Start, Length).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text)
    Set-StrictMode -Version Latest
    $Units = [System.Collections.Generic.List[object]]::new()
    $Grouped = Get-SentenceUnitParagraph -Lines (Get-SentenceUnitLine -Text $Text)
    $N = 0
    foreach ($Para in $Grouped.Paragraphs) {
        $N++
        $Joined = @($Para.Lines.Text) -join "`n"
        # Where each line begins in the joined text.
        $At = [System.Collections.Generic.List[int]]::new(); $Pos = 0
        foreach ($L in $Para.Lines) { $At.Add($Pos); $Pos += $L.Text.Length + 1 }
        $Masked = Get-SentenceUnitMask -Text $Joined
        # A sentence ends at . ! ? (then an optional closing mark and footnote number) before a capital, digit or quote.
        $Ends = @([regex]::Matches($Masked, '(?<=[.!?]["\u201D\u2019'')\]]?(?:(?<=[\p{L}\p{Nd}%"\u201D)][.!?]["\u201D)]?)\d{1,3})?)\s+(?=["\u201C\u2018(\[]?[\p{Lu}\d])'))
        $From = 0
        foreach ($To in @($Ends.ForEach({ $_.Index })) + $Joined.Length) {
            $Start = $From; $From = $To
            while ($Start -lt $To -and [char]::IsWhiteSpace($Joined[$Start])) { $Start++ }
            $Stop = $To; while ($Stop -gt $Start -and [char]::IsWhiteSpace($Joined[$Stop - 1])) { $Stop-- }
            if ($Stop -le $Start) { continue }
            # One piece per run of the source: lines that follow each other with only white space between stay together.
            $Pieces = [System.Collections.Generic.List[object]]::new()
            for ($I = 0; $I -lt $Para.Lines.Count; $I++) {
                $L = $Para.Lines[$I]
                $A = [Math]::Max($Start, $At[$I]); $B = [Math]::Min($Stop, $At[$I] + $L.Text.Length)
                if ($B -le $A) { continue }
                $SrcStart = $L.Start + ($A - $At[$I]); $SrcEnd = $L.Start + ($B - $At[$I])
                $Last = if ($Pieces.Count) { $Pieces[$Pieces.Count - 1] } else { $null }
                if ($Last -and [string]::IsNullOrWhiteSpace($Text.Substring($Last.Start + $Last.Length, $SrcStart - $Last.Start - $Last.Length))) {
                    $Last.Length = $SrcEnd - $Last.Start
                } else {
                    $Pieces.Add([pscustomobject]@{ Start = $SrcStart; Length = $SrcEnd - $SrcStart })
                }
            }
            $Plain = ($Joined.Substring($Start, $Stop - $Start) -replace '\s+', ' ')
            $Short = @($Pieces | Where-Object { ($Text.Substring($_.Start, $_.Length) -replace '[^\p{L}\p{Nd}]', '').Length -lt $script:SentenceUnitMinLetters }).Count
            $Reason = if ($Short) { 'a piece is too short to quote' }
                      elseif ($Plain -notmatch '[.!?:;]["\u201D\u2019'')\]]?\d{0,3}$' -and -not $Para.List) { 'no end punctuation' }
                      else { $null }
            $Units.Add([pscustomobject]@{
                    Id = "S$($Units.Count + 1)"; Paragraph = $N; Section = $Para.Section; List = $Para.List
                    Pieces = $Pieces.ToArray(); Text = $Plain; Selectable = -not $Reason; Reason = $Reason; Lead = $null
                })
        }
    }
    # A list item reads as a fragment without the words that open its list ("...use toll revenues only for"): a sentence
    # just before the list that ends with a colon or runs on into it. The linking rule copies it with the item.
    $Lead = $null
    for ($I = 0; $I -lt $Units.Count; $I++) {
        if (-not $Units[$I].List) { $Lead = $null; continue }
        if ($I -gt 0 -and -not $Units[$I - 1].List) {
            $Before = $Units[$I - 1]
            $Lead = if ($Before.Text -notmatch '[.!?;]["\u201D\u2019'')\]]?\d{0,3}$') { $Before } else { $null }
        }
        if (-not $Lead) { continue }
        $Units[$I].Lead = $Lead.Id
        if ($Lead.Reason -eq 'a piece is too short to quote' -and $Units[$I].Selectable) {
            $Units[$I].Selectable = $false; $Units[$I].Reason = 'its lead-in is too short to quote'
        }
    }
    [pscustomobject]@{ Units = $Units.ToArray(); Tables = $Grouped.Tables }
}

function Add-LinkedSentence {
    <#
    .SYNOPSIS
        The linking rule: chosen sentences plus the neighbour a contrast or a pronoun ties to them, and the lead-in of a
        chosen list item (design t/3395 (c)).
    .OUTPUTS
        { Ids; Added; Warned }: all ids in document order, the ones the rule added, and unchosen sentences of the same
        paragraphs that carry a contrast marker.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][object[]]$Units, [Parameter(Mandatory)][AllowEmptyCollection()][string[]]$Id)
    Set-StrictMode -Version Latest
    $Index = @{}
    for ($I = 0; $I -lt $Units.Count; $I++) { $Index[$Units[$I].Id] = $I }
    $Chosen = [System.Collections.Generic.SortedSet[int]]::new()
    foreach ($One in $Id) { if ($Index.ContainsKey($One)) { $null = $Chosen.Add($Index[$One]) } }
    $All = [System.Collections.Generic.SortedSet[int]]::new($Chosen)
    foreach ($I in $Chosen) {
        $Para = $Units[$I].Paragraph
        if ($Units[$I].Lead) { $null = $All.Add($Index[$Units[$I].Lead]) }
        if ($I -gt 0 -and $Units[$I - 1].Paragraph -eq $Para -and $Units[$I].Text -cmatch '^(However|But|This|These|It|They|Such|Those|That|Its|Their|Of (this|these|that|those|which|them))\b') { $null = $All.Add($I - 1) }
        if ($I + 1 -lt $Units.Count -and $Units[$I + 1].Paragraph -eq $Para -and ($Units[$I + 1].Text -cmatch '^(However|But)\b' -or $Units[$I + 1].Text -match ', however,')) { $null = $All.Add($I + 1) }
    }
    # A list and its lead-in travel together: part of a list is never saved (t/3395#48).
    foreach ($I in @($All)) {
        $At = if ($Units[$I].List) { $I } elseif ($I + 1 -lt $Units.Count -and $Units[$I + 1].Lead -eq $Units[$I].Id) { $I + 1 } else { -1 }
        if ($At -lt 0) { continue }
        $From = $At; while ($From -gt 0 -and $Units[$From - 1].List -and $Units[$From - 1].Section -eq $Units[$At].Section) { $From-- }
        $To = $At; while ($To + 1 -lt $Units.Count -and $Units[$To + 1].List -and $Units[$To + 1].Section -eq $Units[$At].Section) { $To++ }
        for ($J = $From; $J -le $To; $J++) { $null = $All.Add($J) }
        if ($Units[$From].Lead) { $null = $All.Add($Index[$Units[$From].Lead]) }
    }
    $Paragraphs = @($All | ForEach-Object { $Units[$_].Paragraph } | Sort-Object -Unique)
    $Warned = @(for ($I = 0; $I -lt $Units.Count; $I++) {
            if ($Units[$I].Paragraph -in $Paragraphs -and -not $All.Contains($I) -and
                $Units[$I].Text -match '^(However|But|Although|Though|Yet|Nonetheless|Nevertheless|Despite|In contrast)\b|, however,') { $Units[$I].Id }
        })
    [pscustomobject]@{
        Ids    = @($All | ForEach-Object { $Units[$_].Id })
        Added  = @($All | Where-Object { -not $Chosen.Contains($_) } | ForEach-Object { $Units[$_].Id })
        Warned = $Warned
    }
}
