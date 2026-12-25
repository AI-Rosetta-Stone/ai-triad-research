# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3395: a factual claim that states a figure carries the document's own sentence, and code checks it. A rehearsal summary turned
# "1.2 billion was invested" into "1.2 billion was spent running it": the number is in the document, so only the sentence beside the claim
# shows the reversal to a person. Asked of new topics only; the AI topic's request and summaries are unchanged.
#
# What a figure is follows lib/debate/unsupportedFigures.ts (t/3394): a percentage, money or a count, in digits or words. Not figures:
# years, dates, times, ordinals, section numbers, numbers inside names and ids, and bare counts up to ten. Not seen: fractions ("two thirds"),
# vague amounts ("thousands of riders") and multiples ("doubled").

$script:FigureSmall = @{
    one = 1; two = 2; three = 3; four = 4; five = 5; six = 6; seven = 7; eight = 8; nine = 9; ten = 10; eleven = 11; twelve = 12
    thirteen = 13; fourteen = 14; fifteen = 15; sixteen = 16; seventeen = 17; eighteen = 18; nineteen = 19; twenty = 20; thirty = 30
    forty = 40; fifty = 50; sixty = 60; seventy = 70; eighty = 80; ninety = 90; a = 1; an = 1
}
$script:FigureScale = @{ thousand = 1e3; million = 1e6; billion = 1e9; trillion = 1e12; k = 1e3; m = 1e6; mn = 1e6; b = 1e9; bn = 1e9; tn = 1e12 }
$script:FigureMonth = 'January|February|March|April|May|June|July|August|September|October|November|December'
# A word whose number names the thing instead of counting it ("Interstate 66", "US 101"), with the earlier numbers of a list ("Interstates 66
# and 95", "SB 24-205"). Short forms are read in capitals only, and road and law words only with a capital, so "gave us 20 buses" and "orders 500 buses" still count. Numbers joined to the letters of a name
# (I-66, M25, COVID-19) never reach this; those further along one (gemma-3-27b, Qwen3.5-35B) are caught by $script:FigureInName.
$script:FigureLabel = 'Section|Title|Article|Chapter|Round|Rule|Proposition|Phase|Level|Tier|Step|No\.|Route|(?-i:(?:Routes|Interstates?|Highways?|Freeways?|Motorways?|Hwy|Parts?|Orders?|Directives?|Annex|Recital|Bill|Act|US|SR|I|SB|HB|AB|HR|ISO|IEC|IEEE|FIPS|SP))'
# The text before a number that is one more piece of a hyphenated name.
$script:FigureInName = '(?<![\w.-])[A-Za-z][\w.]*(-[\w.]+)*-$'

$script:FigurePattern = & {
    $Start = @($script:FigureSmall.Keys | Where-Object { $_ -notin 'a', 'an' }) -join '|'
    $Any = "$Start|hundred|thousand|million|billion|trillion"
    # "a hundred", "a billion" start a number; a lone "a" does not.
    $Words = "(?:(?:$Start)|an?(?=[\s-](?:hundred|thousand|million|billion|trillion)\b))(?:(?:[\s-]+|(?<=hundred|thousand|million|billion|trillion)\s+and\s+)(?:$Any))*"
    [regex]::new(
        '(?<before>(?:US\$|[$£€])\s?|\b(?:USD|GBP|EUR)\s?)?' +
        '(?:(?:(?<=USD|GBP|EUR)|(?<![A-Za-z\d_]|[A-Za-z_]-|\d[.,]))(?<digits>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)|\b(?<words>' + $Words + ')\b)' +
        '(?<scale>[\s-]?(?:thousand|million|billion|trillion)\b|\s?(?:bn|tn|mn)\b|[kmb](?![A-Za-z]))?' +
        '(?<joined>\s?(?:TWh|GWh|MWh|kWh|GW|MW|kW|km|kg|mph)\b)?' +
        '(?<unit>x(?![A-Za-z\d])|×|\s?%|[\s-]?(?:percent|per\s+cent|percentage[\s-]points?)\b|\s(?:US\s)?(?:dollars?|euros?|pounds?|cents?)\b)?',
        [System.Text.RegularExpressions.RegexOptions]'IgnoreCase, Compiled')
}

