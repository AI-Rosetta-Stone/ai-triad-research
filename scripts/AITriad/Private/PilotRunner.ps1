# Claim extraction r5, W5 pilot runner (t/1298, TL spec; t/1269). Functions for scripts/Invoke-R5Pilot.ps1.
# Arms (amendment A2/A4): baseline (stored extractions tied to segments, no model call), A small tier 1,500-token windows,
# B small tier 4,000, C strong tier 1,500. Output: the t/1289 report contract (research/comp-linguist/analyses/r5-pilot/scoring/report.py header).
# Nothing here calls a model unless Invoke-R5PilotRun is called with -Live, and that needs MaxCalls, MaxUsd and the TL's go (t/1269).

$script:R5PilotSampleSha256 = '640a7a4b675cb24361443228df5d7ed1426dd7ea7108d1b26afe74762d67923c'   # amendment A2, frozen
$script:R5PilotArms = [ordered]@{
    baseline = @{ Window = $null; Tier = 'none' }
    A        = @{ Window = 1500; Tier = 'small' }
    B        = @{ Window = 4000; Tier = 'small' }
    C        = @{ Window = 1500; Tier = 'strong' }
}
$script:R5OutputTokensPerOwnedToken = 0.15   # stipulated for the dry run only (the pilot measures the real figure; smoke t/1050#63 saw about 63 output tokens per one-sentence window)
$script:R5RetryReserve = 1.05                # dry run: 5% extra calls for repair and unresolved retries (stipulated)
$script:R5WindowOverheadTokens = 120         # metadata line, section line, definitions, framing (stipulated)

function Test-R5PilotSample {
    # Refuses a sample.json whose raw-byte sha256 differs from the frozen value. Returns the parsed sample.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path, [string]$ExpectedSha256 = $script:R5PilotSampleSha256)
    # The frozen hash is over the file's RAW bytes (the folder's .gitattributes is '* -text', so no line-ending folding).
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    $hash = [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::HashData($bytes)).Replace('-', '').ToLowerInvariant()
    if ($hash -ne $ExpectedSha256) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Run the r5 pilot on the frozen sample' -Problem "sample.json sha256 is $hash, not the frozen $ExpectedSha256 (amendment A2)." -Location 'PilotRunner.ps1 Test-R5PilotSample' `
            -NextSteps @('Restore analyses/r5-pilot/sample.json from main', 'A changed sample needs Comp-Linguist''s amendment and a new frozen hash'))
    }
    $sample = [System.Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
    $docs = @($sample.sample)
    if ($docs.Count -ne 12) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Run the r5 pilot on the frozen sample' -Problem "sample.json holds $($docs.Count) documents, not 12." -Location 'PilotRunner.ps1 Test-R5PilotSample' -NextSteps @('Restore the frozen sample.json'))
    }
    $sample
}

function Get-R5PilotStore {
    # The segment store of one document; nothing is written.
    param([Parameter(Mandatory)][string]$DocId, [string]$SourcesDir)
    Get-ClaimSegmentStoreForDoc -DocId $DocId -SourcesDir $SourcesDir 3>$null
}

function Get-R5ArmWindows {
    param([Parameter(Mandatory)]$Store, [Parameter(Mandatory)][int]$Window)
    $segs = @($Store.segments | Where-Object { $_.eligible })
    $w = @(New-ClaimWindows -Segments $segs -MaxTokens $Window 3>$null)
    [pscustomobject]@{ Segments = $segs; Windows = $w }
}

function Get-R5ArmDocTokens {
    # One document under one window size: windows, owned tokens, and the planned input tokens (system prompt + window + context + overhead per window).
    param([Parameter(Mandatory)]$Store, [Parameter(Mandatory)][int]$Window, [Parameter(Mandatory)][int]$SysTokens)
    $aw = Get-R5ArmWindows -Store $Store -Window $Window
    $byId = @{}; foreach ($s in $aw.Segments) { $byId[[string]$s.id] = $s }
    $owned = 0L; $in = 0L
    foreach ($w in $aw.Windows) {
        $o = 0; foreach ($id in @($w.owned)) { $o += Get-ClaimTokenEstimate ([string]$byId[$id].text) }
        $c = 0; foreach ($id in @($w.context_before) + @($w.context_after)) { $c += Get-ClaimTokenEstimate ([string]$byId[$id].text) }
        $owned += $o; $in += $SysTokens + $o + $c + $script:R5WindowOverheadTokens
    }
    [pscustomobject]@{ Windows = @($aw.Windows).Count; OwnedTokens = $owned; PlannedInput = $in }
}

function Get-R5MeasuredRatios {
    <#
    .SYNOPSIS
        Calibrates the dry run from a finished arm: output tokens per owned token and measured input over planned input, summed over the arm's documents
        in run.json that completed (Exclude names the ones to leave out, for example a partial document that will be re-run). Read-only, no model call.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$PilotDir, [string]$Arm = 'A', [string[]]$Exclude = @(), [string]$SourcesDir, [hashtable]$StoreCache = @{}, [string]$PromptFile)
    $rp = Join-Path (Join-Path (Join-Path $PilotDir 'arms') $Arm) 'run.json'
    if (-not (Test-Path -LiteralPath $rp)) { return $null }
    $run = [System.IO.File]::ReadAllText($rp) | ConvertFrom-Json
    $sys = Get-ClaimTokenEstimate (Resolve-ClaimExtractPrompt -PromptFile $PromptFile).Text
    $owned = 0L; $planIn = 0L; $mIn = 0L; $mOut = 0L; $used = [System.Collections.Generic.List[string]]::new()
    foreach ($d in $run.docs.PSObject.Properties) {
        if ($d.Name -in $Exclude -or $null -eq $d.Value.output_tokens -or [long]$d.Value.output_tokens -le 0) { continue }
        if (-not $StoreCache.ContainsKey($d.Name)) { $StoreCache[$d.Name] = Get-R5PilotStore -DocId $d.Name -SourcesDir $SourcesDir }
        $t = Get-R5ArmDocTokens -Store $StoreCache[$d.Name] -Window ([int]$run.window) -SysTokens $sys
        $owned += $t.OwnedTokens; $planIn += $t.PlannedInput; $mIn += [long]$d.Value.input_tokens; $mOut += [long]$d.Value.output_tokens; $used.Add($d.Name)
    }
    if ($owned -le 0 -or $planIn -le 0) { return $null }
    [pscustomobject]@{ Arm = $Arm; Docs = @($used); OutputPerOwnedToken = [math]::Round($mOut / $owned, 4); InputRatio = [math]::Round($mIn / $planIn, 4); MeasuredInput = $mIn; MeasuredOutput = $mOut; OwnedTokens = $owned; PlannedInput = $planIn }
}

