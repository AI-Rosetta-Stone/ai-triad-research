# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Extracted from Invoke-EdgeDiscovery's per-node (non-batch, non-embedding-first)
# branch (t/3837, cyclomatic complexity 302 -> decomposed). Pure extraction, no
# behavior change: builds one classification prompt per node (optionally
# two-phase screened), then executes sequentially (with checkpointing) or in
# parallel via ForEach-Object -Parallel, reusing Invoke-NodeEdgeDiscovery.
#
# Like Batch mode, Per-Node mode does NOT own the whole run -- it falls through
# to the caller's shared Step 9/10 except on the -DryRun preview path, which
# must exit the cmdlet entirely (signaled via ShouldReturn, same convention as
# Invoke-BatchEdgeDiscovery).
#
# Note (t/3837#7): the parallel path does not update $EvaluatedPairs -- this is
# dead code in the original, not a bug introduced here. $EvaluatedPairs is only
# read earlier in this same function (candidate pre-filtering) and persisted
# across RUNS via the discovery log file, not via in-memory state carried out
# of a parallel run. Preserved verbatim; not "fixed" as part of this refactor.
#
# t/2685: the one function is split into the helpers below (each at cyclomatic complexity 10 or less), behaviour
# unchanged. The sequential and parallel paths keep their own edge rules (they differ: the parallel merge is quieter),
# so each has its own helpers. The run's counters live in one $Run object the helpers update.

function Invoke-PerNodeEdgeDiscovery {
    <#
    .SYNOPSIS
        Per-node edge discovery: one classification call per node, sequential or parallel.
    .DESCRIPTION
        See Invoke-EdgeDiscovery (default mode, i.e. neither -EmbeddingFirst nor
        -BatchSize). Factored out verbatim (t/3837) -- no logic change from the
        inline version it replaced.
    .OUTPUTS
        [PSCustomObject] with ShouldReturn (bool -- true only for the -DryRun
        preview path, meaning the caller must `return` immediately), plus
        TotalProcessed, TotalEdges, TotalFailed, NewEdgeTypes, and
        MissingRationaleCount for the caller to carry into Step 9/10.
    #>
    [CmdletBinding(SupportsShouldProcess)]
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.Generic.List[PSObject]]$NodesToProcess,
        [Parameter(Mandatory)][AllowEmptyCollection()][hashtable]$NodePovMap,
        [Parameter(Mandatory)][AllowEmptyCollection()][hashtable]$Embeddings,
        [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.Generic.List[PSObject]]$AllNodes,
        [Parameter(Mandatory)][int]$TopKCandidates,
        [Parameter(Mandatory)][int]$MinPerOtherPov,
        [Parameter(Mandatory)][double]$MinSimilarity,
        [Parameter(Mandatory)][bool]$Force,
        [Parameter(Mandatory)][bool]$TwoPhase,
        [Parameter(Mandatory)][bool]$DryRun,
        [Parameter(Mandatory)][AllowEmptyString()][string]$ScreenPrompt,
        [Parameter(Mandatory)][AllowEmptyString()][string]$ScreenModel,
        [Parameter(Mandatory)][AllowEmptyCollection()][hashtable]$ScreenSchema,
        [Parameter(Mandatory)][AllowEmptyString()][string]$ScreenKey,
        [Parameter(Mandatory)][string]$SystemPrompt,
        [Parameter(Mandatory)][string]$SchemaPrompt,
        [Parameter(Mandatory)][AllowEmptyCollection()][hashtable]$EdgeSchema,
        [Parameter(Mandatory)][int]$MaxConcurrent,
        [Parameter(Mandatory)][string]$Model,
        [Parameter(Mandatory)][AllowEmptyString()][string]$ResolvedKey,
        [Parameter(Mandatory)][double]$Temperature,
        [Parameter(Mandatory)][int]$CheckpointEvery,
        [Parameter(Mandatory)][string]$EdgesPath,
        [Parameter(Mandatory)][string]$ModuleRoot,

        # Mutated reference-type state shared with the caller.
        [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.Generic.HashSet[string]]$EvaluatedPairs,
        [Parameter(Mandatory)][PSObject]$EdgesData,
        [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.Generic.List[PSObject]]$EdgesList,
        [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.Generic.HashSet[string]]$ExistingEdgeKeys,
        [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.Generic.List[PSObject]]$DiscLogEntries
    )

    $Run = [PSCustomObject]@{
        MissingRationaleCount = 0
        TotalProcessed        = 0
        TotalEdges            = 0
        TotalFailed           = 0
        NewEdgeTypes          = $null
    }

    Write-Step 'Building per-node prompts'

    $NodePrompts = @{}   # node ID → full prompt string
    $NodeCandidateIds = @{}   # node ID → [string[]] candidate IDs (for evaluated_pairs tracking)
    $AllNodeArray = $AllNodes.ToArray()

    foreach ($Node in $NodesToProcess) {
        $Built = New-PnNodePrompt -Node $Node -AllNodeArray $AllNodeArray -Bound $PSBoundParameters
        if ($Built.Skip) { continue }

        # ── DryRun: show first node prompt and exit ──
        if ($DryRun) {
            return (Write-PnDryRunPreview -Built $Built -Run $Run -Bound $PSBoundParameters)
        }

        $NodePrompts[$Node.id] = $Built.FullPrompt
        $NodeCandidateIds[$Node.id] = @($Built.Candidates | ForEach-Object { $_.id })
    }

    # ── Step 8: Execute per-node edge discovery ──
    $Run.NewEdgeTypes = [System.Collections.Generic.List[PSObject]]::new()

    $Exec = @{ Run = $Run; NodePrompts = $NodePrompts; NodeCandidateIds = $NodeCandidateIds; Bound = $PSBoundParameters }
    if ($MaxConcurrent -le 1) {
        Invoke-PnSequential @Exec -Cmdlet $PSCmdlet
    } else {
        Invoke-PnParallel @Exec
    }

    return [PSCustomObject]@{
        ShouldReturn           = $false
        TotalProcessed         = $Run.TotalProcessed
        TotalEdges             = $Run.TotalEdges
        TotalFailed            = $Run.TotalFailed
        NewEdgeTypes           = $Run.NewEdgeTypes
        MissingRationaleCount  = $Run.MissingRationaleCount
    }
}