function ConvertFrom-FigureWord {
    # "one hundred and fifty" -> 150.
    [CmdletBinding()]
    [OutputType([double])]
    param([Parameter(Mandatory)][string]$Words)
    $Total = [double]0; $Current = [double]0
    foreach ($Word in ($Words.ToLowerInvariant() -split '[\s-]+')) {
        if ($Word -eq 'hundred') { $Current *= 100 }
        elseif ($script:FigureScale.ContainsKey($Word)) { $Total += $Current * $script:FigureScale[$Word]; $Current = 0 }
        elseif ($script:FigureSmall.ContainsKey($Word)) { $Current += $script:FigureSmall[$Word] }
    }
    $Total + $Current
}

function Get-SummaryFigure {
    <#
    .SYNOPSIS
        The numbers in a text: Text as written, Number as written, Value with its scale word applied, and IsFigure (false for a year, date,
        time, label, ordinal or bare count up to ten). The two ends of a range share a scale word written once ("5 to 7 million").
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([AllowNull()][AllowEmptyString()][string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return }
    $Found = foreach ($M in $script:FigurePattern.Matches($Text)) {
        $Digits = $M.Groups['digits'].Value
        $End = $M.Index + $M.Length
        $Before = $Text.Substring(0, $M.Index); $After = $Text.Substring($End)
        $Words = $M.Groups['words'].Value
        $Scale = ($M.Groups['scale'].Value -replace '[\s-]', '').ToLowerInvariant()
        # A last scale word is kept apart from the number, so a range can share it ("thirty to forty thousand").
        if ($Words -match '^(?<head>.+?)[\s-]+(?<tail>thousand|million|billion|trillion)$') { $Words = $Matches.head; $Scale = $Matches.tail.ToLowerInvariant() }
        $Number = if ($Digits) { [double]::Parse($Digits.Replace(',', ''), [cultureinfo]::InvariantCulture) } else { ConvertFrom-FigureWord -Words $Words }
        $Money = $M.Groups['before'].Success -or $M.Groups['unit'].Value -match 'dollar|euro|pound|cent(?!\w)'
        $Multiplier = if ($Scale -and ($Scale -ne 'm' -or $Money)) { $script:FigureScale[$Scale] } else { 1 }
        $Measured = $Money -or $Multiplier -gt 1 -or $M.Groups['joined'].Success -or $M.Groups['unit'].Success
        $IsFigure = $true
        if ($After -match '^[A-Za-z]' -and $M.Value -match '\d$') { $IsFigure = $false }   # 21st, 3D, 2030s
        elseif ($Digits -and -not $M.Groups['before'].Success -and -not $M.Groups['unit'].Success -and $Before -match $script:FigureInName) { $IsFigure = $false }   # gemma-3-27b
        elseif ($M.Groups['words'].Success -and $After -match '^[\s-](first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)\b') { $IsFigure = $false }   # twenty-first
        elseif (-not $Measured) {
            if ($Digits -match '^\d{4}$' -and $Number -ge 1800 -and $Number -le 2199) { $IsFigure = $false }
            elseif ($Number -le 10) { $IsFigure = $false }
            elseif ($After -match '^[/:]\d' -or $Before -match '\d[/:]$') { $IsFigure = $false }   # 24/7, 18:30
            elseif ($Digits -match '^\d{2}$' -and $Before -match '\d{4}-(\d{2}-)?$') { $IsFigure = $false }   # 2025-01-15
            elseif ($Before -match "(\b($($script:FigureLabel))\s(\d{1,4}(,\s|,?\sand\s|-))*|\b($($script:FigureMonth))\s|[\[#§]\s?)$") { $IsFigure = $false }
            elseif ($After -cmatch "^\s($($script:FigureMonth))\b") { $IsFigure = $false }
        }
        [pscustomobject]@{ Text = $M.Value.Trim(); Number = $Number; Value = $Number * $Multiplier; Multiplier = $Multiplier; Money = [bool]$Money; Percent = $M.Groups['unit'].Value -match '%|percent|per\s+cent|percentage'; Index = $M.Index; End = $End; IsFigure = $IsFigure }
    }
    $Found = @($Found)
    for ($I = $Found.Count - 2; $I -ge 0; $I--) {
        $A = $Found[$I]; $B = $Found[$I + 1]
        # Only where the first end is the smaller number as written: "500,000 to 2 million" keeps its own. A percentage is never the other
        # end of an amount ("25 per cent to 1,200 million"), nor is a sum "and" a plain count ("$25 and 3 million users").
        $Between = $Text.Substring($A.End, $B.Index - $A.End)
        $Range = $Between -match '^\s*(-|–|—|to|and)\s*$' -and -not $A.Percent -and -not ($Between.Trim() -eq 'and' -and $A.Money -and -not $B.Money)
        if ($Range -and $A.Multiplier -eq 1 -and $B.Multiplier -ge 1e3 -and $A.Number -le $B.Number) {
            $A.Multiplier = $B.Multiplier; $A.Value = $A.Number * $B.Multiplier; $A.IsFigure = $B.IsFigure
        }
    }
    $Found
}

function Test-SummaryFigureHeld {
    # True when the sentence's numbers hold this amount: "$500" is not held by "$500 million".
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)]$Figure, [object[]]$Held = @())
    foreach ($H in $Held) {
        if ([Math]::Abs($H.Value - $Figure.Value) -le 1e-9 * [Math]::Abs($Figure.Value)) { return $true }
    }
    $false
}

