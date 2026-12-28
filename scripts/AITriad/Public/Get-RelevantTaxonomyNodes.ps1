# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-RelevantTaxonomyNodes {
    <#
    .SYNOPSIS
        Returns taxonomy nodes most relevant to a query using embedding similarity.
    .DESCRIPTION
        Loads cached embedding vectors, computes cosine similarity between the query
        and every taxonomy node, and returns the top matches. Uses threshold + min-per-BDI
        + max cap selection logic (mirrors Shared Lib's selectRelevantNodes).

        Replaces full-taxonomy injection in the pipeline — at 518 nodes, unfiltered
        injection wastes 15,000+ tokens. This cmdlet typically returns 30-50 relevant
        nodes (~3,000-5,000 tokens).
    .PARAMETER Query
        Text to find relevant nodes for (a chunk, a whole document, a debate topic). A query longer than one
        embedding window (900 chars) is split into windows that together cover all of it (Split-RagQueryWindows,
        t/4468), each embedded, and every node is scored against every window; there is no first-N-chars cut.
        If windowed embedding is unavailable, the old single encode of the first 2000 chars is used, with a WARN.
    .PARAMETER QueryVectors
        Pre-computed window embeddings (one double[] per window), e.g. from one batched embed call over many
        chunks' windows. Takes precedence over -QueryVector and -Query embedding.
    .PARAMETER WindowScoring
        How per-window scores combine when there is more than one window (t/4468, CL t/4468#2 item 2):
        MaxSim (a node's max over windows) or RankFusion (reciprocal-rank fusion of the per-window rankings,
        scale-free, every section contributes). The cosine threshold floor applies to the max-sim score either way.
        With one window both are identical to the single-query behaviour.
    .PARAMETER Threshold
        Cosine similarity floor. Nodes below this are excluded unless needed for
        MinPerCategory guarantee. When -AdaptiveThreshold is set (default), the
        effective threshold is the higher of this floor and the score at the
        TopK-th percentile, adapting to query specificity. Default: 0.20.
    .PARAMETER MaxTotal
        Maximum nodes to return. Default: 50.
    .PARAMETER TopK
        Select the top-K nodes by similarity rank instead of using a fixed threshold.
        Combined with Threshold as a floor — nodes below the floor are excluded even
        if they're in the top K. Default: 40. Set to 0 to disable rank-based selection.
    .PARAMETER MinPerCategory
        Minimum nodes per BDI category (Beliefs, Desires, Intentions). Guarantees
        coverage even if one category has low similarity. Default: 3.
    .PARAMETER POV
        Filter to specific POVs. Default: all.
    .PARAMETER IncludeSituations
        Include situation nodes. Default: true.
    .PARAMETER Format
        Output format: 'objects' (TaxonomyNode[]), 'json' (serialized), 'context'
        (formatted text block for prompt injection). Default: 'objects'.
    .PARAMETER Model
        Deprecated — ignored. Query embedding now uses the same local model
        (all-MiniLM-L6-v2) as the cached taxonomy embeddings.
    .PARAMETER ApiKey
        Deprecated — ignored. No API key required; embeddings are computed locally.
    .PARAMETER CrossEncoderRerank
        After bi-encoder top-K retrieval, re-score the top-$RerankTopN (query, node)
        pairs with a cross-encoder and re-sort by that score. Cross-encoders catch
        vocabulary-collision mismatches the bi-encoder cosine misses (epic t/2285).
        Default OFF. On any failure (Python/model unavailable, subprocess error) the
        pass warns and keeps the bi-encoder ranking — it never throws. When on, each
        reranked node's Score is the cross-encoder sigmoid score (a display 0–1 scale,
        NOT the bi-encoder cosine and NOT cross-comparable with a rerank-off score).
    .PARAMETER RerankTopN
        Number of top bi-encoder candidates to re-rank when -CrossEncoderRerank is
        set. Default: 10. Nodes beyond this keep their bi-encoder order.
    .PARAMETER RerankerModel
        Cross-encoder model for re-ranking. Default: cross-encoder/ms-marco-MiniLM-L6-v2.
    .EXAMPLE
        Get-RelevantTaxonomyNodes -Query "AI regulation and liability frameworks"
    .EXAMPLE
        # Cross-encoder re-ranking of the top-10 bi-encoder candidates
        Get-RelevantTaxonomyNodes -Query $DocText -CrossEncoderRerank
    .EXAMPLE
        Get-RelevantTaxonomyNodes -Query $DocText -MaxTotal 40 -Format context
    .EXAMPLE
        Get-RelevantTaxonomyNodes -Query $DocText -POV accelerationist,safetyist
    .EXAMPLE
        # Chunk-level: use chunk text for per-chunk relevance
        Get-RelevantTaxonomyNodes -Query $ChunkText -MaxTotal 40 -MinPerCategory 2 -Format context
    .EXAMPLE
        # Topic-level: use debate topic + recent transcript for debate context
        Get-RelevantTaxonomyNodes -Query "$DebateTopic. $RecentTranscript" -MaxTotal 30 -Format context
    .EXAMPLE
        # Use more synthetic vectors for broader matching
        Get-RelevantTaxonomyNodes -Query $DocText -SyntheticTopN 5
    .LINK
        Show-AITriadHelp
    .LINK
        Get-Tax
    .LINK
        Get-GraphNode
    .LINK
        Get-TaxonomyHealth
    .LINK
        Compare-Taxonomy
    .LINK
        Test-TaxonomyIntegrity
    .LINK
        Test-OntologyCompliance
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]
        [string]$Query,

        [ValidateRange(0.0, 1.0)]
        [double]$Threshold = 0.20,

        [ValidateRange(1, 600)]
        [int]$MaxTotal = 50,

        [ValidateRange(0, 500)]
        [int]$TopK = 40,

        [ValidateRange(0, 20)]
        [int]$MinPerCategory = 3,

        [ValidateRange(1, 10)]
        [int]$SyntheticTopN = 3,

        [ValidateSet([AITriadCampSituationsOrEmptyValues])]
        [string[]]$POV = @(),

        [switch]$IncludeSituations = $true,

        [ValidateSet('objects', 'json', 'context')]
        [string]$Format = 'objects',

        [ValidateScript({ Test-AIModelId $_ })]
        [ArgumentCompleter({ param($cmd, $param, $word) $script:ValidModelIds | Where-Object { $_ -like "$word*" } })]
        [string]$Model = '',
        [string]$ApiKey = '',

        # Pre-computed query embedding. When supplied (e.g. callers that batch
        # many chunk queries in one embed subprocess), the per-call encode
        # subprocess is skipped entirely — avoids a ~6s cold model load per call.
        [double[]]$QueryVector = @(),

        # One pre-computed embedding per query window (t/4468); see comment-based help.
        [object[]]$QueryVectors = @(),

        [ValidateSet('MaxSim', 'RankFusion')]
        [string]$WindowScoring = 'RankFusion',

        # Cross-encoder re-ranking (t/2287). Default OFF; see comment-based help.
        [switch]$CrossEncoderRerank,

        [ValidateRange(1, 100)]
        [int]$RerankTopN = 10,

        [string]$RerankerModel = 'cross-encoder/ms-marco-MiniLM-L6-v2'  # model-lint:allow-pin reranker cross-encoder model, not an ai-models.json LLM backend
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'

    # ── Load embeddings (cached in module scope, auto-refreshes if stale) ─────
    Assert-TaxonomyCacheFresh  # invalidates $script:CachedEmbeddings if embeddings.json changed
    Import-RnEmbeddings
    Initialize-RnPillarNodeIds
    Import-RnSyntheticVectors

    # ── Get query embedding ───────────────────────────────────────────────────
    # Use the same local model (all-MiniLM-L6-v2) as the cached taxonomy embeddings.
    # Calls embed_taxonomy.py encode — no API key required, dimensions always match.
    $EmbedScript = Resolve-RnEmbedScript
    if (Get-Command python -ErrorAction SilentlyContinue) { $PythonCmd = 'python' } else { $PythonCmd = 'python3' }

    $WindowSet = Get-RnQueryWindows -Query $Query -QueryVector $QueryVector -QueryVectors $QueryVectors
    $QueryWindows = Limit-RnQueryWindows -QueryWindows $WindowSet.Windows

    # Single encode: a short query (one window), or the fallback above. The old 2000-char cut applies only here.
    if ($Query.Length -gt 2000) { $QueryText = $Query.Substring(0, 2000) } else { $QueryText = $Query }

    if ($QueryWindows.Count -eq 0) { $QueryWindows.Add([double[]](Invoke-RnQueryEncode -QueryText $QueryText -PythonCmd $PythonCmd -EmbedScript $EmbedScript)) }

    # ── Score every node against every query window (t/4468) ──────────────────
    # Same candidate filters and node order as before. Per window the score is the former formula (mean of the
    # top-N synthetic similarities, or the single-vector cosine); windows combine by -WindowScoring. The kernel
    # (RagScoringKernel.ps1) does the arithmetic; if it can't load, the former PowerShell formula scores the first
    # window only, with a WARN (CL t/4468#2 item 4).
    $Cand = Get-RnCandidates -Dim $QueryWindows[0].Count -POV $POV -IncludeSituations ([bool]$IncludeSituations) -SyntheticTopN $SyntheticTopN
    $Scoring = Measure-RnCandidates -Cand $Cand -QueryWindows $QueryWindows -WindowScoring $WindowScoring
    $Scores = $Scoring.Scores

    # ── Selection: adaptive top-K + threshold floor + min-per-BDI + max cap ──
    # Ordered by RankKey: the max-sim score (= Similarity), or the rank-fusion score under -WindowScoring RankFusion
    # with more than one window. The cosine floor always applies to Similarity.
    $Ranked = @($Scores | Sort-Object RankKey -Descending)
    $Above = Select-RnAboveThreshold -Ranked $Ranked -UseFusion $Scoring.UseFusion -Threshold $Threshold -TopK $TopK
    $EffectiveThreshold = $Above.EffectiveThreshold
    $Selected = @(Select-RnNodes -Ranked $Ranked -AboveThreshold $Above.Nodes -MinPerCategory $MinPerCategory -MaxTotal $MaxTotal)

    Write-Verbose "Selected $($Selected.Count) / $($Scores.Count) nodes (floor=$Threshold, effective=$([Math]::Round($EffectiveThreshold, 3)), topK=$TopK, max=$MaxTotal)"

    # Context-rot: RAG filtering metrics (module-scoped for pipeline to capture)
    $script:LastRAGMetrics = New-RnFilteringMetrics -Selected $Selected -Scoring $Scoring -Above $Above -Cand $Cand -Threshold $Threshold -TopK $TopK -WindowSet @{ Scored = $QueryWindows.Count; Skipped = $WindowSet.Skipped }

    $Results = Get-RnNodeData -Selected $Selected

    # ── Optional cross-encoder re-ranking (t/2287) ────────────────────────────
    # After bi-encoder top-K retrieval, re-score the top-$RerankTopN (query, node)
    # pairs with a cross-encoder and re-sort. Catches vocabulary-collision
    # mismatches the bi-encoder misses (epic t/2285). Default OFF. The scoring
    # subprocess is isolated in Invoke-RerankScoring, which NEVER throws and
    # returns $null on any failure — so we degrade to the bi-encoder ranking.
    if ($CrossEncoderRerank -and $Results.Count -gt 0) {
        $Results = Invoke-RnRerank -Results $Results -Query $Query -QueryText $QueryText -RerankTopN $RerankTopN -RerankerModel $RerankerModel
    }

    # ── Format output ─────────────────────────────────────────────────────────
    switch ($Format) {
        'objects' { return $Results.ToArray() }
        'json' { return (ConvertTo-RnJson -Results $Results) }
        'context' { return (ConvertTo-RnContext -Results $Results) }
    }
}

