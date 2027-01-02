# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1273 (r5 W9, spec step 8): concept proposals. The free part (claims below 0.45 best-node cosine, clustering, the 3-document cut) is a frozen clusters file; this
# runner makes ONE strong, schema-constrained model call per cluster (prompt: Prompts/claim-concept-r5.prompt, written by Comp-Linguist, t/1273) and stores the parsed
# proposal with its claim citations, the embedding model, the thresholds, the prompt hash, the model id and the measured cost. It never writes to the taxonomy.

# The USER TEMPLATE exactly as Comp-Linguist froze it (its hash covers the SYSTEM block, a newline, and this text, LF line endings).
$script:ConceptUserTemplate = @'
Claims (each from a different document unless noted):
{numbered claims: "<n>. <claim text> [document: <doc id>]"}

Existing positions most similar to these claims (you may name one in covered_by):
{up to 3: "<node id> <label>: <description, at most 60 words> (similarity <0.00>)"}
'@ -replace "`r`n", "`n"

function Get-ConceptProposalSchema {
    # The JSON schema of the answer (structured output is required: a system prompt alone did not hold JSON, t/1242).
    [CmdletBinding()]
    [OutputType([hashtable])]
    param()
    @{
        type = 'object'
        properties = @{   # a plain hashtable: ConvertTo-GeminiSchema drops an ordered dictionary, and the API then rejects 'required' (found on the first live call)
            shared_concept = @{ type = 'boolean' }
            why_not        = @{ type = 'string' }
            covered_by     = @{ type = @('string', 'null') }
            covered_reason = @{ type = 'string' }
            label          = @{ type = 'string' }
            kind           = @{ type = 'string' }
            differentia    = @{ type = 'string' }
            excludes       = @{ type = 'string' }
            kind_hint      = @{ type = 'string'; enum = @('situation', 'belief', 'desire', 'intention', 'unclear') }
            cites          = @{ type = 'array'; items = @{ type = 'integer' } }
        }
        required = @('shared_concept', 'why_not', 'covered_by', 'covered_reason', 'label', 'kind', 'differentia', 'excludes', 'kind_hint', 'cites')
    }
}

function Test-ConceptProposalAnswer {
    # Why a parsed answer is unusable, or $null when it is valid. Never repairs a field.
    [CmdletBinding()]
    [OutputType([string])]
    param($Answer, [int]$ClaimCount, [string[]]$ListedNodeIds)
    Set-StrictMode -Version Latest
    if ($null -eq $Answer) { return 'not a JSON object' }
    foreach ($f in 'shared_concept', 'why_not', 'covered_by', 'covered_reason', 'label', 'kind', 'differentia', 'excludes', 'kind_hint', 'cites') {
        if (-not $Answer.PSObject.Properties[$f]) { return "missing field '$f'" }
    }
    if ($Answer.shared_concept -isnot [bool]) { return 'shared_concept is not a boolean' }
    if ($Answer.kind_hint -notin 'situation', 'belief', 'desire', 'intention', 'unclear') { return "kind_hint '$($Answer.kind_hint)' is not one of the five" }
    $cites = @($Answer.cites)
    foreach ($c in $cites) { if ($c -isnot [int] -and $c -isnot [long]) { return 'cites holds a non-integer' } }
    foreach ($c in $cites) { if ($c -lt 1 -or $c -gt $ClaimCount) { return "cites $c is not one of the $ClaimCount claims" } }
    if (@($cites | Select-Object -Unique).Count -ne $cites.Count) { return 'cites repeats a number' }
    if ($null -ne $Answer.covered_by -and [string]$Answer.covered_by -notin $ListedNodeIds) { return "covered_by '$($Answer.covered_by)' is not a listed position" }
    if (-not $Answer.shared_concept) {
        if ($cites.Count -gt 0 -or $Answer.label -or $Answer.kind -or $Answer.differentia -or $Answer.excludes) { return 'shared_concept is false but the proposal fields are not empty' }
        if (-not $Answer.why_not) { return 'shared_concept is false but why_not is empty' }
    } elseif ($null -ne $Answer.covered_by) {
        if ($Answer.label -or $Answer.kind -or $Answer.differentia -or $Answer.excludes) { return 'covered_by is set but the proposal fields are not empty' }
        if (-not $Answer.covered_reason) { return 'covered_by is set but covered_reason is empty' }
    } else {
        foreach ($f in 'label', 'kind', 'differentia', 'excludes') { if (-not [string]$Answer.$f) { return "a new concept needs a non-empty $f" } }
        if ($cites.Count -eq 0) { return 'a new concept needs cites' }
    }
    $null
}

