# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-AITLatestSummaryDate {
    <#
    .SYNOPSIS
        The later of a source's summary_updated (regenerated) and summary_checked (confirmed current), as the metadata's own string (t/2760).
    .DESCRIPTION
        summary_updated means the summary was regenerated; summary_checked means a batch confirmed it current for the taxonomy version without
        regenerating it. A reader that wants "when was this summary last known good" takes the later of the two. A missing or unparseable
        value loses to a parseable one; when neither parses the summary_updated string is returned unchanged, then summary_checked.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowNull()]$Updated, [AllowNull()]$Checked)
    $u = if ($null -ne $Updated -and "$Updated" -ne '') { "$Updated" } else { $null }
    $c = if ($null -ne $Checked -and "$Checked" -ne '') { "$Checked" } else { $null }
    if (-not $u) { return $c }
    if (-not $c) { return $u }
    $du = [datetimeoffset]::MinValue; $dc = [datetimeoffset]::MinValue
    $okU = [datetimeoffset]::TryParse($u, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::AssumeUniversal, [ref]$du)
    $okC = [datetimeoffset]::TryParse($c, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::AssumeUniversal, [ref]$dc)
    if ($okU -and $okC) { if ($dc -gt $du) { return $c } else { return $u } }
    if ($okC) { return $c }
    $u
}
