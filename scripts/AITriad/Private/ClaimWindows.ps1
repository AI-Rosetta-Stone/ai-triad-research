# Claim extraction r5, W2 (t/1268): spec steps 2 and 3. Pure functions, no model calls.
#   Get-ClaimMetadataLine   step 2: the metadata line that resolves "we", "this report"
#   Find-ClaimDefinitions   step 2: defined terms copied from definition clauses, with segment ids
#   Select-ClaimDefinitions step 2: the definitions a window needs, verbatim, capped (300 tokens), truncation logged
#   New-ClaimWindows        step 3: windows of at most 1,500 tokens; each segment owned by exactly one window;
#                           3 context segments each side; lists whole; a big table split by rows with header and caption repeated
# Spec: research/comp-linguist/docs/claim-extraction-spec-r5.md (sections 4, 5). Parameters are stipulated there.

function Get-CwField {
    # Reads a field from a segment that is an ordered dictionary, a hashtable or a PSCustomObject (store or fixture).
    param($Object, [string]$Name)
    if ($null -eq $Object) { return $null }
    if ($Object -is [System.Collections.IDictionary]) { if ($Object.Contains($Name)) { return $Object[$Name] } else { return $null } }
    $p = $Object.PSObject.Properties[$Name]
    if ($p) { return $p.Value }
    return $null
}

function Get-ClaimTokenEstimate {
    # About four characters per token (stipulated; the pilot measures the real figure).
    param([string]$Text)
    if ([string]::IsNullOrEmpty($Text)) { return 0 }
    [int][math]::Ceiling($Text.Length / 4.0)
}

function Get-ClaimMetadataLine {
    [CmdletBinding()]
    [OutputType([string])]
    param($Metadata)
    $parts = [System.Collections.Generic.List[string]]::new()
    foreach ($pair in @(@('title', 'Title'), @('author', 'Author'), @('date', 'Date'), @('type', 'Type'))) {
        $v = Get-CwField $Metadata $pair[0]
        if ($null -ne $v -and -not [string]::IsNullOrWhiteSpace([string]$v)) { $parts.Add("$($pair[1]): $(([string]$v).Trim())") }
    }
    ($parts -join '; ')
}

# 'term' means ...; "term" means ...; "term" has the meaning ...; "term" refers to ...
$script:ClaimDefinitionQuote = '[''"\u2018\u2019\u201C\u201D\uFFFD]'
# 'term' means ...; "term" shall mean ...; ''term'' (1 to 3 quote or U+FFFD characters, as the snapshots hold them); and the unquoted 'The term X means ...'.
$script:ClaimDefinitionVerb = '(?:means|shall mean|has the meaning|have the meaning|refers to|is defined as|includes)\b'
$script:ClaimDefinitionPattern = [regex]::new("$($script:ClaimDefinitionQuote){1,3}(?<term>[^''""\u2018\u2019\u201C\u201D\uFFFD]{2,80}?)$($script:ClaimDefinitionQuote){1,3}\s+$($script:ClaimDefinitionVerb)", 'IgnoreCase')
$script:ClaimDefinitionUnquoted = [regex]::new("\b(?:the\s+)?terms?\s+(?<term>[^,;:.""''\u2018\u2019\u201C\u201D\uFFFD]{2,80}?)\s+$($script:ClaimDefinitionVerb)", 'IgnoreCase')

function Find-ClaimDefinitions {
    [CmdletBinding()]
    param([Parameter(Mandatory)][object[]]$Segments)
    $defs = [System.Collections.Generic.List[object]]::new()
    foreach ($s in $Segments) {
        $text = [string](Get-CwField $s 'text')
        $m = $script:ClaimDefinitionPattern.Match($text)
        if (-not $m.Success) { $m = $script:ClaimDefinitionUnquoted.Match($text) }
        if ($m.Success) {
            $defs.Add([pscustomobject]@{ term = ($m.Groups['term'].Value -replace '\s+', ' ').Trim(); segment = [string](Get-CwField $s 'id'); text = $text })
        }
    }
    @($defs)
}