function Get-R5PilotPlan {
    <#
    .SYNOPSIS
        Dry run: per arm, the windows, calls, tokens and USD from the registry prices; no network, no model call.
        Input tokens per call = system prompt + window (owned and context) + overhead; output = a share of the owned tokens; calls carry a 5% reserve.
        Uncalibrated, the output share is the stipulated 0.15 and tokens carry the 5% reserve. Calibrated (-Ratios from Get-R5MeasuredRatios on a finished
        arm), output = measured output per owned token and input = planned input x the measured ratio, with no token reserve (the measurement already
        holds the repair calls); calls keep the 5% reserve. The judge is not planned here (its items exist only after extraction).
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][object[]]$Documents, [string]$SourcesDir,
        [Parameter(Mandatory)][string]$SmallModel, [string]$StrongModel,
        [hashtable]$PriceTable, [hashtable]$StoreCache = @{}, [string[]]$ArmNames, $Ratios, [string]$PromptFile
    )
    $sysTokens = Get-ClaimTokenEstimate (Resolve-ClaimExtractPrompt -PromptFile $PromptFile).Text
    $armRows = [System.Collections.Generic.List[object]]::new()
    $storedLabel = '(stored)'; $noStrongLabel = '(strong model not given)'   # display labels, not model ids
    foreach ($armName in $script:R5PilotArms.Keys) {
        if ($ArmNames -and $armName -notin $ArmNames) { continue }
        $arm = $script:R5PilotArms[$armName]
        if ($armName -eq 'baseline') { $armRows.Add([pscustomobject]@{ Arm = 'baseline'; Model = $storedLabel; Window = $null; Windows = 0; Calls = 0; InputTokens = 0; OutputTokens = 0; Usd = 0.0 }); continue }
        $model = if ($arm.Tier -eq 'strong') { $StrongModel } else { $SmallModel }
        if (-not $model) { $armRows.Add([pscustomobject]@{ Arm = $armName; Model = $noStrongLabel; Window = $arm.Window; Windows = $null; Calls = $null; InputTokens = $null; OutputTokens = $null; Usd = $null }); continue }
        $price = Get-ClaimModelPrice -Model $model -PriceTable $PriceTable
        $wins = 0; $planIn = 0L; $owned = 0L
        foreach ($d in $Documents) {
            if (-not $StoreCache.ContainsKey($d.doc)) { $StoreCache[$d.doc] = Get-R5PilotStore -DocId $d.doc -SourcesDir $SourcesDir }
            $t = Get-R5ArmDocTokens -Store $StoreCache[$d.doc] -Window $arm.Window -SysTokens $sysTokens
            $wins += $t.Windows; $planIn += $t.PlannedInput; $owned += $t.OwnedTokens
        }
        $calls = [int][math]::Ceiling($wins * $script:R5RetryReserve)
        if ($Ratios) {
            $in = [long][math]::Ceiling($planIn * $Ratios.InputRatio); $out = [long][math]::Ceiling($owned * $Ratios.OutputPerOwnedToken)
        }
        else {
            $in = [long][math]::Ceiling($planIn * $script:R5RetryReserve); $out = [long][math]::Ceiling($owned * $script:R5OutputTokensPerOwnedToken * $script:R5RetryReserve)
        }
        $usd = ($in * $price.InputPer1M + $out * $price.OutputPer1M) / 1e6
        $armRows.Add([pscustomobject]@{ Arm = $armName; Model = $model; Window = $arm.Window; Windows = $wins; Calls = $calls; InputTokens = $in; OutputTokens = $out; Usd = [math]::Round($usd, 4) })
    }
    if ($armRows.Count -eq 0) { throw (New-ActionableError -AsErrorRecord -Goal 'Plan the r5 pilot' -Problem "No arm matches $($ArmNames -join ', ')." -Location 'PilotRunner.ps1 Get-R5PilotPlan' -NextSteps @('Use baseline, A, B or C')) }
    $known = @($armRows | Where-Object { $null -ne $_.Calls })
    $basis = if ($Ratios) { "calibrated on arm $($Ratios.Arm)'s measured tokens over $(@($Ratios.Docs).Count) completed document(s): output = $($Ratios.OutputPerOwnedToken) x owned tokens, input = $($Ratios.InputRatio) x planned input, no token reserve; calls +5% for repair/retry; the retry of unresolved claims (-RetryUnresolved) adds calls this plan does not count; judge not included" }
             else { 'stipulated: input = system prompt + window + context + 120 overhead, +5%; output = 0.15 x owned tokens, +5%; calls +5% for repair/retry; the retry of unresolved claims (-RetryUnresolved) adds calls this plan does not count; judge not included' }
    [pscustomobject]@{ Arms = @($armRows); TotalCalls = ($known | Measure-Object Calls -Sum).Sum; TotalUsd = [math]::Round((($known | Measure-Object Usd -Sum).Sum), 4); Basis = $basis }
}

function Resolve-R5QuoteSegments {
    # Ties a stored quote (a string or an array of spans) to segment ids by letters-and-digits-only comparison: every span must be
    # found inside the document's concatenated segment text; the ids returned are the segments the spans cover. Returns $null when
    # any span cannot be tied (the claim is then untraceable).
    [CmdletBinding()]
    param([Parameter(Mandatory)][object[]]$Segments, $Quote, $GuardSource)
    $norm = { param($t) ([regex]::Replace(([string]$t).ToLowerInvariant(), '[^\p{L}\p{N}]', '')) }
    $sb = [System.Text.StringBuilder]::new(); $starts = [System.Collections.Generic.List[int]]::new(); $ids = [System.Collections.Generic.List[string]]::new()
    foreach ($s in $Segments) { $starts.Add($sb.Length); $ids.Add([string]$s.id); [void]$sb.Append((& $norm $s.text)) }
    $all = $sb.ToString()
    $spans = if ($Quote -is [string]) { @($Quote) } else { @($Quote) }
    $found = [System.Collections.Generic.List[string]]::new()
    foreach ($span in $spans) {
        $q = & $norm $span
        if ($q.Length -eq 0) { continue }   # a blank span carries nothing to tie (t/1112)
        $pieces = @($q)
        if ($all.IndexOf($q, [System.StringComparison]::Ordinal) -lt 0) {
            # Not contiguous in the segments (page furniture or a footnote between its words, an elision): ask the quote guard where the pieces are
            # (exact, snapped or interleaved, as the summarizer's own check does) and tie each piece. A dropped quote stays untraceable.
            if ($null -eq $GuardSource) { return $null }
            $r = Resolve-VerbatimQuote -Source $GuardSource -Quote ([string]$span) 3>$null
            if ([string]$r.Decision -notin @('exact', 'snapped', 'interleaved') -or @($r.Texts).Count -eq 0) { return $null }
            $pieces = @($r.Texts | ForEach-Object { & $norm $_ } | Where-Object { $_.Length -gt 0 })
        }
        foreach ($piece in $pieces) {
            $i = $all.IndexOf($piece, [System.StringComparison]::Ordinal)
            if ($i -lt 0) { return $null }
            $j = $i + $piece.Length - 1
            for ($k = 0; $k -lt $starts.Count; $k++) {
                $segEnd = if ($k + 1 -lt $starts.Count) { $starts[$k + 1] - 1 } else { $all.Length - 1 }
                if ($segEnd -ge $i -and $starts[$k] -le $j -and -not $found.Contains($ids[$k])) { $found.Add($ids[$k]) }
            }
        }
    }
    if ($found.Count -eq 0) { return $null }
    @($found)
}

function Get-R5BaselineClaims {
    <#
    .SYNOPSIS
        The baseline arm: a stored summary's key points (text = point, evidence = verbatim tied to segments) and factual claims
        (text = claim; the stored record has NO quote, so they stay untraceable). No model call.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$DocId, [Parameter(Mandatory)]$Store, [Parameter(Mandatory)][string]$SummariesDir)
    $path = Join-Path $SummariesDir "$DocId.json"
    $sum = [System.IO.File]::ReadAllText($path) | ConvertFrom-Json
    $segs = @($Store.segments | Where-Object { $_.eligible })
    $guard = Get-VerbatimSource -Text (($segs | ForEach-Object { [string]$_.text }) -join "`n")   # the segments' own text, so a quote broken by furniture the store kept resolves as interleaved
    $out = [System.Collections.Generic.List[object]]::new(); $n = 0
    foreach ($camp in $sum.pov_summaries.PSObject.Properties) {
        foreach ($kp in @($camp.Value.key_points)) {
            if ($null -eq $kp) { continue }
            $n++
            $tied = if ($kp.PSObject.Properties['verbatim'] -and $kp.verbatim) { Resolve-R5QuoteSegments -Segments $segs -Quote $kp.verbatim -GuardSource $guard } else { $null }
            $out.Add([pscustomobject]@{ id = "baseline:${DocId}:kp$n"; doc = $DocId; status = 'unjudged'; traceable = [bool]$tied; evidence = @($tied); hard_check_failures = @(); flags = @()
                    proposition = [string]$kp.point; kind = 'key_point'; camp = $camp.Name })
        }
    }
    $f = 0
    foreach ($fc in @($sum.factual_claims)) {
        if ($null -eq $fc) { continue }
        $f++
        $out.Add([pscustomobject]@{ id = "baseline:${DocId}:fc$f"; doc = $DocId; status = 'unjudged'; traceable = $false; evidence = @(); hard_check_failures = @(); flags = @()
                proposition = [string]$fc.claim; kind = 'factual_claim'; camp = $null })
    }
    @($out)
}