# ── The steps of Get-RelevantTaxonomyNodes (t/3653: split from the one function, behaviour unchanged) ────────────────
# They run under the caller's StrictMode and ErrorActionPreference, and read and fill the module's caches.

function Import-RnEmbeddings {
    if ($script:CachedEmbeddings) { return }
    $EmbPath = Join-Path (Get-TaxonomyDir) 'embeddings.json'
    if (-not (Test-Path $EmbPath)) {
        New-ActionableError -Goal 'load taxonomy embeddings' `
            -Problem "embeddings.json not found at $EmbPath" `
            -Location 'Get-RelevantTaxonomyNodes' `
            -NextSteps @('Run Update-TaxEmbeddings to generate embeddings') -Throw
    }
    Write-Verbose 'Loading embeddings.json (first call or after refresh)...'
    $EmbData = Get-Content -Raw -Path $EmbPath | ConvertFrom-Json
    $script:CachedEmbeddings = @{}
    foreach ($Prop in $EmbData.nodes.PSObject.Properties) {
        $script:CachedEmbeddings[$Prop.Name] = [double[]]@($Prop.Value.vector)
    }
    $script:EmbeddingsTimestamp = (Get-Item $EmbPath).LastWriteTime
    Write-Verbose "Cached $($script:CachedEmbeddings.Count) embedding vectors"
}

function Initialize-RnPillarNodeIds {
    # ── Build pillar-node exclusion set (t/2369, lazy, invalidated with TaxonomyData) ──
    if ($null -ne $script:PillarNodeIds) { return }
    $PillarIds = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($PovVal in $script:TaxonomyData.Values) {
        if (-not $PovVal.PSObject.Properties['nodes']) { continue }
        foreach ($N in @($PovVal.nodes)) {
            if ($N.PSObject.Properties['description'] -and
                $N.description -match '(?i)^\s*a thematic pillar\b') {
                [void]$PillarIds.Add([string]$N.id)
            }
        }
    }
    $script:PillarNodeIds = $PillarIds
    Write-Verbose "Pillar-node exclusion set: $($PillarIds.Count) nodes excluded from candidate scoring"
}

function Import-RnSyntheticVectors {
    # ── Load synthetic multi-vector embeddings (optional, cached) ────────────
    if ($script:CachedSyntheticVectors) { return }
    $SynPath = Join-Path (Get-TaxonomyDir) 'synthetic/synthetic_embeddings.json'
    if (-not (Test-Path $SynPath)) { return }
    Write-Verbose 'Loading synthetic_embeddings.json (first call or after refresh)...'
    $SynData = Get-Content -Raw -Path $SynPath | ConvertFrom-Json
    $script:CachedSyntheticVectors = @{}
    foreach ($Prop in $SynData.nodes.PSObject.Properties) {
        $Vecs = [System.Collections.Generic.List[double[]]]::new()
        foreach ($V in @($Prop.Value.vectors)) {
            $Vecs.Add([double[]]@($V))
        }
        $script:CachedSyntheticVectors[$Prop.Name] = $Vecs
    }
    $script:SyntheticTimestamp = (Get-Item $SynPath).LastWriteTime
    Write-Verbose "Cached synthetic vectors for $($script:CachedSyntheticVectors.Count) nodes"
}

function Resolve-RnEmbedScript {
    $EmbedScript = Join-Path (Join-Path $script:RepoRoot 'scripts') 'embed_taxonomy.py'
    if (-not (Test-Path $EmbedScript)) { $EmbedScript = Join-Path $script:ModuleRoot 'embed_taxonomy.py' }
    if (-not (Test-Path $EmbedScript)) {
        New-ActionableError -Goal 'compute query embedding' `
            -Problem "embed_taxonomy.py not found at $EmbedScript" `
            -Location 'Get-RelevantTaxonomyNodes' `
            -NextSteps @('Verify scripts/embed_taxonomy.py exists in the repo') -Throw
    }
    $EmbedScript
}

