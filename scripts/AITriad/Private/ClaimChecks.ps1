# Claim extraction r5, W2 (t/1268): spec steps 4 (code parts) and 5. Pure functions, no model calls.
#   Expand-ClaimWire        wire keys p/e/t/s/a/u to the field names of spec 3.2, defaults filled
#   Test-ClaimHardChecks    step 5 hard checks 1 and 2 (a failure triggers one repair call, a second sets rejected)
#   Get-ClaimFlags          step 5 flags 3 to 5 (hints for the judge, never a rejection)
#   Select-ClaimOwnedEvidence  step 4: a claim must cite at least one owned segment
#   Remove-ClaimOverlapDuplicates  step 4: overlapping evidence ids plus similarity >= 0.88 keeps the earlier window's claim
# Spec: research/comp-linguist/docs/claim-extraction-spec-r5.md. All thresholds are stipulated there.

$script:ClaimWireTypes = @{ emp = 'empirical'; norm = 'normative'; strat = 'strategic' }
$script:ClaimWireActs = @{ hyp = 'hypothetical'; def = 'definition'; assume = 'assumption' }
$script:ClaimWireAttr = @{ rep_endorsed = 'reported_endorsed'; rep_disputed = 'reported_disputed'; rep_neutral = 'reported_neutral' }

function Expand-ClaimWire {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Wire)
    $p = [string](Get-CwField $Wire 'p'); $e = @(Get-CwField $Wire 'e' | Where-Object { $_ }); $t = [string](Get-CwField $Wire 't')
    $s = [string](Get-CwField $Wire 's'); $a = [string](Get-CwField $Wire 'a'); $u = @(Get-CwField $Wire 'u' | Where-Object { $_ })
    # read raw by plain assignment: an if-expression or Get-CwField would unroll a one-item list into a string
    $uRaw = $null
    if ($Wire -is [System.Collections.IDictionary]) { if ($Wire.Contains('u')) { $uRaw = $Wire['u'] } }
    elseif ($Wire.PSObject.Properties['u']) { $uRaw = $Wire.PSObject.Properties['u'].Value }
    $uBad = ($null -ne $uRaw -and ($uRaw -is [string] -or @($uRaw | Where-Object { $_ -isnot [string] }).Count -gt 0))
    # An ABSENT s or a may default; a present but unknown one is off-schema and must not become 'assertion' or 'document' (an off-schema attribution would become the document's own claim).
    $sBad = ($s -and -not $script:ClaimWireActs.ContainsKey($s)); $aBad = ($a -and -not $script:ClaimWireAttr.ContainsKey($a))
    if ($sBad -or $aBad -or $uBad -or [string]::IsNullOrWhiteSpace($p) -or $e.Count -eq 0 -or -not $script:ClaimWireTypes.ContainsKey($t)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Expand an extractor claim' -Problem "A claim is off-schema (p='$p', t='$t', s='$s', a='$a', e=$($e.Count), u list of strings: $(-not $uBad)). The wire schema (spec Appendix B): p, e and t required; s, a and u optional with the listed values." `
            -Location 'ClaimChecks.ps1 Expand-ClaimWire' -NextSteps @('Treat the window output as invalid and re-run the window', 'Check the schema passed to the model'))
    }
    [pscustomobject]@{
        proposition = $p; evidence = $e; type = $script:ClaimWireTypes[$t]
        speech_act  = $(if ($s) { $script:ClaimWireActs[$s] } else { 'assertion' })
        attribution = $(if ($a) { $script:ClaimWireAttr[$a] } else { 'document' })
        unresolved  = $u
    }
}

function Select-ClaimOwnedEvidence {
    # Keeps the claims that cite at least one owned segment; the rest are dropped (returned in Dropped, for the log).
    [CmdletBinding()]
    param([Parameter(Mandatory)][object[]]$Claims, [Parameter(Mandatory)][string[]]$OwnedIds)
    $owned = [System.Collections.Generic.HashSet[string]]::new([string[]]$OwnedIds, [System.StringComparer]::Ordinal)
    $kept = [System.Collections.Generic.List[object]]::new(); $dropped = [System.Collections.Generic.List[object]]::new()
    foreach ($c in @($Claims)) { if (@($c.evidence | Where-Object { $owned.Contains([string]$_) }).Count -gt 0) { $kept.Add($c) } else { $dropped.Add($c) } }
    [pscustomobject]@{ Kept = @($kept); Dropped = @($dropped) }
}