# ── Prompt building ───────────────────────────────────────────────────────────────────────────────────────────────
# Candidates travel between the helpers as an ARRAY property (@(...)): a pipeline that returned nothing must stay
# empty, never become a real $null that a later pipe would iterate once (Quality, #8090). Ids and POV keys are not
# [string]-typed, so a missing POV stays $null ("pov": null in the prompt) as before.

function Get-PnCandidates {
    # The node's candidates: embedding-filtered or every other node, less already-evaluated pairs. Skip = none left.
    param([PSObject]$Node, $AllNodeArray, [System.Collections.IDictionary]$Bound)
    $Embeddings = $Bound.Embeddings; $AllNodes = $Bound.AllNodes; $EvaluatedPairs = $Bound.EvaluatedPairs

    # Filter candidates for this source node
    if ($Embeddings.Count -gt 0) {
        $Candidates = Get-FilteredCandidates `
            -SourceId       $Node.id `
            -Embeddings     $Embeddings `
            -AllNodes       $AllNodeArray `
            -NodePovMap     $Bound.NodePovMap `
            -TopK           $Bound.TopKCandidates `
            -MinPerOtherPov $Bound.MinPerOtherPov `
            -MinSimilarity  $Bound.MinSimilarity
    } else {
        $Candidates = @($AllNodes | Where-Object { $_.id -ne $Node.id })
    }

    # Skip already-evaluated pairs (incremental optimization)
    # Only active when not using -Force (full re-evaluation ignores evaluated pairs)
    if (-not $Bound.Force -and $EvaluatedPairs.Count -gt 0) {
        $PreFilterCount = $Candidates.Count
        $Candidates = @($Candidates | Where-Object {
            $CandId = $_.id
            $PairKey = if ($Node.id -lt $CandId) { "$($Node.id)|$CandId" } else { "$CandId|$($Node.id)" }
            -not $EvaluatedPairs.Contains($PairKey)
        })
        $SkippedCount = $PreFilterCount - $Candidates.Count
        if ($SkippedCount -gt 0) {
            Write-Verbose "$($Node.id): skipped $SkippedCount already-evaluated candidates ($($Candidates.Count) remaining)"
        }
        # If all candidates were already evaluated, skip this node entirely
        if ($Candidates.Count -eq 0) {
            Write-Verbose "$($Node.id): all candidates already evaluated — skipping"
            return [PSCustomObject]@{ Skip = $true; Candidates = @($Candidates) }
        }
    }
    # NoResult: the embedding filter returned nothing at all (not even an empty array), which the screen must see as is.
    [PSCustomObject]@{ Skip = $false; Candidates = @($Candidates); NoResult = ($null -eq $Candidates) }
}

function Invoke-PnScreen {
    # Two-phase screen: the cheap model narrows the candidates. Skip = the screen left none; a failed screen keeps them all.
    param([PSObject]$Node, $Candidates, [System.Collections.IDictionary]$Bound, [bool]$NoResult)
    $NodePovMap = $Bound.NodePovMap; $ScreenPrompt = $Bound.ScreenPrompt
    # Before t/2685 the screen read the filter's own empty result: it pipes zero times and, under StrictMode, has no Count,
    # so a screen that names candidates for it fails inside the try below and the node is classified anyway (Quality, #8090).
    if ($NoResult) { $Candidates = [System.Management.Automation.Internal.AutomationNull]::Value }

    $ScreenCandJson = @($Candidates | ForEach-Object {
        $E = [ordered]@{ id = $_.id; pov = $NodePovMap[$_.id]; label = $_.label }
        if ($_.PSObject.Properties['description']) {
            $D = $_.description; if ($D.Length -gt 120) { $D = $D.Substring(0, 117) + '...' }
            $E['description'] = $D
        }
        $E
    }) | ConvertTo-Json -Depth 3

    $ScreenSourceJson = (@{ id = $Node.id; label = $Node.label; description = if ($Node.PSObject.Properties['description']) { $Node.description } else { '' } }) | ConvertTo-Json -Depth 2

    $ScreenFullPrompt = @"
$ScreenPrompt

--- SOURCE NODE ---
$ScreenSourceJson

--- CANDIDATES ---
$ScreenCandJson
"@

    try {
        # t/1261: route through UsageID registry. -Override preserves
        # the caller's runtime screen model + the inline ScreenSchema.
        $ScreenResult = Invoke-AIByUsage -UsageId 'enrichment.edge-discovery.screen' `
            -Values @{
                screen_prompt   = $ScreenPrompt
                source_json     = $ScreenSourceJson
                candidates_json = $ScreenCandJson
            } `
            -Override @{
                model          = Resolve-AIModelId -Model $Bound.ScreenModel
                responseSchema = $Bound.ScreenSchema
            } `
            -ApiKey $Bound.ScreenKey
        $ScreenText = $ScreenResult.Text -replace '^\s*```json\s*', '' -replace '\s*```\s*$', ''
        $ScreenParsed = $ScreenText | ConvertFrom-Json
        if ($ScreenParsed.PSObject.Properties['related_ids'] -and $ScreenParsed.related_ids.Count -gt 0) {
            $ScreenedIds = [System.Collections.Generic.HashSet[string]]::new([string[]]@($ScreenParsed.related_ids))
            $PreScreenCount = $Candidates.Count
            $Candidates = @($Candidates | Where-Object { $ScreenedIds.Contains($_.id) })
            Write-Verbose "$($Node.id): screen passed $($Candidates.Count)/$PreScreenCount candidates"
            if ($Candidates.Count -eq 0) {
                Write-Verbose "$($Node.id): screen returned 0 candidates — skipping full classification"
                return [PSCustomObject]@{ Skip = $true; Candidates = @($Candidates) }
            }
        }
    } catch {
        Write-Warn "$($Node.id): screen failed ($($_.Exception.Message)) — proceeding with full candidate list"
    }
    [PSCustomObject]@{ Skip = $false; Candidates = @($Candidates) }
}