# Returns Windows (a List of vectors; empty means the query still needs its single encode) and Skipped.
function Get-RnQueryWindows {
    param([string]$Query, [double[]]$QueryVector, [object[]]$QueryVectors)
    # ── Query windows (t/4468): one embedding per window, covering the whole query ──
    $QueryWindows = [System.Collections.Generic.List[double[]]]::new()
    $WindowsSkipped = 0
    if (@($QueryVectors).Count -gt 0) {
        Add-RnSuppliedWindows -QueryWindows $QueryWindows -QueryVectors $QueryVectors
    }
    elseif ($QueryVector.Count -gt 0) {
        # Caller supplied one pre-computed embedding (batched upstream) — skip the per-call encode subprocess.
        $QueryWindows.Add([double[]]$QueryVector)
    }
    elseif ($Query.Length -gt $script:RagWindowChars) {
        $WindowsSkipped = Add-RnEmbeddedWindows -QueryWindows $QueryWindows -Query $Query
    }
    @{ Windows = $QueryWindows; Skipped = $WindowsSkipped }
}

function Add-RnSuppliedWindows {
    param([System.Collections.Generic.List[double[]]]$QueryWindows, [object[]]$QueryVectors)
    if ($QueryVectors[0] -isnot [System.Array]) {
        # A single-window caller's `-QueryVectors @($oneVec)` gets enumerated by PowerShell's array
        # sub-expression operator into $oneVec's scalar elements, not a 1-element array containing it
        # (the project's "a one-element array unrolls" gotcha). $QueryVectors here holds doubles, not
        # double[] rows; the whole thing IS that one window.
        $QueryWindows.Add([double[]]$QueryVectors)
    }
    else {
        foreach ($V in $QueryVectors) { if ($null -ne $V -and @($V).Count -gt 0) { $QueryWindows.Add([double[]]@($V)) } }
    }
}

