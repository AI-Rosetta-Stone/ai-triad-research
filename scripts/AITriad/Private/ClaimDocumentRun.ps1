# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1452 (t/1412 step D): one document's v2 claim run. Ties together the segment store with offsets (t/1432), the windowed extraction
# (Invoke-ClaimWindowExtraction, frozen as the pilot tested it), the spend ledger with its hard cap and resume (t/1434), the v2 claim
# records and the run store (t/1433). The model call is injected (-Caller), so every test runs on a mock at $0 and nothing here
# chooses a model: the caller passes the pinned id and Assert-ClaimModelPinned refuses an alias.
#
#   Invoke-ClaimDocumentRun   doc id -> runs/<run_id>/ under the store (claims, dropped, calls, windows, canonical.txt, manifest), current.json
#                             moved only when manifest.checks.passed; a cap halt writes a FAILED run and keeps the window checkpoints, so
#                             the same call with the same ledger resumes without paying for a finished window twice.

function Invoke-ClaimDocumentRun {
    <#
    .SYNOPSIS
        Extracts one document's claims into a v2 run (amendment 2 B1 to B6) under a spend ledger.
    .PARAMETER Caller
        Scriptblock ($Prompt, $System, $Schema) returning { Text; FinishedByLength; Usage { InputTokens; OutputTokens; ThoughtsTokens; CachedTokens } }.
    .PARAMETER Ledger
        From New-ClaimLedger: the run's cap, its persisted spend and its done windows. One ledger can span many documents.
    .PARAMETER JudgeRate
        0.10 or 1.0 (D-40). Recorded in the manifest with the seeded sample plan; this function does not judge.
    .OUTPUTS
        { Manifest; Claims; Windows; Resumed (windows taken from checkpoints); Halted }
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$DocId,
        [Parameter(Mandatory)][string]$StoreRoot,
        [Parameter(Mandatory)]$Ledger,
        [Parameter(Mandatory)][scriptblock]$Caller,
        [Parameter(Mandatory)][string]$Model,
        [Parameter(Mandatory)][double]$JudgeRate,
        [string]$SourcesDir,
        [string]$RunId,
        [int]$WindowTokens = 1500,
        [string]$ArchiveRoot,
        [string]$TaxonomyVersion = '',
        [string]$RunnerCommit = '',
        [string]$LedgerTicket = '',
        [string]$PromptFile,
        [hashtable]$PriceTable,
        [int]$MaxOutputTokensPerCall = 0,
        [switch]$RetryUnresolved,
        # t/1245 experiments (R4), both off by default: the run is then byte-identical to r5. -OutlineInWindow adds the document's heading outline (at most 40 lines) to every window call;
        # -OverlapTokens N adds up to N tokens of the text before each window as read-only context (no ids, nothing citable). Use them only with a scratch -StoreRoot.
        [switch]$OutlineInWindow,
        [ValidateRange(0, 100000)][int]$OverlapTokens = 0
    )
    Set-StrictMode -Version Latest
    Assert-ClaimDocIdV2 -DocId $DocId
    Assert-ClaimModelPinned -Model $Model
    if (-not $RunId) { $RunId = $Ledger.RunId }
    $started = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')

    # 1. Segments with offsets and the canonical text the offsets index.
    $store = Get-ClaimSegmentStoreForDoc -DocId $DocId -SourcesDir $SourcesDir 3>$null
    $canonical = [string]$store.canonical_text
    $aw = Get-R5ArmWindows -Store $store -Window $WindowTokens
    $defs = @(Find-ClaimDefinitions -Segments $aw.Segments)
    $prompt = Resolve-ClaimExtractPrompt -PromptFile $PromptFile
    $outlineText = if ($OutlineInWindow) { Get-ClaimDocumentOutline -Segments @($store.segments) } else { '' }

    # 2. A caller that records every real call (calls.jsonl) and tags its purpose; the ledger wrapper sits OUTSIDE it, so a call the cap
    #    refuses is never sent and never recorded.
    $calls = [System.Collections.Generic.List[object]]::new()
    $ctx = @{ window = ''; purpose = 'extract' }
    $sha = ${function:Get-ClaimSha256Hex}; $modelOf = ${function:Get-ClaimCallModel}; $repairJson = $script:ClaimRepairSchema | ConvertTo-Json -Depth 8 -Compress
    $capturing = {
        param($Prompt, $System, $Schema)
        $sw = [System.Diagnostics.Stopwatch]::StartNew(); $status = 'ok'; $r = $null
        try { $r = & $Caller $Prompt $System $Schema; $null = & $modelOf $r $Model -Assert; return $r }
        catch { $status = 'error'; throw }
        finally {
            $sw.Stop()
            if ($null -ne $r -and $r.PSObject.Properties['FinishedByLength'] -and $r.FinishedByLength) { $status = 'truncated' }
            $u = if ($null -ne $r -and $r.PSObject.Properties['Usage']) { $r.Usage } else { $null }
            $g = { param($o, $n) if ($null -ne $o -and $o.PSObject.Properties[$n] -and $null -ne $o.$n) { [long]$o.$n } else { 0L } }
            $in = & $g $u 'InputTokens'; $outTok = & $g $u 'OutputTokens'; $th = & $g $u 'ThoughtsTokens'; $ca = & $g $u 'CachedTokens'
            $mm = & $modelOf $r $Model
            $purpose = if (($Schema | ConvertTo-Json -Depth 8 -Compress) -eq $repairJson) { 'repair' } else { $ctx.purpose }
            $calls.Add([ordered]@{ call_id = ("$RunId`:c{0}" -f ($calls.Count + 1)); purpose = $purpose; window_id = $ctx.window; claim_id = $null
                model_requested = $Model; model_resolved = $mm.Served; model_reported = $mm.Reported; prompt_sha256 = (& $sha ([string]$Prompt + "`n" + [string]$System)); request_sha256 = (& $sha ([string]$Prompt))
                response_text = $(if ($null -ne $r) { [string]$r.Text } else { $null }); usage = [ordered]@{ input = $in; visible_output = $outTok; thoughts = $th; cached_input = $ca }
                seconds = [Math]::Round($sw.Elapsed.TotalSeconds, 3); status = $status; normalised_id_count = 0 })
        }
    }.GetNewClosure()
    $inv = New-ClaimLedgerInvoke -Ledger $Ledger -Caller $capturing -Model $Model -PriceTable $PriceTable -MaxOutputTokensPerCall $MaxOutputTokensPerCall
    $inv.Context.doc_id = $DocId

    # 3. Windows: a finished window comes from its checkpoint; the rest are extracted (a window that needs halving is split and re-queued).
    $retryCore = { param($w, $prev, $segs) Get-R5WiderContext -Window $w -PreviousWindow $prev -Segments $segs }   # module-bound: a closure cannot see private functions
    $windowRows = [System.Collections.Generic.List[object]]::new(); $rawClaims = [System.Collections.Generic.List[object]]::new()
    $rawDropped = [System.Collections.Generic.List[object]]::new(); $resumed = 0; $capHalted = $false; $abortMsg = $null
    foreach ($w in $aw.Windows) {
        $wid = "w$($w.index)"
        $done = Get-ClaimWindowCheckpoint -Ledger $Ledger -DocId $DocId -WindowId $wid
        if ($null -ne $done) {
            $resumed++
            foreach ($c in @($done.claims)) { $rawClaims.Add($c) }; foreach ($d in @($done.dropped)) { $rawDropped.Add($d) }; $windowRows.Add($done.row)
            continue
        }
        $ctx.window = $wid; $ctx.purpose = 'extract'; $inv.Context.window_id = $wid; $inv.Context.purpose = 'extract'
        $call0 = $calls.Count; $t0 = [System.Diagnostics.Stopwatch]::StartNew()
        $wClaims = [System.Collections.Generic.List[object]]::new(); $wDropped = [System.Collections.Generic.List[object]]::new(); $wLog = [System.Collections.Generic.List[string]]::new()
        $queue = [System.Collections.Generic.Queue[object]]::new(); $queue.Enqueue($w)
        try {
            while ($queue.Count -gt 0) {
                $cur = $queue.Dequeue()
                $wider = $null
                if ($RetryUnresolved) {
                    $prevW = @($aw.Windows | Where-Object { $_.index -eq ($w.index - 1) } | Select-Object -First 1)
                    $pw = if ($prevW.Count -eq 1) { $prevW[0] } else { $null }; $segsNow = $aw.Segments; $curNow = $cur
                    $wider = { param($claim) $ctx.purpose = 'retry'; $inv.Context.purpose = 'retry'; & $retryCore $curNow $pw $segsNow }.GetNewClosure()
                }
                $res = Invoke-ClaimWindowExtraction -Window $cur -Segments $aw.Segments -Metadata $store.document -Definitions $defs -Invoke $inv.Invoke -WiderContext $wider -PromptFile $PromptFile -Outline $outlineText -Overlap (Get-ClaimOverlapText -Window $cur -Segments $aw.Segments -Tokens $OverlapTokens)
                $ctx.purpose = 'extract'; $inv.Context.purpose = 'extract'
                foreach ($l in $res.Log) { $wLog.Add($l) }
                foreach ($d in @($res.Dropped)) { $wDropped.Add($d) }
                if ($res.NeedsHalving) {
                    $parts = @(Split-R5Window -Window $cur)
                    if ($parts.Count -eq 0) { $wLog.Add("window could not be halved; no claims") } else { foreach ($p in $parts) { $queue.Enqueue($p) } }
                    continue
                }
                foreach ($c in $res.Claims) { $wClaims.Add($c) }
            }
        }
        catch {
            $capHalted = [bool]$Ledger.Halted -or [bool]$inv.Tally.Aborted
            $abortMsg = if ($Ledger.Halted) { [string]$Ledger.Halted } else { $_.Exception.Message -replace '\s+', ' ' }
            break      # this window is NOT checkpointed: it is redone on resume
        }
        $mine = @($calls | Select-Object -Skip $call0)
        $sum = { param($sel) [long](@($mine | ForEach-Object { & $sel $_ }) | Measure-Object -Sum).Sum }
        $firstCall = if ($mine.Count -gt 0) { [string]$mine[0].call_id } else { $null }
        foreach ($c in $wClaims) { $c | Add-Member -NotePropertyName call_id -NotePropertyValue $firstCall -Force }
        foreach ($d in $wDropped) { $d | Add-Member -NotePropertyName call_id -NotePropertyValue $firstCall -Force; $d | Add-Member -NotePropertyName window_id -NotePropertyValue $wid -Force }
        $norm = 0; foreach ($l in $wLog) { if ($l -match 'evidence_ids_normalized: (\d+)') { $norm += [int]$Matches[1] } }
        $row = [ordered]@{ window_id = $wid; owned_segment_ids = @($w.owned); calls = $mine.Count; retries = @($mine | Where-Object purpose -eq 'retry').Count; repairs = @($mine | Where-Object purpose -eq 'repair').Count
            normalised_ids = $norm; dropped = $wDropped.Count; kept = $wClaims.Count
            input_tokens = (& $sum { param($x) $x.usage.input }); visible_output_tokens = (& $sum { param($x) $x.usage.visible_output }); thoughts_tokens = (& $sum { param($x) $x.usage.thoughts })
            cached_input_tokens = (& $sum { param($x) $x.usage.cached_input }); seconds = [Math]::Round($t0.Elapsed.TotalSeconds, 3) }
        Save-ClaimWindowCheckpoint -Ledger $Ledger -DocId $DocId -WindowId $wid -Result @{ claims = @($wClaims); dropped = @($wDropped); row = $row }
        foreach ($c in $wClaims) { $rawClaims.Add($c) }; foreach ($d in $wDropped) { $rawDropped.Add($d) }; $windowRows.Add($row)
    }

    # 4. v2 records: offsets, hashes, ids with ordinals, the duplicate drop; dropped claims keep their raw and normalised ids (B5).
    $prov = @{ run_id = $RunId; prompt_name = $prompt.Name; prompt_sha256 = $prompt.Sha256; model_requested = $Model; model_resolved = $Model; runner_commit = $RunnerCommit; taxonomy_version = $TaxonomyVersion }
    $records = [System.Collections.Generic.List[object]]::new()
    foreach ($c in $rawClaims) {
        $pv = $prov.Clone(); if ($c.PSObject.Properties['call_id']) { $pv['call_id'] = $c.call_id; $cc = $calls | Where-Object { $_.call_id -ceq $c.call_id } | Select-Object -First 1; if ($cc) { $pv['model_resolved'] = $cc.model_resolved } }
        $records.Add((ConvertTo-ClaimRecordV2 -Claim $c -DocId $DocId -Segments @($store.segments) -Provenance $pv))
    }
    $ids = New-ClaimRecordsV2 -Records @($records) -DocId $DocId
    $dropV2 = [System.Collections.Generic.List[object]]::new()
    foreach ($d in @($rawDropped)) {
        $reason = [string]$d.reason; if ($reason -eq 'claim_invalid') { $reason = 'invalid_schema' }
        $dropV2.Add([ordered]@{ doc_id = $DocId; window_id = $(if ($d.PSObject.Properties['window_id']) { $d.window_id } else { "w$($d.window_index)" }); call_id = $(if ($d.PSObject.Properties['call_id']) { $d.call_id } else { $null })
            proposition = [string]$d.proposition; raw_evidence = @($d.evidence_raw); normalised_evidence = $(if ($d.PSObject.Properties['evidence_normalised']) { @($d.evidence_normalised) } else { @($d.evidence_raw) }); reason = $reason; detail = [string]$d.detail })
    }
    foreach ($d in @($ids.Dropped)) { $dropV2.Add($d) }

    # 5. The judge plan (D-40): rate, seed and which claims the seeded draw would judge. No judge call is made here.
    $plan = Get-ClaimJudgeSample -Records @($ids.Claims) -RunId $RunId -JudgeRate $JudgeRate -Genre $(if ($store.document.PSObject.Properties['type']) { [string]$store.document.type } else { 'unknown' })

    # 6. Write the run. A cap halt is a hard fault: the run is written, checks.passed is false, current.json stays where it was.
    $snapFile = Join-Path (Join-Path $(if ($SourcesDir) { $SourcesDir } else { Get-SourcesDir }) $DocId) 'snapshot.md'
    $contentHash = if (Test-Path -LiteralPath $snapFile) { Get-SourceContentHash -Text ([System.IO.File]::ReadAllText($snapFile)) } else { $null }
    # t/1799: the checkout-independent snapshot hash (git's blob form: CRLF folded to LF, BOM kept) beside snapshot_sha256, which is the raw working-tree file's hash.
    $blobHash = if (Test-Path -LiteralPath $snapFile) { Get-SnapshotBlobSha256 -Bytes ([System.IO.File]::ReadAllBytes($snapFile)) } else { $null }
    $schemaText = if ($script:ClaimExtractionSchema) { $script:ClaimExtractionSchema | ConvertTo-Json -Depth 8 -Compress } else { '' }
    $cfgParts = @($prompt.Sha256, $Model, $WindowTokens, $TaxonomyVersion, 'r5.2', $schemaText)
    $experiment = [ordered]@{}; if ($OutlineInWindow) { $experiment['outline_in_window'] = $true }; if ($OverlapTokens -gt 0) { $experiment['overlap_tokens'] = $OverlapTokens }
    if ($experiment.Count -gt 0) { $cfgParts += ('r4:' + (($experiment.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join ',')) }   # only an experiment run changes the config hash: an r5 run keeps its hash
    $cfg = Get-ClaimSha256Hex -Text ($cfgParts -join '|')
    $manifest = @{ snapshot_sha256 = [string]$store.raw_document_hash; snapshot_blob_sha256 = $blobHash; content_sha256 = $contentHash; config_sha256 = $cfg
        caps = [ordered]@{ usd = $Ledger.CapUsd; calls = $Ledger.CapCalls }; spend = [ordered]@{ usd = [Math]::Round([double]$Ledger.Spent, 6); calls = $Ledger.Calls }
        ledger_ticket = $LedgerTicket; started_at = $started; judge_plan = [ordered]@{ seed = $plan.Seed; sampled = @($plan.Sampled).Count; strata = $plan.Strata } }
    if ($experiment.Count -gt 0) { $manifest['experiment'] = $experiment }   # t/1245: an experiment run says so in its manifest; an r5 run has no such key
    $written = Write-ClaimRun -StoreRoot $StoreRoot -DocId $DocId -RunId $RunId -CanonicalText $canonical -CanonicalSha256 ([string]$store.canonical_sha256) `
        -Claims @($ids.Claims) -Dropped @($dropV2) -Calls @($calls) -Windows @($windowRows) -Manifest $manifest -Aborted $(if ($capHalted) { $null } else { $abortMsg }) `
        -CapHalted:$capHalted -ArchiveRoot $ArchiveRoot -JudgeRate $JudgeRate
    [pscustomobject]@{ Manifest = $written; Claims = @($ids.Claims); Windows = @($windowRows); Resumed = $resumed; Halted = [string]$Ledger.Halted }
}