function Invoke-ConceptProposalRun {
    <#
    .SYNOPSIS
        Step 8 of the r5 claim spec (t/1273): one schema-constrained model call per cluster of claims, stored as a concept proposal with claim citations. No taxonomy writes.
    .DESCRIPTION
        Reads a frozen clusters file (greedy clusters of claims below the best-node threshold, kept at 3 or more documents, each with up to 5 representative claims from
        distinct documents and their best existing node), loads the representatives' propositions from the claim run store, and sends ONE call per cluster with the system
        prompt Prompts/claim-concept-r5.prompt and a user message built from the frozen template: the numbered claims and up to 3 existing positions (the representatives'
        best nodes, highest similarity first, label and description from the taxonomy files). The answer must satisfy the JSON schema and the checks in
        Test-ConceptProposalAnswer; a bad answer is retried once and otherwise stored as invalid with its raw text, never repaired from prose.

        Without -Apply it is a dry run: it prints the plan (clusters, prompt sizes, an input-token estimate and the cost that estimate implies) and calls nothing.
        With -Apply it stops before a call when the measured cost so far has reached -CapUsd, and writes after every cluster, so it can be re-run: clusters already in
        proposals.jsonl are skipped. Cost is measured from the usage of each call at the registry price.
    .PARAMETER ClustersPath
        The frozen clusters file (tau, threshold, embedding_model, clusters[] with cluster_id, size, doc_count, members, reps[]).
    .PARAMETER StoreRoot
        The claim run store (claims-v2): <doc>/current.json -> runs/<run_id>/claims.jsonl.
    .PARAMETER OutDir
        proposals.jsonl, cost.json and raw/<cluster>.<attempt>.txt are written here. A folder under the data root is refused (these are working files, not data of record).
    .PARAMETER Model
        A registry model id; a strong model whose API enforces the response schema (Gemini does; the Claude path only asks for the schema in the prompt).
    .PARAMETER First
        The first N clusters of the file (it is sorted by claim count, largest first), after -Skip.
    .PARAMETER Skip
        Skip this many clusters at the start (after -ExcludeClusterId and -OrderBy).
    .PARAMETER OrderBy
        File (default): the file's order, largest by claim count first. Documents: distinct documents first, then claim count, then cluster id (broader clusters first; TL/CL ruling for clusters 6-50, t/1273).
    .PARAMETER ExcludeClusterId
        Cluster ids to leave out (already run).
    .PARAMETER MaxTokens
        Output token limit per call (default 4096). 2048 truncated two answers of the 45-cluster pilot (the model's own thinking counts against it) and temperature 0 gave the same truncated text on the retry.
    .PARAMETER RetryInvalid
        Run again the clusters whose stored row is invalid: those rows move to proposals.invalid.jsonl and are redone; valid rows are kept and skipped.
    .PARAMETER PromptName
        The system prompt in Prompts/ (default claim-concept-r5.v2, hash 45fc68836d92edee with the frozen user template; claim-concept-r5 is v1, 980cb2abde286fc1). Its hash is stored with every output.
    .PARAMETER CapUsd
        Hard cap on the measured cost of this run.
    .PARAMETER Caller
        Test seam: a scriptblock (param($Prompt, $System, $Model, $Schema)) returning { Text; Usage }. Default: Invoke-ClaimModelCall.
    .EXAMPLE
        Invoke-ConceptProposalRun -ClustersPath clusters_tau0.65.json -StoreRoot C:/tmp/r5-full/claims-v2 -OutDir C:/tmp/c/t1273/pilot -Model gemini-3.1-pro-preview -First 5 -CapUsd 0.50
    .LINK
        Show-AITriadHelp
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][string]$ClustersPath,
        [Parameter(Mandatory)][string]$StoreRoot,
        [Parameter(Mandatory)][string]$OutDir,
        [Parameter(Mandatory)][ValidateScript({ Test-AIModelId $_ })][string]$Model,
        [Parameter(Mandatory)][ValidateRange(1, 1000)][int]$First,
        [ValidateRange(0, 1000)][int]$Skip = 0,
        [ValidateSet('File', 'Documents')][string]$OrderBy = 'File',
        [string[]]$ExcludeClusterId = @(),
        [ValidateRange(512, 16384)][int]$MaxTokens = 4096,
        [switch]$RetryInvalid,
        [ValidateSet('claim-concept-r5', 'claim-concept-r5.v2')][string]$PromptName = 'claim-concept-r5.v2',
        [Parameter(Mandatory)][ValidateRange(0.01, 100)][double]$CapUsd,
        [switch]$Apply,
        [scriptblock]$Caller
    )
    Set-StrictMode -Version Latest
    $fail = { param($goal, $problem, $next) throw (New-ActionableError -AsErrorRecord -Goal $goal -Problem $problem -Location 'Invoke-ConceptProposalRun' -NextSteps $next) }
    if (Test-IsUnderDataRoot -Path $OutDir) { & $fail 'Choose the output directory' "-OutDir $OutDir is under the data root; a run's proposals, raw answers and cost are working files, not data of record." @('Pass a folder outside the data repo, for example under your AITriadPrivate folder') }
    if (-not (Test-Path -LiteralPath $ClustersPath -PathType Leaf)) { & $fail 'Read the clusters file' "No clusters file at $ClustersPath." @('Pass the frozen clusters file (t/1273)') }
    if (-not (Test-Path -LiteralPath $StoreRoot -PathType Container)) { & $fail 'Read the claim store' "No claim store at $StoreRoot." @('Pass the claim run store (claims-v2)') }
    $cl = [System.IO.File]::ReadAllText($ClustersPath) | ConvertFrom-Json
    foreach ($f in 'tau', 'threshold_best_node', 'embedding_model', 'clusters') { if (-not $cl.PSObject.Properties[$f]) { & $fail 'Read the clusters file' "The clusters file has no '$f'." @('Regenerate it with the t/1273 clustering script') } }
    $system = (Get-Prompt -Name $PromptName).TrimEnd("`n")
    $promptSha = (& { $b = [System.Text.Encoding]::UTF8.GetBytes($system + "`n" + $script:ConceptUserTemplate); -join ([System.Security.Cryptography.SHA256]::HashData($b) | ForEach-Object { $_.ToString('x2') }) })
    $schema = Get-ConceptProposalSchema
    $pool = @($cl.clusters | Where-Object { [string]$_.cluster_id -notin $ExcludeClusterId })
    if ($OrderBy -eq 'Documents') { $pool = @($pool | Sort-Object @{ Expression = { -[int]$_.doc_count } }, @{ Expression = { -[int]$_.size } }, @{ Expression = { [string]$_.cluster_id } }) }
    $clusters = @($pool | Select-Object -Skip $Skip -First $First)
    if ($clusters.Count -eq 0) { & $fail 'Select clusters' "-Skip $Skip -First $First selects no cluster of $(@($cl.clusters).Count)." @('Lower -Skip') }

    # taxonomy nodes: id -> { label; description } from the topic's camp files and its situations file
    $tax = Get-TaxonomyDir
    $nodeInfo = @{}
    foreach ($fn in (Get-TopicPovFileMapForRead).Values) {   # the active topic's files (t/3357)
        $p = Join-Path $tax $fn
        if (-not (Test-Path -LiteralPath $p)) { Write-Warning "Invoke-ConceptProposalRun: $p not found; its nodes cannot be named to the model."; continue }
        foreach ($n in @(([System.IO.File]::ReadAllText($p) | ConvertFrom-Json).nodes)) {
            if ($n.PSObject.Properties['id']) { $nodeInfo[[string]$n.id] = [pscustomobject]@{ Label = [string]$(if ($n.PSObject.Properties['label']) { $n.label } else { '' }); Description = [string]$(if ($n.PSObject.Properties['description']) { $n.description } else { '' }) } }
        }
    }
    $cut = { param([string]$t, [int]$words) $w = @($t -split '\s+' | Where-Object { $_ }); if ($w.Count -le $words) { $w -join ' ' } else { (($w | Select-Object -First $words) -join ' ') + '...' } }

    # propositions of the representatives, read once per document
    $docClaims = @{}
    $getClaim = {
        param($docId, $claimId)
        if (-not $docClaims.ContainsKey($docId)) {
            $cur = Join-Path (Join-Path $StoreRoot $docId) 'current.json'
            $m = @{}
            if (Test-Path -LiteralPath $cur) {
                $rid = [string](([System.IO.File]::ReadAllText($cur) | ConvertFrom-Json).run_id)
                $cp = Join-Path (Join-Path (Join-Path (Join-Path $StoreRoot $docId) 'runs') $rid) 'claims.jsonl'
                if (Test-Path -LiteralPath $cp) { foreach ($ln in [System.IO.File]::ReadLines($cp)) { if ($ln.Trim()) { $o = $ln | ConvertFrom-Json; $m[[string]$o.claim_id] = [string]$o.proposition } } }
            }
            $docClaims[$docId] = $m
        }
        if ($docClaims[$docId].ContainsKey($claimId)) { $docClaims[$docId][$claimId] } else { $null }
    }

    $plan = foreach ($c in $clusters) {
        $reps = @($c.reps)
        $lines = [System.Collections.Generic.List[string]]::new(); $i = 0; $claimIds = @()
        foreach ($r in $reps) {
            $i++
            $txt = & $getClaim ([string]$r.doc_id) ([string]$r.claim_id)
            if (-not $txt) { & $fail 'Load a representative claim' "Claim $($r.claim_id) of cluster $($c.cluster_id) is not in the store." @('Check -StoreRoot is the store the clusters were built from') }
            $lines.Add("$i. $txt [document: $($r.doc_id)]"); $claimIds += [string]$r.claim_id
        }
        $near = @($reps | Sort-Object { -[double]$_.best_node_sim } | ForEach-Object { [pscustomobject]@{ Id = [string]$_.best_node; Sim = [double]$_.best_node_sim } } | Group-Object Id | ForEach-Object { $_.Group | Select-Object -First 1 } | Sort-Object { -$_.Sim } | Select-Object -First 3)
        $nodeLines = foreach ($n in $near) {
            $info = if ($nodeInfo.ContainsKey($n.Id)) { $nodeInfo[$n.Id] } else { [pscustomobject]@{ Label = ''; Description = '' } }
            '{0} {1}: {2} (similarity {3})' -f $n.Id, $info.Label, (& $cut $info.Description 60), $n.Sim.ToString('0.00', [System.Globalization.CultureInfo]::InvariantCulture)
        }
        $user = "Claims (each from a different document unless noted):`n" + ($lines -join "`n") + "`n`nExisting positions most similar to these claims (you may name one in covered_by):`n" + ($nodeLines -join "`n")
        [pscustomobject]@{ Cluster = $c; ClaimIds = $claimIds; Docs = @($reps | ForEach-Object { [string]$_.doc_id }); NodeIds = @($near | ForEach-Object { $_.Id }); User = $user }
    }
    $pricing = (Get-AICostPricing).Pricing
    $price = if ($pricing.ContainsKey($Model)) { $pricing[$Model] } else { $null }
    if (-not $price) { & $fail 'Price the run' "Model $Model has no price in ai-models.json, so the cap cannot be enforced." @('Use a priced model') }
    $perM = { param($row, $name) if ($row -is [System.Collections.IDictionary]) { [double]$row[$name] } else { [double]$row.PSObject.Properties[$name].Value } }
    $inRate = (& $perM $price 'inputPer1M') * (Get-AIInputPriceFactor -Row $price); $outRate = & $perM $price 'outputPer1M'
    $estIn = [int](($plan | ForEach-Object { ($system.Length + $_.User.Length) / 4 } | Measure-Object -Sum).Sum)
    $summary = [pscustomobject]@{ Clusters = @($plan).Count; ClusterIds = @($plan | ForEach-Object { $_.Cluster.cluster_id }); Model = $Model; PromptName = $PromptName; PromptSha256 = $promptSha; EstimatedInputTokens = $estIn
        EstimatedCostUsd = [Math]::Round($estIn * $inRate / 1e6 + @($plan).Count * 400 * $outRate / 1e6, 4); CapUsd = $CapUsd; Applied = [bool]$Apply; Calls = 0; MeasuredCostUsd = 0.0; Proposals = 0; Covered = 0; NoConcept = 0; Invalid = 0; Stopped = '' }
    if (-not $Apply) { return $summary }

    New-Item -ItemType Directory -Force -Path $OutDir, (Join-Path $OutDir 'raw') | Out-Null
    $outFile = Join-Path $OutDir 'proposals.jsonl'
    $done = @{}
    if ($RetryInvalid -and (Test-Path -LiteralPath $outFile)) {
        $keep = [System.Collections.Generic.List[string]]::new(); $moved = [System.Collections.Generic.List[string]]::new()
        foreach ($ln in [System.IO.File]::ReadLines($outFile)) { if (-not $ln.Trim()) { continue }; if ((($ln | ConvertFrom-Json).status) -eq 'ok') { $keep.Add($ln) } else { $moved.Add($ln) } }
        if ($moved.Count -gt 0) {
            [System.IO.File]::AppendAllText((Join-Path $OutDir 'proposals.invalid.jsonl'), (($moved -join "`n") + "`n"), [System.Text.UTF8Encoding]::new($false))   # sink-guard-allow: writes the run output directory (-OutDir: proposals, raw answers, cost), not a data-repo file
            [System.IO.File]::WriteAllText($outFile, $(if ($keep.Count) { ($keep -join "`n") + "`n" } else { '' }), [System.Text.UTF8Encoding]::new($false))   # sink-guard-allow: writes the run output directory (-OutDir: proposals, raw answers, cost), not a data-repo file
        }
    }
    if (Test-Path -LiteralPath $outFile) { foreach ($ln in [System.IO.File]::ReadLines($outFile)) { if ($ln.Trim()) { $done[[string](($ln | ConvertFrom-Json).cluster_id)] = $true } } }
    $total = 0.0
    $costFile = Join-Path $OutDir 'cost.json'
    if (Test-Path -LiteralPath $costFile) { $total = [double](([System.IO.File]::ReadAllText($costFile) | ConvertFrom-Json).usd) }
    $call = if ($Caller) { $Caller } else { { param($Prompt, $System, $Model, $Schema) Invoke-ClaimModelCall -Prompt $Prompt -System $System -Model $Model -Schema $Schema -MaxTokens $MaxTokens } }
    foreach ($p in $plan) {
        $cid = [string]$p.Cluster.cluster_id
        if ($done.ContainsKey($cid)) { continue }
        if ($total -ge $CapUsd) { $summary.Stopped = "cap: measured cost $([Math]::Round($total, 4)) reached the $CapUsd cap before $cid"; Write-Warning "Invoke-ConceptProposalRun: $($summary.Stopped)"; break }
        $answer = $null; $reason = 'no attempt'; $usageIn = 0; $usageOut = 0; $callCost = 0.0; $attempt = 0; $raw = ''
        while ($attempt -lt 2) {
            $attempt++
            $r = & $call $p.User $system $Model $schema
            $summary.Calls++
            $raw = [string]$r.Text
            [System.IO.File]::WriteAllText((Join-Path (Join-Path $OutDir 'raw') "$cid.$attempt.txt"), $raw, [System.Text.UTF8Encoding]::new($false))   # sink-guard-allow: writes the run output directory (-OutDir: proposals, raw answers, cost), not a data-repo file
            $u = if ($r -is [System.Collections.IDictionary]) { $r['Usage'] } else { $r.PSObject.Properties['Usage'].Value }
            $ti = 0; $to = 0
            if ($u) { foreach ($pn in 'InputTokens') { if ($u.PSObject.Properties[$pn]) { $ti = [int]$u.$pn } }; foreach ($pn in 'OutputTokens') { if ($u.PSObject.Properties[$pn]) { $to = [int]$u.$pn } } }
            $usageIn += $ti; $usageOut += $to
            # t/3916: an Azure reply is priced by the model that answered.
            $served = if ($r -is [System.Collections.IDictionary]) { [string]$r['ReportedModel'] } elseif ($r.PSObject.Properties['ReportedModel']) { [string]$r.ReportedModel } else { '' }
            $o = Get-AIServedPriceOverride -Model $Model -Served $served
            $thisCost = if ($o) { ($ti * $o.InputPer1M + $to * $o.OutputPer1M) / 1e6 } else { ($ti * $inRate + $to * $outRate) / 1e6 }
            $callCost += $thisCost; $total += $thisCost
            $parsed = ConvertFrom-ClaimModelJson -Text $raw
            $reason = Test-ConceptProposalAnswer -Answer $parsed -ClaimCount @($p.ClaimIds).Count -ListedNodeIds $p.NodeIds
            if (-not $reason) { $answer = $parsed; break }
            if ($total -ge $CapUsd) { break }
        }
        $row = [ordered]@{ cluster_id = $cid; cluster_size = [int]$p.Cluster.size; doc_count = [int]$p.Cluster.doc_count; representative_claim_ids = @($p.ClaimIds); representative_docs = @($p.Docs); listed_node_ids = @($p.NodeIds)
            status = $(if ($answer) { 'ok' } else { 'invalid' }); invalid_reason = $(if ($answer) { $null } else { $reason }); attempts = $attempt
            answer = $answer; cited_claim_ids = @(if ($answer) { @($answer.cites) | ForEach-Object { $p.ClaimIds[[int]$_ - 1] } })
            embedding_model = [string]$cl.embedding_model; threshold_best_node = [double]$cl.threshold_best_node; tau = [double]$cl.tau; model = $Model; prompt_name = $PromptName; prompt_sha256 = $promptSha
            input_tokens = $usageIn; output_tokens = $usageOut; cost_usd = [Math]::Round($callCost, 6) }
        [System.IO.File]::AppendAllText($outFile, (($row | ConvertTo-Json -Depth 8 -Compress) + "`n"), [System.Text.UTF8Encoding]::new($false))   # sink-guard-allow: writes the run output directory (-OutDir: proposals, raw answers, cost), not a data-repo file
        [System.IO.File]::WriteAllText($costFile, ([ordered]@{ usd = [Math]::Round($total, 6); model = $Model; cap_usd = $CapUsd; last_cluster = $cid } | ConvertTo-Json), [System.Text.UTF8Encoding]::new($false))   # sink-guard-allow: writes the run output directory (-OutDir: proposals, raw answers, cost), not a data-repo file
        if (-not $answer) { $summary.Invalid++ }
        elseif (-not $answer.shared_concept) { $summary.NoConcept++ }
        elseif ($null -ne $answer.covered_by) { $summary.Covered++ }
        else { $summary.Proposals++ }
    }
    $summary.MeasuredCostUsd = [Math]::Round($total, 6)
    $summary
}