function Test-SummaryKeyPointReading {
    <#
    .SYNOPSIS
        WARNs about key points whose camp reading ("For the <camp> camp, ...") states rather than suggests, or whose first words point back
        at a passage the reader does not have. Drops and changes nothing.
    .OUTPUTS
        [int] The readings with none of would, could, may or might.
    #>
    [CmdletBinding()]
    [OutputType([int])]
    param([object]$SummaryObject, [string]$ThisDocId)
    $Unhedged = 0
    if (-not (Test-SummaryField $SummaryObject 'pov_summaries')) { return $Unhedged }
    $Camps = Get-SummaryField $SummaryObject 'pov_summaries'
    $Names = if ($Camps -is [System.Collections.IDictionary]) { @($Camps.Keys) } else { @($Camps.PSObject.Properties.Name) }
    foreach ($Name in $Names) {
        $Camp = Get-SummaryField $Camps $Name
        if (-not (Test-SummaryField $Camp 'key_points')) { continue }
        $Points = @(Get-SummaryField $Camp 'key_points' | ForEach-Object { $_ })
        for ($I = 0; $I -lt $Points.Count; $I++) {
            if (-not (Test-SummaryField $Points[$I] 'point')) { continue }
            $Point = [string](Get-SummaryField $Points[$I] 'point')
            if ($Point -cmatch '^\s*(However|This|These)\b') {
                Write-Warning "Finalize-Summary: $ThisDocId $Name key_points[$I] opens on '$($Matches[1])', which may point at text the reader does not have (t/3395): $Point"
            }
            if ($Point -cmatch '(?s)\bFor the [^.]{1,60}? camp,(?<reading>.*)$' -and $Matches.reading -notmatch '\b(would|could|may|might)\b') {
                $Unhedged++
                Write-Warning "Finalize-Summary: $ThisDocId $Name key_points[$I] camp reading has none of would, could, may or might (t/3395): $Point"
            }
        }
    }
    if ($Unhedged) { Write-Warning "Finalize-Summary: $ThisDocId : $Unhedged camp reading(s) state rather than suggest; they are kept (t/3395)." }
    $Unhedged
}

