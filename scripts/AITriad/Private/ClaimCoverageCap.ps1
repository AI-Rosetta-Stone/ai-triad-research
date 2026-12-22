# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2718 (D-228 b): the per-document extract-coverage cap at the two writers of claims.jsonl (Write-ClaimRun, Save-ClaimJudgedRun).
# Spec: research/comp-linguist/docs/extract-coverage-cap-spec.md (t/2716); reference code research/comp-linguist/scripts/extract_coverage_cap.py.
#
#   Measure  collapse whitespace in the document and in each proposition; take every 40-character window of the document (stride 1);
#            a document position is covered when a window containing it also occurs verbatim inside any proposition.
#            Share = covered characters / document characters. CAP = 0.50, inclusive (exactly 0.50 passes).
#   Rule     an over-cap run is TRIMMED with a WARN, never refused and never shortened: whole claims are dropped in the order
#            (judge-rejected, then flagged / unresolved / hard-check-failed, then the rest), within a group the claim with the largest
#            own coverage first, ties by claim_id, until the share is at or under the cap.

$script:ClaimCoverageWindow = 40
$script:ClaimCoverageCap = 0.50

function Get-ClaimCoverageField {
    # A field of a claim record (hashtable or object) or $null; safe under strict mode.
    [CmdletBinding()]
    param($Record, [Parameter(Mandatory)][string]$Name)
    if ($null -eq $Record) { return $null }
    if ($Record -is [System.Collections.IDictionary]) { if ($Record.Contains($Name)) { return $Record[$Name] } else { return $null } }
    $p = $Record.PSObject.Properties[$Name]
    if ($p) { $p.Value } else { $null }
}

function ConvertTo-ClaimCoverageText {
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowNull()][AllowEmptyString()][string]$Text)
    if ([string]::IsNullOrEmpty($Text)) { return '' }
    [regex]::Replace($Text, '\s+', ' ')
}

function Get-ClaimCoverageIndex {
    # window text -> offsets in the normalized document (stride 1).
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Doc, [int]$Window = 40)
    $idx = [System.Collections.Generic.Dictionary[string, System.Collections.Generic.List[int]]]::new([System.StringComparer]::Ordinal)
    for ($o = 0; $o -le $Doc.Length - $Window; $o++) {
        $w = $Doc.Substring($o, $Window)
        $l = $null
        if (-not $idx.TryGetValue($w, [ref]$l)) { $l = [System.Collections.Generic.List[int]]::new(); $idx[$w] = $l }
        $l.Add($o)
    }
    , $idx
}

function Get-ClaimCoverageMask {
    # bool[] over the document: positions covered by the windows of $Text that occur in the document.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Index, [Parameter(Mandatory)][int]$DocLength, [AllowEmptyString()][string]$Text, [int]$Window = 40)
    $m = [bool[]]::new($DocLength)
    for ($i = 0; $i -le $Text.Length - $Window; $i++) {
        $l = $null
        if ($Index.TryGetValue($Text.Substring($i, $Window), [ref]$l)) {
            foreach ($o in $l) { for ($k = $o; $k -lt $o + $Window; $k++) { $m[$k] = $true } }
        }
    }
    , $m
}

function Get-ClaimCoverageShare {
    <#
    .SYNOPSIS
        Share (0..1) of the document that the propositions reproduce verbatim in 40-character windows (D-228 b measure).
    #>
    [CmdletBinding()]
    [OutputType([double])]
    param([AllowNull()][AllowEmptyString()][string]$DocumentText, [AllowNull()][string[]]$Propositions)
    $doc = ConvertTo-ClaimCoverageText $DocumentText
    if ($doc.Length -eq 0) { return 0.0 }
    $w = $script:ClaimCoverageWindow
    $idx = Get-ClaimCoverageIndex -Doc $doc -Window $w
    $cov = [bool[]]::new($doc.Length)
    foreach ($p in @($Propositions)) {
        $m = Get-ClaimCoverageMask -Index $idx -DocLength $doc.Length -Text (ConvertTo-ClaimCoverageText $p) -Window $w
        for ($i = 0; $i -lt $cov.Length; $i++) { if ($m[$i]) { $cov[$i] = $true } }
    }
    $n = 0; foreach ($b in $cov) { if ($b) { $n++ } }
    [double]$n / $doc.Length
}

function Get-ClaimCoverageRank {
    [CmdletBinding()]
    [OutputType([int])]
    param($Claim)
    $judge = Get-ClaimCoverageField $Claim 'judge'
    if ([string](Get-ClaimCoverageField $Claim 'status') -ceq 'rejected' -or ($null -ne $judge -and [string](Get-ClaimCoverageField $judge 'verdict') -ceq 'fail')) { return 0 }
    foreach ($f in 'flags', 'unresolved', 'hard_check_failures') {
        $v = Get-ClaimCoverageField $Claim $f
        if ($null -ne $v -and @($v).Count -gt 0 -and -not ($v -is [string] -and $v -eq '')) { return 1 }
    }
    2
}