function Get-R5ConfigHash {
    param([Parameter(Mandatory)]$Config)
    $json = $Config | ConvertTo-Json -Depth 8 -Compress
    [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::HashData([System.Text.Encoding]::UTF8.GetBytes($json))).Replace('-', '').ToLowerInvariant()
}

function Split-R5Window {
    # Halves a window's owned segments (spec step 4: output that hit the length limit is halved and re-run). Context is kept.
    param([Parameter(Mandatory)]$Window)
    $o = @($Window.owned)
    if ($o.Count -lt 2) { return @() }
    $h = [int][math]::Floor($o.Count / 2)
    @(
        [pscustomobject]@{ index = $Window.index; heading_path = $Window.heading_path; owned = @($o[0..($h - 1)]); context_before = $Window.context_before; context_after = @($o[$h]); table_header = $Window.table_header; table_caption = $Window.table_caption; tokens = $Window.tokens }
        [pscustomobject]@{ index = $Window.index; heading_path = $Window.heading_path; owned = @($o[$h..($o.Count - 1)]); context_before = @($o[$h - 1]); context_after = $Window.context_after; table_header = $Window.table_header; table_caption = $Window.table_caption; tokens = $Window.tokens }
    )
}

function Get-R5TemperatureSent {
    # Whether temperature 0 actually went out: some models (Claude Sonnet 5 and later) reject it, Invoke-AIApi retries without it and omits it for the rest
    # of the process ($script:ClaudeSamplingRejected). Read after the arm ran. 0 = sent; 'omitted' = the model rejected it, so the arm is NOT temperature 0.
    param([Parameter(Mandatory)][string]$Model)
    # The memo lives in the nested AIEnrich module's scope (visible with -All) and is keyed by ApiModelId; for the Claude models the registry id and the ApiModelId are the same string.
    $ai = Get-Module -Name AIEnrich -All | Select-Object -First 1
    if (-not $ai) { return 'unknown (AIEnrich module not found)' }
    if (& $ai { param($id) $script:ClaudeSamplingRejected.Contains($id) } $Model) { 'omitted' } else { 0 }
}

function Get-R5WiderContext {
    <#
    .SYNOPSIS
        The extra context for spec step 4's retry of an unresolved claim: the section's opening paragraph and the preceding window's closing
        segments, as "(context)" lines the model may read but not cite as evidence (owned segments alone are evidence). The full definitions
        list is added by Invoke-ClaimWindowExtraction itself. Pure: no model call. Each part is capped in tokens so a retry stays small.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)]$Window, $PreviousWindow, [Parameter(Mandatory)][object[]]$Segments, [int]$SectionCapTokens = 200, [int]$PrecedingCapTokens = 600)
    $lines = [System.Collections.Generic.List[string]]::new()
    $ownedHere = @($Window.owned)
    $hp = [string]$Window.heading_path
    if ($hp) {
        $first = @($Segments | Where-Object { [string](Get-CwField $_ 'heading_path') -eq $hp } | Select-Object -First 1)
        if ($first.Count -eq 1) {
            $blk = Get-CwField $first[0] 'block'
            $para = @($Segments | Where-Object { [string](Get-CwField $_ 'heading_path') -eq $hp -and (Get-CwField $_ 'block') -eq $blk })
            $used = 0
            foreach ($sg in $para) {
                $id = [string](Get-CwField $sg 'id'); $tx = [string](Get-CwField $sg 'text')
                if ($id -in $ownedHere) { continue }
                $used += Get-ClaimTokenEstimate $tx
                if ($used -gt $SectionCapTokens -and $lines.Count -gt 0) { break }
                $lines.Add("[$id] (context) $tx")
            }
        }
        if ($lines.Count -gt 0) { $lines.Insert(0, "Opening of the section '$hp':") }
    }
    if ($PreviousWindow) {
        $byId = @{}; foreach ($sg in $Segments) { $byId[[string](Get-CwField $sg 'id')] = $sg }
        $prev = [System.Collections.Generic.List[string]]::new(); $used = 0
        $po = @($PreviousWindow.owned)
        for ($i = $po.Count - 1; $i -ge 0; $i--) {
            $id = $po[$i]
            if ($id -in $ownedHere -or -not $byId.ContainsKey([string]$id)) { continue }
            $tx = [string](Get-CwField $byId[[string]$id] 'text')
            $used += Get-ClaimTokenEstimate $tx
            if ($used -gt $PrecedingCapTokens -and $prev.Count -gt 0) { break }
            $prev.Insert(0, "[$id] (context) $tx")
        }
        if ($prev.Count -gt 0) { $lines.Add('Preceding window:'); foreach ($l in $prev) { $lines.Add($l) } }
    }
    $lines -join "`n"
}