function ConvertTo-PnCandidateJson {
    param($Candidates, [hashtable]$NodePovMap)
    # Build compact candidate JSON
    $CandidateList = foreach ($Cand in $Candidates) {
        $Entry = [ordered]@{
            id    = $Cand.id
            pov   = $NodePovMap[$Cand.id]
            label = $Cand.label
        }
        if ($Cand.PSObject.Properties['category'])    { $Entry['category']    = $Cand.category }
        if ($Cand.PSObject.Properties['description']) {
            $Desc = $Cand.description
            if ($Desc.Length -gt 200) { $Desc = $Desc.Substring(0, 197) + '...' }
            $Entry['description'] = $Desc
        }
        $Entry
    }
    $CandidateList | ConvertTo-Json -Depth 5
}

function ConvertTo-PnSourceJson {
    param([PSObject]$Node, $PovKey)
    # Build source node context (full detail)
    $SourceContext = [ordered]@{
        id          = $Node.id
        pov         = $PovKey
        label       = $Node.label
    }
    if ($Node.PSObject.Properties['description']) { $SourceContext['description'] = $Node.description }
    if ($Node.PSObject.Properties['category'])         { $SourceContext['category']        = $Node.category }
    if ($PovKey -eq 'situations' -and $Node.PSObject.Properties['interpretations']) {
        $SourceContext['interpretations'] = $Node.interpretations
    }
    if ($Node.PSObject.Properties['graph_attributes']) { $SourceContext['graph_attributes'] = $Node.graph_attributes }

    $SourceContext | ConvertTo-Json -Depth 10
}

function New-PnNodePrompt {
    # One node's classification prompt and its candidates. Skip = the node is left out (no candidate left).
    param([PSObject]$Node, $AllNodeArray, [System.Collections.IDictionary]$Bound)
    $PovKey = $Bound.NodePovMap[$Node.id]
    $SystemPrompt = $Bound.SystemPrompt; $SchemaPrompt = $Bound.SchemaPrompt

    $Picked = Get-PnCandidates -Node $Node -AllNodeArray $AllNodeArray -Bound $Bound
    if ($Picked.Skip) { return $Picked }
    $Candidates = $Picked.Candidates

    # Two-phase screen: use cheap model to filter candidates before full classification
    if ($Bound.TwoPhase -and -not $Bound.DryRun) {
        $Screened = Invoke-PnScreen -Node $Node -Candidates $Candidates -Bound $Bound -NoResult $Picked.NoResult
        if ($Screened.Skip) { return $Screened }
        $Candidates = $Screened.Candidates
    }

    $CandidateJson = ConvertTo-PnCandidateJson -Candidates $Candidates -NodePovMap $Bound.NodePovMap
    $SourceJson = ConvertTo-PnSourceJson -Node $Node -PovKey $PovKey

    $FullPrompt = @"
$SystemPrompt

--- SOURCE NODE ---
$SourceJson

--- CANDIDATE NODES ---
$CandidateJson

$SchemaPrompt
"@
    [PSCustomObject]@{ Skip = $false; Candidates = @($Candidates); CandidateJson = $CandidateJson; SourceJson = $SourceJson; FullPrompt = $FullPrompt }
}

