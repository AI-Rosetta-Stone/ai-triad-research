# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3406: a web page printed to PDF ends in teasers for other articles, one per printed page, and their figures
# were summarised as this document's facts. They are cut from what a model is given; the saved file is not changed.

function Remove-PrintedTeaserTail {
    <#
    .SYNOPSIS
        Cuts a browser-printed web page at the first of three or more consecutive teaser-card pages.
    .DESCRIPTION
        A printed page ends with its URL and a page counter ('3/20'). A teaser card is a page of at most 12 lines,
        running header aside, whose last line is a date on its own ('April 9, 2026'). Everything from the first such
        run to the end is removed, so the character offsets of the text kept do not move. A run that starts on the
        first page is left alone, and so is any text with no page footers.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text)
    Set-StrictMode -Version Latest

    $Kept = [pscustomobject]@{ Text = $Text; StrippedChars = 0; FirstPage = 0 }
    $Footers = [regex]::Matches($Text, '(?m)^https?://\S+[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*\d{1,3}/\d{1,3}[ \t]*\r?$')
    $Run = 0
    $Start = 0
    $First = 0
    $PageStart = 0
    for ($i = 0; $i -lt $Footers.Count; $i++) {
        $Page = $Text.Substring($PageStart, $Footers[$i].Index - $PageStart)
        $Lines = @($Page -split '\r?\n' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        # The running header is the print time ('4/27/26, 6:51 PM') and, under it, the page title.
        if ($Lines.Count -ge 2 -and $Lines[0] -match '^\d{1,2}/\d{1,2}/\d{2,4}, \d{1,2}:\d{2}') {
            $Lines = @($Lines | Select-Object -Skip 2)
        }
        $IsCard = $Lines.Count -ge 2 -and $Lines.Count -le 12 -and
            $Lines[-1] -match '^(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, \d{4}$'
        if ($IsCard) {
            if ($Run -eq 0) { $Start = $PageStart; $First = $i + 1 }
            $Run++
            if ($Run -eq 3) {
                if ($First -eq 1) { return $Kept }
                $Out = $Text.Substring(0, $Start)
                return [pscustomobject]@{ Text = $Out; StrippedChars = $Text.Length - $Out.Length; FirstPage = $First }
            }
        }
        else { $Run = 0 }
        $PageStart = $Footers[$i].Index + $Footers[$i].Length
    }
    $Kept
}
