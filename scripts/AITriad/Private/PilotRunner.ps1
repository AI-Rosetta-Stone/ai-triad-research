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

function Get-R5PilotPlan {
    <#
    .SYNOPSIS
        Dry run: per arm, the windows, calls, tokens and USD from the registry prices; no network, no model call.
        Input tokens per call = system prompt + window (owned and context) + overhead; output = a stipulated share of the owned tokens;
        calls carry a 5% reserve for repair and retry. The judge is not planned here (its items exist only after extraction).
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][object[]]$Documents, [string]$SourcesDir,
        [Parameter(Mandatory)][string]$SmallModel, [string]$StrongModel,
        [hashtable]$PriceTable, [hashtable]$StoreCache = @{}
    )
    $sysTokens = Get-ClaimTokenEstimate (Get-Prompt -Name 'claim-extract-r5')
    $armRows = [System.Collections.Generic.List[object]]::new()
    $storedLabel = '(stored)'; $noStrongLabel = '(strong model not given)'   # display labels, not model ids
    foreach ($armName in $script:R5PilotArms.Keys) {
        $arm = $script:R5PilotArms[$armName]
        if ($armName -eq 'baseline') { $armRows.Add([pscustomobject]@{ Arm = 'baseline'; Model = $storedLabel; Window = $null; Windows = 0; Calls = 0; InputTokens = 0; OutputTokens = 0; Usd = 0.0 }); continue }
        $model = if ($arm.Tier -eq 'strong') { $StrongModel } else { $SmallModel }
        if (-not $model) { $armRows.Add([pscustomobject]@{ Arm = $armName; Model = $noStrongLabel; Window = $arm.Window; Windows = $null; Calls = $null; InputTokens = $null; OutputTokens = $null; Usd = $null }); continue }
        $price = Get-ClaimModelPrice -Model $model -PriceTable $PriceTable
        $wins = 0; $in = 0L; $out = 0L
        foreach ($d in $Documents) {
            if (-not $StoreCache.ContainsKey($d.doc)) { $StoreCache[$d.doc] = Get-R5PilotStore -DocId $d.doc -SourcesDir $SourcesDir }
            $aw = Get-R5ArmWindows -Store $StoreCache[$d.doc] -Window $arm.Window
            $byId = @{}; foreach ($s in $aw.Segments) { $byId[[string]$s.id] = $s }
            foreach ($w in $aw.Windows) {
                $wins++
                $ownedTok = 0; foreach ($id in @($w.owned)) { $ownedTok += Get-ClaimTokenEstimate ([string]$byId[$id].text) }
                $ctxTok = 0; foreach ($id in @($w.context_before) + @($w.context_after)) { $ctxTok += Get-ClaimTokenEstimate ([string]$byId[$id].text) }
                $in += $sysTokens + $ownedTok + $ctxTok + $script:R5WindowOverheadTokens
                $out += [long][math]::Ceiling($ownedTok * $script:R5OutputTokensPerOwnedToken)
            }
        }
        $calls = [int][math]::Ceiling($wins * $script:R5RetryReserve)
        $in = [long][math]::Ceiling($in * $script:R5RetryReserve); $out = [long][math]::Ceiling($out * $script:R5RetryReserve)
        $usd = ($in * $price.InputPer1M + $out * $price.OutputPer1M) / 1e6
        $armRows.Add([pscustomobject]@{ Arm = $armName; Model = $model; Window = $arm.Window; Windows = $wins; Calls = $calls; InputTokens = $in; OutputTokens = $out; Usd = [math]::Round($usd, 4) })
    }
    $known = @($armRows | Where-Object { $null -ne $_.Calls })
    [pscustomobject]@{
        Arms = @($armRows); TotalCalls = ($known | Measure-Object Calls -Sum).Sum; TotalUsd = [math]::Round((($known | Measure-Object Usd -Sum).Sum), 4)
        Basis = 'stipulated: input = system prompt + window + context + 120 overhead; output = 0.15 x owned tokens; calls +5% for repair/retry; judge not included'
    }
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

