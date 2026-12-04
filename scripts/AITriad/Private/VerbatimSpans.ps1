# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1109 (CL spec, comment t/1109#2): key_points[].verbatim is a string OR an array of 2 to 4 spans.
# A span is a consecutive passage copied from the document; two passages from different places are two
# spans, never one string joined with "...". Each span is decided on its own by Resolve-VerbatimQuote, as a
# quote with no elision mark: exact, snapped or interleaved all count, under the same rules as a single quote.
#
# NO gap limit between spans (they are separate quotes by definition; the 1,000-letter limit of an elided
# string, VerbatimElisionMaxGap, does not apply). Spans must not overlap and must not be identical (matched
# source positions). Out of document order is a WARN, not a drop: order is a style rule, not a truth test.
# Spans more than VerbatimSpanFarLetters letters apart are a WARN too.
#
# ALL OR NOTHING. If any span fails, the whole verbatim is dropped (the key point stays) and the WARN names
# the failing span's index with the t/991 detail: sentence 1 of the point paraphrases the quote as a whole,
# so keeping some spans would leave a point that states more than its remaining quotes support.
#
# A 1-element array is a string (the caller collapses it); a single STRING with elision marks keeps the
# elided-quote rules of VerbatimGrounding.ps1 during the transition. Inside an ARRAY element an elision mark
# is not split: the element is rejected (the model was told to split).
#
# Numeric grounding (t/375) is a rule on factual_claims, not on verbatim quotes: no number check reads a
# quote today. Every span's digits are letters of its alignment key, so a number in a stored span is in the
# snapshot as written.
#
# STORED: verbatim is the spans' texts in order (an interleaved span stores one string per source piece, as a
# single quote does); verbatim_spans holds one record per span: { outcome; start; end; pieces }, the guard's
# outcome (exact, snapped, interleaved) and the span's source offsets, so a reader can tell which passages were
# repaired and show the spans as separate quotes.

$script:VerbatimSpanMinCount = 2
$script:VerbatimSpanMaxCount = 4
$script:VerbatimSpanMinLetters = 20      # letters or digits an element must hold (CL t/1109#2 section 5 (b))
$script:VerbatimSpanFarLetters = 30000   # spans further apart than this are a WARN (section 5 (h))
$script:VerbatimSpanCaptionPattern = '^(?i)(?:figure|fig\.|table|chart|exhibit|graph|source|sources|note|notes|box|appendix|panel)\s*[\p{Nd}A-Z]{0,4}\s*[.:' + [char]0x2013 + [char]0x2014 + '-]?(?:\s|$)'
$script:VerbatimSpanSentenceEnd = '[.!?' + [char]0x2026 + ']["''' + [char]0x201D + [char]0x2019 + ')\]]*$'

function Get-VerbatimSpanLetters {
    # The letters and digits of a text under the spec 7.2 key (case, punctuation and white space folded).
    param([string]$Text)
    (ConvertTo-EvidenceKey -Quote $Text) -replace ' ', ''
}

function Get-VerbatimSpanShapeFault {
    # Why an element is not a span at all, before any look at the source, or $null (CL t/1109#2 section 5 (a), (b), (f), (g)).
    param([object]$Span)
    if ($Span -isnot [string]) {
        $Type = if ($null -eq $Span) { 'null' } else { $Span.GetType().Name }
        return "it is a $Type, not text"
    }
    $Mark = [regex]::Match($Span, $script:VerbatimElisionPattern)
    if ($Mark.Success) {
        $Lead = $Span.Substring(0, $Mark.Index).Trim().Length -eq 0
        $Trail = $Span.Substring($Mark.Index + $Mark.Length).Trim().Length -eq 0
        $Where = if ($Lead) { 'begins with' } elseif ($Trail) { 'ends with' } else { 'holds' }
        return "it $Where a join mark '$($Mark.Value.Trim())'; two passages are two spans, never one string joined with an ellipsis"
    }
    $Letters = (Get-VerbatimSpanLetters -Text $Span).Length
    if ($Letters -lt $script:VerbatimSpanMinLetters) {
        return "it holds $Letters letters or digits, fewer than the $($script:VerbatimSpanMinLetters) a span needs"
    }
    $null
}