# Embeds each window of a long query; returns how many back-matter sections were skipped.
function Add-RnEmbeddedWindows {
    param([System.Collections.Generic.List[double[]]]$QueryWindows, [string]$Query)
    $Split = Split-RagQueryWindows -Text $Query -MaxChars $script:RagWindowChars
    $WindowsSkipped = $Split.SkippedSections
    if ($WindowsSkipped -gt 0) { Write-Verbose "Get-RelevantTaxonomyNodes: skipped $WindowsSkipped back-matter section(s) (references/bibliography/acknowledgements)" }
    $WinTexts = @($Split.Windows)
    if ($WinTexts.Count -gt 0) {
        $WinEmb = Invoke-BatchEmbeddings -Texts $WinTexts
        foreach ($T in $WinTexts) { if ($WinEmb.ContainsKey($T)) { $QueryWindows.Add([double[]]$WinEmb[$T]) } }
    }
    if ($QueryWindows.Count -eq 0) {
        Write-Warning "Get-RelevantTaxonomyNodes: windowed query embedding was unavailable; falling back to one encode of the query's first 2000 of $($Query.Length) chars, so candidates reflect only its opening (t/4468)."
    }
    $WindowsSkipped
}

function Limit-RnQueryWindows {
    param([System.Collections.Generic.List[double[]]]$QueryWindows)
    if ($QueryWindows.Count -gt $script:RagMaxWindows) {
        # Stipulated cap (t/4468#2): sample evenly across the whole query rather than keep only its opening.
        $Total = $QueryWindows.Count
        $Sampled = [System.Collections.Generic.List[double[]]]::new()
        for ($k = 0; $k -lt $script:RagMaxWindows; $k++) { $Sampled.Add($QueryWindows[[int][Math]::Floor($k * $Total / $script:RagMaxWindows)]) }
        $QueryWindows = $Sampled
        Write-Warning "Get-RelevantTaxonomyNodes: the query has $Total windows; scored $($script:RagMaxWindows), sampled evenly across it (cap, t/4468)."
    }
    , $QueryWindows
}