function Write-PnDryRunPreview {
    # The -DryRun preview of the first node's prompt, and the result that tells the caller to return.
    param([PSObject]$Built, [PSObject]$Run, [System.Collections.IDictionary]$Bound)
    $SystemPrompt = $Bound.SystemPrompt; $SourceJson = $Built.SourceJson; $Candidates = $Built.Candidates
    $CandidateJson = $Built.CandidateJson; $FullPrompt = $Built.FullPrompt
    $AllNodes = $Bound.AllNodes; $NodesToProcess = $Bound.NodesToProcess

    Write-Host ''
    Write-Host '=== PROMPT PREVIEW (first node) ===' -ForegroundColor Cyan
    Write-Host ''
    $Lines = $SystemPrompt -split "`n"
    if ($Lines.Count -gt 15) {
        Write-Host ($Lines[0..14] -join "`n") -ForegroundColor DarkGray
        Write-Host "  ... ($($Lines.Count) total lines)" -ForegroundColor DarkGray
    } else {
        Write-Host $SystemPrompt -ForegroundColor DarkGray
    }
    Write-Host ''
    Write-Host '--- SOURCE NODE ---' -ForegroundColor Yellow
    Write-Host $SourceJson -ForegroundColor White
    Write-Host ''
    Write-Host '--- CANDIDATE NODES ---' -ForegroundColor Yellow
    $CandCount = @($Candidates).Count
    Write-Host "($CandCount candidates, ~$($CandidateJson.Length) chars)" -ForegroundColor DarkGray
    if ($Bound.Embeddings.Count -gt 0) {
        Write-Host "  (filtered from $($AllNodes.Count) using embeddings)" -ForegroundColor DarkGray
    }
    Write-Host ''
    Write-Host "Total prompt length: ~$($FullPrompt.Length) chars (~$([Math]::Round($FullPrompt.Length / 4)) tokens est.)" -ForegroundColor Cyan
    Write-Host "Nodes to process: $($NodesToProcess.Count)" -ForegroundColor Cyan
    return [PSCustomObject]@{
        ShouldReturn           = $true
        TotalProcessed         = 0
        TotalEdges             = 0
        TotalFailed            = 0
        NewEdgeTypes           = [System.Collections.Generic.List[PSObject]]::new()
        MissingRationaleCount  = $Run.MissingRationaleCount
    }
}

# ── Sequential path ───────────────────────────────────────────────────────────────────────────────────────────────

function Invoke-PnSequential {
    param([PSObject]$Run, [hashtable]$NodePrompts, [hashtable]$NodeCandidateIds, [System.Collections.IDictionary]$Bound, $Cmdlet)
    $NodesToProcess = $Bound.NodesToProcess; $EdgesPath = $Bound.EdgesPath; $CheckpointEvery = $Bound.CheckpointEvery

    # Shared save-checkpoint logic (called in sequential mode)
    $SaveCheckpoint = {
        param([string]$Path, [PSObject]$Data, [System.Collections.Generic.List[PSObject]]$List)
        $Data.edges         = $List.ToArray()
        $Data.last_modified = (Get-Date).ToString('yyyy-MM-dd')
        Write-EdgesFile -EdgesData $Data -Path $Path
        Write-Info "Checkpoint saved ($($List.Count) edges)"
    }

    # ── Sequential path (with checkpointing) ──
    $NodeNum = 0
    foreach ($Node in $NodesToProcess) {
        # t/2694: a node the build loop skipped (all candidates evaluated, or the screen left none) has no prompt; calling discovery for it threw out of the run.
        if (-not $NodePrompts.ContainsKey($Node.id)) { continue }
        $NodeNum++
        $Done = Invoke-PnSequentialNode -Node $Node -NodeNum $NodeNum -Run $Run -NodePrompts $NodePrompts -NodeCandidateIds $NodeCandidateIds -Bound $Bound
        if (-not $Done) { continue }

        $TotalProcessed = $Run.TotalProcessed
        # Checkpoint
        if ($CheckpointEvery -gt 0 -and $TotalProcessed % $CheckpointEvery -eq 0) {
            if ($Cmdlet.ShouldProcess($EdgesPath, "Write checkpoint after $TotalProcessed nodes")) {
                try {
                    & $SaveCheckpoint $EdgesPath $Bound.EdgesData $Bound.EdgesList
                } catch {
                    Write-Warn "Checkpoint write failed: $($_.Exception.Message)"
                }
            }
        }
    }
}

