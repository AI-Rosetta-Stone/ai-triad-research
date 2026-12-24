# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1453 (t/1412 step E), passes after E7/E1 (ClaimEnrichment.ps1): E3 evidence profile, E2 relations, E8 key-point view. They share one engine,
# Invoke-ClaimEnrichUnits: a pass is a list of UNITS (one claim, or one batch of pairs); each unit is one model call under the spend ledger, is
# checkpointed when its rows are parsed, and a rerun with the same ledger does not pay for a finished unit twice. A cap halt writes nothing.
# The prompts are Comp-Linguist's v2a drafts (never run on a model): parsing and the code checks are what these tests pin.

function Invoke-ClaimEnrichUnits {
    <#
    .SYNOPSIS
        Runs a pass's units under the ledger and writes enrich/<Pass>.<cfg12>.jsonl (+ <Pass>.calls and <Pass>.dropped) when every unit is done.
    .PARAMETER Units
        Objects { Key (unique, stable); User (the user message, or $null to skip with the warn name in SkipWarn); SkipWarn; Meta (anything Parse needs) }.
    .PARAMETER Parse
        Module-bound scriptblock ($Unit, $ReplyText, $CallId) -> { Rows = @(); Dropped = @(); Warn = @(counter names) }. A $null return counts 'unparsed'.
    .OUTPUTS
        { File; Rows; Dropped; Calls; Warnings; Halted; Resumed; ConfigSha256 }
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Run, [Parameter(Mandatory)][string]$Pass, [Parameter(Mandatory)][string]$ConfigSha256, [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Units,
        [Parameter(Mandatory)][string]$System, [Parameter(Mandatory)]$Schema, [Parameter(Mandatory)][string]$PromptSha256, [Parameter(Mandatory)][scriptblock]$Parse,
        [Parameter(Mandatory)]$Ledger, [Parameter(Mandatory)][scriptblock]$Caller, [Parameter(Mandatory)][string]$Model, [string]$Prefix,
        [hashtable]$PriceTable, [int]$MaxOutputTokensPerCall = 0
    )
    Set-StrictMode -Version Latest
    Assert-ClaimModelPinned -Model $Model
    if (-not $Prefix) { $Prefix = $Pass }
    $calls = [System.Collections.Generic.List[object]]::new(); $ctx = @{ unit = '' }
    $sha = ${function:Get-ClaimSha256Hex}; $modelOf = ${function:Get-ClaimCallModel}; $runId = $Run.RunId
    $capturing = {
        param($Prompt, $SystemText, $SchemaObj)
        $r = $null; $status = 'ok'
        try { $r = & $Caller $Prompt $SystemText $SchemaObj; $null = & $modelOf $r $Model -Assert; return $r } catch { $status = 'error'; throw }
        finally {
            $u = if ($null -ne $r -and $r.PSObject.Properties['Usage']) { $r.Usage } else { $null }
            $g = { param($o, $n) if ($null -ne $o -and $o.PSObject.Properties[$n] -and $null -ne $o.$n) { [long]$o.$n } else { 0L } }
            $calls.Add([ordered]@{ call_id = ("$runId`:$Prefix`:{0}" -f ($calls.Count + 1)); purpose = $Pass; unit = $ctx.unit; model_requested = $Model; model_resolved = (& $modelOf $r $Model).Served; model_reported = (& $modelOf $r $Model).Reported
                prompt_sha256 = $PromptSha256; request_sha256 = (& $sha ([string]$Prompt)); response_text = $(if ($null -ne $r) { [string]$r.Text } else { $null })
                usage = [ordered]@{ input = (& $g $u 'InputTokens'); visible_output = (& $g $u 'OutputTokens'); thoughts = (& $g $u 'ThoughtsTokens'); cached_input = (& $g $u 'CachedTokens') }; status = $status })
        }
    }.GetNewClosure()
    $inv = New-ClaimLedgerInvoke -Ledger $Ledger -Caller $capturing -Model $Model -PriceTable $PriceTable -MaxOutputTokensPerCall $MaxOutputTokensPerCall
    $inv.Context.doc_id = $Run.DocId; $inv.Context.purpose = $Pass

    $names = @('unparsed', 'skipped', 'dropped_values')
    $rows = [System.Collections.Generic.List[object]]::new(); $dropped = [System.Collections.Generic.List[object]]::new(); $allCalls = [System.Collections.Generic.List[object]]::new()
    $warn = [ordered]@{}; foreach ($n in $names) { $warn[$n] = 0 }
    $resumed = 0; $halted = ''
    foreach ($u in $Units) {
        $wid = "$Prefix-" + (Get-ClaimSha256Hex -Text "$($u.Key)|$ConfigSha256").Substring(0, 16)
        $done = Get-ClaimWindowCheckpoint -Ledger $Ledger -DocId $Run.DocId -WindowId $wid
        if ($null -ne $done) {
            $resumed++
            foreach ($r in @($done.rows)) { $rows.Add($r) }; foreach ($d in @($done.dropped)) { $dropped.Add($d) }; foreach ($k in @($done.calls)) { $allCalls.Add($k) }
            foreach ($p in $done.warn.PSObject.Properties) { if (-not $warn.Contains($p.Name)) { $warn[$p.Name] = 0 }; $warn[$p.Name] += [int]$p.Value }
            continue
        }
        if ($null -eq $u.User) { $sw = if ($u.SkipWarn) { [string]$u.SkipWarn } else { 'skipped' }; if (-not $warn.Contains($sw)) { $warn[$sw] = 0 }; $warn[$sw]++; Write-Warning "$Pass`: unit $($u.Key) skipped ($sw)."; continue }
        $call0 = $calls.Count; $ctx.unit = [string]$u.Key; $inv.Context.window_id = $wid
        $w = [ordered]@{}; $unitRows = @(); $unitDropped = @()
        try {
            $res = & $inv.Invoke $u.User $System $Schema
            $callId = [string]$calls[$calls.Count - 1].call_id
            if ($res.PSObject.Properties['FinishedByLength'] -and $res.FinishedByLength) {   # t/1797: a reply cut by the output limit is a FAILED unit, never parsed as if whole
                throw (New-ActionableError -AsErrorRecord -Goal "Run the $Pass pass" -Problem "The reply for unit $($u.Key) was cut by the output limit (FinishedByLength), so its rows are incomplete." -Location 'ClaimEnrichmentPasses.ps1: Invoke-ClaimEnrichUnits' `
                    -NextSteps @('Raise the output limit (Invoke-ClaimModelCall -MaxTokens, or the ceiling of Get-ClaimOutputTokenLimit)', 'Rerun the same command with the same -LedgerPath and -RunId: finished units are not charged again, this one is redone'))
            }
            $p = & $Parse $u ([string]$res.Text) $callId
            if ($null -eq $p) { $w['unparsed'] = 1; Write-Warning "$Pass`: the reply for unit $($u.Key) did not parse; no rows." }
            else {
                $unitRows = @($p.Rows); $unitDropped = @($p.Dropped)
                foreach ($n in @($p.Warn)) { if (-not $w.Contains($n)) { $w[$n] = 0 }; $w[$n]++ }
                if ($unitDropped.Count -gt 0) { $w['dropped_values'] = $unitDropped.Count }
            }
        }
        catch {
            $halted = if ($Ledger.Halted) { [string]$Ledger.Halted } else { $_.Exception.Message -replace '\s+', ' ' }
            break      # this unit is NOT checkpointed: it is redone on resume
        }
        $mineCalls = @($calls | Select-Object -Skip $call0)
        Save-ClaimWindowCheckpoint -Ledger $Ledger -DocId $Run.DocId -WindowId $wid -Result @{ rows = $unitRows; dropped = $unitDropped; calls = $mineCalls; warn = $w }
        foreach ($r in $unitRows) { $rows.Add($r) }; foreach ($d in $unitDropped) { $dropped.Add($d) }; foreach ($k in $mineCalls) { $allCalls.Add($k) }
        foreach ($k in @($w.Keys)) { if (-not $warn.Contains($k)) { $warn[$k] = 0 }; $warn[$k] += $w[$k] }
    }
    if ($halted) {
        Write-Warning "$Pass`: halted ($halted); nothing written, $resumed units are checkpointed for a resume."
        return [pscustomobject]@{ File = $null; Rows = @(); Dropped = @(); Calls = $allCalls.Count; Warnings = $warn; Halted = $halted; Resumed = $resumed; ConfigSha256 = $ConfigSha256 }
    }
    $f = Write-ClaimEnrichFile -Run $Run -Pass $Pass -ConfigSha256 $ConfigSha256 -Ext 'jsonl' -Text (ConvertTo-ClaimJsonl @($rows)) -Key $Pass
    [void](Write-ClaimEnrichFile -Run $Run -Pass "$Pass.calls" -ConfigSha256 $ConfigSha256 -Ext 'jsonl' -Text (ConvertTo-ClaimJsonl @($allCalls)) -Key "$($Pass)_calls")
    if ($dropped.Count -gt 0) { [void](Write-ClaimEnrichFile -Run $Run -Pass "$Pass.dropped" -ConfigSha256 $ConfigSha256 -Ext 'jsonl' -Text (ConvertTo-ClaimJsonl @($dropped)) -Key "$($Pass)_dropped") }
    [pscustomobject]@{ File = $f.File; Rows = @($rows); Dropped = @($dropped); Calls = $allCalls.Count; Warnings = $warn; Halted = ''; Resumed = $resumed; ConfigSha256 = $ConfigSha256 }
}

function Get-ClaimEnrichPrompt {
    # A pass prompt shipped in Prompts/ (or -PromptFile): { Text; Sha256 }.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Name, [string]$PromptFile, [psobject]$TopicContext)
    $path = if ($PromptFile) { $PromptFile } else { Join-Path (Join-Path $script:ModuleRoot 'Prompts') "$Name.prompt" }
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw (New-ActionableError -AsErrorRecord -Goal 'Load an enrichment prompt' -Problem "Prompt file not found: $path" -Location 'ClaimEnrichmentPasses.ps1: Get-ClaimEnrichPrompt' -NextSteps @('Pass -PromptFile, or restore the file under Prompts/')) }
    $raw = [System.IO.File]::ReadAllText($path)
    $text = $raw.TrimEnd()
    # A prompt with platform tokens is rendered for the topic, and its hash is the RENDERED text's: another topic is another prompt (t/2744).
    # The trailing whitespace trimmed off goes back into the hash, with LF line ends, so a tokenised prompt whose render is the old text keeps the
    # old file's hash and nothing is paid for again (t/2755). One without tokens keeps the file's hash.
    if (Test-PromptPlatformToken -Text $text) {
        if (-not $TopicContext) { $TopicContext = Get-AITriadTopicContext }
        $tail = $raw.Substring($text.Length).Replace("`r`n", "`n")
        $text = Expand-AITriadPrompt -Text $text.Replace("`r`n", "`n") -TopicContext $TopicContext -PromptName $Name
        $sha = [System.Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData([System.Text.Encoding]::UTF8.GetBytes($text + $tail))).ToLowerInvariant()
    }
    else { $sha = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() }
    [pscustomobject]@{ Text = $text; Sha256 = $sha }
}

function Get-ClaimSpanText {
    # The claim's cited evidence as the canonical text the offsets index, spans joined by LF; $null when any span has no offsets.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Claim, [Parameter(Mandatory)][AllowEmptyString()][string]$Canonical)
    $parts = foreach ($e in @($Claim.evidence)) {
        if ($null -eq $e.start -or $null -eq $e.end -or [long]$e.end -gt $Canonical.Length -or [long]$e.start -lt 0 -or [long]$e.end -lt [long]$e.start) { return $null }
        $Canonical.Substring([int]$e.start, [int]($e.end - $e.start))
    }
    if (@($parts).Count -eq 0) { return $null }
    (@($parts) -join "`n")
}

$script:ClaimEvidenceTypes = @('empirical_study', 'survey', 'case', 'expert_opinion', 'assertion')
$script:ClaimEvidenceSchema = '{"type":"object","properties":{"evidence_type":{"type":"string","enum":["empirical_study","survey","case","expert_opinion","assertion"]},"numbers":{"type":"array","items":{"type":"string"}},"refers_to_date":{"type":["string","null"]},"named_sources":{"type":"array","items":{"type":"string"}}},"required":["evidence_type","numbers","refers_to_date","named_sources"]}'
$script:ClaimRelationSchema = '{"type":"object","properties":{"pairs":{"type":"array","items":{"type":"object","properties":{"n":{"type":"integer"},"relation":{"type":"string","enum":["supports","contradicts","refines","none"]},"reason":{"type":"string"}},"required":["n","relation","reason"]}}},"required":["pairs"]}'
$script:ClaimRelationCosineMin = 0.60
$script:ClaimRelationNearest = 5
$script:ClaimRelationBatch = 40

function Invoke-ClaimEvidenceProfilePass {
    <#
    .SYNOPSIS
        E3: per claim, evidence_type, numbers, refers_to_date and named_sources from the cited evidence text. The CODE CHECK: a number or source (or a
        date) the model returns that does not appear verbatim in the evidence text is dropped and logged to enrich/evidence_profile.dropped, never kept.
        A claim whose evidence has no offsets gets no row ('no_evidence_text'). Row: { claim_id, evidence_type, numbers, refers_to_date, named_sources, call_id, evidence_config_sha256 }.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Run, [Parameter(Mandatory)]$Ledger, [Parameter(Mandatory)][scriptblock]$Caller, [Parameter(Mandatory)][string]$Model, [string]$PromptFile, [hashtable]$PriceTable, [int]$MaxOutputTokensPerCall = 0)
    Set-StrictMode -Version Latest
    $pr = Get-ClaimEnrichPrompt -Name 'claim-evidence-profile-v2a' -PromptFile $PromptFile
    $schema = $script:ClaimEvidenceSchema | ConvertFrom-Json -AsHashtable
    $cfg = Get-ClaimSha256Hex -Text (@('evidence_profile', $pr.Sha256, $Model, $script:ClaimEvidenceSchema) -join '|')
    $canonical = Read-ClaimCanonicalText -Run $Run
    $units = foreach ($c in @($Run.Claims)) {
        $ev = Get-ClaimSpanText -Claim $c -Canonical $canonical
        [pscustomobject]@{ Key = [string]$c.claim_id; User = $(if ($null -eq $ev) { $null } else { "Claim: $($c.proposition)`nEvidence: $ev" }); SkipWarn = 'no_evidence_text'; Meta = @{ claim_id = [string]$c.claim_id; evidence = $ev; cfg = $cfg } }
    }
    $parse = {
        param($Unit, $Text, $CallId)
        $o = $null; try { $o = $Text | ConvertFrom-Json -ErrorAction Stop } catch { return $null }
        foreach ($f in 'evidence_type', 'numbers', 'refers_to_date', 'named_sources') { if ($null -eq $o -or -not $o.PSObject.Properties[$f]) { return $null } }
        if ($script:ClaimEvidenceTypes -cnotcontains [string]$o.evidence_type) { return $null }
        $ev = [string]$Unit.Meta.evidence; $cid = $Unit.Meta.claim_id; $drop = [System.Collections.Generic.List[object]]::new()
        $keep = { param($field, $vals) $out = [System.Collections.Generic.List[string]]::new()
            foreach ($v in @($vals)) { $s = [string]$v; if ($s -and $ev.Contains($s, [System.StringComparison]::Ordinal)) { if (-not $out.Contains($s)) { $out.Add($s) } } else { $drop.Add([ordered]@{ claim_id = $cid; field = $field; value = $s; reason = 'not in the evidence text'; call_id = $CallId }) } }
            , @($out) }
        $nums = & $keep 'numbers' $o.numbers; $srcs = & $keep 'named_sources' $o.named_sources
        $date = $null
        if ($null -ne $o.refers_to_date -and [string]$o.refers_to_date) {
            if ($ev.Contains([string]$o.refers_to_date, [System.StringComparison]::Ordinal)) { $date = [string]$o.refers_to_date }
            else { $drop.Add([ordered]@{ claim_id = $cid; field = 'refers_to_date'; value = [string]$o.refers_to_date; reason = 'not in the evidence text'; call_id = $CallId }) }
        }
        @{ Rows = @([ordered]@{ claim_id = $cid; evidence_type = [string]$o.evidence_type; numbers = @($nums); refers_to_date = $date; named_sources = @($srcs); call_id = $CallId; evidence_config_sha256 = $Unit.Meta.cfg }); Dropped = @($drop); Warn = @() }
    }
    Invoke-ClaimEnrichUnits -Run $Run -Pass 'evidence_profile' -Prefix 'e3' -ConfigSha256 $cfg -Units @($units) -System $pr.Text -Schema $schema -PromptSha256 $pr.Sha256 -Parse $parse -Ledger $Ledger -Caller $Caller -Model $Model -PriceTable $PriceTable -MaxOutputTokensPerCall $MaxOutputTokensPerCall
}

