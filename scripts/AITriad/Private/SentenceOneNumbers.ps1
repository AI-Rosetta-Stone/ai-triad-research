# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1146 (CL spec; t/1129 rule met): a WARN-only observation. When sentence 1 of a key_point's `point` carries a
# number that appears in none of its quote's spans, the guard says so and counts it. It NEVER drops, edits or
# gates anything, and it stores nothing (no new field in the summary). Provenance: the thresholds (2 digits, years
# 1900-2100 exempt) are stipulated by CL; the flag catches about 2% of sentence-1 overreach (t/1129): it is not a
# quality fix. The splitter and number rules follow CL's reference implementation
# research/comp-linguist/analyses/t1129/s1_sample.py (first_sentence, s1_numbers, numset), so counts compare.

$script:S1NumberPattern = [regex]::new('(?<![\w.])\d[\d,]*(?:\.\d+)?%?|(?<![\w.])\.\d+%?')
$script:S1SentenceEnd   = [regex]::new('[.!?]["\u201D\u2019)\]]*\s+(?=[A-Z\u201C"(])')
$script:S1Abbreviation  = [regex]::new('\b(?:U\.S|U\.K|U\.N|e\.g|i\.e|etc|vs|Dr|Mr|Mrs|Ms|Inc|Corp|Co|Ltd|Fig|al|No|St|Sec|Art|Ch|p|pp|Prof|Sen|Rep|Gov|Jr|Sr|U\.S\.C|[A-Z])$')

function Get-SentenceOne {
    # The first sentence of $Text: split at . ! ? followed by a capital letter or quote, but not after an abbreviation
    # (U.S., e.g., Dr., Inc., ...) or a single capital letter. No split found: the whole text.
    param([string]$Text)
    $T = $Text.Trim()
    foreach ($M in $script:S1SentenceEnd.Matches($T)) {
        if ($T[$M.Index] -eq '.' -and $script:S1Abbreviation.IsMatch($T.Substring(0, $M.Index))) { continue }
        return $T.Substring(0, $M.Index + 1).Trim()
    }
    $T
}

function ConvertTo-S1Number {
    param([string]$Raw)
    $Raw.Replace(',', '').TrimEnd('%')
}

function Get-SentenceOneNumber {
    # The numbers of $Text that count for the check: at least 2 digits, or a decimal point, or a trailing %, and not a
    # year 1900-2100. Commas stripped, trailing % stripped. Returns a string[] (unique).
    param([string]$Text)
    $Numbers = foreach ($M in $script:S1NumberPattern.Matches($Text)) {
        $K = ConvertTo-S1Number $M.Value
        if ($K -match '^(19|20)\d\d$') { continue }
        $Digits = ($K -replace '\D', '').Length
        if ($Digits -lt 2 -and -not $K.Contains('.') -and -not $M.Value.EndsWith('%')) { continue }
        $K
    }
    [string[]]@($Numbers | Select-Object -Unique)
}

function Measure-SummarySentenceOneNumber {
    <#
    .SYNOPSIS
        t/1146: WARNs for each key_point whose sentence 1 carries a number that is in none of its quote's spans.
    .OUTPUTS
        [hashtable] @{ Checked = <key_points with a point and a quote>; Flagged = <of those, with a missing number> }.
        Nothing in $SummaryObject is changed.
    #>
    param([object]$SummaryObject, [string]$ThisDocId)
    $Result = @{ Checked = 0; Flagged = 0 }
    if (-not (Test-SummaryField $SummaryObject 'pov_summaries')) { return $Result }
    $Pov = Get-SummaryField $SummaryObject 'pov_summaries'
    if (-not $Pov) { return $Result }
    foreach ($Camp in 'accelerationist', 'safetyist', 'skeptic') {
        $CampData = Get-SummaryField $Pov $Camp
        if (-not $CampData -or -not (Test-SummaryField $CampData 'key_points')) { continue }
        # Get-SummaryField returns `, $value` (it keeps a one-element array an array): assign first, then @().
        $KPs = Get-SummaryField $CampData 'key_points'
        $KPs = @($KPs)
        for ($I = 0; $I -lt $KPs.Count; $I++) {
            $Kp = $KPs[$I]
            if ($null -eq $Kp -or -not (Test-SummaryField $Kp 'verbatim') -or -not (Test-SummaryField $Kp 'point')) { continue }
            $Raw = Get-SummaryField $Kp 'verbatim'
            $Point = Get-SummaryField $Kp 'point'
            if ($null -eq $Raw -or $Point -isnot [string] -or [string]::IsNullOrWhiteSpace($Point)) { continue }
            $Spans = @($Raw | Where-Object { $_ -is [string] })
            $Quote = $Spans -join ' '
            if ([string]::IsNullOrWhiteSpace($Quote)) { continue }
            $Result.Checked++
            $InQuote = [System.Collections.Generic.HashSet[string]]::new()
            foreach ($M in $script:S1NumberPattern.Matches($Quote)) { [void]$InQuote.Add((ConvertTo-S1Number $M.Value)) }
            $Missing = @(@(Get-SentenceOneNumber (Get-SentenceOne $Point)) | Where-Object { -not $InQuote.Contains($_) } | Sort-Object)
            if ($Missing.Count -eq 0) { continue }
            $Result.Flagged++
            Write-Warning "Finalize-Summary: $ThisDocId $Camp key_points[$I] sentence 1 of the point has number(s) not in its quote: $($Missing -join ', ') (t/1146; observation only, nothing changed)"
        }
    }
    $Result
}