# --- numerals -----------------------------------------------------------------------------------------------------
$script:ClaimNumeralPattern = [regex]::new('(?<![\w.])(?<n>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s+(?<sc>thousand|million|billion|trillion)\b)?(?<u>\s*(?:%|percentage\s+points?|pp\b|per\s*cent\b|percent\b))?', 'IgnoreCase')

function Get-ClaimNumerals {
    # Returns { Number; Unit } pairs. Number has thousands separators removed and a trailing .0 stripped.
    # Unit: 'points' (percentage points), 'percent', or '' (none).
    [CmdletBinding()]
    param([string]$Text)
    $out = [System.Collections.Generic.List[object]]::new()
    foreach ($m in $script:ClaimNumeralPattern.Matches([string]$Text)) {
        $n = $m.Groups['n'].Value.Replace(',', '')
        $sc = $m.Groups['sc'].Value.ToLowerInvariant()
        if ($sc) {   # '1.5 million' and '1,500,000' are the same numeral
            $mult = @{ thousand = 1e3; million = 1e6; billion = 1e9; trillion = 1e12 }[$sc]
            $n = ([decimal]::Parse($n, [System.Globalization.CultureInfo]::InvariantCulture) * [decimal]$mult).ToString([System.Globalization.CultureInfo]::InvariantCulture)
        }
        if ($n -match '\.') { $n = $n.TrimEnd('0').TrimEnd('.') }
        $u = $m.Groups['u'].Value.Trim().ToLowerInvariant()
        $unit = if ($u -match 'point|^pp') { 'points' } elseif ($u -match '%|percent|per\s*cent') { 'percent' } else { '' }
        $out.Add([pscustomobject]@{ Number = $n; Unit = $unit })
    }
    @($out)
}

function Test-ClaimHardChecks {
    <#
    .SYNOPSIS
        Spec step 5 hard checks. Check 1: every cited id exists and at least one is owned by the claim's window.
        Check 2: every numeral in the proposition appears in the evidence (thousands separators and number formats
        normalised; "percent" and "percentage points" are different units).
    .OUTPUTS
        { Passed; Failures } where each failure is { Check; Reason }.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Claim,
        [Parameter(Mandatory)][hashtable]$SegmentsById,
        [Parameter(Mandatory)][string[]]$OwnedIds,
        # Header rows and captions attached by code (structural evidence) count as evidence text.
        [string[]]$ExtraEvidenceText = @()
    )
    $fail = [System.Collections.Generic.List[object]]::new()
    $missing = @($Claim.evidence | Where-Object { -not $SegmentsById.ContainsKey([string]$_) })
    if ($missing.Count -gt 0) { $fail.Add([pscustomobject]@{ Check = 'cited_id_exists'; Reason = "Cited id(s) not in the document: $($missing -join ', ')" }) }
    $ownedHit = @($Claim.evidence | Where-Object { [string]$_ -in $OwnedIds })
    if ($ownedHit.Count -eq 0) { $fail.Add([pscustomobject]@{ Check = 'cited_id_owned'; Reason = 'No cited id is owned by the claim''s window.' }) }
    $evText = (@($Claim.evidence | Where-Object { $SegmentsById.ContainsKey([string]$_) } | ForEach-Object { [string](Get-CwField $SegmentsById[[string]$_] 'text') }) + @($ExtraEvidenceText)) -join ' '
    $evNums = @(Get-ClaimNumerals $evText)
    foreach ($pn in @(Get-ClaimNumerals ([string]$Claim.proposition))) {
        # the same number, with the same unit unless either side states none; 'percent' and 'points' never match each other
        $hit = $evNums | Where-Object { $_.Number -eq $pn.Number -and ($_.Unit -eq $pn.Unit -or $_.Unit -eq '' -or $pn.Unit -eq '') }
        if (-not $hit) {
            $fail.Add([pscustomobject]@{ Check = 'numeral_in_evidence'; Reason = "The numeral '$($pn.Number)$(if ($pn.Unit) { ' ' + $pn.Unit })' is not in the cited evidence with that unit." })
        }
    }
    [pscustomobject]@{ Passed = ($fail.Count -eq 0); Failures = @($fail) }
}