function Invoke-RnQueryEncode {
    param([string]$QueryText, [string]$PythonCmd, [string]$EmbedScript)
    try {
        # Pipe query text via stdin to avoid CLI arg escaping issues with long text.
        # embed_taxonomy.py encode reads from stdin when arg is '-' (default).
        $PrevEAP = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $__EmbSw = [System.Diagnostics.Stopwatch]::StartNew()
            $EmbOutput = $QueryText | & $PythonCmd $EmbedScript encode - 2>$null
            $__EmbSw.Stop()
            Add-StageTiming -Name 'embed.subprocess (RAG query)' -Milliseconds $__EmbSw.Elapsed.TotalMilliseconds
        } finally {
            $ErrorActionPreference = $PrevEAP
        }
        if ($LASTEXITCODE -ne 0) {
            New-ActionableError -Goal 'compute query embedding' `
                -Problem "embed_taxonomy.py encode failed (exit code $LASTEXITCODE)" `
                -Location 'Get-RelevantTaxonomyNodes' `
                -NextSteps @('Check Python is installed', 'Run: pip install sentence-transformers') -Throw
        }
        if (-not $EmbOutput -or "$EmbOutput".Trim().Length -eq 0) {
            New-ActionableError -Goal 'compute query embedding' `
                -Problem "embed_taxonomy.py produced no output" `
                -Location 'Get-RelevantTaxonomyNodes' `
                -NextSteps @('Check Python is installed', 'Run: pip install sentence-transformers') -Throw
        }
        $Parsed = $EmbOutput | ConvertFrom-Json
        $QueryVector = [double[]]($Parsed | ForEach-Object { [double]$_ })
    }
    catch {
        New-ActionableError -Goal 'compute query embedding' `
            -Problem "Local embedding failed: $($_.Exception.Message)" `
            -Location 'Get-RelevantTaxonomyNodes' `
            -NextSteps @('Check Python is installed', 'Run: pip install sentence-transformers') -Throw
    }
    , $QueryVector
}

# The nodes to score, as parallel lists in cache order, and how many of them have synthetic vectors.
# Each step loops over the nodes itself: one function call per node made the command about 20% slower (4,442 nodes).
function Get-RnCandidates {
    param([int]$Dim, [string[]]$POV, [bool]$IncludeSituations, [int]$SyntheticTopN)
    $Cand = @{
        Ids            = [System.Collections.Generic.List[string]]::new()
        Pov            = [System.Collections.Generic.List[string]]::new()
        Cat            = [System.Collections.Generic.List[string]]::new()
        Vecs           = [System.Collections.Generic.List[double[][]]]::new()
        TopN           = [System.Collections.Generic.List[int]]::new()
        Syn            = [System.Collections.Generic.List[bool]]::new()
        SyntheticCount = 0
    }
    $InPov = Select-RnNodesInPov -POV $POV -IncludeSituations $IncludeSituations
    Add-RnCandidateNodes -Cand $Cand -Nodes (Select-RnNodesNotExcluded -Nodes $InPov) -Dim $Dim -SyntheticTopN $SyntheticTopN
    $Cand
}

# The cached node ids that pass the POV filters, each with its POV (an ordered dictionary, id -> POV).
function Select-RnNodesInPov {
    param([string[]]$POV, [bool]$IncludeSituations)
    if ($POV.Count -gt 0) {
        $PovFilter = [System.Collections.Generic.HashSet[string]]::new([string[]]$POV, [System.StringComparer]::OrdinalIgnoreCase)
    }
    else { $PovFilter = $null }

    # '<prefix>-*' -> camp key or 'situations', from the active topic; read once, not per node.
    $PovByGlob = (Get-TopicNodePrefixMap).PovByGlob
    $Nodes = [ordered]@{}
    foreach ($NodeId in $script:CachedEmbeddings.Keys) {
        # POV filtering
        $NodePov = 'unknown'
        foreach ($Glob in $PovByGlob.Keys) { if ($NodeId -like $Glob) { $NodePov = $PovByGlob[$Glob]; break } }

        if ($NodePov -eq 'situations' -and -not $IncludeSituations) { continue }
        if ($PovFilter -and -not $PovFilter.Contains($NodePov)) { continue }
        $Nodes[$NodeId] = $NodePov
    }
    $Nodes
}

function Select-RnNodesNotExcluded {
    param([System.Collections.Specialized.OrderedDictionary]$Nodes)
    $Kept = [ordered]@{}
    foreach ($NodeId in $Nodes.Keys) {
        if ($script:PillarNodeIds -and $script:PillarNodeIds.Contains($NodeId)) { continue }  # t/2369
        # Superseded nodes never compete for a slot (t/4356): skipping them only at the later cache
        # lookup would silently leave fewer than MaxTotal nodes.
        if ($script:TaxonomySupersession -and $script:TaxonomySupersession.SupersededIds.Contains($NodeId)) { continue }
        $Kept[$NodeId] = $Nodes[$NodeId]
    }
    $Kept
}

function Add-RnCandidateNodes {
    param([hashtable]$Cand, [System.Collections.Specialized.OrderedDictionary]$Nodes, [int]$Dim, [int]$SyntheticTopN)
    foreach ($NodeId in $Nodes.Keys) {
        # Mean-of-top-N scoring (synthetic multi-vector) or single-vector fallback
        if ($script:CachedSyntheticVectors -and $script:CachedSyntheticVectors.ContainsKey($NodeId)) {
            $Cand.Vecs.Add([double[][]]$script:CachedSyntheticVectors[$NodeId].ToArray())
            $Cand.TopN.Add($SyntheticTopN); $Cand.Syn.Add($true)
            $Cand.SyntheticCount++
        }
        else {
            $NodeVec = $script:CachedEmbeddings[$NodeId]
            if (@($NodeVec).Count -ne $Dim) { continue }
            $Cand.Vecs.Add([double[][]]@(, [double[]]$NodeVec))
            $Cand.TopN.Add(1); $Cand.Syn.Add($false)
        }

        # Determine BDI category from node ID
        if ($NodeId -match '-beliefs-') { $Category = 'Beliefs' }
        elseif ($NodeId -match '-desires-') { $Category = 'Desires' }
        elseif ($NodeId -match '-intentions-') { $Category = 'Intentions' }
        else { $Category = 'Situations' }
        $Cand.Ids.Add($NodeId); $Cand.Pov.Add($Nodes[$NodeId]); $Cand.Cat.Add($Category)
    }
}

# Scores the candidates: Scores (a List), UseFusion (ranked by rank fusion) and HasKernel.
function Measure-RnCandidates {
    param([hashtable]$Cand, [System.Collections.Generic.List[double[]]]$QueryWindows, [string]$WindowScoring)
    $Scores = [System.Collections.Generic.List[PSObject]]::new()
    $Kernel = Initialize-RagKernelType
    $UseFusion = $false
    $Keep = $null
    if ($Kernel) {
        $Matrix = $Kernel::ScoreMatrix([double[][]]$QueryWindows.ToArray(), [double[][][]]$Cand.Vecs.ToArray(), [int[]]$Cand.TopN.ToArray())
        $NodeScore = $Kernel::MaxOverWindows($Matrix, $Cand.Ids.Count)
        $UseFusion = ($WindowScoring -eq 'RankFusion' -and $QueryWindows.Count -gt 1)
        if ($UseFusion) { $Fused = $Kernel::RankFusion($Matrix, $Cand.Ids.Count, $script:RagRrfK) }
    }
    else {
        $Fallback = Measure-RnFirstWindow -Cand $Cand -QueryVector $QueryWindows[0]
        $NodeScore = $Fallback.NodeScore
        $Keep = $Fallback.Keep
    }

    for ($n = 0; $n -lt $Cand.Ids.Count; $n++) {
        if (-not $Kernel -and -not $Keep[$n]) { continue }
        $Sim = [Math]::Round($NodeScore[$n], 4)
        $Scores.Add([PSCustomObject]@{
            NodeId     = $Cand.Ids[$n]
            POV        = $Cand.Pov[$n]
            Category   = $Cand.Cat[$n]
            Similarity = $Sim
            RankKey    = $(if ($UseFusion) { $Fused[$n] } else { $Sim })
        })
    }
    @{ Scores = $Scores; UseFusion = $UseFusion; HasKernel = [bool]$Kernel }
}

# The PowerShell scorer, for when the kernel can't load: the first window only.
function Measure-RnFirstWindow {
    param([hashtable]$Cand, [double[]]$QueryVector)
    $NodeScore = [double[]]::new($Cand.Ids.Count)
    $Keep = [bool[]]::new($Cand.Ids.Count)
    for ($n = 0; $n -lt $Cand.Ids.Count; $n++) {
        $S1 = Get-RagWindowScoreFallback -QueryVector $QueryVector -NodeVectors $Cand.Vecs[$n] -TopN $Cand.TopN[$n] -Synthetic $Cand.Syn[$n]
        if ($null -ne $S1) { $NodeScore[$n] = $S1; $Keep[$n] = $true }
    }
    @{ NodeScore = $NodeScore; Keep = $Keep }
}

function Select-RnAboveThreshold {
    param([object[]]$Ranked, [bool]$UseFusion, [double]$Threshold, [int]$TopK)
    $EffectiveThreshold = $Threshold
    if ($UseFusion) {
        # Rank fusion is scale-free: take the top-K by fused rank among nodes above the cosine floor.
        $Pool = @($Ranked | Where-Object { $_.Similarity -ge $Threshold })
        if ($TopK -gt 0 -and $Pool.Count -gt $TopK) { $AboveThreshold = @($Pool[0..($TopK - 1)]) } else { $AboveThreshold = $Pool }
    }
    else {
        # Adaptive threshold: use top-K rank to determine effective cutoff
        if ($TopK -gt 0 -and $Ranked.Count -gt $TopK) {
            $KthScore = $Ranked[$TopK - 1].Similarity
            $EffectiveThreshold = [Math]::Max($Threshold, $KthScore)
        }

        $AboveThreshold = @($Ranked | Where-Object { $_.Similarity -ge $EffectiveThreshold })
    }
    @{ Nodes = $AboveThreshold; EffectiveThreshold = $EffectiveThreshold }
}

function Select-RnNodes {
    param([object[]]$Ranked, [object[]]$AboveThreshold, [int]$MinPerCategory, [int]$MaxTotal)
    # Guarantee MinPerCategory (uses raw threshold floor, not adaptive)
    $Selected = [System.Collections.Generic.List[PSObject]]::new()
    $SelectedIds = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)

    foreach ($Cat in @('Beliefs', 'Desires', 'Intentions')) {
        $CatNodes = @($Ranked | Where-Object { $_.Category -eq $Cat })
        $Added = 0
        foreach ($N in $CatNodes) {
            if ($Added -ge $MinPerCategory) { break }
            if ($SelectedIds.Add($N.NodeId)) {
                $Selected.Add($N)
                $Added++
            }
        }
    }

    # Fill remaining slots from above-threshold pool
    foreach ($N in $AboveThreshold) {
        if ($Selected.Count -ge $MaxTotal) { break }
        if ($SelectedIds.Add($N.NodeId)) { $Selected.Add($N) }
    }

    # Sort final selection by similarity descending
    $Selected | Sort-Object RankKey -Descending
}

function New-RnFilteringMetrics {
    param([object[]]$Selected, [hashtable]$Scoring, [hashtable]$Above, [hashtable]$Cand, [double]$Threshold, [int]$TopK, [hashtable]$WindowSet)
    $BelowThresholdForced = @($Selected | Where-Object { $_.Similarity -lt $Above.EffectiveThreshold }).Count
    $CatCounts = @{ Beliefs = 0; Desires = 0; Intentions = 0; Situations = 0 }
    foreach ($S in $Selected) { $CatCounts[$S.Category]++ }
    New-ContextRotStage `
        -Stage 'rag_filtering' -InUnits 'nodes' -InCount $Scoring.Scores.Count `
        -OutUnits 'nodes' -OutCount $Selected.Count `
        -Flags @{
            threshold_floor        = $Threshold
            effective_threshold    = $Above.EffectiveThreshold
            top_k                  = $TopK
            above_threshold        = $Above.Nodes.Count
            below_threshold_forced = $BelowThresholdForced
            beliefs_selected       = $CatCounts['Beliefs']
            desires_selected       = $CatCounts['Desires']
            intentions_selected    = $CatCounts['Intentions']
            synthetic_nodes_scored = $Cand.SyntheticCount
            query_windows          = $WindowSet.Scored     # t/4468
            windows_skipped_backmatter = $WindowSet.Skipped
            window_scoring         = $(if ($Scoring.UseFusion) { 'RankFusion' } else { 'MaxSim' })
            scoring_kernel         = $Scoring.HasKernel
            rerank_applied         = $false  # set true below if cross-encoder rerank ran
            rerank_top1_delta      = 0        # bi-encoder rank the new #1 climbed from (rank-overturn signal, t/2287#5)
        }
}