function Invoke-R5PilotArm {
    <#
    .SYNOPSIS
        One extraction arm over the documents. Every call goes through the budgeted invoke ($Budget): a call limit, the cap and the soft stop
        are checked BEFORE the call. A budget abort stops the arm, keeps what was extracted, and is reported in the result.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ArmName, [Parameter(Mandatory)][object[]]$Documents, [Parameter(Mandatory)][int]$Window,
        [Parameter(Mandatory)]$Budget, [string]$SourcesDir, [hashtable]$StoreCache = @{},
        # spec step 4: give a claim with unresolved expressions one retry with wider context (off by default: arm A of the t/1269 pilot ran without it)
        [switch]$RetryUnresolved,
        [string]$PromptFile
    )
    $claims = [System.Collections.Generic.List[object]]::new(); $perDoc = [ordered]@{}; $aborted = ''; $log = [System.Collections.Generic.List[string]]::new()
    $droppedAll = [System.Collections.Generic.List[object]]::new()   # t/1358: every dropped claim with its raw evidence ids and the reason (dropped.jsonl)
    $retryCalls = @{ n = 0 }; $retryCore = { param($w, $prev, $segs) Get-R5WiderContext -Window $w -PreviousWindow $prev -Segments $segs }   # module-bound: a GetNewClosure block cannot see private functions
    $kinds = [ordered]@{}   # per window kind (the first owned segment's kind): windows, claims kept, claims dropped for citing no owned segment
    $kindRow = { param($k) if (-not $kinds.Contains($k)) { $kinds[$k] = [ordered]@{ windows = 0; claims_kept = 0; dropped_no_owned_evidence = 0 } }; $kinds[$k] }.GetNewClosure()
    foreach ($d in $Documents) {
        if (-not $StoreCache.ContainsKey($d.doc)) { $StoreCache[$d.doc] = Get-R5PilotStore -DocId $d.doc -SourcesDir $SourcesDir }
        $store = $StoreCache[$d.doc]
        $aw = Get-R5ArmWindows -Store $store -Window $Window
        $defs = @(Find-ClaimDefinitions -Segments $aw.Segments)
        $retry0 = $retryCalls.n
        $t0 = [pscustomobject]@{ In = $Budget.Tally.InputTokens; Out = $Budget.Tally.OutputTokens; Usd = $Budget.Tally.Usd; Th = $Budget.Tally.ThoughtsTokens; Vis = $Budget.Tally.VisibleOutputTokens; Ca = $Budget.Tally.CachedTokens }
        $docClaims = [System.Collections.Generic.List[object]]::new()
        try {
            foreach ($w in $aw.Windows) {
                $queue = [System.Collections.Generic.Queue[object]]::new(); $queue.Enqueue($w)
                while ($queue.Count -gt 0) {
                    $cur = $queue.Dequeue()
                    $wider = $null
                    if ($RetryUnresolved) {
                        $prevW = @($aw.Windows | Where-Object { $_.index -eq ($w.index - 1) } | Select-Object -First 1)
                        $pw = if ($prevW.Count -eq 1) { $prevW[0] } else { $null }; $segsNow = $aw.Segments; $curNow = $cur
                        $wider = { param($claim) $retryCalls.n++; & $retryCore $curNow $pw $segsNow }.GetNewClosure()
                    }
                    $res = Invoke-ClaimWindowExtraction -Window $cur -Segments $aw.Segments -Metadata $store.document -Definitions $defs -Invoke $Budget.Invoke -WiderContext $wider -PromptFile $PromptFile
                    $segById = @{}; foreach ($sg in $aw.Segments) { $segById[[string]$sg.id] = $sg }
                    $kind = if (@($cur.owned).Count -gt 0 -and $segById.ContainsKey([string]$cur.owned[0])) { [string](Get-CwField $segById[[string]$cur.owned[0]] 'kind') } else { 'unknown' }
                    $kr = & $kindRow $kind
                    if (-not $res.NeedsHalving) { $kr.windows++; $kr.claims_kept += @($res.Claims).Count; $kr.dropped_no_owned_evidence += @($res.Log | Where-Object { $_ -like 'claim_dropped_no_owned_evidence*' }).Count }
                    foreach ($l in $res.Log) { $log.Add("$($d.doc) w$($w.index): $l") }
                    foreach ($dr in @($res.Dropped)) { $droppedAll.Add([ordered]@{ doc = $d.doc; window = $dr.window_index; reason = $dr.reason; proposition = $dr.proposition; evidence_raw = @($dr.evidence_raw); detail = $dr.detail }) }
                    if ($res.NeedsHalving) {
                        $parts = @(Split-R5Window -Window $cur)
                        if ($parts.Count -eq 0) { $log.Add("$($d.doc) w$($w.index): window could not be halved; no claims") } else { foreach ($p in $parts) { $queue.Enqueue($p) } }
                        continue
                    }
                    foreach ($c in $res.Claims) { $docClaims.Add($c) }
                }
            }
        }
        catch {
            $aborted = if ($Budget.Tally.Aborted) { $Budget.Tally.Aborted } else { $_.Exception.Message -replace '\s+', ' ' }
            $log.Add("ABORT in $($d.doc): $aborted")
        }
        $n = 0
        foreach ($c in $docClaims) {
            $n++
            $c | Add-Member -NotePropertyName id -NotePropertyValue "${ArmName}:$($d.doc):w$($c.window_index):c$n" -Force
            $c | Add-Member -NotePropertyName doc -NotePropertyValue $d.doc -Force
            $c | Add-Member -NotePropertyName traceable -NotePropertyValue $true -Force
            $claims.Add($c)
        }
        $perDoc[$d.doc] = [ordered]@{ retry_calls = [int]($retryCalls.n - $retry0); input_tokens = [long]($Budget.Tally.InputTokens - $t0.In); output_tokens = [long]($Budget.Tally.OutputTokens - $t0.Out); visible_output_tokens = [long]($Budget.Tally.VisibleOutputTokens - $t0.Vis); thoughts_tokens = [long]($Budget.Tally.ThoughtsTokens - $t0.Th); cached_input_tokens = [long]($Budget.Tally.CachedTokens - $t0.Ca); uncached_input_tokens = [long](($Budget.Tally.InputTokens - $t0.In) - ($Budget.Tally.CachedTokens - $t0.Ca)); extract_cost_usd = [math]::Round($Budget.Tally.Usd - $t0.Usd, 6); judge_cost_usd = 0.0 }
        if ($aborted) { break }
    }
    [pscustomobject]@{ Claims = @($claims); PerDoc = $perDoc; Aborted = $aborted; Log = @($log); WindowKinds = $kinds; RetryCalls = $retryCalls.n; Dropped = @($droppedAll) }
}

function Get-R5StageTotalUsd {
    # The stage's cumulative spend: the sum of totals.usd (extraction) and totals.judge_usd over every arms/<arm>/run.json under the pilot directory
    # (merged runs are already summed inside each arm). Comp-Linguist computes the next arm's cap from it: min(1.5 x estimate, stage cap - this).
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$OutDir)
    $ext = 0.0; $judge = 0.0; $perArm = [ordered]@{}
    $armsDir = Join-Path $OutDir 'arms'
    if (Test-Path -LiteralPath $armsDir) {
        foreach ($d in Get-ChildItem -LiteralPath $armsDir -Directory | Sort-Object Name) {
            $rp = Join-Path $d.FullName 'run.json'
            if (-not (Test-Path -LiteralPath $rp)) { continue }
            $r = [System.IO.File]::ReadAllText($rp) | ConvertFrom-Json
            $u = if ($r.totals.PSObject.Properties['usd'] -and $null -ne $r.totals.usd) { [double]$r.totals.usd } else { 0.0 }
            $j = if ($r.totals.PSObject.Properties['judge_usd'] -and $null -ne $r.totals.judge_usd) { [double]$r.totals.judge_usd } else { 0.0 }
            $perArm[$d.Name] = [math]::Round($u, 6); $ext += $u; $judge += $j
        }
    }
    [pscustomobject]@{ ExtractionUsd = [math]::Round($ext, 6); JudgeUsd = [math]::Round($judge, 6); TotalUsd = [math]::Round($ext + $judge, 6); PerArm = $perArm }
}