# --- flags --------------------------------------------------------------------------------------------------------
$script:ClaimNegation = [regex]::new('\b(?:not|no|never|none|neither|nor|cannot|without|n''t|isn''t|aren''t|doesn''t|don''t|won''t|fails? to)\b|n\u2019t', 'IgnoreCase')
$script:ClaimPointing = [regex]::new('^\s*(?:it|they|this|these|those|such|the authors?)\b', 'IgnoreCase')
$script:ClaimUpgrades = @(
    @{ From = '\b(?:may|might|could)\b'; To = '\b(?:will|does|do|is|are)\b'; Label = 'modal_upgrade' }
    @{ From = '\b(?:suggests?|indicates?)\b'; To = '\b(?:shows?|proves?|causes?|demonstrates?)\b'; Label = 'evidence_verb_upgrade' }
    @{ From = '\b(?:some|many)\b'; To = '\b(?:most|all|every)\b'; Label = 'quantifier_upgrade' }
    @{ From = '\bone (?:study|trial|survey|paper)\b'; To = '(?!)'; Label = 'single_study_generalised' }
)

function Get-ClaimFlags {
    # Spec step 5 flags 3 to 5. A flag never rejects a claim; it goes to the judge as a hint.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Claim, [Parameter(Mandatory)][string]$EvidenceText)
    $flags = [System.Collections.Generic.List[string]]::new()
    $prop = [string]$Claim.proposition
    $negE = $script:ClaimNegation.IsMatch($EvidenceText); $negP = $script:ClaimNegation.IsMatch($prop)
    if ($negE -and -not $negP) { $flags.Add('negation_dropped') } elseif ($negP -and -not $negE) { $flags.Add('negation_added') }
    foreach ($u in $script:ClaimUpgrades) {
        if ($u.Label -eq 'single_study_generalised') {
            if ([regex]::IsMatch($EvidenceText, $u.From, 'IgnoreCase') -and -not [regex]::IsMatch($prop, '\b(?:one|a|the|single)\s+(?:\w+\s+)?(?:study|trial|survey|paper)\b', 'IgnoreCase')) { $flags.Add($u.Label) }
        }
        elseif ([regex]::IsMatch($EvidenceText, $u.From, 'IgnoreCase') -and -not [regex]::IsMatch($EvidenceText, $u.To, 'IgnoreCase') -and
                [regex]::IsMatch($prop, $u.To, 'IgnoreCase') -and -not [regex]::IsMatch($prop, $u.From, 'IgnoreCase')) { $flags.Add($u.Label) }
    }
    if ($script:ClaimPointing.IsMatch($prop)) { $flags.Add('pointing_word_start') }
    @($flags)
}

function Remove-ClaimOverlapDuplicates {
    <#
    .SYNOPSIS
        Spec step 4's only extraction-time de-duplication: when adjacent windows produce claims with overlapping
        evidence ids and similarity >= Threshold (0.88), the earlier window's claim is kept. No model call.
    .PARAMETER Similarity
        Scriptblock ($a, $b) returning the similarity of two propositions (the caller supplies the embedding cosine).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][object[]]$Claims, [Parameter(Mandatory)][scriptblock]$Similarity, [double]$Threshold = 0.88)
    $kept = [System.Collections.Generic.List[object]]::new(); $dropped = [System.Collections.Generic.List[object]]::new()
    foreach ($c in @($Claims | Sort-Object { [int]$_.window_index })) {
        $dup = $null
        foreach ($k in $kept) {
            if ([int]$k.window_index -eq [int]$c.window_index) { continue }
            if (@($k.evidence | Where-Object { $_ -in @($c.evidence) }).Count -eq 0) { continue }
            # t/4472: cosine alone never decides (57% vs 36% score above 0.88); the numeric guard and equal attribution apply first.
            if ([string](Get-CwField $k 'attribution') -ne [string](Get-CwField $c 'attribution')) { continue }
            if (-not (Test-ClaimNumericAgreement @(Get-CmNumericTokens ([string]$c.proposition)) @(Get-CmNumericTokens ([string]$k.proposition)))) { continue }
            if ((& $Similarity $k.proposition $c.proposition) -ge $Threshold) { $dup = $k; break }
        }
        if ($dup) { $dropped.Add([pscustomobject]@{ dropped = $c; kept = $dup }) } else { $kept.Add($c) }
    }
    [pscustomobject]@{ Kept = @($kept); Dropped = @($dropped) }
}