function Repair-SummaryClaimSentence {
    <#
    .SYNOPSIS
        Drops each factual claim with a figure whose document sentence is missing, is not in the document, or lacks a figure of the claim.
    .DESCRIPTION
        Each dropped claim gets a WARN with its text and the test it failed, then one WARN gives the count. A claim's `verbatim` is stored as
        the source matcher resolves it; on a claim with no figure, a sentence that is not in the document is removed and the claim is kept.
        A reversed meaning that keeps the right number still passes: the sentence beside the claim is for a person to compare.
    .OUTPUTS
        [pscustomobject] Checked (claims with a figure) and Dropped.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([object]$SummaryObject, [Parameter(Mandatory)][string]$SnapshotText, [string]$ThisDocId)
    $Result = [pscustomobject]@{ Checked = 0; Dropped = 0 }
    if (-not (Test-SummaryField $SummaryObject 'factual_claims')) { return $Result }
    $Claims = @(Get-SummaryField $SummaryObject 'factual_claims' | ForEach-Object { $_ })
    $Source = $null
    $Kept = [System.Collections.Generic.List[object]]::new()
    for ($I = 0; $I -lt $Claims.Count; $I++) {
        $Claim = $Claims[$I]
        if ($null -eq $Claim) { continue }
        $Text = if (Test-SummaryField $Claim 'claim') { [string](Get-SummaryField $Claim 'claim') } else { '' }
        $Figures = @(Get-SummaryFigure -Text $Text | Where-Object IsFigure)
        $Raw = @(if (Test-SummaryField $Claim 'verbatim') { Get-SummaryField $Claim 'verbatim' | ForEach-Object { $_ } | Where-Object { $_ -is [string] -and $_.Trim() } })

        $Found = [System.Collections.Generic.List[string]]::new()
        $NotFound = $false
        foreach ($Quote in $Raw) {
            if ($null -eq $Source) { $Source = Get-VerbatimSource -Text $SnapshotText }
            try { $Texts = @((Resolve-VerbatimQuote -Source $Source -Quote $Quote).Texts) }
            catch {
                Write-Warning "Finalize-Summary: $ThisDocId factual_claims[$I] sentence could not be checked against the document ($($_.Exception.Message)) (t/3395): $Quote"
                $Texts = @()
            }
            if ($Texts.Count -eq 0) { $NotFound = $true }
            foreach ($T in $Texts) { $Found.Add($T) }
        }

        if (Test-SummaryField $Claim 'verbatim') {
            $Store = if ($Found.Count -eq 0) { $null } elseif ($Found.Count -eq 1) { $Found[0] } else { $Found.ToArray() }
            if ($Claim -is [System.Collections.IDictionary]) { $Claim['verbatim'] = $Store } else { $Claim.verbatim = $Store }
        }
        if ($Figures.Count -eq 0) { $Kept.Add($Claim); continue }

        $Result.Checked++
        $Why = if ($Raw.Count -eq 0) { 'it gives no sentence from the document' }
        elseif ($NotFound) { 'its sentence is not in the document' }
        else {
            $Held = @(Get-SummaryFigure -Text ($Found -join "`n"))
            $Missing = @($Figures | Where-Object { -not (Test-SummaryFigureHeld -Figure $_ -Held $Held) } | ForEach-Object Text)
            if ($Missing.Count) { "its sentence does not hold the figure '$($Missing -join "', '")'" }
        }
        if (-not $Why) { $Kept.Add($Claim); continue }
        $Result.Dropped++
        Write-Warning "Finalize-Summary: $ThisDocId factual_claims[$I] dropped: $Why (t/3395). Claim: $Text"
    }
    if ($SummaryObject -is [System.Collections.IDictionary]) { $SummaryObject['factual_claims'] = $Kept.ToArray() }
    else { $SummaryObject.factual_claims = $Kept.ToArray() }
    if ($Result.Dropped) {
        Write-Warning "Finalize-Summary: $ThisDocId : $($Result.Dropped) of $($Result.Checked) claims with a figure were dropped because the document's sentence did not support the figure (t/3395)."
    }
    $Result
}