function Write-R5PilotArmFiles {
    # arms/<arm>/run.json and claims.jsonl in the t/1289 contract. model_resolved: Invoke-AIApi does not return the response's modelVersion,
    # so it is the registry apiModelId (resolved_basis says so); a different resolved id in a later run is a new extract_version (A7).
    # An arm that already has output is never overwritten: without -Merge it is refused. With -Merge the documents already in run.json and claims.jsonl are
    # kept untouched (claims lines byte for byte), the new ones are added, totals are summed (spend stays honest), and a document in -Replace is replaced (its old
    # row is kept under run.json 'replaced'). A document already present and not named in -Replace is refused; so is a different model.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$OutDir, [Parameter(Mandatory)][string]$ArmName, [Parameter(Mandatory)]$Run, [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Claims,
        [switch]$Merge, [string[]]$Replace = @(), [AllowEmptyCollection()][object[]]$Dropped = @())
    $dir = Join-Path (Join-Path $OutDir 'arms') $ArmName
    $rp = Join-Path $dir 'run.json'; $cp = Join-Path $dir 'claims.jsonl'; $dp = Join-Path $dir 'dropped.jsonl'
    $newDropped = @(foreach ($x in @($Dropped)) { if ($null -ne $x) { $x | ConvertTo-Json -Depth 4 -Compress } })
    $newLines = @(foreach ($c in $Claims) {
        [ordered]@{ id = $c.id; doc = $c.doc; status = $c.status; traceable = [bool]$c.traceable; evidence = @($c.evidence); hard_check_failures = @($c.hard_check_failures); flags = @($c.flags)
            proposition = $c.proposition; kind = (Get-CwField $c 'kind'); camp = (Get-CwField $c 'camp')
            # t/1358: the model's t, s and a, expanded (empirical|normative|strategic; assertion when s was omitted; document, the document's own voice, when a was omitted). null only for the baseline, whose stored summaries carry none.
            type = (Get-CwField $c 'type'); speech_act = (Get-CwField $c 'speech_act'); attribution = (Get-CwField $c 'attribution') } | ConvertTo-Json -Depth 4 -Compress   # kind: key_point or factual_claim for the baseline, null for extracted claims
    })
    if (-not (Test-Path -LiteralPath $rp)) {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        Write-Utf8NoBom -Path $rp -Value ($Run | ConvertTo-Json -Depth 8)
        Write-Utf8NoBom -Path $cp -Value ($newLines -join "`n")
        Write-Utf8NoBom -Path $dp -Value ($newDropped -join "`n")
        return
    }
    if (-not $Merge) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Write the pilot arm files' -Problem "Arm $ArmName already has output at $dir and -Merge was not given; it is never overwritten." -Location 'PilotRunner.ps1 Write-R5PilotArmFiles' `
            -NextSteps @('Add -Merge to add documents to the arm (and -Replace <doc ids> to redo one)', 'Or use a new -OutDir'))
    }
    $old = [System.IO.File]::ReadAllText($rp) | ConvertFrom-Json
    $oldDocs = @($old.docs.PSObject.Properties.Name); $newDocs = @($Run.docs.Keys)
    $dup = @($newDocs | Where-Object { $_ -in $oldDocs -and $_ -notin $Replace })
    if ($dup.Count -gt 0) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Write the pilot arm files' -Problem "Arm $ArmName already holds document(s) $($dup -join ', '); they are not overwritten unless named in -Replace." -Location 'PilotRunner.ps1 Write-R5PilotArmFiles' `
            -NextSteps @('Pass -Replace <doc ids> to redo them', 'Or leave them out of -Docs'))
    }
    if ([string]$old.model -ne [string]$Run['model']) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Write the pilot arm files' -Problem "Arm $ArmName was run with model $($old.model), this run used $($Run['model']); one arm is one model." -Location 'PilotRunner.ps1 Write-R5PilotArmFiles' -NextSteps @('Use the arm''s original model'))
    }
    # one arm is one prompt: an arm written without a prompt_sha256 is the production prompt, so a variant cannot be merged into it (nor the reverse)
    $oldSha = if ($old.PSObject.Properties['prompt_sha256']) { [string]$old.prompt_sha256 } else { '' }
    $newVariant = $Run.Contains('prompt_file')
    $oldVariant = $old.PSObject.Properties['prompt_file'] -and $old.prompt_file
    if (($newVariant -or $oldVariant) -and ($oldSha -ne [string]$Run['prompt_sha256'])) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Write the pilot arm files' -Problem "Arm $ArmName was run with prompt sha256 '$oldSha', this run used '$([string]$Run['prompt_sha256'])'; one arm is one prompt." -Location 'PilotRunner.ps1 Write-R5PilotArmFiles' -NextSteps @('Use the same -PromptFile as the arm was started with', 'Or use a new -OutDir'))
    }
    $oldRetry = [bool]($old.PSObject.Properties['retry_unresolved'] -and $old.retry_unresolved)
    if ($Run.Contains('retry_unresolved') -and $oldRetry -ne [bool]$Run['retry_unresolved']) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Write the pilot arm files' -Problem "Arm $ArmName was run with retry_unresolved=$oldRetry, this run used $([bool]$Run['retry_unresolved']); one arm is one configuration." -Location 'PilotRunner.ps1 Write-R5PilotArmFiles' -NextSteps @('Use the same -RetryUnresolved setting as the arm was started with', 'Or use a new -OutDir'))
    }
    # claims: old lines of kept documents untouched (raw text), the replaced documents' lines dropped, new lines appended
    $keptLines = @([System.IO.File]::ReadAllText($cp) -split "`n" | ForEach-Object { $_.TrimEnd("`r") } | Where-Object { $_.Trim() } | Where-Object { ($_ | ConvertFrom-Json).doc -notin $Replace })
    # run.json
    $out = [ordered]@{}; foreach ($pr in $old.PSObject.Properties) { $out[$pr.Name] = $pr.Value }
    $docsOut = [ordered]@{}
    foreach ($dn in $oldDocs) { if ($dn -in $Replace -and $newDocs -contains $dn) { $docsOut[$dn] = $Run.docs[$dn] } elseif ($dn -notin $Replace) { $docsOut[$dn] = $old.docs.$dn } }
    foreach ($dn in $newDocs) { if (-not $docsOut.Contains($dn)) { $docsOut[$dn] = $Run.docs[$dn] } }
    $replaced = @(if ($old.PSObject.Properties['replaced']) { $old.replaced }) + @(foreach ($dn in $Replace) { if ($dn -in $oldDocs) { [ordered]@{ doc = $dn; row = $old.docs.$dn } } })
    $ot = $old.totals; $nt = $Run['totals']
    $sum = { param($n) $a = if ($ot.PSObject.Properties[$n]) { [double]$ot.$n } else { 0.0 }; $b = if ($nt.Contains($n) -and $null -ne $nt[$n]) { [double]$nt[$n] } else { 0.0 }; $a + $b }
    $tot = [ordered]@{}; foreach ($pr in $ot.PSObject.Properties) { $tot[$pr.Name] = $pr.Value }
    $tot['claims'] = $keptLines.Count + $newLines.Count
    foreach ($n in 'calls', 'retry_calls', 'input_tokens', 'output_tokens', 'visible_output_tokens', 'thoughts_tokens', 'cached_input_tokens', 'uncached_input_tokens') { $tot[$n] = [long](& $sum $n) }
    $tot['usd'] = [math]::Round((& $sum 'usd'), 6)
    $out['docs'] = $docsOut; $out['totals'] = $tot
    $out['aborted'] = $Run['aborted']; $out['commit'] = $Run['commit']
    $out['log'] = @(@($old.log) + @($Run['log']))
    $firstRun = if ($old.PSObject.Properties['runs']) { @($old.runs) } else { @([ordered]@{ docs = $oldDocs; replaced = @(); calls = $ot.calls; usd = $ot.usd; aborted = $old.aborted }) }   # the run that wrote the arm originally
    $out['runs'] = @(@($firstRun) + @([ordered]@{ docs = $newDocs; replaced = @($Replace | Where-Object { $_ -in $oldDocs }); calls = $nt['calls']; usd = $nt['usd']; aborted = $Run['aborted'] }))
    if ($replaced.Count -gt 0) { $out['replaced'] = $replaced }
    if ($Run.Contains('window_kinds')) { $out['window_kinds_last_run'] = $Run['window_kinds'] }
    Write-Utf8NoBom -Path $rp -Value ($out | ConvertTo-Json -Depth 8)
    Write-Utf8NoBom -Path $cp -Value (@($keptLines + $newLines) -join "`n")
    # dropped.jsonl: the lines of kept documents stay (an arm written before this file existed has none), the replaced documents' lines go, the new ones are appended
    $keptDropped = @(if (Test-Path -LiteralPath $dp) { [System.IO.File]::ReadAllText($dp) -split "`n" | ForEach-Object { $_.TrimEnd("`r") } | Where-Object { $_.Trim() } | Where-Object { ($_ | ConvertFrom-Json).doc -notin $Replace } })
    Write-Utf8NoBom -Path $dp -Value (@($keptDropped + $newDropped) -join "`n")
}