function Get-ClaimRelationPairs {
    <#
    .SYNOPSIS
        E2 candidates: for each claim its 5 nearest other claims by cosine at or above 0.60; one entry per unordered pair, the lower claim id (ordinal) as A.
        Returns objects { A; B; Cosine } sorted by A, B.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyCollection()][string[]]$Ids, [Parameter(Mandatory)][AllowEmptyCollection()][hashtable]$Vectors, [double]$Min = $script:ClaimRelationCosineMin, [int]$Nearest = $script:ClaimRelationNearest)
    Set-StrictMode -Version Latest
    $seen = @{}
    foreach ($a in $Ids) {
        $near = @(foreach ($b in $Ids) { if ($b -cne $a) { $cs = Get-ClaimCosine -A $Vectors[$a] -B $Vectors[$b]; if ($cs -ge $Min) { [pscustomobject]@{ Other = $b; Cosine = $cs } } } }) |
            Sort-Object -Property @{ Expression = 'Cosine'; Descending = $true }, @{ Expression = 'Other' } | Select-Object -First $Nearest
        foreach ($n in $near) {
            $lo, $hi = if ([string]::CompareOrdinal($a, $n.Other) -lt 0) { $a, $n.Other } else { $n.Other, $a }
            $k = "$lo`t$hi"; if (-not $seen.ContainsKey($k)) { $seen[$k] = [pscustomobject]@{ A = $lo; B = $hi; Cosine = [Math]::Round($n.Cosine, 6) } }
        }
    }
    @($seen.Values | Sort-Object -Property @{ Expression = { $_.A } }, @{ Expression = { $_.B } })
}