function Get-VerbatimSpanHeadingFault {
    # Why a placed span is only a heading, caption, reference line or figure label, or $null (section 5 (e)).
    # The span must be a whole line of the source. A caption or figure label is known by its label word
    # ("Figure 3.", "Table 2:", "Source:"); a heading or a reference entry is a line that is a paragraph of its
    # own and does not end as a sentence. A figure with values on lines of its own is already refused by
    # Get-VerbatimFigureVerdict inside Resolve-VerbatimQuote.
    param([object]$Source, [int]$Start, [int]$End)
    $T = $Source.Text
    $LineStart = if ($Start -le 0) { 0 } else { $T.LastIndexOf([char]10, $Start - 1) + 1 }
    $LineEnd = $T.IndexOf([char]10, [Math]::Min($End, $T.Length))
    if ($LineEnd -lt 0) { $LineEnd = $T.Length }
    $Line = $T.Substring($LineStart, $LineEnd - $LineStart).Trim()
    $Own = $T.Substring($Start, $End - $Start).Trim()
    if ((Get-VerbatimSpanLetters -Text $Line) -ne (Get-VerbatimSpanLetters -Text $Own)) { return $null }
    if ($Line -match $script:VerbatimSpanCaptionPattern) { return 'it is only a caption or figure label' }
    $Before = $T.Substring([Math]::Max(0, $LineStart - 16), $LineStart - [Math]::Max(0, $LineStart - 16))
    $After = $T.Substring($LineEnd, [Math]::Min(16, $T.Length - $LineEnd))
    $Alone = ($LineStart -eq 0 -or $Before -match '(?:^|\n)[ \t\r]*\n[ \t\r]*$' -or $Before -match '^[ \t\r\n\f]*$') -and
             ($After.Length -eq 0 -or $After -match '^\r?\n[ \t\r]*(?:\n|$)')
    if (-not $Alone) { return $null }
    if ($Line -cmatch $script:VerbatimEntryStartPattern) { return 'it is only a reference line' }
    $Words = @($Line -split '\s+' | Where-Object { $_.Length -gt 0 }).Count
    if ($Words -le 15 -and $Line -notmatch $script:VerbatimSpanSentenceEnd) { return 'it is only a heading' }
    $null
}

function Resolve-VerbatimSpanAt {
    # One span through Resolve-VerbatimQuote, placed in the source. Returns { Ok; Fault; Decision; Texts; Start; End }.
    param([object]$Source, [string]$Span)
    try { $R = Resolve-VerbatimQuote -Source $Source -Quote $Span }
    catch {
        return [pscustomobject]@{ Ok = $false; Fault = "it could not be checked against the snapshot ($($_.Exception.Message))"; Decision = 'dropped'; Texts = @(); Start = $null; End = $null; Missing = $false }
    }
    if ($R.Decision -eq 'dropped') {
        return [pscustomobject]@{ Ok = $false; Fault = 'it is not in the snapshot as written'; Decision = 'dropped'; Texts = @(); Start = $null; End = $null; Missing = $true }
    }
    $Texts = @($R.Texts)
    $First = Find-VerbatimSnap -Source $Source -Quote $Texts[0]
    $Last = if ($Texts.Count -gt 1) { Find-VerbatimSnap -Source $Source -Quote $Texts[-1] } else { $First }
    [pscustomobject]@{
        Ok = $true; Fault = $null; Decision = $R.Decision; Texts = $Texts; Missing = $false
        Start = $(if ($First) { $First.Start } else { $null }); End = $(if ($Last) { $Last.End } else { $null })
    }
}