function Invoke-PnSequentialNode {
    # One node, sequential: discover, keep the valid edges, log it, mark its pairs evaluated. $false when the call failed.
    param([PSObject]$Node, [int]$NodeNum, [PSObject]$Run, [hashtable]$NodePrompts, [hashtable]$NodeCandidateIds, [System.Collections.IDictionary]$Bound)
    $NodesToProcess = $Bound.NodesToProcess; $Model = $Bound.Model
    $PovKey = $Bound.NodePovMap[$Node.id]
    Write-Step "[$NodeNum/$($NodesToProcess.Count)] $($Node.id) ($PovKey)"

    $Disc = Invoke-NodeEdgeDiscovery `
        -Node            $Node `
        -FullPrompt      $NodePrompts[$Node.id] `
        -Model           $Model `
        -ApiKey          $Bound.ResolvedKey `
        -Temperature     $Bound.Temperature `
        -ResponseSchema  $Bound.EdgeSchema

    # ── Process result ──
    if ($Disc.Error) {
        Write-Fail "$($Disc.NodeId): $($Disc.Error)"
        $Run.TotalFailed++
        return $false
    }

    Write-Info "$($Disc.NodeId): API response in $($Disc.ElapsedSec)s"

    $NodeEdgeCount = 0
    foreach ($Edge in @($Disc.RawEdges)) {
        if (Add-PnSequentialEdge -Edge $Edge -Disc $Disc -Run $Run -Bound $Bound) { $NodeEdgeCount++ }
    }

    Add-PnSequentialNewEdgeTypes -Disc $Disc -Run $Run

    Write-OK "$($Disc.NodeId): $NodeEdgeCount edge(s) proposed"

    $CandIds = $NodeCandidateIds[$Disc.NodeId]
    $Bound.DiscLogEntries.Add([PSCustomObject][ordered]@{
        node_id                = $Disc.NodeId
        discovered_at          = (Get-Date).ToString('yyyy-MM-dd')
        model                  = Resolve-AIModelId -Model $Model
        edge_count             = $NodeEdgeCount
        candidates_evaluated   = if ($CandIds) { $CandIds } else { @() }
    })

    Update-PnEvaluatedPairs -NodeId $Disc.NodeId -CandIds $CandIds -EvaluatedPairs $Bound.EvaluatedPairs

    $Run.TotalProcessed++
    $true
}

function Update-PnEvaluatedPairs {
    param($NodeId, $CandIds, [System.Collections.Generic.HashSet[string]]$EvaluatedPairs)
    $Disc = [PSCustomObject]@{ NodeId = $NodeId }
    # Update evaluated_pairs set for subsequent nodes in this run
    if ($CandIds) {
        foreach ($CandId in $CandIds) {
            $PairKey = if ($Disc.NodeId -lt $CandId) { "$($Disc.NodeId)|$CandId" } else { "$CandId|$($Disc.NodeId)" }
            [void]$EvaluatedPairs.Add($PairKey)
        }
    }
}

function Add-PnSequentialNewEdgeTypes {
    param([PSObject]$Disc, [PSObject]$Run)
    foreach ($NewType in @($Disc.NewEdgeTypes)) {
        Write-Info "New edge type proposed: $($NewType.type) — $(if ($NewType.PSObject.Properties['definition']) { $NewType.definition } elseif ($NewType.PSObject.Properties['description']) { $NewType.description } else { '(no definition)' })"
        $Run.NewEdgeTypes.Add($NewType)
    }
}

function Test-PnSequentialEdgeTarget {
    # Sequential: the edge has the three fields and a taxonomy target other than its source (each refusal warns).
    param([PSObject]$Edge, [PSObject]$Disc, [hashtable]$NodePovMap)
    if (-not ($Edge.PSObject.Properties['target'] -and
              $Edge.PSObject.Properties['type']   -and
              $Edge.PSObject.Properties['confidence'])) {
        Write-Warn "$($Disc.NodeId): malformed edge (missing target/type/confidence), skipping"
        return $false
    }
    $Edge.target = ConvertTo-SurvivorNodeId -Id $Edge.target -Context "Edge discovery $($Disc.NodeId)"   # t/4356
    if (-not $NodePovMap.ContainsKey($Edge.target)) {
        Write-Warn "$($Disc.NodeId) → $($Edge.target): target not in taxonomy, skipping"
        return $false
    }
    if ($Edge.target -eq $Disc.NodeId) {
        Write-Warn "$($Disc.NodeId): self-edge skipped"
        return $false
    }
    $true
}