function Invoke-ClaimRelationPass {
    <#
    .SYNOPSIS
        E2: relations between claims of ONE document. Candidate pairs from E7 (Get-ClaimRelationPairs), batches of 40, one call per batch with
        numbered pairs ("Pair n: A: ... | B: ..."; the model never sees claim ids). The relation reads from the lower claim id (A) to the higher (B).
        A pair number the model did not answer, answered twice, or invented writes no row (counted). Row: { claim_id, other_claim_id, relation, call_id }.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Run, [Parameter(Mandatory)]$Ledger, [Parameter(Mandatory)][scriptblock]$Caller, [Parameter(Mandatory)][string]$Model, [string]$PromptFile, [hashtable]$PriceTable, [int]$MaxOutputTokensPerCall = 0)
    Set-StrictMode -Version Latest
    $pr = Get-ClaimEnrichPrompt -Name 'claim-relations-v2a' -PromptFile $PromptFile
    $schema = $script:ClaimRelationSchema | ConvertFrom-Json -AsHashtable
    $emb = Read-ClaimEmbeddingFile -Run $Run
    $cfg = Get-ClaimSha256Hex -Text (@('relations', $pr.Sha256, $Model, [string]$Run.Manifest.embedding_matrix_sha256, $script:ClaimRelationCosineMin, $script:ClaimRelationNearest, $script:ClaimRelationBatch, $script:ClaimRelationSchema) -join '|')
    $text = @{}; foreach ($c in @($Run.Claims)) { $text[[string]$c.claim_id] = [string]$c.proposition }
    $pairs = @(Get-ClaimRelationPairs -Ids @($Run.Claims | ForEach-Object { [string]$_.claim_id }) -Vectors $emb.Vectors)
    $units = [System.Collections.Generic.List[object]]::new()
    for ($i = 0; $i -lt $pairs.Count; $i += $script:ClaimRelationBatch) {
        $chunk = @($pairs | Select-Object -Skip $i -First $script:ClaimRelationBatch)
        $lines = for ($k = 0; $k -lt $chunk.Count; $k++) { "Pair $($k + 1): A: $($text[$chunk[$k].A]) | B: $($text[$chunk[$k].B])" }
        $units.Add([pscustomobject]@{ Key = "batch-$($chunk[0].A)|$($chunk[0].B)"; User = ($lines -join "`n"); SkipWarn = ''; Meta = @{ pairs = $chunk } })
    }
    $parse = {
        param($Unit, $Text, $CallId)
        $o = $null; try { $o = $Text | ConvertFrom-Json -ErrorAction Stop } catch { return $null }
        if ($null -eq $o -or -not $o.PSObject.Properties['pairs']) { return $null }
        $chunk = @($Unit.Meta.pairs); $got = @{}; $warn = [System.Collections.Generic.List[string]]::new(); $rows = [System.Collections.Generic.List[object]]::new()
        foreach ($p in @($o.pairs)) {
            if ($null -eq $p -or -not $p.PSObject.Properties['n'] -or -not $p.PSObject.Properties['relation']) { $warn.Add('bad_pair'); continue }
            $n = 0; if (-not [int]::TryParse([string]$p.n, [ref]$n) -or $n -lt 1 -or $n -gt $chunk.Count) { $warn.Add('unknown_pair_number'); continue }
            if ($got.ContainsKey($n)) { $warn.Add('duplicate_pair_answer'); continue }
            if (@('supports', 'contradicts', 'refines', 'none') -cnotcontains [string]$p.relation) { $warn.Add('bad_label'); continue }
            $got[$n] = $true
            $rows.Add([ordered]@{ claim_id = $chunk[$n - 1].A; other_claim_id = $chunk[$n - 1].B; relation = [string]$p.relation; call_id = $CallId })
        }
        for ($n = 1; $n -le $chunk.Count; $n++) { if (-not $got.ContainsKey($n)) { $warn.Add('unanswered_pair') } }
        @{ Rows = @($rows); Dropped = @(); Warn = @($warn) }
    }
    Invoke-ClaimEnrichUnits -Run $Run -Pass 'relations' -Prefix 'e2' -ConfigSha256 $cfg -Units @($units) -System $pr.Text -Schema $schema -PromptSha256 $pr.Sha256 -Parse $parse -Ledger $Ledger -Caller $Caller -Model $Model -PriceTable $PriceTable -MaxOutputTokensPerCall $MaxOutputTokensPerCall
}