function Invoke-R5PilotRun {
    <#
    .SYNOPSIS
        The live pilot run (t/1298). Writes docs.json, arms/<arm>/run.json and claims.jsonl under OutDir. Needs MaxCalls and MaxUsd (both
        mandatory; each bounds ONE ARM's own spend), refuses a model with no registry price, checks the budget before every call, stops at the soft stop (default 3.90 USD,
        amendment A4) unless -ContinueAfterSoftStop, and aborts at the cap. Judging is a separate step (Invoke-R5PilotJudge).
        A model call needs the TL's go on t/1269; this function is only reached from the script behind -ConfirmSpend.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][object[]]$Documents, [Parameter(Mandatory)][string]$OutDir, [string]$SourcesDir, [string]$SummariesDir,
        [Parameter(Mandatory)][string]$SmallModel, [Parameter(Mandatory)][string]$StrongModel, [string[]]$Arms = @('baseline', 'A', 'B', 'C'),
        [Parameter(Mandatory)][ValidateRange(1, 100000)][int]$MaxCalls, [Parameter(Mandatory)][ValidateRange(0.0001, 1000)][double]$MaxUsd,
        [double]$SoftStopUsd = 3.90, [switch]$ContinueAfterSoftStop, [hashtable]$PriceTable, [scriptblock]$ModelCaller,
        # a subset of the frozen documents (the sample hash is checked on the whole file by the caller); refused if an id is not in it
        [string[]]$DocumentIds, [switch]$Merge, [string[]]$Replace = @(),
        # spec step 4's retry of unresolved claims with wider context (t/1329); recorded in run.json; one arm is one configuration, so a merge must match
        [switch]$RetryUnresolved,
        # an experiment variant of the extraction prompt (t/1270): its sha256 goes into run.json and the config hash; the default is claim-extract-r5
        [string]$PromptFile
    )
    $promptInfo = Resolve-ClaimExtractPrompt -PromptFile $PromptFile   # a missing file is refused before anything else
    if ($DocumentIds) {
        $unknown = @($DocumentIds | Where-Object { $_ -notin @($Documents | ForEach-Object { $_.doc }) })
        if ($unknown.Count -gt 0) { throw (New-ActionableError -AsErrorRecord -Goal 'Run the r5 pilot' -Problem "Document(s) not in the frozen sample: $($unknown -join ', ')." -Location 'PilotRunner.ps1 Invoke-R5PilotRun' -NextSteps @('Use ids from analyses/r5-pilot/sample.json')) }
        $Documents = @($Documents | Where-Object { $_.doc -in $DocumentIds })
    }
    $badReplace = @($Replace | Where-Object { $_ -notin @($Documents | ForEach-Object { $_.doc }) })
    if ($badReplace.Count -gt 0) { throw (New-ActionableError -AsErrorRecord -Goal 'Run the r5 pilot' -Problem "-Replace names document(s) that are not in this run's -Docs: $($badReplace -join ', ')." -Location 'PilotRunner.ps1 Invoke-R5PilotRun' -NextSteps @('A replaced document must be re-run: include it in -Docs')) }
    # refuse BEFORE any call: existing arm output without -Merge, or a document already present without -Replace
    foreach ($an in @($Arms)) {
        $rpx = Join-Path (Join-Path (Join-Path $OutDir 'arms') $an) 'run.json'
        if (Test-Path -LiteralPath $rpx) {
            if (-not $Merge) { throw (New-ActionableError -AsErrorRecord -Goal 'Run the r5 pilot' -Problem "Arm $an already has output under $OutDir and -Merge was not given." -Location 'PilotRunner.ps1 Invoke-R5PilotRun' -NextSteps @('Add -Merge (and -Replace for a document to redo), or use a new -OutDir')) }
            $have = @(([System.IO.File]::ReadAllText($rpx) | ConvertFrom-Json).docs.PSObject.Properties.Name)
            $dupx = @($Documents | Where-Object { $_.doc -in $have -and $_.doc -notin $Replace } | ForEach-Object { $_.doc })
            if ($dupx.Count -gt 0) { throw (New-ActionableError -AsErrorRecord -Goal 'Run the r5 pilot' -Problem "Arm $an already holds document(s) $($dupx -join ', '); not overwritten without -Replace." -Location 'PilotRunner.ps1 Invoke-R5PilotRun' -NextSteps @('Pass -Replace <doc ids> or drop them from -Docs')) }
        }
    }
    # prices first: an unpriced model is refused before any directory or call
    $prices = @{}; foreach ($m in @($SmallModel, $StrongModel) | Select-Object -Unique) { $prices[$m] = Get-ClaimModelPrice -Model $m -PriceTable $PriceTable }
    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
    $stores = @{}
    $docsJson = [ordered]@{}
    foreach ($d in $Documents) {
        $stores[$d.doc] = Get-R5PilotStore -DocId $d.doc -SourcesDir $SourcesDir
        $tok = 0; foreach ($s in $stores[$d.doc].segments) { $tok += Get-ClaimTokenEstimate ([string]$s.text) }
        $docsJson[$d.doc] = [ordered]@{ stratum = $d.stratum; source_tokens = $tok }
    }
    $dj = Join-Path $OutDir 'docs.json'
    if ($Merge -and (Test-Path -LiteralPath $dj)) {   # keep the documents already described, add the new ones
        $oldDj = [System.IO.File]::ReadAllText($dj) | ConvertFrom-Json
        $merged = [ordered]@{}; foreach ($pr in $oldDj.PSObject.Properties) { $merged[$pr.Name] = $pr.Value }
        foreach ($k in $docsJson.Keys) { if (-not $merged.Contains($k)) { $merged[$k] = $docsJson[$k] } }
        $docsJson = $merged
    }
    Write-Utf8NoBom -Path $dj -Value ($docsJson | ConvertTo-Json -Depth 4)
    $commit = (& git -C $PSScriptRoot rev-parse HEAD 2>$null)
    $spent = 0.0; $callsDone = 0; $results = [ordered]@{}; $stopReason = ''
    foreach ($armName in @($Arms)) {
        if (-not $script:R5PilotArms.Contains($armName)) { throw (New-ActionableError -AsErrorRecord -Goal 'Run the r5 pilot' -Problem "Unknown arm '$armName'." -Location 'PilotRunner.ps1 Invoke-R5PilotRun' -NextSteps @('Use baseline, A, B or C')) }
        $arm = $script:R5PilotArms[$armName]
        if ($armName -eq 'baseline') {
            $storedLabel = 'stored'   # label, not a model id
            $cl = [System.Collections.Generic.List[object]]::new()
            foreach ($d in $Documents) { foreach ($c in @(Get-R5BaselineClaims -DocId $d.doc -Store $stores[$d.doc] -SummariesDir $SummariesDir)) { $cl.Add($c) } }
            $perDoc = [ordered]@{}; foreach ($d in $Documents) { $perDoc[$d.doc] = [ordered]@{ input_tokens = 0; output_tokens = $null; extract_cost_usd = 0.0; judge_cost_usd = 0.0 } }
            $run = [ordered]@{ model = $storedLabel; model_requested = $storedLabel; model_resolved = $storedLabel; window = $null; docs = $perDoc; totals = [ordered]@{ claims = $cl.Count; calls = 0; usd = 0.0 }; commit = $commit }
            Write-R5PilotArmFiles -OutDir $OutDir -ArmName $armName -Run $run -Claims @($cl) -Merge:$Merge -Replace $Replace
            $results[$armName] = [pscustomobject]@{ Claims = @($cl); Aborted = ''; Usd = 0.0; Calls = 0 }
            continue
        }
        if ($stopReason) { break }
        $model = if ($arm.Tier -eq 'strong') { $StrongModel } else { $SmallModel }
        $p = $prices[$model]
        # $callerCore is module-bound; a GetNewClosure block alone is detached from the module and cannot see private functions (found by the first live start, CL p/70#381).
        $callerCore = { param($m, $pr, $sy, $sc) Invoke-ClaimModelCall -Prompt $pr -System $sy -Model $m -Schema $sc }
        $caller = if ($ModelCaller) { $ModelCaller } else { $mc = $model; { param($pr, $sy, $sc) & $callerCore $mc $pr $sy $sc }.GetNewClosure() }
        # -MaxUsd and -MaxCalls bound THIS ARM's spend (each arm in one invocation gets its own full allowance; the TL sets them per arm, p/37#689).
        # The soft stop (spec A4, default 3.90) is a stage-level figure: it is checked against the stage total already on disk plus what this arm spends.
        $stageBefore = (Get-R5StageTotalUsd -OutDir $OutDir).TotalUsd
        $soft = if ($SoftStopUsd -gt 0) { [math]::Max(0.0001, $SoftStopUsd - $stageBefore) } else { 0 }
        $budget = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls $MaxCalls -CapUsd $MaxUsd -Model $model -PriceTable $PriceTable `
            -SoftStopUsd $soft -ContinueAfterSoftStop:$ContinueAfterSoftStop -MaxOutputTokensPerCall 4096
        $res = Invoke-R5PilotArm -ArmName $armName -Documents $Documents -Window $arm.Window -Budget $budget -SourcesDir $SourcesDir -StoreCache $stores -RetryUnresolved:$RetryUnresolved -PromptFile $PromptFile
        $spent += $budget.Tally.Usd; $callsDone += $budget.Tally.Calls
        $run = [ordered]@{ model = $model; model_requested = $model; model_resolved = $model; temperature_requested = 0; temperature_sent = (Get-R5TemperatureSent -Model $model); resolved_basis = 'registry apiModelId (Invoke-AIApi does not expose the response modelVersion)'; window = $arm.Window
            prices_used = [ordered]@{ input_per_million = $p.InputPer1M; output_per_million = $p.OutputPer1M; cached_input_per_million = $p.CachedInputPer1M; source = 'ai-models.json pricing' }
            docs = $res.PerDoc; totals = [ordered]@{ claims = @($res.Claims).Count; calls = $budget.Tally.Calls; retry_calls = $res.RetryCalls; input_tokens = $budget.Tally.InputTokens; output_tokens = $budget.Tally.OutputTokens; visible_output_tokens = $budget.Tally.VisibleOutputTokens; thoughts_tokens = $budget.Tally.ThoughtsTokens; cached_input_tokens = $budget.Tally.CachedTokens; uncached_input_tokens = ($budget.Tally.InputTokens - $budget.Tally.CachedTokens); usd = [math]::Round($budget.Tally.Usd, 6) }
            aborted = $res.Aborted; window_kinds = $res.WindowKinds; retry_unresolved = [bool]$RetryUnresolved; prompt_sha256 = $promptInfo.Sha256; prompt_name = $promptInfo.Name; limitations = @(if ($RetryUnresolved) { 'spec step 4 retry of unresolved claims runs once per unresolved claim with the section opening, the preceding window and the full definitions list (t/1329); retry calls are in totals.calls and totals.retry_calls' } else { 'spec step 4 retry of unresolved claims is not run: no wider context is passed to Invoke-ClaimWindowExtraction (t/1329); unresolved claims keep status unresolved and the log says unresolved_no_wider_context' }); commit = $commit; config_hash = (Get-R5ConfigHash -Config $(if ($promptInfo.File) { @{ arm = $armName; model = $model; window = $arm.Window; prompt = $promptInfo.Text; prompt_sha256 = $promptInfo.Sha256 } } else { @{ arm = $armName; model = $model; window = $arm.Window; prompt = $promptInfo.Text } })); log = $res.Log }
        if ($promptInfo.File) { $run['prompt_file'] = $promptInfo.File }
        Write-R5PilotArmFiles -OutDir $OutDir -ArmName $armName -Run $run -Claims $res.Claims -Merge:$Merge -Replace $Replace -Dropped $res.Dropped
        # the cumulative stage total after this arm, recorded in the arm's run.json so the next cap can be computed from it
        $stage = Get-R5StageTotalUsd -OutDir $OutDir
        $rpa = Join-Path (Join-Path (Join-Path $OutDir 'arms') $armName) 'run.json'
        $ra = [System.IO.File]::ReadAllText($rpa) | ConvertFrom-Json
        $ra | Add-Member -NotePropertyName stage_total_usd_after_this_run -NotePropertyValue $stage.TotalUsd -Force
        $ra | Add-Member -NotePropertyName stage_total_by_arm_usd -NotePropertyValue $stage.PerArm -Force
        Write-Utf8NoBom -Path $rpa -Value ($ra | ConvertTo-Json -Depth 8)
        $results[$armName] = [pscustomobject]@{ Claims = $res.Claims; Aborted = $res.Aborted; Usd = $budget.Tally.Usd; Calls = $budget.Tally.Calls }
        if ($res.Aborted) { $stopReason = "arm ${armName}: $($res.Aborted)" }
    }
    [pscustomobject]@{ OutDir = $OutDir; Results = $results; Calls = $callsDone; Usd = [math]::Round($spent, 6); StageTotalUsd = (Get-R5StageTotalUsd -OutDir $OutDir).TotalUsd; StoppedBecause = $stopReason }
}

function New-R5JudgeItems {
    # claimJudgeCli's items.json (claimJudgeGate contract): every kept, traceable claim with evidence; rejected claims and untraceable
    # baseline claims have nothing to judge. window = the claim's source window (claims of one window are judged in one batch).
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Claims, [Parameter(Mandatory)][hashtable]$SegmentsByDoc)
    $items = [System.Collections.Generic.List[object]]::new(); $skipped = 0
    foreach ($c in $Claims) {
        $status = [string](Get-CwField $c 'status')
        if ($status -eq 'rejected' -or -not (Get-CwField $c 'traceable') -or @(Get-CwField $c 'evidence').Count -eq 0) { $skipped++; continue }
        $byId = $SegmentsByDoc[[string]$c.doc]
        $ev = @(foreach ($id in @($c.evidence)) { if ($byId -and $byId.ContainsKey([string]$id)) { [ordered]@{ id = [string]$id; text = [string](Get-CwField $byId[[string]$id] 'text') } } })
        if ($ev.Count -eq 0) { $skipped++; continue }
        $win = if ($c.PSObject.Properties['window_index']) { "$($c.doc):w$($c.window_index)" } else { "$($c.doc):baseline" }
        $items.Add([ordered]@{ id = [string]$c.id; type = 'pilot'; claim = [string]$c.proposition; evidence = $ev; window = $win; expected = 'accept' })
    }
    [pscustomobject]@{ Items = @($items); Skipped = $skipped }
}

function Get-R5JudgeCliArgs {
    # The claimJudgeCli command line. --confirm-spend only when asked; --max-usd is always passed (the CLI refuses a spend without it).
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ItemsPath, [Parameter(Mandatory)][string]$OutDir, [Parameter(Mandatory)][string]$CachePath, [Parameter(Mandatory)][double]$MaxUsd, [string]$Model, [switch]$ConfirmSpend)
    $a = @('tsx', 'lib/extraction/claimJudgeCli.ts', '--items', $ItemsPath, '--out-dir', $OutDir, '--cache', $CachePath, '--max-usd', ([string]::Format([cultureinfo]::InvariantCulture, '{0}', $MaxUsd)))
    if ($Model) { $a += @('--model', $Model) }
    if ($ConfirmSpend) { $a += '--confirm-spend' }
    $a
}

function Update-R5ArmAfterJudge {
    <#
    .SYNOPSIS
        After the judge step for one arm (pilot has no judge repair loop): the first verdict of every judged claim is written to the new claims.jsonl field `judge`
        (accept|fail|error). Status changes only for an 'unjudged' claim whose first verdict is accept (-> 'accepted'); fail and error leave it, and an 'unresolved' claim keeps it. The arm's judge cost from the CLI cost line goes into run.json:
        totals.judge_usd, totals.judge_items_judged, totals.judge_items_cached, and docs.<doc>.judge_cost_usd, spread over documents in proportion to the
        items judged (accept or fail, cached or not) in each; the rule is written to judge_cost_rule.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ArmDir, [Parameter(Mandatory)][double]$ArmCostUsd)
    $vp = Join-Path $ArmDir 'verdicts-detail.json'
    if (-not (Test-Path -LiteralPath $vp)) { return }
    $detail = [System.IO.File]::ReadAllText($vp) | ConvertFrom-Json
    $cp = Join-Path $ArmDir 'claims.jsonl'
    $claims = @(Get-Content -LiteralPath $cp | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
    $judgedByDoc = @{}; $cached = 0; $judged = 0
    foreach ($c in $claims) {
        $v = $detail.PSObject.Properties[[string]$c.id]
        if (-not $v) { continue }
        $verdict = [string]$v.Value.verdict
        if ($verdict -notin @('accept', 'fail', 'error')) { continue }
        $c | Add-Member -NotePropertyName judge -NotePropertyValue $verdict -Force   # the first verdict, written beside the status
        # Status is touched only for an 'unjudged' claim that was accepted: a failed claim stays in the item set (a re-run after a cap stop must see it again),
        # and an 'unresolved' claim keeps its status so the unresolved rate is not lost.
        if ($verdict -eq 'accept' -and [string]$c.status -eq 'unjudged') { $c.status = 'accepted' }
        if ($verdict -eq 'error') { continue }
        $judged++; if ($v.Value.PSObject.Properties['cached'] -and $v.Value.cached) { $cached++ }
        $judgedByDoc[[string]$c.doc] = 1 + $(if ($judgedByDoc.ContainsKey([string]$c.doc)) { $judgedByDoc[[string]$c.doc] } else { 0 })
    }
    Write-Utf8NoBom -Path $cp -Value ((@($claims | ForEach-Object { $_ | ConvertTo-Json -Depth 4 -Compress })) -join "`n")
    $rp = Join-Path $ArmDir 'run.json'
    $run = [System.IO.File]::ReadAllText($rp) | ConvertFrom-Json
    foreach ($dp in $run.docs.PSObject.Properties) {
        $n = if ($judgedByDoc.ContainsKey($dp.Name)) { $judgedByDoc[$dp.Name] } else { 0 }
        $dp.Value.judge_cost_usd = if ($judged -gt 0) { [math]::Round($ArmCostUsd * $n / $judged, 6) } else { 0.0 }
    }
    $tot = [ordered]@{}; foreach ($t in $run.totals.PSObject.Properties) { $tot[$t.Name] = $t.Value }
    $tot['judge_usd'] = [math]::Round($ArmCostUsd, 6); $tot['judge_items_judged'] = $judged; $tot['judge_items_cached'] = $cached
    $run.totals = [pscustomobject]$tot
    $run | Add-Member -NotePropertyName judge_cost_rule -NotePropertyValue 'judge cost is the CLI cost line of this arm, spread over documents in proportion to the items judged (accept or fail, cached or not) in each' -Force
    Write-Utf8NoBom -Path $rp -Value ($run | ConvertTo-Json -Depth 8)
}