function Invoke-ClaimCoverageTrim {
    <#
    .SYNOPSIS
        Trims a run's claims to the per-document coverage cap (D-228 b, t/2718). Returns { Kept; Dropped; ShareBefore; ShareAfter }.
        Whole claims are dropped, never shortened; a run at or under the cap is returned unchanged. Logs one WARN when it drops anything.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowNull()][AllowEmptyString()][string]$DocumentText, [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Claims, [string]$DocId = '', [double]$Cap = 0.50)
    $claims = @($Claims)
    $doc = ConvertTo-ClaimCoverageText $DocumentText
    if ($claims.Count -gt 0 -and $doc.Length -eq 0) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Check the per-document extract-coverage cap (D-228 b)' -Problem "$(if ($DocId) { $DocId } else { 'the document' }) has claims but its canonical text is empty, so the cap cannot be measured; writing them uncapped is refused." -Location 'ClaimCoverageCap.ps1: Invoke-ClaimCoverageTrim' -NextSteps @('Make the canonical text available (the sources checkout, or the run directory copy)', 'Do not write claims.jsonl without it'))
    }
    if ($doc.Length -eq 0 -or $claims.Count -eq 0) { return [pscustomobject]@{ Kept = $claims; Dropped = @(); ShareBefore = 0.0; ShareAfter = 0.0 } }
    $w = $script:ClaimCoverageWindow
    $idx = Get-ClaimCoverageIndex -Doc $doc -Window $w
    $masks = [object[]]::new($claims.Count); $own = [int[]]::new($claims.Count)
    $counts = [int[]]::new($doc.Length)
    for ($c = 0; $c -lt $claims.Count; $c++) {
        $m = Get-ClaimCoverageMask -Index $idx -DocLength $doc.Length -Text (ConvertTo-ClaimCoverageText ([string](Get-ClaimCoverageField $claims[$c] 'proposition'))) -Window $w
        $masks[$c] = $m
        $n = 0; for ($i = 0; $i -lt $m.Length; $i++) { if ($m[$i]) { $n++; $counts[$i]++ } }
        $own[$c] = $n
    }
    $covered = 0; foreach ($k in $counts) { if ($k -gt 0) { $covered++ } }
    $before = [double]$covered / $doc.Length
    $limit = $Cap * $doc.Length
    if ($covered -le $limit) { return [pscustomobject]@{ Kept = $claims; Dropped = @(); ShareBefore = $before; ShareAfter = $before } }

    # Drop order: (rank, largest own coverage first, claim_id). The id compares ORDINALLY (Sort-Object would be culture-aware), as the Python reference does.
    $ranks = [int[]]::new($claims.Count); $ids = [string[]]::new($claims.Count)
    for ($c = 0; $c -lt $claims.Count; $c++) { $ranks[$c] = Get-ClaimCoverageRank $claims[$c]; $ids[$c] = [string](Get-ClaimCoverageField $claims[$c] 'claim_id') }
    $order = [int[]](0..($claims.Count - 1))
    [System.Array]::Sort($order, [System.Comparison[int]] {
            param([int]$x, [int]$y)
            if ($ranks[$x] -ne $ranks[$y]) { return $ranks[$x].CompareTo($ranks[$y]) }
            if ($own[$x] -ne $own[$y]) { return $own[$y].CompareTo($own[$x]) }
            $o = [string]::CompareOrdinal($ids[$x], $ids[$y]); if ($o -ne 0) { return $o }
            $x.CompareTo($y)
        }.GetNewClosure())
    $drop = [System.Collections.Generic.HashSet[int]]::new(); $droppedOrdered = [System.Collections.Generic.List[object]]::new()
    foreach ($c in $order) {
        if ($covered -le $limit) { break }
        $m = $masks[$c]
        for ($i = 0; $i -lt $m.Length; $i++) { if ($m[$i]) { if ($counts[$i] -eq 1) { $covered-- }; $counts[$i]-- } }
        [void]$drop.Add($c); $droppedOrdered.Add($claims[$c])
    }
    $kept = @(for ($c = 0; $c -lt $claims.Count; $c++) { if (-not $drop.Contains($c)) { $claims[$c] } })
    $after = [double]$covered / $doc.Length
    Write-Warning ("Invoke-ClaimCoverageTrim: {0}: the claims reproduce {1:N3} of the document, over the {2:N2} cap (D-228 b); dropped {3} whole claim(s) (judge-rejected first, then flagged, then the rest; largest coverage first), share now {4:N3}." -f $(if ($DocId) { $DocId } else { 'document' }), $before, $Cap, $droppedOrdered.Count, $after)
    [pscustomobject]@{ Kept = $kept; Dropped = @($droppedOrdered); ShareBefore = $before; ShareAfter = $after }
}