function Get-ClaimKeyPointView {
    <#
    .SYNOPSIS
        E8 (D-38): the derived key-point view, computed from claims.jsonl and the stance rows with NO model call: a list (not prose) of the document's
        eligible claims grouped by node, groups ordered by the node id's category then id, claims in document order, each with its stance, its evidence
        spans and "the document says" / "the document reports". Eligible: status accepted, or unjudged (flagged unjudged); speech_act assertion;
        stance supports, disputes or qualifies (mentions and none are not key points). Writes enrich/keypoints.<cfg12>.json.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Run)
    Set-StrictMode -Version Latest
    $cur = $Run.Manifest.enrich_current
    if ($null -eq $cur -or -not $cur.PSObject.Properties['stance']) {
        # D-64 ships claim-to-node links as 'mentions' only (no stance call), so there is no stance to group by: key points are NOT shipped for this run (TL p/37#835).
        Write-Warning "Get-ClaimKeyPointView: run $($Run.RunId) of $($Run.DocId) has no stance pass (D-64: mentions links only); key points are not shipped for it and no keypoints file is written."
        return $null
    }
    $stanceFile = Join-Path $Run.RunDir $cur.stance
    $stance = @(Get-Content -LiteralPath $stanceFile -Encoding utf8 | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
    $byId = @{}; foreach ($c in @($Run.Claims)) { $byId[[string]$c.claim_id] = $c }
    $groups = @{}
    foreach ($s in $stance) {
        if (@('supports', 'disputes', 'qualifies') -cnotcontains [string]$s.stance) { continue }
        $c = $byId[[string]$s.claim_id]; if ($null -eq $c) { continue }
        if (@('accepted', 'unjudged') -cnotcontains [string]$c.status -or [string]$c.speech_act -cne 'assertion') { continue }
        $starts = @($c.evidence | Where-Object { $null -ne $_.start } | ForEach-Object { [long]$_.start }); $pos = if ($starts.Count) { ($starts | Measure-Object -Minimum).Minimum } else { [long]::MaxValue }
        if (-not $groups.ContainsKey([string]$s.node_id)) { $groups[[string]$s.node_id] = [System.Collections.Generic.List[object]]::new() }
        $groups[[string]$s.node_id].Add([pscustomobject]@{ Pos = $pos; Item = [ordered]@{ claim_id = [string]$c.claim_id; stance = [string]$s.stance; proposition = [string]$c.proposition
            attribution = [string]$c.attribution; shown_as = $(if ([string]$c.attribution -ceq 'document') { 'the document says' } else { 'the document reports' }); unjudged = ([string]$c.status -ceq 'unjudged')
            evidence = @($c.evidence | ForEach-Object { [ordered]@{ segment_id = $_.segment_id; start = $_.start; end = $_.end } }) } })
    }
    $catOf = { param($id) $p = ([string]$id) -split '-'; if ($p.Count -ge 3) { $p[1] } else { '' } }
    $nodeIds = @($groups.Keys | Sort-Object -Property @{ Expression = { & $catOf $_ } }, @{ Expression = { $_ } })
    $view = [ordered]@{ run_id = $Run.RunId; doc_id = $Run.DocId; stance_file = [string]$cur.stance; groups = @(foreach ($nid in $nodeIds) {
        [ordered]@{ node_id = $nid; category = (& $catOf $nid); claims = @($groups[$nid] | Sort-Object -Property Pos, @{ Expression = { $_.Item.claim_id } } | ForEach-Object { $_.Item }) } }) }
    $cfg = Get-ClaimSha256Hex -Text (@('keypoints', (Get-FileHash -LiteralPath $stanceFile -Algorithm SHA256).Hash, (Get-ClaimSha256Hex -Text ((@($Run.Claims) | ForEach-Object { "$($_.claim_id)|$($_.status)|$($_.speech_act)" }) -join ';'))) -join '|')
    $f = Write-ClaimEnrichFile -Run $Run -Pass 'keypoints' -ConfigSha256 $cfg -Ext 'json' -Text ($view | ConvertTo-Json -Depth 12) -Key 'keypoints'
    [pscustomobject]@{ File = $f.File; View = $view; ConfigSha256 = $cfg }
}