function Resolve-PnSequentialEdge {
    # Sequential: the edge's canonical type, confidence and key, or $null when its type, confidence or a duplicate drops it.
    param([PSObject]$Edge, [PSObject]$Disc, [System.Collections.Generic.HashSet[string]]$ExistingEdgeKeys)
    # t/1093: gate via Resolve-EdgeType — accept, reclassify, or drop
    $Resolved = Resolve-EdgeType -Type $Edge.type
    if ($Resolved.Action -eq 'drop') {
        Write-Warn "$($Disc.NodeId) → $($Edge.target): dropped type='$($Edge.type)' — $($Resolved.Reason)"
        return $null
    }
    $CanonicalType = $Resolved.Type
    if ($Resolved.Action -eq 'reclassify') {
        Write-Verbose "$($Disc.NodeId) → $($Edge.target): reclassified — $($Resolved.Reason)"
    }
    $Confidence = [double]$Edge.confidence
    if ($Confidence -lt 0.5) {
        Write-Warn "$($Disc.NodeId) → $($Edge.target): confidence $Confidence < 0.5, skipping"
        return $null
    }
    $EdgeKey = "$($Disc.NodeId)|$CanonicalType|$($Edge.target)"
    if ($ExistingEdgeKeys.Contains($EdgeKey)) {
        if ($Resolved.Action -eq 'reclassify') {
            Write-Verbose "$($Disc.NodeId) → $($Edge.target): dedup drop ($CanonicalType already exists)"
        } else {
            Write-Info "$($Disc.NodeId) → $($Edge.target) ($CanonicalType): already exists, skipping"
        }
        return $null
    }
    [PSCustomObject]@{ CanonicalType = $CanonicalType; Confidence = $Confidence; EdgeKey = $EdgeKey }
}

function Add-PnSequentialEdge {
    # Sequential: one raw edge, validated and added to the edge list. $true when it was added.
    param([PSObject]$Edge, [PSObject]$Disc, [PSObject]$Run, [System.Collections.IDictionary]$Bound)
    if (-not (Test-PnSequentialEdgeTarget -Edge $Edge -Disc $Disc -NodePovMap $Bound.NodePovMap)) { return $false }
    $Ok = Resolve-PnSequentialEdge -Edge $Edge -Disc $Disc -ExistingEdgeKeys $Bound.ExistingEdgeKeys
    if (-not $Ok) { return $false }
    $CanonicalType = $Ok.CanonicalType; $Confidence = $Ok.Confidence; $EdgeKey = $Ok.EdgeKey; $Model = $Bound.Model

    if ($Edge.PSObject.Properties['bidirectional']) { $Bidir = [bool]$Edge.bidirectional } else { $Bidir = $false }
    if ($Edge.PSObject.Properties['rationale'])    { $Rationale = $Edge.rationale }           else { $Rationale = '' }
    if ([string]::IsNullOrWhiteSpace($Rationale)) { $Run.MissingRationaleCount++ }
    $EdgeObj  = [ordered]@{
        source        = $Disc.NodeId
        target        = $Edge.target
        type          = $CanonicalType
        bidirectional = $Bidir
        confidence    = $Confidence
        rationale     = $Rationale
        status        = 'proposed'
        discovered_at = (Get-Date).ToString('yyyy-MM-dd')
        model         = Resolve-AIModelId -Model $Model
    }
    Add-PnSequentialEdgeExtras -Edge $Edge -EdgeObj $EdgeObj -Rationale $Rationale

    $Bound.EdgesList.Add([PSCustomObject]$EdgeObj)
    [void]$Bound.ExistingEdgeKeys.Add($EdgeKey)
    if ($Bidir) { [void]$Bound.ExistingEdgeKeys.Add("$($Edge.target)|$($Edge.type)|$($Disc.NodeId)") }
    $Run.TotalEdges++
    $true
}

function Add-PnSequentialEdgeExtras {
    # Sequential: the optional fields of a new edge (weight in [0,1], strength, notes) and its rationale provenance.
    param([PSObject]$Edge, [System.Collections.Specialized.OrderedDictionary]$EdgeObj, $Rationale)
    if ($Edge.PSObject.Properties['weight'] -and $null -ne $Edge.weight) {
        $W = [double]$Edge.weight
        if ($W -ge 0.0 -and $W -le 1.0) { $EdgeObj['weight'] = $W }
    }
    if ($Edge.PSObject.Properties['strength'] -and $Edge.strength) { $EdgeObj['strength'] = $Edge.strength }
    if ($Edge.PSObject.Properties['notes']    -and $Edge.notes)    { $EdgeObj['notes']    = $Edge.notes    }
    # t/2944 write-together invariant: stamp provenance iff a non-empty rationale is set —
    # never emit rationale_source:null where the rationale is absent (absent != null contract,
    # e/120#88/#91). LLM discovery path -> 'discovery' (edge-rationale-source-marker.md).
    if (-not [string]::IsNullOrWhiteSpace([string]$Rationale)) { $EdgeObj['rationale_source'] = 'discovery' }
}

# ── Parallel path ─────────────────────────────────────────────────────────────────────────────────────────────────