function Get-RnNodeData {
    param([object[]]$Selected)
    # ── Look up full node data ────────────────────────────────────────────────
    $Results = [System.Collections.Generic.List[PSObject]]::new()

    foreach ($S in $Selected) {
        $NodeData = $null
        foreach ($PovKey in $script:TaxonomyData.Keys) {
            $Found = $script:TaxonomyData[$PovKey].nodes | Where-Object { $_.id -eq $S.NodeId } | Select-Object -First 1
            if ($Found) {
                $NodeData = $Found
                break
            }
        }

        if ($NodeData) {
            $Obj = ConvertTo-TaxonomyNode -PovKey $S.POV -Node $NodeData -Score $S.Similarity
            $Results.Add($Obj)
        }
    }
    , $Results
}

function Invoke-RnRerank {
    param([System.Collections.Generic.List[PSObject]]$Results, [string]$Query, [string]$QueryText, [int]$RerankTopN, [string]$RerankerModel)
    # Defensive: rerank must NEVER break core retrieval — any error here degrades
    # to the bi-encoder ranking. $Results is only reassigned after the reorder
    # succeeds, so a throw leaves the bi-encoder order intact.
    try {
        $RerankN = [Math]::Min($RerankTopN, $Results.Count)
        $TopSlice = @($Results[0..($RerankN - 1)])
        # Preserve bi-encoder order for the rerank_top1_delta diagnostic (CL t/2287#5)
        $BiEncoderOrder = @($TopSlice | ForEach-Object { $_.Id })

        $Candidates = @($TopSlice | ForEach-Object {
            if ($_.Description) { $Text = "$($_.Label). $($_.Description)" } else { $Text = $_.Label }
            [PSCustomObject]@{ id = $_.Id; text = $Text }
        })
        # The cross-encoder scores (query, node) pairs and reads ~512 tokens, so it gets the query's first 2000 chars;
        # say so when that cuts the query (t/4468: no silent cut).
        if ($Query.Length -gt 2000) { Write-Warning "Get-RelevantTaxonomyNodes: the cross-encoder rerank scores against the query's first 2000 of $($Query.Length) chars; the candidate set itself covers the whole query (t/4468)." }
        $Scored = Invoke-RerankScoring -Query $QueryText -Candidates $Candidates -RerankerModel $RerankerModel

        if ($null -eq $Scored -or @($Scored).Count -eq 0) {
            Write-Warning "Cross-encoder rerank unavailable — keeping bi-encoder ranking."
        }
        else {
            $RerankedNodes = Get-RnRerankedSlice -TopSlice $TopSlice -Scored @($Scored)
            # Tail beyond the reranked slice keeps bi-encoder order
            if ($Results.Count -gt $RerankN) { $Tail = @($Results[$RerankN..($Results.Count - 1)]) } else { $Tail = @() }
            $Results = [System.Collections.Generic.List[PSObject]]::new()
            foreach ($N in $RerankedNodes) { $Results.Add($N) }
            foreach ($N in $Tail) { $Results.Add($N) }
            Set-RnRerankMetrics -Top1Id $RerankedNodes[0].Id -BiEncoderOrder $BiEncoderOrder
        }
    }
    catch {
        Write-Warning "Cross-encoder rerank error: $($_.Exception.Message). Keeping bi-encoder ranking."
    }
    , $Results
}