function Invoke-R5PilotArm {
    <#
    .SYNOPSIS
        One extraction arm over the documents. Every call goes through the budgeted invoke ($Budget): a call limit, the cap and the soft stop
        are checked BEFORE the call. A budget abort stops the arm, keeps what was extracted, and is reported in the result.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ArmName, [Parameter(Mandatory)][object[]]$Documents, [Parameter(Mandatory)][int]$Window,
        [Parameter(Mandatory)]$Budget, [string]$SourcesDir, [hashtable]$StoreCache = @{}
    )
    $claims = [System.Collections.Generic.List[object]]::new(); $perDoc = [ordered]@{}; $aborted = ''; $log = [System.Collections.Generic.List[string]]::new()
    foreach ($d in $Documents) {
        if (-not $StoreCache.ContainsKey($d.doc)) { $StoreCache[$d.doc] = Get-R5PilotStore -DocId $d.doc -SourcesDir $SourcesDir }
        $store = $StoreCache[$d.doc]
        $aw = Get-R5ArmWindows -Store $store -Window $Window
        $defs = @(Find-ClaimDefinitions -Segments $aw.Segments)
        $t0 = [pscustomobject]@{ In = $Budget.Tally.InputTokens; Out = $Budget.Tally.OutputTokens; Usd = $Budget.Tally.Usd }
        $docClaims = [System.Collections.Generic.List[object]]::new()
        try {
            foreach ($w in $aw.Windows) {
                $queue = [System.Collections.Generic.Queue[object]]::new(); $queue.Enqueue($w)
                while ($queue.Count -gt 0) {
                    $cur = $queue.Dequeue()
                    $res = Invoke-ClaimWindowExtraction -Window $cur -Segments $aw.Segments -Metadata $store.document -Definitions $defs -Invoke $Budget.Invoke
                    foreach ($l in $res.Log) { $log.Add("$($d.doc) w$($w.index): $l") }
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
        $perDoc[$d.doc] = [ordered]@{ input_tokens = [long]($Budget.Tally.InputTokens - $t0.In); output_tokens = [long]($Budget.Tally.OutputTokens - $t0.Out); extract_cost_usd = [math]::Round($Budget.Tally.Usd - $t0.Usd, 6); judge_cost_usd = 0.0 }
        if ($aborted) { break }
    }
    [pscustomobject]@{ Claims = @($claims); PerDoc = $perDoc; Aborted = $aborted; Log = @($log) }
}

function Write-R5PilotArmFiles {
    # arms/<arm>/run.json and claims.jsonl in the t/1289 contract. model_resolved: Invoke-AIApi does not return the response's modelVersion,
    # so it is the registry apiModelId (resolved_basis says so); a different resolved id in a later run is a new extract_version (A7).
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$OutDir, [Parameter(Mandatory)][string]$ArmName, [Parameter(Mandatory)]$Run, [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Claims)
    $dir = Join-Path (Join-Path $OutDir 'arms') $ArmName
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    Write-Utf8NoBom -Path (Join-Path $dir 'run.json') -Value ($Run | ConvertTo-Json -Depth 8)
    $lines = foreach ($c in $Claims) {
        [ordered]@{ id = $c.id; doc = $c.doc; status = $c.status; traceable = [bool]$c.traceable; evidence = @($c.evidence); hard_check_failures = @($c.hard_check_failures); flags = @($c.flags)
            proposition = $c.proposition; kind = (Get-CwField $c 'kind'); camp = (Get-CwField $c 'camp') } | ConvertTo-Json -Depth 4 -Compress   # kind: key_point or factual_claim for the baseline, null for extracted claims
    }
    Write-Utf8NoBom -Path (Join-Path $dir 'claims.jsonl') -Value (@($lines) -join "`n")
}

function Invoke-R5PilotRun {
    <#
    .SYNOPSIS
        The live pilot run (t/1298). Writes docs.json, arms/<arm>/run.json and claims.jsonl under OutDir. Needs MaxCalls and MaxUsd (both
        mandatory), refuses a model with no registry price, checks the budget before every call, stops at the soft stop (default 3.90 USD,
        amendment A4) unless -ContinueAfterSoftStop, and aborts at the cap. Judging is a separate step (Invoke-R5PilotJudge).
        A model call needs the TL's go on t/1269; this function is only reached from the script behind -ConfirmSpend.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][object[]]$Documents, [Parameter(Mandatory)][string]$OutDir, [string]$SourcesDir, [string]$SummariesDir,
        [Parameter(Mandatory)][string]$SmallModel, [Parameter(Mandatory)][string]$StrongModel, [string[]]$Arms = @('baseline', 'A', 'B', 'C'),
        [Parameter(Mandatory)][ValidateRange(1, 100000)][int]$MaxCalls, [Parameter(Mandatory)][ValidateRange(0.0001, 1000)][double]$MaxUsd,
        [double]$SoftStopUsd = 3.90, [switch]$ContinueAfterSoftStop, [hashtable]$PriceTable, [scriptblock]$ModelCaller
    )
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
    Write-Utf8NoBom -Path (Join-Path $OutDir 'docs.json') -Value ($docsJson | ConvertTo-Json -Depth 4)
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
            Write-R5PilotArmFiles -OutDir $OutDir -ArmName $armName -Run $run -Claims @($cl)
            $results[$armName] = [pscustomobject]@{ Claims = @($cl); Aborted = ''; Usd = 0.0; Calls = 0 }
            continue
        }
        if ($stopReason) { break }
        $model = if ($arm.Tier -eq 'strong') { $StrongModel } else { $SmallModel }
        $p = $prices[$model]
        # $callerCore is module-bound; a GetNewClosure block alone is detached from the module and cannot see private functions (found by the first live start, CL p/70#381).
        $callerCore = { param($m, $pr, $sy, $sc) Invoke-ClaimModelCall -Prompt $pr -System $sy -Model $m -Schema $sc }
        $caller = if ($ModelCaller) { $ModelCaller } else { $mc = $model; { param($pr, $sy, $sc) & $callerCore $mc $pr $sy $sc }.GetNewClosure() }
        $soft = if ($SoftStopUsd -gt 0) { [math]::Max(0.0001, $SoftStopUsd - $spent) } else { 0 }
        $budget = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls ([math]::Max(0, $MaxCalls - $callsDone)) -CapUsd ([math]::Max(0.0001, $MaxUsd - $spent)) -Model $model -PriceTable $PriceTable `
            -SoftStopUsd $soft -ContinueAfterSoftStop:$ContinueAfterSoftStop -MaxOutputTokensPerCall 4096
        $res = Invoke-R5PilotArm -ArmName $armName -Documents $Documents -Window $arm.Window -Budget $budget -SourcesDir $SourcesDir -StoreCache $stores
        $spent += $budget.Tally.Usd; $callsDone += $budget.Tally.Calls
        $run = [ordered]@{ model = $model; model_requested = $model; model_resolved = $model; temperature_requested = 0; temperature_sent = (Get-R5TemperatureSent -Model $model); resolved_basis = 'registry apiModelId (Invoke-AIApi does not expose the response modelVersion)'; window = $arm.Window
            prices_used = [ordered]@{ input_per_million = $p.InputPer1M; output_per_million = $p.OutputPer1M; cached_input_per_million = $p.CachedInputPer1M; source = 'ai-models.json pricing' }
            docs = $res.PerDoc; totals = [ordered]@{ claims = @($res.Claims).Count; calls = $budget.Tally.Calls; input_tokens = $budget.Tally.InputTokens; output_tokens = $budget.Tally.OutputTokens; usd = [math]::Round($budget.Tally.Usd, 6) }
            aborted = $res.Aborted; commit = $commit; config_hash = (Get-R5ConfigHash -Config @{ arm = $armName; model = $model; window = $arm.Window; prompt = (Get-Prompt -Name 'claim-extract-r5') }); log = $res.Log }
        Write-R5PilotArmFiles -OutDir $OutDir -ArmName $armName -Run $run -Claims $res.Claims
        $results[$armName] = [pscustomobject]@{ Claims = $res.Claims; Aborted = $res.Aborted; Usd = $budget.Tally.Usd; Calls = $budget.Tally.Calls }
        if ($res.Aborted) { $stopReason = "arm ${armName}: $($res.Aborted)" }
    }
    [pscustomobject]@{ OutDir = $OutDir; Results = $results; Calls = $callsDone; Usd = [math]::Round($spent, 6); StoppedBecause = $stopReason }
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