function Invoke-PnParallel {
    param([PSObject]$Run, [hashtable]$NodePrompts, [hashtable]$NodeCandidateIds, [System.Collections.IDictionary]$Bound)
    $MaxConcurrent = $Bound.MaxConcurrent; $NodesToProcess = $Bound.NodesToProcess
    $Model = $Bound.Model; $ResolvedKey = $Bound.ResolvedKey; $Temperature = $Bound.Temperature; $EdgeSchema = $Bound.EdgeSchema

    # ── Parallel path ──
    Write-Info "Running $MaxConcurrent parallel workers"

    $DiscFnBody   = (Get-Command Invoke-NodeEdgeDiscovery).ScriptBlock.ToString()
    $AIEnrichPath = Join-Path (Join-Path $Bound.ModuleRoot '..') 'AIEnrich.psm1'
    $ParallelBag  = [System.Collections.Concurrent.ConcurrentBag[object]]::new()
    $CallLogPath  = Get-AICallLogPath

    # t/2694: only nodes that got a prompt; the build loop skipped the rest.
    @($NodesToProcess | Where-Object { $NodePrompts.ContainsKey($_.id) }) | ForEach-Object -Parallel {
        Import-Module $using:AIEnrichPath -Force
        # t/2095: this runspace's AIEnrich has no default call-log destination, so register the AI pack's log file (resolved by the caller) before any call.
        $WorkerLogPath = $using:CallLogPath
        Set-AIDefaultCallLogger -Logger { param($RetryCount, $Status, $Context) Write-AIEnrichCallLogFromContext -RetryCount $RetryCount -Status $Status -Context $Context -Path $WorkerLogPath }.GetNewClosure()
        . ([scriptblock]::Create("function Invoke-NodeEdgeDiscovery {$using:DiscFnBody}"))

        $Prompts = $using:NodePrompts
        $Disc = Invoke-NodeEdgeDiscovery `
            -Node            $_ `
            -FullPrompt      $Prompts[$_.id] `
            -Model           $using:Model `
            -ApiKey          $using:ResolvedKey `
            -Temperature     $using:Temperature `
            -ResponseSchema  $using:EdgeSchema

        [void]($using:ParallelBag).Add($Disc)

    } -ThrottleLimit $MaxConcurrent

    # ── Merge parallel results ──
    Write-Step 'Merging parallel results'

    foreach ($Disc in $ParallelBag) {
        Invoke-PnParallelMerge -Disc $Disc -Run $Run -NodeCandidateIds $NodeCandidateIds -Bound $Bound
    }
}

function Invoke-PnParallelMerge {
    # One parallel result: keep the valid edges and log the node (a failed call only counts as failed).
    param([PSObject]$Disc, [PSObject]$Run, [hashtable]$NodeCandidateIds, [System.Collections.IDictionary]$Bound)
    $Model = $Bound.Model
    if ($Disc.Error) {
        Write-Fail "$($Disc.NodeId): $($Disc.Error)"
        $Run.TotalFailed++
        return
    }

    Write-Info "$($Disc.NodeId): $($Disc.ElapsedSec)s"

    $NodeEdgeCount = 0
    foreach ($Edge in @($Disc.RawEdges)) {
        if (Add-PnParallelEdge -Edge $Edge -Disc $Disc -Run $Run -Bound $Bound) { $NodeEdgeCount++ }
    }

    Add-PnParallelNewEdgeTypes -Disc $Disc -Run $Run

    Write-OK "$($Disc.NodeId): $NodeEdgeCount edge(s)"

    $CandIds2 = $NodeCandidateIds[$Disc.NodeId]
    $Bound.DiscLogEntries.Add([PSCustomObject][ordered]@{
        node_id                = $Disc.NodeId
        discovered_at          = (Get-Date).ToString('yyyy-MM-dd')
        model                  = Resolve-AIModelId -Model $Model
        edge_count             = $NodeEdgeCount
        candidates_evaluated   = if ($CandIds2) { $CandIds2 } else { @() }
    })

    $Run.TotalProcessed++
}

function Add-PnParallelNewEdgeTypes {
    param([PSObject]$Disc, [PSObject]$Run)
    foreach ($NewType in @($Disc.NewEdgeTypes)) {
        Write-Info "New edge type proposed: $($NewType.type) — $(if ($NewType.PSObject.Properties['definition']) { $NewType.definition } elseif ($NewType.PSObject.Properties['description']) { $NewType.description } else { '(no definition)' })"
        $Run.NewEdgeTypes.Add($NewType)
    }
}

function Test-PnParallelEdgeTarget {
    # Parallel merge: the edge has the three fields and a taxonomy target other than its source (a self-edge is silent).
    param([PSObject]$Edge, [PSObject]$Disc, [hashtable]$NodePovMap)
    if (-not ($Edge.PSObject.Properties['target'] -and
              $Edge.PSObject.Properties['type']   -and
              $Edge.PSObject.Properties['confidence'])) {
        Write-Warn "$($Disc.NodeId): malformed edge, skipping"
        return $false
    }
    $Edge.target = ConvertTo-SurvivorNodeId -Id $Edge.target -Context "Edge discovery $($Disc.NodeId)"   # t/4356
    if (-not $NodePovMap.ContainsKey($Edge.target)) {
        Write-Warn "$($Disc.NodeId) → $($Edge.target): target not in taxonomy, skipping"
        return $false
    }
    if ($Edge.target -eq $Disc.NodeId) { return $false }
    $true
}