function Select-ClaimDefinitions {
    # Definitions whose term appears in the window's segment text (case-insensitive), verbatim, at most CapTokens in total.
    # Returns { Definitions; Truncated } where Truncated lists the terms that did not fit (the caller logs it).
    [CmdletBinding()]
    param([object[]]$Definitions, [Parameter(Mandatory)][string]$WindowText, [int]$CapTokens = 300)
    $chosen = [System.Collections.Generic.List[object]]::new()
    $dropped = [System.Collections.Generic.List[string]]::new()
    $used = 0
    foreach ($d in @($Definitions)) {
        if ($null -eq $d) { continue }
        if (-not [regex]::IsMatch($WindowText, '(?<!\w)' + [regex]::Escape($d.term) + '(?!\w)', 'IgnoreCase')) { continue }   # whole word: 'AI' must not match inside 'maintain'
        $cost = Get-ClaimTokenEstimate $d.text
        if (($used + $cost) -gt $CapTokens) { $dropped.Add($d.term); continue }
        $used += $cost
        $chosen.Add($d)
    }
    [pscustomobject]@{ Definitions = @($chosen); Truncated = @($dropped) }
}

function New-ClaimWindows {
    <#
    .SYNOPSIS
        Step 3: section- and paragraph-aligned windows over the eligible segments, in reading order.
    .DESCRIPTION
        Each segment is owned by exactly one window. A window also carries up to ContextSides preceding and following
        segments (marked context, never owned). A window closes when the next unit would exceed MaxTokens or the heading
        path changes. A unit is one paragraph's sentences (same block), a whole list (consecutive list_item segments of
        one block), or one table. A table larger than a window is split by rows; every part repeats the table header and
        caption (they are fields of each table_row segment, attached by step 1).
        Segment fields read: id, kind, text, heading_path, block (optional), table_header, table_caption.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][object[]]$Segments,
        [int]$MaxTokens = 1500,
        [int]$ContextSides = 3
    )
    $segs = @($Segments)
    # 1. units
    $units = [System.Collections.Generic.List[object]]::new()
    $i = 0
    while ($i -lt $segs.Count) {
        $s = $segs[$i]; $kind = [string](Get-CwField $s 'kind'); $blk = Get-CwField $s 'block'; $hp = [string](Get-CwField $s 'heading_path')
        $j = $i + 1
        if ($kind -in @('list_item', 'table_row')) {
            while ($j -lt $segs.Count -and [string](Get-CwField $segs[$j] 'kind') -eq $kind -and [string](Get-CwField $segs[$j] 'heading_path') -eq $hp -and
                   ($null -eq $blk -or (Get-CwField $segs[$j] 'block') -eq $blk) -and ($kind -ne 'table_row' -or [string](Get-CwField $segs[$j] 'table_caption') -eq [string](Get-CwField $s 'table_caption'))) { $j++ }
        }
        elseif ($kind -eq 'sentence' -and $null -ne $blk) {
            while ($j -lt $segs.Count -and [string](Get-CwField $segs[$j] 'kind') -eq 'sentence' -and (Get-CwField $segs[$j] 'block') -eq $blk -and [string](Get-CwField $segs[$j] 'heading_path') -eq $hp) { $j++ }
        }
        else { $j = $i + 1 }
        $units.Add([pscustomobject]@{ From = $i; To = $j - 1; Kind = $kind; HeadingPath = $hp })
        $i = $j
    }
    # 2. split oversize tables by rows; other oversize units stay whole (a list stays whole by rule; a long paragraph is split by sentence)
    $work = [System.Collections.Generic.List[object]]::new()
    foreach ($u in $units) {
        $cost = 0; for ($k = $u.From; $k -le $u.To; $k++) { $cost += Get-ClaimTokenEstimate ([string](Get-CwField $segs[$k] 'text')) }
        $hdr = [string](Get-CwField $segs[$u.From] 'table_header'); $cap = [string](Get-CwField $segs[$u.From] 'table_caption')
        $overhead = if ($u.Kind -eq 'table_row') { Get-ClaimTokenEstimate ($hdr + $cap) } else { 0 }
        if ($u.Kind -eq 'list_item' -or ($cost + $overhead) -le $MaxTokens -or $u.From -eq $u.To) {
            if ($u.Kind -ne 'list_item' -and ($cost + $overhead) -gt $MaxTokens) { Write-Warning "New-ClaimWindows: a single unit of $($cost + $overhead) tokens exceeds the window limit of $MaxTokens (segment $([string](Get-CwField $segs[$u.From] 'id')))." }
            elseif ($u.Kind -eq 'list_item' -and $cost -gt $MaxTokens) { Write-Warning "New-ClaimWindows: a whole list of $cost tokens exceeds the window limit of $MaxTokens (starts at $([string](Get-CwField $segs[$u.From] 'id'))); lists stay whole by rule." }
            $work.Add($u); continue
        }
        $from = $u.From; $acc = $overhead
        for ($k = $u.From; $k -le $u.To; $k++) {
            $c = Get-ClaimTokenEstimate ([string](Get-CwField $segs[$k] 'text'))
            if (($acc + $c) -gt $MaxTokens -and $k -gt $from) {
                $work.Add([pscustomobject]@{ From = $from; To = $k - 1; Kind = $u.Kind; HeadingPath = $u.HeadingPath }); $from = $k; $acc = $overhead
            }
            $acc += $c
        }
        $work.Add([pscustomobject]@{ From = $from; To = $u.To; Kind = $u.Kind; HeadingPath = $u.HeadingPath })
    }
    # 3. pack units into windows (same heading path, within MaxTokens; table parts stay apart so each repeats its header)
    $windows = [System.Collections.Generic.List[object]]::new()
    $cur = $null
    foreach ($u in $work) {
        $cost = 0; for ($k = $u.From; $k -le $u.To; $k++) { $cost += Get-ClaimTokenEstimate ([string](Get-CwField $segs[$k] 'text')) }
        $canJoin = $cur -and $cur.HeadingPath -eq $u.HeadingPath -and $cur.Kind -ne 'table_row' -and $u.Kind -ne 'table_row' -and ($cur.Tokens + $cost) -le $MaxTokens
        if ($canJoin) { $cur.To = $u.To; $cur.Tokens += $cost }
        else {
            if ($cur) { $windows.Add($cur) }
            $cur = [pscustomobject]@{ From = $u.From; To = $u.To; HeadingPath = $u.HeadingPath; Kind = $u.Kind; Tokens = $cost }
        }
    }
    if ($cur) { $windows.Add($cur) }
    # 4. materialise with context
    $out = [System.Collections.Generic.List[object]]::new()
    $n = 0
    foreach ($w in $windows) {
        # A segment flagged context (fixture field; step 1 can set it for a referent kept only as context) is never owned.
        $ownedIdx = @(for ($k = $w.From; $k -le $w.To; $k++) { if (-not (Get-CwField $segs[$k] 'context')) { $k } })
        if ($ownedIdx.Count -eq 0) { continue }
        $f = $ownedIdx[0]; $l = $ownedIdx[$ownedIdx.Count - 1]
        $owned = @($ownedIdx | ForEach-Object { [string](Get-CwField $segs[$_] 'id') })
        $before = @(for ($k = [math]::Max(0, $f - $ContextSides); $k -lt $f; $k++) { [string](Get-CwField $segs[$k] 'id') })
        $after = @(for ($k = $l + 1; $k -le [math]::Min($segs.Count - 1, $l + $ContextSides); $k++) { [string](Get-CwField $segs[$k] 'id') })
        $first = $segs[$f]
        $isTable = $w.Kind -eq 'table_row'
        $out.Add([pscustomobject]@{
            index = $n++; heading_path = $w.HeadingPath; owned = $owned; context_before = $before; context_after = $after
            tokens = $w.Tokens; table_header = $(if ($isTable) { Get-CwField $first 'table_header' } else { $null })
            table_caption = $(if ($isTable) { Get-CwField $first 'table_caption' } else { $null })
        })
    }
    @($out)
}