function Get-VerbatimSpanPlacementFault {
    # Overlap and duplicates between placed spans (a fault: the first one found, as text) and order and distance
    # (WARNs, returned in Warnings). Spans that could not be placed take no part. Returns { Fault; Warnings }.
    param([object]$Source, [object[]]$Placed)
    $Out = [pscustomobject]@{ Fault = $null; Warnings = [System.Collections.Generic.List[string]]::new() }
    for ($J = 1; $J -lt $Placed.Count; $J++) {
        for ($I = 0; $I -lt $J; $I++) {
            $A = $Placed[$I]; $B = $Placed[$J]
            if ($null -eq $A.Start -or $null -eq $B.Start) { continue }
            if ($A.Start -lt $B.End -and $B.Start -lt $A.End) {
                $What = if ($A.Start -eq $B.Start -and $A.End -eq $B.End) { 'is the same passage as' } else { 'overlaps' }
                $Out.Fault = "span $J (0-based) $What span $I"
                return $Out
            }
        }
    }
    # A span Find-VerbatimSnap could not place has no position, so it takes no part in the overlap, order and distance
    # checks below: say so instead of skipping it silently (Quality, t/1112).
    for ($I = 0; $I -lt $Placed.Count; $I++) {
        if ($null -eq $Placed[$I].Start) {
            $Out.Warnings.Add("span $I could not be placed in the document, so the overlap, order and distance checks skip it (kept)")
        }
    }
    $Known = @(for ($I = 0; $I -lt $Placed.Count; $I++) { if ($null -ne $Placed[$I].Start) { [pscustomobject]@{ Index = $I; Start = $Placed[$I].Start; End = $Placed[$I].End } } })
    for ($K = 1; $K -lt $Known.Count; $K++) {
        if ($Known[$K].Start -lt $Known[$K - 1].Start) {
            $Out.Warnings.Add("span $($Known[$K].Index) stands before span $($Known[$K - 1].Index) in the document (out of order; kept)")
        }
    }
    $Sorted = @($Known | Sort-Object Start)
    for ($K = 1; $K -lt $Sorted.Count; $K++) {
        $Gap = $Sorted[$K].Start - $Sorted[$K - 1].End
        if ($Gap -le $script:VerbatimSpanFarLetters) { continue }
        $Letters = (Get-VerbatimSpanLetters -Text $Source.Text.Substring($Sorted[$K - 1].End, $Gap)).Length
        if ($Letters -gt $script:VerbatimSpanFarLetters) {
            $Out.Warnings.Add("spans $($Sorted[$K - 1].Index) and $($Sorted[$K].Index) are $Letters letters apart, more than $($script:VerbatimSpanFarLetters); the point links passages across the document")
        }
    }
    $Out
}

function Resolve-VerbatimSpanArray {
    <#
    .SYNOPSIS
        Decides a key point's verbatim array of spans (t/1109). All or nothing.
    .OUTPUTS
        { Kept; Fault; FaultIndex; Detail; Texts; Spans; Warnings }. When Kept is $false, Fault says why, FaultIndex is
        the failing span's index (0-based) or -1 for a whole-array fault, and Detail is the t/991 mismatch sentence for
        a span that is not in the snapshot. Spans are { outcome; start; end; pieces } per span.
    #>
    param([object]$Source, [object[]]$Spans)
    $Fail = { param($Why, $At, $Detail) [pscustomobject]@{ Kept = $false; Fault = $Why; FaultIndex = $At; Detail = $Detail; Texts = @(); Spans = @(); Warnings = @() } }
    $Count = @($Spans).Count
    if ($Count -eq 0) { return (& $Fail 'the array is empty' -1 '') }
    if ($Count -gt $script:VerbatimSpanMaxCount) {
        return (& $Fail "the array has $Count spans, more than the $($script:VerbatimSpanMaxCount) allowed" -1 '')
    }
    for ($I = 0; $I -lt $Count; $I++) {
        $Shape = Get-VerbatimSpanShapeFault -Span $Spans[$I]
        if ($Shape) { return (& $Fail $Shape $I '') }
    }
    $Placed = [System.Collections.Generic.List[object]]::new()
    for ($I = 0; $I -lt $Count; $I++) {
        $P = Resolve-VerbatimSpanAt -Source $Source -Span $Spans[$I]
        if (-not $P.Ok) {
            $Detail = if ($P.Missing) { Format-VerbatimMismatch -Source $Source -Quote $Spans[$I] } else { '' }
            return (& $Fail $P.Fault $I $Detail)
        }
        if ($null -ne $P.Start) {
            $Heading = Get-VerbatimSpanHeadingFault -Source $Source -Start $P.Start -End $P.End
            if ($Heading) { return (& $Fail $Heading $I '') }
        }
        $Placed.Add($P)
    }
    $Place = Get-VerbatimSpanPlacementFault -Source $Source -Placed $Placed.ToArray()
    if ($Place.Fault) { return (& $Fail $Place.Fault -1 '') }
    [pscustomobject]@{
        Kept = $true; Fault = $null; FaultIndex = -1; Detail = ''
        Texts = @($Placed | ForEach-Object { $_.Texts })
        Spans = @($Placed | ForEach-Object { [pscustomobject]@{ outcome = $_.Decision; start = $_.Start; end = $_.End; pieces = @($_.Texts).Count } })
        Warnings = @($Place.Warnings)
    }
}