function Get-RnRerankedSlice {
    param([object[]]$TopSlice, [object[]]$Scored)
    $ScoreMap = @{}
    foreach ($S in $Scored) { $ScoreMap[$S.id] = $S }
    $NodeById = @{}
    foreach ($N in $TopSlice) { $NodeById[$N.Id] = $N }

    # Reorder the reranked slice by cross-encoder score desc; overwrite each
    # node's Score with the CE sigmoid score (the surfaced confidence).
    $RerankedNodes = [System.Collections.Generic.List[PSObject]]::new()
    foreach ($S in @($Scored | Sort-Object { $_.score } -Descending)) {
        if ($NodeById.ContainsKey($S.id)) {
            $Node = $NodeById[$S.id]
            $Node.Score = [Math]::Round([double]$S.score, 6)
            $RerankedNodes.Add($Node)
        }
    }
    # Any slice node the scorer didn't return keeps its place at the slice tail
    foreach ($N in $TopSlice) {
        if (-not $ScoreMap.ContainsKey($N.Id)) { $RerankedNodes.Add($N) }
    }
    , $RerankedNodes
}

function Set-RnRerankMetrics {
    param([string]$Top1Id, [object[]]$BiEncoderOrder)
    # rerank_top1_delta = how far the new #1 climbed from its bi-encoder
    # position (0 = unchanged). This rank-overturn is the divergence
    # diagnostic the epic monitors (CL t/2287#5).
    $RerankTop1Delta = [Math]::Max(0, $BiEncoderOrder.IndexOf($Top1Id))
    if (Test-Path variable:script:LastRAGMetrics) {
        $script:LastRAGMetrics.flags['rerank_applied'] = $true
        $script:LastRAGMetrics.flags['rerank_top1_delta'] = $RerankTop1Delta
    }
}