function Format-ClaimWindowSegments {
    # The segment lines of a window's prompt: "[s12] text", context segments marked "(context)". A table part repeats its header and caption first.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)]$Window, [Parameter(Mandatory)][object[]]$Segments)
    $byId = @{}; foreach ($s in $Segments) { $byId[[string](Get-CwField $s 'id')] = $s }
    $lines = [System.Collections.Generic.List[string]]::new()
    if ($Window.table_caption) { $lines.Add([string]$Window.table_caption) }
    if ($Window.table_header) { $lines.Add([string]$Window.table_header) }
    foreach ($id in @($Window.context_before)) { $lines.Add("[$id] (context) $([string](Get-CwField $byId[$id] 'text'))") }
    foreach ($id in @($Window.owned)) { $lines.Add("[$id] $([string](Get-CwField $byId[$id] 'text'))") }
    foreach ($id in @($Window.context_after)) { $lines.Add("[$id] (context) $([string](Get-CwField $byId[$id] 'text'))") }
    $lines -join "`n"
}

function Get-ClaimDocumentOutline {
    <#
    .SYNOPSIS
        t/1245 (R4 arm B): the document's outline for the window prompt, one "[id] heading" line per heading segment in reading order, at most
        MaxLines (40), plus a line saying how many were left out. Pure, no model call. Heading segments are not eligible, so their ids can never be cited.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Segments, [ValidateRange(1, 500)][int]$MaxLines = 40)
    $heads = @($Segments | Where-Object { [string](Get-CwField $_ 'kind') -ceq 'heading' })
    if ($heads.Count -eq 0) { return '' }
    $lines = [System.Collections.Generic.List[string]]::new()
    foreach ($h in @($heads | Select-Object -First $MaxLines)) { $lines.Add("[$([string](Get-CwField $h 'id'))] $(([string](Get-CwField $h 'text')) -replace '\s+', ' ')") }
    if ($heads.Count -gt $MaxLines) { $lines.Add("(+$($heads.Count - $MaxLines) more headings not shown)") }
    "Document outline (headings only, for orientation; do not cite):`n" + ($lines -join "`n")
}