function Resolve-PnParallelEdge {
    # Parallel merge: the edge's canonical type, confidence and key, or $null (low confidence and duplicates are silent).
    param([PSObject]$Edge, [PSObject]$Disc, [System.Collections.Generic.HashSet[string]]$ExistingEdgeKeys)
    # t/1093: gate via Resolve-EdgeType — accept, reclassify, or drop
    $Resolved = Resolve-EdgeType -Type $Edge.type
    if ($Resolved.Action -eq 'drop') {
        Write-Warn "$($Disc.NodeId) → $($Edge.target): dropped type='$($Edge.type)' — $($Resolved.Reason)"
        return $null
    }
    $CanonicalType = $Resolved.Type
    if ($Resolved.Action -eq 'reclassify') {
        Write-Verbose "$($Disc.NodeId) → $($Edge.target): reclassified — $($Resolved.Reason)"
    }
    $Confidence = [double]$Edge.confidence
    if ($Confidence -lt 0.5) { return $null }
    $EdgeKey = "$($Disc.NodeId)|$CanonicalType|$($Edge.target)"
    if ($ExistingEdgeKeys.Contains($EdgeKey)) { return $null }
    [PSCustomObject]@{ CanonicalType = $CanonicalType; Confidence = $Confidence; EdgeKey = $EdgeKey }
}

function Add-PnParallelEdge {
    # Parallel merge: one raw edge, validated and added to the edge list. $true when it was added.
    param([PSObject]$Edge, [PSObject]$Disc, [PSObject]$Run, [System.Collections.IDictionary]$Bound)
    if (-not (Test-PnParallelEdgeTarget -Edge $Edge -Disc $Disc -NodePovMap $Bound.NodePovMap)) { return $false }
    $Ok = Resolve-PnParallelEdge -Edge $Edge -Disc $Disc -ExistingEdgeKeys $Bound.ExistingEdgeKeys
    if (-not $Ok) { return $false }
    $CanonicalType = $Ok.CanonicalType; $Confidence = $Ok.Confidence; $EdgeKey = $Ok.EdgeKey; $Model = $Bound.Model

    if ($Edge.PSObject.Properties['bidirectional']) { $Bidir = [bool]$Edge.bidirectional } else { $Bidir = $false }
    if ($Edge.PSObject.Properties['rationale'])    { $Rationale = $Edge.rationale }           else { $Rationale = '' }
    if ([string]::IsNullOrWhiteSpace($Rationale)) { $Run.MissingRationaleCount++ }
    $EdgeObj  = [ordered]@{
        source        = $Disc.NodeId
        target        = $Edge.target
        type          = $CanonicalType
        bidirectional = $Bidir
        confidence    = $Confidence
        rationale     = $Rationale
        status        = 'proposed'
        discovered_at = (Get-Date).ToString('yyyy-MM-dd')
        model         = Resolve-AIModelId -Model $Model
    }
    Add-PnParallelEdgeExtras -Edge $Edge -EdgeObj $EdgeObj -Rationale $Rationale

    $Bound.EdgesList.Add([PSCustomObject]$EdgeObj)
    [void]$Bound.ExistingEdgeKeys.Add($EdgeKey)
    if ($Bidir) { [void]$Bound.ExistingEdgeKeys.Add("$($Edge.target)|$($Edge.type)|$($Disc.NodeId)") }
    $Run.TotalEdges++
    $true
}

function Add-PnParallelEdgeExtras {
    # Parallel merge: the optional fields of a new edge (weight in [0,1], strength, notes) and its rationale provenance.
    param([PSObject]$Edge, [System.Collections.Specialized.OrderedDictionary]$EdgeObj, $Rationale)
    if ($Edge.PSObject.Properties['weight'] -and $null -ne $Edge.weight) {
        $W = [double]$Edge.weight
        if ($W -ge 0.0 -and $W -le 1.0) { $EdgeObj['weight'] = $W }
    }
    if ($Edge.PSObject.Properties['strength'] -and $Edge.strength) { $EdgeObj['strength'] = $Edge.strength }
    if ($Edge.PSObject.Properties['notes']    -and $Edge.notes)    { $EdgeObj['notes']    = $Edge.notes    }
    # t/2944 write-together invariant: stamp provenance iff a non-empty rationale is set —
    # never emit rationale_source:null where the rationale is absent (absent != null contract,
    # e/120#88/#91). LLM discovery path -> 'discovery' (edge-rationale-source-marker.md).
    if (-not [string]::IsNullOrWhiteSpace([string]$Rationale)) { $EdgeObj['rationale_source'] = 'discovery' }
}