function Set-KeyPointVerbatimSpans {
    # Stores a multi-span verbatim and its per-span record (or $null for both when dropped).
    param([object]$KeyPoint, [object]$Verbatim, [object]$Spans)
    if ($KeyPoint -is [System.Collections.IDictionary]) {
        $KeyPoint['verbatim'] = $Verbatim
        if ($null -ne $Spans) { $KeyPoint['verbatim_spans'] = $Spans }
    } else {
        $KeyPoint.verbatim = $Verbatim
        if ($null -ne $Spans) { $KeyPoint | Add-Member -NotePropertyName 'verbatim_spans' -NotePropertyValue $Spans -Force }
    }
}

function Invoke-VerbatimSpanArray {
    # The guard's step for one array value of 2 or more spans (or 0): decides it, counts it as ONE quote in
    # $Counts (Quotes, Snapped, Dropped, Interleaved), writes the WARNs and stores the outcome on the key point.
    param([object]$Source, [object]$KeyPoint, [object[]]$Spans, [hashtable]$Counts, [string]$Where)
    $Counts.Quotes++
    $R = Resolve-VerbatimSpanArray -Source $Source -Spans $Spans
    if (-not $R.Kept) {
        $Counts.Dropped++
        $At = if ($R.FaultIndex -ge 0) { "span $($R.FaultIndex) (0-based) of $(@($Spans).Count)" } else { 'the span array' }
        $Shown = if ($R.FaultIndex -ge 0 -and $Spans[$R.FaultIndex] -is [string]) { ": $($Spans[$R.FaultIndex])$($R.Detail)" } else { '' }
        Write-Warning "Finalize-Summary: $Where verbatim dropped, all spans (t/1109): $At is rejected, $($R.Fault)$Shown"
        Set-KeyPointVerbatimSpans -KeyPoint $KeyPoint -Verbatim $null -Spans $null
        return
    }
    foreach ($W in $R.Warnings) { Write-Warning "Finalize-Summary: $Where verbatim spans: $W (t/1109)" }
    $Outcomes = @($R.Spans | ForEach-Object { $_.outcome })
    if ($Outcomes -contains 'interleaved') {
        $Counts.Interleaved++
        Write-Warning "Finalize-Summary: $Where verbatim: a span is in the snapshot in order but not as one passage; it is stored as separate quotes (t/1109)"
    }
    if ($Outcomes -contains 'snapped') {
        $Counts.Snapped++
        Write-Warning "Finalize-Summary: $Where verbatim spans stored with damaged marks repaired (t/1109)"
    }
    Set-KeyPointVerbatimSpans -KeyPoint $KeyPoint -Verbatim @($R.Texts) -Spans @($R.Spans)
}