function Invoke-R5PilotJudge {
    <#
    .SYNOPSIS
        The judge step (spec 7.3): for each arm, claimJudgeCli judges the arm's kept, traceable claims once (cache shared across arms) and writes
        arms/<arm>/verdicts-detail.json (the FIRST verdict per claim). -MaxUsd is the judge's own cap (passed to the CLI as --max-usd; the CLI
        stops at it with exit 3). Without -ConfirmSpend the CLI is run in its dry mode (validates the items, no model call). Needs the TL's go.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$PilotDir, [Parameter(Mandatory)][object[]]$Documents, [string]$SourcesDir, [Parameter(Mandatory)][double]$MaxUsd,
        [string[]]$Arms = @('baseline', 'A', 'B', 'C'), [string]$Model, [switch]$ConfirmSpend, [string]$RepoRoot, [scriptblock]$CliRunner
    )
    if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) }
    $segs = @{}
    foreach ($d in $Documents) { $st = Get-R5PilotStore -DocId $d.doc -SourcesDir $SourcesDir; $m = @{}; foreach ($s in $st.segments) { $m[[string]$s.id] = $s }; $segs[$d.doc] = $m }
    $cache = Join-Path $PilotDir 'judge-cache.json'
    $spent = 0.0; $stopped = ''
    foreach ($arm in $Arms) {
        $dir = Join-Path (Join-Path $PilotDir 'arms') $arm
        $claims = @(Get-Content -LiteralPath (Join-Path $dir 'claims.jsonl') | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
        # window_index is not in claims.jsonl; claims of one arm and document share the window id through their id prefix
        foreach ($c in $claims) { if ($c.id -match '^[^:]+:[^:]+:w(\d+):') { $c | Add-Member -NotePropertyName window_index -NotePropertyValue ([int]$Matches[1]) -Force } }
        $built = New-R5JudgeItems -Claims $claims -SegmentsByDoc $segs
        $itemsPath = Join-Path $dir 'judge-items.json'
        Write-Utf8NoBom -Path $itemsPath -Value ([ordered]@{ mutations = @($built.Items); paraphrases = @() } | ConvertTo-Json -Depth 8)
        $cliArgs = Get-R5JudgeCliArgs -ItemsPath $itemsPath -OutDir $dir -CachePath $cache -MaxUsd ([math]::Max(0.0001, $MaxUsd - $spent)) -Model $Model -ConfirmSpend:$ConfirmSpend
        $out = if ($CliRunner) { & $CliRunner $cliArgs } else { Push-Location $RepoRoot; try { (& npx @cliArgs 2>&1 | Out-String) + "`nEXIT=$LASTEXITCODE" } finally { Pop-Location } }
        $exit = if ($out -match 'EXIT=(\d+)') { [int]$Matches[1] } else { 0 }
        if ($out -match 'cost \$([0-9.]+)') { $spent += [double]$Matches[1] }
        Write-Verbose "judge arm ${arm}: $($built.Items.Count) items, $($built.Skipped) skipped, exit $exit"
        $armCost = if ($out -match 'cost \$([0-9.]+)') { [double]$Matches[1] } else { 0.0 }
        if ($exit -eq 0 -or $exit -eq 3) { Update-R5ArmAfterJudge -ArmDir $dir -ArmCostUsd $armCost }
        if ($exit -eq 3) { $stopped = "judge stopped at its cap in arm $arm"; break }
        if ($exit -ne 0) { throw (New-ActionableError -AsErrorRecord -Goal 'Judge the pilot claims' -Problem "claimJudgeCli exited $exit for arm $arm. $out" -Location 'PilotRunner.ps1 Invoke-R5PilotJudge' -NextSteps @('Read the CLI output above', 'Check the items file and the API key')) }
    }
    [pscustomobject]@{ JudgeUsd = [math]::Round($spent, 6); StoppedBecause = $stopped }
}