$script:ClaimDocAnalysisSchemaTemplate = '{"type":"object","properties":{"thesis":{"type":"string"},"argument_structure":{"type":"array","items":{"type":"object","properties":{"conclusion":{"type":"array","items":{"type":"string"}},"premises":{"type":"array","items":{"type":"string"}}},"required":["conclusion","premises"]}},"counterarguments_addressed":{"type":"array","items":{"type":"object","properties":{"objection":{"type":"array","items":{"type":"string"}},"response":{"type":"array","items":{"type":"string"}}},"required":["objection","response"]}},"concessions":{"type":"array","items":{"type":"string"}},"perspective_stance":{"type":"object","properties":{__CAMP_PROPERTIES__},"required":[__CAMP_KEYS__]},"schools_of_thought":{"type":"array","items":{"type":"string"}}},"required":["thesis","argument_structure","counterarguments_addressed","concessions","perspective_stance","schools_of_thought"],"$defs":{"ps":{"type":"object","properties":{"stance":{"type":"string","enum":["supports","opposes","mixed","not_addressed"]},"basis":{"type":"array","items":{"type":"string"}}},"required":["stance","basis"]}}}'

function Get-ClaimDocAnalysisSchema {
    # The E6 reply schema for one topic's camps (t/2755). The string is part of the pass's config hash, so the AI topic's is byte-identical to the one before.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string[]]$CampKey)
    $names = @($CampKey | ForEach-Object { ConvertTo-Json -InputObject $_ -Compress })
    $script:ClaimDocAnalysisSchemaTemplate.Replace('__CAMP_PROPERTIES__', (@($names | ForEach-Object { $_ + ':{"$ref":"#/$defs/ps"}' }) -join ',')).Replace('__CAMP_KEYS__', ($names -join ','))
}