function Get-ClaimOverlapText {
    <#
    .SYNOPSIS
        t/1245 (R4 arm C): up to Tokens tokens of the eligible text just BEFORE a window's first context segment (the three context segments already
        in the window are not repeated), whole segments only, in reading order, as read-only lines WITHOUT segment ids so nothing here can be cited.
        Returns '' when Tokens is 0, the window starts the document, or the first earlier segment alone is over the budget. Pure, no model call.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)]$Window, [Parameter(Mandatory)][object[]]$Segments, [Parameter(Mandatory)][ValidateRange(0, 100000)][int]$Tokens)
    if ($Tokens -le 0) { return '' }
    $ids = @(@($Window.context_before) + @($Window.owned) | Where-Object { $_ })
    if ($ids.Count -eq 0) { return '' }
    $first = [string]$ids[0]; $pos = -1
    for ($i = 0; $i -lt $Segments.Count; $i++) { if ([string](Get-CwField $Segments[$i] 'id') -ceq $first) { $pos = $i; break } }
    if ($pos -le 0) { return '' }
    $take = [System.Collections.Generic.List[string]]::new(); $used = 0
    for ($i = $pos - 1; $i -ge 0; $i--) {
        $t = [string](Get-CwField $Segments[$i] 'text'); $c = Get-ClaimTokenEstimate $t
        if (($used + $c) -gt $Tokens) { break }
        $used += $c; $take.Insert(0, $t)
    }
    if ($take.Count -eq 0) { return '' }
    "Earlier text (read-only context, not part of the passage below; do not cite):`n" + ($take -join "`n")
}