function ConvertTo-RnJson {
    param([System.Collections.Generic.List[PSObject]]$Results)
    $JsonData = @($Results | ForEach-Object {
        [ordered]@{
            id          = $_.Id
            pov         = $_.POV
            category    = $_.Category
            label       = $_.Label
            description = $_.Description
            score       = $_.Score
        }
    })
    $JsonData | ConvertTo-Json -Depth 5
}

function ConvertTo-RnContext {
    param([System.Collections.Generic.List[PSObject]]$Results)
    # Build compact context block for prompt injection
    $Lines = [System.Text.StringBuilder]::new()
    [void]$Lines.AppendLine("=== RELEVANT TAXONOMY NODES ($($Results.Count) of $($script:CachedEmbeddings.Count) total, filtered by relevance) ===")
    [void]$Lines.AppendLine("")

    $GroupedByPov = $Results | Group-Object POV
    foreach ($Group in $GroupedByPov) {
        [void]$Lines.AppendLine("--- $($Group.Name) ---")
        foreach ($Node in $Group.Group) {
            if ($Node.Category) { $CatLabel = "[$($Node.Category)]" } else { $CatLabel = '' }
            [void]$Lines.AppendLine("  $($Node.Id) $CatLabel $($Node.Label)")
            if ($Node.Description) {
                if ($Node.Description.Length -gt 200) { $DescShort = $Node.Description.Substring(0, 200) + '...' } else { $DescShort = $Node.Description }
                [void]$Lines.AppendLine("    $DescShort")
            }
        }
        [void]$Lines.AppendLine("")
    }

    $Lines.ToString()
}