function Invoke-ClaimDocAnalysisPass {
    <#
    .SYNOPSIS
        E6: one call per document over its stored claims. The model sees "[c1] text (attribution)" lines and cites only those labels; the code maps
        them back to claim ids and DROPS (and logs) any label it was not given. Not asked of the model: cited_works (the union of the E3 named_sources, in
        code; needs the E3 pass) and pol_actions (left empty with pol_actions_note until a stance-to-pol-* rule exists). A perspective stance of supports,
        opposes or mixed with no valid basis label is stored as null, not defaulted. Writes the one analysis as a single row of enrich/doc_analysis.<cfg12>.jsonl.
    .PARAMETER Metadata
        { title; author; date; type } of the document; when omitted it is read from the segment store (-SourcesDir).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Run, [Parameter(Mandatory)]$Ledger, [Parameter(Mandatory)][scriptblock]$Caller, [Parameter(Mandatory)][string]$Model, $Metadata, [string]$SourcesDir, [string]$PromptFile, [hashtable]$PriceTable, [int]$MaxOutputTokensPerCall = 0)
    Set-StrictMode -Version Latest
    $cur = $Run.Manifest.enrich_current
    if ($null -eq $cur -or -not $cur.PSObject.Properties['evidence_profile']) { throw (New-ActionableError -AsErrorRecord -Goal 'Run the document analysis (E6)' -Problem "Run $($Run.RunId) has no evidence profile (E3); cited works come from it." -Location 'ClaimEnrichmentPasses.ps1: Invoke-ClaimDocAnalysisPass' -NextSteps @('Run Invoke-ClaimEvidenceProfilePass first')) }
    if ($null -eq $Metadata) { $Metadata = (Get-ClaimSegmentStoreForDoc -DocId $Run.DocId -SourcesDir $SourcesDir 3>$null).document }
    # One context for the prompt, the reply schema and the parser: camps asked for are the camps read (t/2755).
    $topic = Get-AITriadTopicContext
    $campKeys = @($topic.Manifest['camps'] | ForEach-Object { [string]$_['key'] })
    $pr = Get-ClaimEnrichPrompt -Name 'claim-doc-analysis-v2a' -PromptFile $PromptFile -TopicContext $topic
    $schemaText = Get-ClaimDocAnalysisSchema -CampKey $campKeys
    $schema = $schemaText | ConvertFrom-Json -AsHashtable
    $profFile = Join-Path $Run.RunDir $cur.evidence_profile
    $cfg = Get-ClaimSha256Hex -Text (@('doc_analysis', $pr.Sha256, $Model, $schemaText, (Get-FileHash -LiteralPath $profFile -Algorithm SHA256).Hash) -join '|')
    $attr = @{ document = 'document'; reported_endorsed = 'reported view; the document endorses it'; reported_disputed = 'reported view; the document disputes it'; reported_neutral = 'reported view; the document is neutral on it' }
    $label = @{}; $lines = [System.Collections.Generic.List[string]]::new(); $n = 0
    foreach ($c in @($Run.Claims)) {
        if (@('accepted', 'unjudged') -cnotcontains [string]$c.status) { continue }
        $n++; $label["c$n"] = [string]$c.claim_id
        $a = if ($attr.ContainsKey([string]$c.attribution)) { $attr[[string]$c.attribution] } else { [string]$c.attribution }
        $lines.Add("[c$n] $($c.proposition) ($a)")
    }
    $g = { param($o, $k) if ($null -ne $o -and $o.PSObject.Properties[$k]) { [string]$o.$k } else { '' } }
    $user = "Title: $(& $g $Metadata 'title')`nAuthor: $(& $g $Metadata 'author')`nDate: $(& $g $Metadata 'date')`nType: $(& $g $Metadata 'type')`n`nClaims:`n" + ($lines -join "`n")
    $sources = [System.Collections.Generic.List[string]]::new()
    foreach ($l in @(Get-Content -LiteralPath $profFile -Encoding utf8 | Where-Object { $_.Trim() })) { foreach ($s in @(($l | ConvertFrom-Json).named_sources)) { if ($s -and -not $sources.Contains([string]$s)) { $sources.Add([string]$s) } } }
    $units = @([pscustomobject]@{ Key = 'document'; User = $(if ($n -eq 0) { $null } else { $user }); SkipWarn = 'no_claims'; Meta = @{ label = $label; doc_id = $Run.DocId; run_id = $Run.RunId; cited = @($sources); cfg = $cfg; camps = $campKeys } })
    $parse = {
        param($Unit, $Text, $CallId)
        $o = $null; try { $o = $Text | ConvertFrom-Json -ErrorAction Stop } catch { return $null }
        foreach ($f in 'thesis', 'argument_structure', 'counterarguments_addressed', 'concessions', 'perspective_stance', 'schools_of_thought') { if ($null -eq $o -or -not $o.PSObject.Properties[$f]) { return $null } }
        $map = $Unit.Meta.label; $drop = [System.Collections.Generic.List[object]]::new()
        $ids = { param($where, $labels) $out = [System.Collections.Generic.List[string]]::new()
            foreach ($l in @($labels | Where-Object { $null -ne $_ })) { if ($map.ContainsKey([string]$l)) { if (-not $out.Contains($map[[string]$l])) { $out.Add($map[[string]$l]) } } else { $drop.Add([ordered]@{ field = $where; value = [string]$l; reason = 'label not given'; call_id = $CallId }) } }
            , @($out) }
        # a model reply may leave a field out (the schema marks them required, the model does not always obey): read every field strict-mode safe, so a missing one is empty, not a halt of the whole run (t/1271 batch 4: 'basis')
        $gp = { param($obj, $name) if ($null -ne $obj -and $obj.PSObject.Properties[$name]) { $obj.$name } else { $null } }
        $arg = @(foreach ($a in @($o.argument_structure)) { [ordered]@{ conclusion = (& $ids 'argument_structure.conclusion' (& $gp $a 'conclusion')); premises = (& $ids 'argument_structure.premises' (& $gp $a 'premises')) } })
        $ctr = @(foreach ($a in @($o.counterarguments_addressed)) { [ordered]@{ objection = (& $ids 'counterarguments.objection' (& $gp $a 'objection')); response = (& $ids 'counterarguments.response' (& $gp $a 'response')) } })
        $ps = [ordered]@{}; $warn = [System.Collections.Generic.List[string]]::new()
        foreach ($k in $Unit.Meta.camps) {
            $p = & $gp (& $gp $o 'perspective_stance') $k; $basis = if ($null -ne $p) { & $ids "perspective_stance.$k" (& $gp $p 'basis') } else { @() }
            $st = if ($null -ne $p) { [string](& $gp $p 'stance') } else { '' }
            if (@('supports', 'opposes', 'mixed', 'not_addressed') -cnotcontains $st) { $ps[$k] = $null; $warn.Add('bad_perspective_stance') }
            elseif ($st -cne 'not_addressed' -and @($basis).Count -eq 0) { $ps[$k] = $null; $warn.Add('perspective_stance_without_basis') }
            else { $ps[$k] = [ordered]@{ stance = $st; basis = @($basis) } }
        }
        $row = [ordered]@{ doc_id = $Unit.Meta.doc_id; run_id = $Unit.Meta.run_id; call_id = $CallId; thesis = [string]$o.thesis; argument_structure = $arg; counterarguments_addressed = $ctr
            concessions = (& $ids 'concessions' (& $gp $o 'concessions')); perspective_stance = $ps; schools_of_thought = @($o.schools_of_thought | ForEach-Object { [string]$_ })
            pol_actions = @(); pol_actions_note = 'not derived: no stance-to-pol-* rule yet (t/1453)'; cited_works = @($Unit.Meta.cited); doc_analysis_config_sha256 = $Unit.Meta.cfg }
        @{ Rows = @($row); Dropped = @($drop); Warn = @($warn) }
    }
    Invoke-ClaimEnrichUnits -Run $Run -Pass 'doc_analysis' -Prefix 'e6' -ConfigSha256 $cfg -Units $units -System $pr.Text -Schema $schema -PromptSha256 $pr.Sha256 -Parse $parse -Ledger $Ledger -Caller $Caller -Model $Model -PriceTable $PriceTable -MaxOutputTokensPerCall $MaxOutputTokensPerCall
}
