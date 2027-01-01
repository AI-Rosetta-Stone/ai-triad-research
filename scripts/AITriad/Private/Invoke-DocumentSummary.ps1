# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

. (Join-Path $PSScriptRoot 'TopicUsage.ps1')

<#
.SYNOPSIS
    Generates a multi-POV AI summary for a single document.
.DESCRIPTION
    Core summarization worker called by Invoke-POVSummary and Invoke-BatchSummary.
    Reads the document's snapshot.md, builds a density-scaled prompt with the
    current taxonomy, and calls the AI API to produce a structured JSON summary
    containing per-POV key_points, factual_claims, and unmapped_concepts.

    Documents up to -ChunkThresholdTokens (default 12,000) estimated tokens use a single API call with density
    validation and one retry.  Larger documents are automatically split into
    semantically coherent chunks (via Split-DocumentChunks), each chunk is
    summarized independently, and results are merged (via Merge-ChunkSummaries)
    with deduplication.

    The output is written to summaries/<doc-id>.json and the source's
    metadata.json is updated with summary_status='current'.
.PARAMETER Doc
    Hashtable with document context: DocId, Meta, PovTags, SnapshotFile, MetaFile.
    Built by the calling cmdlet from the source directory.
.PARAMETER ApiKey
    AI API key for the configured backend.
.PARAMETER Model
    AI model identifier (e.g., 'gemini-3.5-flash-lite').  Must be registered in
    ai-models.json.
.PARAMETER Temperature
    Sampling temperature for the AI call.  Lower values produce more deterministic
    output.
.PARAMETER TaxonomyVersion
    Current taxonomy version string (from TAXONOMY_VERSION file).
.PARAMETER TaxonomyJson
    Serialized JSON of the full taxonomy, injected into the prompt for node
    mapping.
.PARAMETER SystemPromptTemplate
    The system prompt template with {{WORD_COUNT}}, {{KP_MAX}}, etc. placeholders
    for density scaling.
.PARAMETER ChunkSystemPromptTemplate
    Optional override prompt for chunk-level summarization.  If empty, the
    'pov-summary-chunk-system' prompt is loaded from Prompts/.
.PARAMETER OutputSchema
    JSON schema string that the AI response must conform to.
.PARAMETER SummariesDir
    Absolute path to the summaries output directory.
.PARAMETER Now
    ISO timestamp for the generated_at field.
.EXAMPLE
    # Typically called internally by Invoke-POVSummary:
    $Result = Invoke-DocumentSummary -Doc $DocContext -ApiKey $Key -Model 'gemini-3.5-flash-lite' `
        -Temperature 0.1 -TaxonomyVersion '4.2' -TaxonomyJson $TaxJson `
        -SystemPromptTemplate $Prompt -OutputSchema $Schema -SummariesDir $OutDir -Now (Get-Date -Format 'o')
    if ($Result.Success) { Write-Host "Generated $($Result.TotalPoints) key points" }
#>
function Invoke-DocumentSummary {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][hashtable]$Doc,
        [Parameter(Mandatory)][string]$ApiKey,
        [Parameter(Mandatory)][string]$Model,
        [Parameter(Mandatory)][double]$Temperature,
        [Parameter(Mandatory)][string]$TaxonomyVersion,
        [Parameter(Mandatory)][string]$TaxonomyJson,
        [Parameter(Mandatory)][string]$SystemPromptTemplate,
        [string]$ChunkSystemPromptTemplate = '',
        [Parameter(Mandatory)][string]$OutputSchema,
        [Parameter(Mandatory)][string]$SummariesDir,
        [Parameter(Mandatory)][string]$Now,
        [switch]$IterativeExtraction,
        [switch]$AutoFire,

        # Directional polarity gate. DEFAULT ON as of t/2912 — promoted after the
        # durable two-stage LLM-judge fix (t/2900) cleared both-arms GV + a clean
        # observe cycle (121 deberta false-positives caught, 0 bad flips on a real
        # sample). It was default-OFF under t/2896 while deberta over-flagged solo.
        # Kill switch: pass -EnablePolarityGate:$false to disable.
        [bool]$EnablePolarityGate = $true,

        # Documents whose estimated tokens (snapshot Length / 4) exceed this are chunked. The default
        # is STIPULATED, not calibrated: a round number just below the lowest chunk-affected document
        # (13.9k est tokens). It is not derived from any quality measure. Why it was lowered from
        # 20,000 (t/1076): the PyMuPDF snapshots are much shorter than the old converter text, so
        # documents of 14k to 19k est tokens that used to be chunked ran as one call and lost
        # tagged-camp key_points. Not declared by Invoke-ChunkedSummary; Get-ChunkedSummaryParameters
        # drops it.
        [int]$ChunkThresholdTokens = 12000
    )

    Set-StrictMode -Version Latest

    $ThisDocId = $Doc.DocId
    $Meta      = $Doc.Meta

    # Tag every downstream [AI] log line in this runspace with the doc id so that
    # in a parallel batch (one worker runspace per doc) an interleaved backend
    # line can be attributed to the document that produced it (t/1647). This is
    # the single set-point that feeds all AI calls the worker makes — single-call,
    # chunked, and FIRE/IterativeExtraction paths all run in this same runspace.
    Set-AIApiCorrelationId $ThisDocId
    $script:ContextRotStages = @()  # accumulator for context-rot instrumentation

    Write-Host "`n  ┌─ $ThisDocId" -ForegroundColor White
    Write-Host "  │  pov: $($Doc.PovTags -join ', ')  |  model: $Model" -ForegroundColor Gray

    # -- Load snapshot --------------------------------------------------------
    # Inline base64 images stripped before the RAG query (the doc's first 2,000 chars) and the
    # chunking decision (a Length/4 token estimate) (t/4386).
    $SnapshotText = Read-SnapshotForModel -Path $Doc.SnapshotFile -CallerName 'Invoke-DocumentSummary'
    if ([string]::IsNullOrWhiteSpace($SnapshotText)) {
        Write-Host "  └─ SKIP $ThisDocId — snapshot.md is empty" -ForegroundColor Yellow
        return @{ Success = $false; DocId = $ThisDocId; Error = 'EmptySnapshot' }
    }
    $EstimatedTokens = [int]($SnapshotText.Length / 4)
    Write-Host "  │  snapshot: $($SnapshotText.Length) chars (~$EstimatedTokens tokens est.)" -ForegroundColor Gray

    # -- Decide: single-call or chunked pipeline ------------------------------
    if ($EstimatedTokens -gt $ChunkThresholdTokens) {
        Write-Host "  │  ✨ Large document — using chunked pipeline" -ForegroundColor Cyan
        $ChunkedParams = Get-ChunkedSummaryParameters -BoundParameters $PSBoundParameters
        return Invoke-ChunkedSummary @ChunkedParams
    }

    # ========================================================================
    # SINGLE-CALL PATH (small documents) — delegates to shared pipeline
    # ========================================================================

    Write-Host "  │  Running extraction pipeline..." -ForegroundColor Gray

    $PipelineResult = Invoke-SummaryPipeline `
        -SnapshotText          $SnapshotText `
        -DocId                 $ThisDocId `
        -Metadata              $Meta `
        -ApiKey                $ApiKey `
        -Model                 $Model `
        -Temperature           $Temperature `
        -TaxonomyVersion       $TaxonomyVersion `
        -SystemPromptTemplate  $SystemPromptTemplate `
        -OutputSchema          $OutputSchema `
        -IterativeExtraction:$IterativeExtraction `
        -AutoFire:$AutoFire

    if (-not $PipelineResult.Success) {
        Write-Host "  └─ ✗ FAILED: $ThisDocId — $($PipelineResult.Error)" -ForegroundColor Red
        return @{
            Success = $false; DocId = $ThisDocId; Error = $PipelineResult.Error
            Usage = $PipelineResult['Usage']; total_api_calls = $PipelineResult['total_api_calls']
        }
    }

    $Elapsed = [TimeSpan]::FromSeconds($PipelineResult.ElapsedSeconds)
    Write-Host "  │  ✓ Pipeline complete ($($PipelineResult.Backend)): $([int]$Elapsed.TotalSeconds)s" -ForegroundColor Green

    # t/3960: check the points against the document before anything copies their text.
    Invoke-ResultFidelityCheck -PipelineResult $PipelineResult -DocumentText $SnapshotText -DocId $ThisDocId -ApiKey $ApiKey -SummaryModel $Model

    return Finalize-Summary -SummaryObject $PipelineResult.Summary -ThisDocId $ThisDocId `
        -TaxonomyVersion $TaxonomyVersion -Model $Model -Temperature $Temperature `
        -Now $Now -SummariesDir $SummariesDir -Doc $Doc -Elapsed $Elapsed `
        -TaxonomyJson $PipelineResult.TaxonomyJson -MaxTokens $PipelineResult['MaxTokens'] `
        -FireStats $PipelineResult.FireStats -EnablePolarityGate $EnablePolarityGate -SnapshotText $SnapshotText `
        -JsonRepaired $PipelineResult['JsonRepaired'] -Truncated $PipelineResult['Truncated'] `
        -OutputTokens $PipelineResult['OutputTokens'] -Usage $PipelineResult['Usage'] -TotalApiCalls $PipelineResult['total_api_calls']
}

# ============================================================================
# CHUNKED PIPELINE (large documents)
# ============================================================================

function Get-ChunkedSummaryParameters {
    <#
    .SYNOPSIS
        Invoke-DocumentSummary's bound parameters, minus the ones the chunked path cannot honour.
    .DESCRIPTION
        -IterativeExtraction and -AutoFire select FIRE, which runs only on the single-call path
        (Invoke-SummaryPipeline -> Invoke-IterativeExtraction over the whole snapshot). The chunked
        path makes one plain extraction call per chunk and has no FIRE stage, so it does not declare
        them, and splatting them threw "A parameter cannot be found" (t/4144). They are dropped here,
        with a WARN naming each switch that was set, because the caller asked for FIRE and is not
        getting it.
    #>
    param([Parameter(Mandatory)][System.Collections.IDictionary]$BoundParameters)
    $Params = @{}
    foreach ($Key in $BoundParameters.Keys) { $Params[$Key] = $BoundParameters[$Key] }
    # -ChunkThresholdTokens only chooses the path; Invoke-ChunkedSummary does not declare it. Dropped silently.
    $Params.Remove('ChunkThresholdTokens')
    foreach ($Name in 'IterativeExtraction', 'AutoFire') {
        if (-not $Params.ContainsKey($Name)) { continue }
        if ($Params[$Name]) {
            Write-Warning "Invoke-DocumentSummary: -$Name ignored for $($Params['Doc'].DocId) — the chunked pipeline (large document) has no FIRE stage; running single-shot extraction per chunk."
        }
        $Params.Remove($Name)
    }
    $Params
}

function Get-ChunkRagQueryBatch {
    # Splits every chunk into RAG query windows and embeds all windows in one batch call; returns the windows per chunk and the embeddings.
    param($Chunks, [int]$ChunkCount)
    # -- Pre-compute all chunk RAG query embeddings in ONE batch subprocess ----
    # Get-RelevantTaxonomyNodes embeds the query via a cold ~6s model-load per call; batching up front loads the
    # model once. Each chunk's query covers the WHOLE chunk (t/4468): it is split into <=900-char windows
    # (back-matter sections dropped) and every window of every chunk is embedded in this one call. Previously the
    # query was the chunk's first 2000 chars, so candidates reflected only its opening ~3%.
    $ChunkWindows = [System.Collections.Generic.List[string[]]]::new()
    $AllWindowTexts = [System.Collections.Generic.List[string]]::new()
    $WindowsSkippedTotal = 0
    foreach ($Ck in $Chunks) {
        $Split = Split-RagQueryWindows -Text $Ck
        $ChunkWindows.Add([string[]]$Split.Windows)
        $WindowsSkippedTotal += $Split.SkippedSections
        foreach ($W in $Split.Windows) { $AllWindowTexts.Add($W) }
    }
    if ($WindowsSkippedTotal -gt 0) { Write-Verbose "  RAG query: skipped $WindowsSkippedTotal back-matter section(s) across $ChunkCount chunks" }
    $ChunkQueryEmb = Invoke-BatchEmbeddings -Texts $AllWindowTexts.ToArray()
    return [PSCustomObject]@{ ChunkWindows = $ChunkWindows; Embeddings = $ChunkQueryEmb }
}

function Get-ChunkTaxonomyContext {
    # The taxonomy context for one chunk: its retrieved nodes, or the compact taxonomy when retrieval fails or returns none.
    param([string]$ChunkText, [int]$ChunkNum, $Windows, $QueryEmbeddings, $ApiKey, $RagMetrics)
    # Per-chunk relevance filtering: use chunk text as query for better node selection
    $ChunkTaxonomy = $null
    $script:LastRAGMetrics = $null
    try {
        # The pre-computed (batched) window vectors for this chunk; when the batch produced none,
        # Get-RelevantTaxonomyNodes windows and embeds -Query itself (and WARNs if it has to fall back).
        $ChunkQVecs = [System.Collections.Generic.List[object]]::new()
        foreach ($W in $Windows) { if ($QueryEmbeddings.ContainsKey($W)) { $ChunkQVecs.Add([double[]]$QueryEmbeddings[$W]) } }
        if ($ChunkQVecs.Count -lt @($Windows).Count -and $ChunkQVecs.Count -gt 0) {
            Write-Warning "  Chunk $ChunkNum`: $(@($Windows).Count - $ChunkQVecs.Count) of $(@($Windows).Count) RAG query windows got no embedding; scoring the rest (t/4468)."
        }
        $ChunkRelevant = Get-RelevantTaxonomyNodes -Query $ChunkText -QueryVectors $ChunkQVecs.ToArray() `
            -MaxTotal 150 -TopK 60 -MinPerCategory 2 `
            -IncludeSituations -Format context -ApiKey $ApiKey
        if ($ChunkRelevant) {
            $ChunkTaxonomy = $ChunkRelevant
            Write-Verbose "  Chunk $ChunkNum`: RAG-filtered to ~40 nodes"
        }
    }
    catch {
        Write-Verbose "  Chunk $ChunkNum`: RAG fallback — using compact taxonomy"
    }
    if ($script:LastRAGMetrics) {
        $null = $RagMetrics.Add($script:LastRAGMetrics)
        $script:LastRAGMetrics = $null
    }
    if (-not $ChunkTaxonomy) {
        $ChunkTaxonomy = Build-CompactTaxonomy
    }
    return $ChunkTaxonomy
}

function Add-ChunkExtractionStats {
    # Counts one parsed chunk's key points, null nodes, claims and concepts into $Stats (mutated in place); returns its key-point count.
    param($ChunkObj, $Prompt, $Stats, $Context)
    # Guarded (t/4172): a key point with no taxonomy_node_id field threw here, after the chunk was added.
    $ChunkKpCounts = Get-SummaryKeyPointNodeCount -SummaryObject $ChunkObj -Context $Context
    $ChunkPts = $ChunkKpCounts.TotalPoints
    $ChunkNulls = $ChunkKpCounts.NullNodes
    $ChunkFacts = if ($ChunkObj.PSObject.Properties['factual_claims'] -and $ChunkObj.factual_claims) { @($ChunkObj.factual_claims).Count } else { 0 }
    $ChunkUnmapped = if ($ChunkObj.PSObject.Properties['unmapped_concepts'] -and $ChunkObj.unmapped_concepts) { @($ChunkObj.unmapped_concepts).Count } else { 0 }
    $Stats.TotalPoints += $ChunkPts
    $Stats.NullNodes += $ChunkNulls
    $Stats.FactualClaims += $ChunkFacts
    $Stats.UnmappedConcepts += $ChunkUnmapped
    $Stats.PromptChars += $Prompt.Length
    return $ChunkPts
}

function Write-ChunkPointsLine {
    # The per-chunk result line: none, sparse or a tick.
    param([int]$Points)
    if ($Points -eq 0) {
        Write-Host " ⚠ 0 points (chunk may be non-substantive or extraction failed silently)" -ForegroundColor Yellow
    } elseif ($Points -lt 3) {
        Write-Host " ⚠ $Points points (sparse)" -ForegroundColor Yellow
    } else {
        Write-Host " ✓ $Points points" -ForegroundColor Green
    }
}

function Invoke-ChunkExtraction {
    # One chunk's extraction call, parse and bookkeeping; a failed chunk is counted in $State.Failed. Mutates $ChunkResults, $ExtractionStats and $State in place.
    param($Prompt, $SystemInstruction, $Model, $ApiKey, $Temperature, $MaxTokens, $ThisDocId, [int]$ChunkNum, $SummariesDir, $ChunkResults, $ExtractionStats, $State, $Check)
    try {
        $__ApiSw = [System.Diagnostics.Stopwatch]::StartNew()
        $AIResult = Invoke-AIApi `
            -Prompt     $Prompt `
            -SystemInstruction $SystemInstruction `
            -Model      $Model `
            -ApiKey     $ApiKey `
            -Temperature $Temperature `
            -MaxTokens  $MaxTokens `
            -JsonMode `
            -TimeoutSec 600 `
            -MaxRetries 3 `
            -RetryDelays @(5, 15, 45)
        $__ApiSw.Stop()
        Add-StageTiming -Name 'api.extraction (chunk)' -Milliseconds $__ApiSw.Elapsed.TotalMilliseconds
        Add-TopicResultUsage -Total $State.Usage -Result $AIResult

        if ($null -eq $AIResult) {
            Write-Host " ✗ null response" -ForegroundColor Red
            $State.Failed++
            return
        }

        if ($AIResult.PSObject.Properties['Truncated'] -and $AIResult.Truncated) {
            Write-Host " ⚠ TRUNCATED — output exceeded model limit, extraction may be incomplete" -ForegroundColor Yellow
            $State.AnyTruncated = $true
        }
        if ($AIResult.PSObject.Properties['Usage'] -and $AIResult.Usage) {
            $State.OutputTokens += $AIResult.Usage.OutputTokens
        }

        $ChunkWasRepaired = [ref]$false
        $ChunkObj = Parse-AIResponse -RawText $AIResult.Text -ThisDocId "$ThisDocId-chunk$ChunkNum" -SummariesDir $SummariesDir -WasRepaired $ChunkWasRepaired
        if ($ChunkWasRepaired.Value) { $State.JsonRepaired++ }
        if ($null -eq $ChunkObj) {
            Write-Host " ✗ bad JSON" -ForegroundColor Red
            $State.Failed++
            return
        }

        # t/3960: each part is checked against its own text, before the parts are combined.
        if ($Check) {
            $FirstId = 1; foreach ($Done in @($Check.Blocks | Where-Object { $_ })) { $FirstId += @($Done.removed).Count }
            $Checked = Invoke-SummaryFidelityCheck -Summary $ChunkObj -DocumentText $Check.Text -DocId "$ThisDocId-chunk$ChunkNum" `
                -Model $Check.Model -ApiKey $Check.ApiKey -FirstId $FirstId
            $Check.Blocks.Add($Checked.Block)
            foreach ($CheckResult in $Checked.Results) { Add-TopicResultUsage -Total $State.Usage -Result $CheckResult }
        }

        $ChunkResults.Add($ChunkObj)
        $ChunkPts = Add-ChunkExtractionStats -ChunkObj $ChunkObj -Prompt $Prompt -Stats $ExtractionStats `
            -Context "Invoke-ChunkedSummary ($ThisDocId chunk $ChunkNum)"
        Write-ChunkPointsLine -Points $ChunkPts

    } catch {
        Write-Host " ✗ $_" -ForegroundColor Red
        $State.Failed++
    }
}

function Add-ChunkRagStage {
    # Adds the aggregated per-chunk retrieval metrics as a context-rot stage, when there are any.
    param($RagMetrics)
if ($RagMetrics.Count -gt 0) {
    $TotalIn = 0; $TotalOut = 0; $TotalForced = 0
    $BeliefsSum = 0; $DesiresSum = 0; $IntentionsSum = 0
    $MinNodes = [int]::MaxValue; $MaxNodes = 0
    foreach ($rm in $RagMetrics) {
        $TotalIn += $rm.in_count; $TotalOut += $rm.out_count
        $TotalForced += ($rm.flags.below_threshold_forced ?? 0)
        $BeliefsSum += ($rm.flags.beliefs_selected ?? 0)
        $DesiresSum += ($rm.flags.desires_selected ?? 0)
        $IntentionsSum += ($rm.flags.intentions_selected ?? 0)
        if ($rm.out_count -lt $MinNodes) { $MinNodes = [int]$rm.out_count }
        if ($rm.out_count -gt $MaxNodes) { $MaxNodes = [int]$rm.out_count }
    }
    $script:ContextRotStages += @(New-ContextRotStage `
        -Stage 'rag_filtering' -InUnits 'nodes' -InCount ([int]($TotalIn / $RagMetrics.Count)) `
        -OutUnits 'nodes' -OutCount ([int]($TotalOut / $RagMetrics.Count)) `
        -Flags @{
            chunk_count            = $RagMetrics.Count
            avg_nodes_selected     = [Math]::Round($TotalOut / $RagMetrics.Count, 0)
            min_nodes_selected     = $MinNodes
            max_nodes_selected     = $MaxNodes
            total_below_threshold  = $TotalForced
            avg_beliefs            = [Math]::Round($BeliefsSum / $RagMetrics.Count, 0)
            avg_desires            = [Math]::Round($DesiresSum / $RagMetrics.Count, 0)
            avg_intentions         = [Math]::Round($IntentionsSum / $RagMetrics.Count, 0)
        })
}
}

function Add-ChunkExtractionStage {
    # Adds the extraction metrics as a context-rot stage, when anything was sent or extracted.
    param($Stats, [int]$ChunkResultCount)
if ($Stats.TotalPoints -gt 0 -or $Stats.PromptChars -gt 0) {
    $TotalItems = $Stats.TotalPoints + $Stats.FactualClaims + $Stats.UnmappedConcepts
    $NullRate = if ($Stats.TotalPoints -gt 0) {
        [Math]::Round($Stats.NullNodes / $Stats.TotalPoints, 4)
    } else { 0 }
    $script:ContextRotStages += @(New-ContextRotStage `
        -Stage 'extraction' -InUnits 'prompt_chars' -InCount $Stats.PromptChars `
        -OutUnits 'items' -OutCount $TotalItems `
        -Flags @{
            null_node_rate    = $NullRate
            total_points      = $Stats.TotalPoints
            factual_claims    = $Stats.FactualClaims
            unmapped_concepts = $Stats.UnmappedConcepts
            chunk_count       = $ChunkResultCount
        })
}
}

function Invoke-ChunkedSummary {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][hashtable]$Doc,
        [Parameter(Mandatory)][string]$ApiKey,
        [Parameter(Mandatory)][string]$Model,
        [Parameter(Mandatory)][double]$Temperature,
        [Parameter(Mandatory)][string]$TaxonomyVersion,
        [Parameter(Mandatory)][string]$TaxonomyJson,
        [Parameter(Mandatory)][string]$SystemPromptTemplate,
        [string]$ChunkSystemPromptTemplate = '',
        [Parameter(Mandatory)][string]$OutputSchema,
        [Parameter(Mandatory)][string]$SummariesDir,
        [Parameter(Mandatory)][string]$Now,
        # Forwarded from Invoke-DocumentSummary (@PSBoundParameters) and passed to Finalize-Summary.
        [bool]$EnablePolarityGate = $true
    )

    $ThisDocId = $Doc.DocId
    $Meta      = $Doc.Meta
    # Inline base64 images stripped, so no chunk or chunk RAG query is made of base64 (t/4386).
    $SnapshotText = Read-SnapshotForModel -Path $Doc.SnapshotFile -CallerName 'Invoke-ChunkedSummary'

    # -- Split into chunks ----------------------------------------------------
    # t/3437: a new topic's sentences are numbered once, before the text is split, so a number means one sentence.
    $Sentences = Get-SentenceSummaryContext -SnapshotText $SnapshotText -Title $(if ($Meta -and $Meta.PSObject.Properties['title']) { [string]$Meta.title })
    $Chunks = @(Split-DocumentChunks -Text $(if ($Sentences) { $Sentences.Marked } else { $SnapshotText }) -MaxChunkTokens 6000 -MinChunkTokens 1500)
    # Retrieval reads the text without the numbers.
    $PlainChunks = @(if ($Sentences) { $Chunks | ForEach-Object { $_ -replace '\[S\d+\] ', '' } } else { $Chunks })
    $ChunkCount = $Chunks.Count
    Write-Host "  │  split into $ChunkCount chunks" -ForegroundColor Cyan

    # -- Context-rot: chunking metrics ----------------------------------------
    $InputTokensEst = [int]($SnapshotText.Length / 4)
    $ChunkTokensSum = 0
    foreach ($c in $Chunks) { $ChunkTokensSum += [int]($c.Length / 4) }
    $script:ContextRotStages += @(New-ContextRotStage `
        -Stage 'chunking' -InUnits 'tokens_est' -InCount $InputTokensEst `
        -OutUnits 'tokens_est' -OutCount $ChunkTokensSum `
        -Flags @{ chunk_count = $ChunkCount })

    # -- Load chunk-specific system prompt ------------------------------------
    if ($ChunkSystemPromptTemplate) {
        $ChunkSystemPrompt = $ChunkSystemPromptTemplate
    } else {
        $ChunkSystemPrompt = Get-AITSummaryPrompt -Name 'pov-summary-chunk-system'
    }
    $DocHeader = Build-DocHeader -Doc $Doc -Meta $Meta -ThisDocId $ThisDocId

    $RagQuery = Get-ChunkRagQueryBatch -Chunks $PlainChunks -ChunkCount $ChunkCount
    $ChunkWindows = $RagQuery.ChunkWindows
    $ChunkQueryEmb = $RagQuery.Embeddings

    # -- Process each chunk sequentially (API rate limits) --------------------
    $StartTime = Get-Date
    $ChunkResults = [System.Collections.Generic.List[object]]::new()
    $ChunkState = @{ Failed = 0; AnyTruncated = $false; JsonRepaired = 0; OutputTokens = 0; Usage = (New-TopicUsageTotal) }
    $ChunkRAGMetrics = [System.Collections.Generic.List[object]]::new()
    $ChunkExtractionStats = @{ TotalPoints = 0; NullNodes = 0; FactualClaims = 0; UnmappedConcepts = 0; PromptChars = 0 }
    $ChunkMaxTokens = 65536   # every chunk's extraction call; recorded as model_info.max_tokens (t/4079)
    # t/3960: each part's points are checked against that part. Copied-sentence topics have nothing to check.
    $FidelityBlocks = [System.Collections.Generic.List[object]]::new()
    $CheckerModel = if (-not $Sentences) { Get-FidelityModel }
    $CheckerKey = if ($CheckerModel) { Get-FidelityApiKey -ApiKey $ApiKey -SummaryModel $Model -CheckerModel $CheckerModel } else { '' }
    # t/4479: aggregated across chunks, forensic/additive, nothing branches on them -- the
    # exemption lapses the moment a consumer branches on json_repaired/truncated/output_tokens.

    for ($i = 0; $i -lt $ChunkCount; $i++) {
        $ChunkNum = $i + 1
        $ChunkText = $Chunks[$i]
        $ChunkTokens = [int]($ChunkText.Length / 4)

        Write-Host "  │  chunk $ChunkNum/$ChunkCount (~$ChunkTokens tokens)..." -ForegroundColor Gray -NoNewline

        $ChunkTaxonomy = Get-ChunkTaxonomyContext -ChunkText $PlainChunks[$i] -ChunkNum $ChunkNum -Windows $ChunkWindows[$i] `
            -QueryEmbeddings $ChunkQueryEmb -ApiKey $ApiKey -RagMetrics $ChunkRAGMetrics

        $ChunkSysInstruction = @"
$ChunkSystemPrompt

=== OUTPUT SCHEMA (your response must match this structure) ===
$OutputSchema
"@

        $ChunkPrompt = @"
=== TAXONOMY (version $TaxonomyVersion) ===
$ChunkTaxonomy

$(if ($Sentences) { Format-SentenceRequest -Context $Sentences -MarkedText $ChunkText -Header "$DocHeader`n`n--- DOCUMENT SECTION $ChunkNum OF $ChunkCount ---" }
  else { Format-AITDocumentData -Text "$DocHeader`n`n--- DOCUMENT SECTION $ChunkNum OF $ChunkCount ---`n$ChunkText" })
"@

        $Check = if (-not $Sentences) { @{ Text = $ChunkText; Model = $CheckerModel; ApiKey = $CheckerKey; Blocks = $FidelityBlocks } }
        Invoke-ChunkExtraction -Check $Check -Prompt $ChunkPrompt -SystemInstruction $ChunkSysInstruction -Model $Model -ApiKey $ApiKey -Temperature $Temperature `
            -MaxTokens $ChunkMaxTokens -ThisDocId $ThisDocId -ChunkNum $ChunkNum -SummariesDir $SummariesDir `
            -ChunkResults $ChunkResults -ExtractionStats $ChunkExtractionStats -State $ChunkState
    }

    $Elapsed = (Get-Date) - $StartTime

    if ($ChunkResults.Count -eq 0) {
        Write-Host "  └─ ✗ All $ChunkCount chunks failed" -ForegroundColor Red
        return @{ Success = $false; DocId = $ThisDocId; Error = "All $ChunkCount chunks failed"; Usage = (ConvertTo-TopicUsageObject -Total $ChunkState.Usage); total_api_calls = $ChunkState.Usage.Calls }
    }

    if ($ChunkState.Failed -gt 0) {
        Write-Host "  │  ⚠ $($ChunkState.Failed)/$ChunkCount chunks failed (proceeding with $($ChunkResults.Count) successful)" -ForegroundColor Yellow
    }

    # -- Context-rot: aggregated per-chunk RAG + extraction metrics -----------
    Add-ChunkRagStage -RagMetrics $ChunkRAGMetrics
    Add-ChunkExtractionStage -Stats $ChunkExtractionStats -ChunkResultCount $ChunkResults.Count

    # -- Merge chunk results --------------------------------------------------
    Write-Host "  │  merging $($ChunkResults.Count) chunk results..." -ForegroundColor Cyan
    $__MergeSw = [System.Diagnostics.Stopwatch]::StartNew()
    if ($Sentences) { foreach ($Result in $ChunkResults) { Add-SentenceReply -Context $Sentences -Reply $Result } }
    $MergedObject = Merge-ChunkSummaries -ChunkResults @($ChunkResults)
    $__MergeSw.Stop()
    Add-StageTiming -Name 'merge.total (incl. embed dedup)' -Milliseconds $__MergeSw.Elapsed.TotalMilliseconds

    # Capture context-rot merge metrics before stripping the internal field
    if ($MergedObject['_merge_metrics']) {
        $script:ContextRotStages += @($MergedObject['_merge_metrics'])
        $MergedObject.Remove('_merge_metrics')
    }

    # Convert ordered hashtable to PSCustomObject for consistent downstream handling
    $SummaryObject = [PSCustomObject]$MergedObject
    Set-FidelityBlock -Summary $SummaryObject -Block (Join-FidelityBlock -Blocks @($FidelityBlocks))
    if ($Sentences) {
        $SummaryObject = $SummaryObject | ConvertTo-Json -Depth 30 | ConvertFrom-Json
        $Again = Get-SentenceFollowUp -Context $Sentences -Summary $SummaryObject
        if ($Again) {
            $Plain = $Again.Text -replace '\[S\d+\] ', ''
            $Query = Get-ChunkRagQueryBatch -Chunks @($Plain) -ChunkCount 1
            $Taxonomy = Get-ChunkTaxonomyContext -ChunkText $Plain -ChunkNum 1 -Windows $Query.ChunkWindows[0] -QueryEmbeddings $Query.Embeddings -ApiKey $ApiKey -RagMetrics $ChunkRAGMetrics
            $More = Invoke-SentenceFollowUp -Context $Sentences -Summary $SummaryObject `
                -Prompt "=== TAXONOMY (version $TaxonomyVersion) ===`n$Taxonomy`n`n$DocHeader`n`n--- SECTIONS NOT YET COVERED ---`n$($Again.Text)" `
                -SystemInstruction "$ChunkSystemPrompt`n`n=== OUTPUT SCHEMA (your response must match this structure) ===`n$OutputSchema" `
                -Model $Model -ApiKey $ApiKey -Temperature $Temperature -MaxTokens $ChunkMaxTokens -DocId $ThisDocId
            if ($More) { Add-TopicResultUsage -Total $ChunkState.Usage -Result $More }
        }
        Complete-SentenceSummary -Context $Sentences -Summary $SummaryObject -DocId $ThisDocId
    }

    Write-Host "  │  ✓ Merged ($([int]$Elapsed.TotalSeconds)s total, $ChunkCount chunks)" -ForegroundColor Green

    # -- Tagged-camp-empty check on merged result (warn only; no floors, no retry
    # for chunked — t/4473/t/4519) --------------------------------------------
    if ($Meta.PSObject.Properties['pov_tags']) { $MergedPovTags = @($Meta.pov_tags) } else { $MergedPovTags = @() }
    $DensityCheck = Test-SummaryDensity -SummaryObject $SummaryObject -PovTags $MergedPovTags
    if (-not $DensityCheck.Pass) {
        foreach ($Shortfall in $DensityCheck.Shortfalls) {
            Write-Warning "WARN: ${ThisDocId}: $Shortfall"
        }
    }

    return Finalize-Summary -SummaryObject $SummaryObject -ThisDocId $ThisDocId `
        -TaxonomyVersion $TaxonomyVersion -Model $Model -Temperature $Temperature `
        -Now $Now -SummariesDir $SummariesDir -Doc $Doc -Elapsed $Elapsed -ChunkCount $ChunkCount `
        -TaxonomyJson $TaxonomyJson -MaxTokens $ChunkMaxTokens -EnablePolarityGate $EnablePolarityGate -SnapshotText $SnapshotText `
        -JsonRepaired $ChunkState.JsonRepaired -Truncated $ChunkState.AnyTruncated -OutputTokens $ChunkState.OutputTokens `
        -Usage (ConvertTo-TopicUsageObject -Total $ChunkState.Usage) -TotalApiCalls $ChunkState.Usage.Calls
}

# ============================================================================
# SHARED HELPERS
# ============================================================================

function Test-SummaryDensity {
    <#
    .SYNOPSIS
        WARN-only, no floors, no retry (t/4473/t/4519): a camp named in the
        document's pov_tags with 0 key_points and no empty_cells rationale for
        that camp. When no pov_tags are given, every camp counts as tagged
        (mirrors the CAMP EXPECTATIONS prompt rule).
    #>
    param(
        [object]$SummaryObject,
        [string[]]$PovTags = @()
    )

    # The topic's camps and the shared dictionary-safe reader (Get-SummaryProp.ps1), the same ones used by the merge writer, so the checker sees the
    # exact structure Merge-ChunkSummaries stored. See t/1646.
    $Camps = @((Get-TopicNodePrefixMap).CampKeys)
    $Shortfalls = [System.Collections.Generic.List[string]]::new()

    # Collect camps with an empty_cells rationale (licensed emptiness per REC-1)
    $EmptyCellCamps = [System.Collections.Generic.HashSet[string]]::new()
    $EmptyCells = Get-SummaryProp $SummaryObject 'empty_cells'
    if ($EmptyCells) {
        foreach ($ec in @($EmptyCells)) {
            $ecCamp = Get-SummaryProp $ec 'camp'
            if ($ecCamp) { [void]$EmptyCellCamps.Add($ecCamp) }
        }
    }

    $TaggedCamps = if ($PovTags -and @($PovTags).Count -gt 0) { @($PovTags | Where-Object { $Camps -contains $_ }) } else { @($Camps) }

    # Read through Get-SummaryProp — the merged object is an [ordered] dictionary
    # whose keys are invisible to $x.PSObject.Properties[...], the same blindness
    # that produced the t/1646 key_points false-positive.
    $PovSummaries = Get-SummaryProp $SummaryObject 'pov_summaries'
    foreach ($Camp in $TaggedCamps) {
        $CampData = Get-SummaryProp $PovSummaries $Camp
        $KeyPoints = Get-SummaryProp $CampData 'key_points'
        $Count = if ($KeyPoints) { @($KeyPoints).Count } else { 0 }
        if ($Count -eq 0 -and -not $EmptyCellCamps.Contains($Camp)) {
            $null = $Shortfalls.Add("tagged camp '$Camp' has 0 key_points and no empty_cells rationale")
        }
    }

    return @{
        Pass       = ($Shortfalls.Count -eq 0)
        Shortfalls = @($Shortfalls)
    }
}

function Build-DensityScaledPrompt {
    <#
    .SYNOPSIS
        Fills in the prompt's {{WORD_COUNT}}/{{KP_MAX}}/{{UC_MAX}} placeholders.
        These are "up to" guidance, not floors (t/4473/t/4519) — nothing reads
        them to gate a retry.
    #>
    param(
        [int]$WordCount,
        [string]$Template
    )

    $kpMax = [Math]::Max(8,  [int]($WordCount / 200))
    $ucMax = [Math]::Max(5,  [int]($WordCount / 800))

    Write-Host "  │  ~$WordCount words → key_points up to $kpMax/camp, unmapped up to $ucMax (guidance, not floors)" -ForegroundColor Gray

    return $Template `
        -replace '{{WORD_COUNT}}',   $WordCount `
        -replace '{{KP_MAX}}',       $kpMax `
        -replace '{{UC_MAX}}',       $ucMax
}

function Build-CompactTaxonomy {
    <#
    .SYNOPSIS
        Builds a compact taxonomy context (~5-10K tokens) for prompt injection
        when full RAG embedding is unavailable.
    .DESCRIPTION
        Loads the four taxonomy files and emits only id, category, and label per node.
        This is ~95% smaller than the full taxonomy JSON while still providing
        enough context for the LLM to map claims to node IDs.
    #>
    $TaxDir = Get-TaxonomyDir
    $Lines = [System.Text.StringBuilder]::new()
    [void]$Lines.AppendLine("=== COMPACT TAXONOMY (id | category | label — full descriptions omitted for brevity) ===")
    [void]$Lines.AppendLine("")

    # The files and the section titles come from the active topic's manifest, a read path (t/1973 slice 15): each camp's file -> its label, then the
    # situations file -> 'Situations' (the manifest names no label for the situations bucket).
    $TaxFiles = Get-TopicTaxonomyFileTitleMap

    foreach ($FileName in $TaxFiles.Keys) {
        $FilePath = Join-Path $TaxDir $FileName
        if (-not (Test-Path $FilePath)) { continue }
        $Data = Get-Content $FilePath -Raw | ConvertFrom-Json
        Set-TaxonomyDocumentSelectable -Document $Data -Name $FileName   # prompt only (t/4356)
        [void]$Lines.AppendLine("--- $($TaxFiles[$FileName]) ---")
        foreach ($Node in $Data.nodes) {
            $Cat = if ($null -ne $Node.PSObject.Properties['category'] -and $Node.category) { "[$($Node.category)]" } else { '' }
            [void]$Lines.AppendLine("  $($Node.id) $Cat $($Node.label)")
        }
        [void]$Lines.AppendLine("")
    }

    Write-Verbose "Pipeline: compact taxonomy built (~$([int]($Lines.Length / 4)) tokens est.)"
    return $Lines.ToString()
}

function Build-DocHeader {
    param(
        [hashtable]$Doc,
        [object]$Meta,
        [string]$ThisDocId
    )

    if ($Meta.title) { $Title = $Meta.title } else { $Title = $ThisDocId }
    $PovTags  = $Doc.PovTags -join ', '
    if ($null -ne $Meta.PSObject.Properties['topic_tags'] -and $Meta.topic_tags) { $TopicTags = $Meta.topic_tags -join ', ' } else { $TopicTags = '(none)' }

    return @"
=== DOCUMENT: $ThisDocId ===
Title: $Title
POV tags (pre-classified): $PovTags
Topic tags: $TopicTags
"@
}

function Parse-AIResponse {
    param(
        [string]$RawText,
        [string]$ThisDocId,
        [string]$SummariesDir,
        # t/4479: optional out-parameter, set $true when the repair path below is the one that
        # produced the returned object. $null/unset by default, so existing callers are unaffected.
        [ref]$WasRepaired = $null
    )

    $CleanText = $RawText -replace '(?s)^```json\s*', '' -replace '(?s)\s*```$', ''
    $CleanText = $CleanText.Trim()

    try {
        return ($CleanText | ConvertFrom-Json)
    } catch {
        Write-Host "  │  ⚠ JSON parse failed — attempting repair" -ForegroundColor Yellow
        $Repaired = Repair-TruncatedJson -Text $RawText
        if ($Repaired) {
            try {
                $RepairedObj = $Repaired | ConvertFrom-Json
                if ($WasRepaired) { $WasRepaired.Value = $true }
                return $RepairedObj
            } catch {
                # fall through
            }
        }
        $DebugPath = Join-Path $SummariesDir "${ThisDocId}.debug-raw.txt"
        Write-Utf8NoBom -Path $DebugPath -Value $RawText 
        Write-Host "  │  ✗ Invalid JSON. Raw saved: $DebugPath" -ForegroundColor Red
        return $null
    }
}

$script:ValidStances = @('strongly_aligned','aligned','neutral','opposed','strongly_opposed','not_applicable')

$script:StanceKeywordMap = @{
    strongly_aligned = @('strongly_align','strongly_support','fully_align','fully_support',
                         'enthusiastic','wholehearted','completely_agree','fully_endorse',
                         'strongly agree','fully agree','totally agree','completely support')
    aligned          = @('align','support','agree','endorse','advocate','favor','embrace',
                         'concur','approve','accept','positive','promote','back','champion',
                         'sympathetic','pro','affirmative','encourage')
    opposed          = @('oppose','disagree','reject','dispute','challenge','contest','resist',
                         'deny','refute','counter','critical','against','negative','skeptical',
                         'pushback','push back','object','sucks','bad','wrong','flawed','harmful')
    strongly_opposed = @('strongly_oppose','strongly_disagree','vehemently','adamant',
                         'completely_reject','fundamentally_oppose','categorically',
                         'strongly reject','totally reject','completely disagree','dangerous',
                         'catastrophic','existential threat','reckless','unconscionable')
    not_applicable   = @('not_applicable','n/a','irrelevant','no_stance','no stance','unrelated',
                         'does not address','not relevant','outside scope')
}

function Resolve-Stance {
    param([string]$Raw)

    if ([string]::IsNullOrWhiteSpace($Raw)) { return 'neutral' }

    $Lower = $Raw.Trim().ToLowerInvariant() -replace '[_\-]',' '

    if ($Lower -in $script:ValidStances) { return $Lower }
    $Normalized = $Lower -replace '\s+','_'
    if ($Normalized -in $script:ValidStances) { return $Normalized }

    foreach ($Stance in 'strongly_opposed','strongly_aligned','opposed','aligned','not_applicable') {
        foreach ($Kw in $script:StanceKeywordMap[$Stance]) {
            $KwNorm = $Kw -replace '[_\-]',' '
            if ($Lower -match [regex]::Escape($KwNorm)) { return $Stance }
        }
    }

    return 'neutral'
}

function Get-FinalizeSnapshotText {
    # The snapshot text for the grounding guards: the one passed, else the document's snapshot file when it can be read (with a WARN), else as passed.
    param([string]$SnapshotText, $Doc, [string]$ThisDocId)
    if ([string]::IsNullOrWhiteSpace($SnapshotText)) {
        $SnapFile = Get-SummaryField $Doc 'SnapshotFile'
        if ($SnapFile -and (Test-Path -LiteralPath $SnapFile)) {
            Write-Warning "Finalize-Summary: $ThisDocId : no -SnapshotText passed; reading $SnapFile for the numeric-grounding guard (t/375)"
            $SnapshotText = Read-SnapshotForModel -Path $SnapFile -CallerName 'Finalize-Summary'
        }
    }
    return $SnapshotText
}

function Invoke-FinalizeNumericGrounding {
    # Drops the factual claims that cite numbers the source text does not contain; returns the drop count, or $null when the guard cannot run.
    param($SummaryObject, [string]$SnapshotText, [string]$ThisDocId)
    $NumericUngroundedDropped = $null
    if ([string]::IsNullOrWhiteSpace($SnapshotText)) {
        Write-Warning "Finalize-Summary: $ThisDocId : no snapshot text available; numeric-grounding guard skipped (t/375)"
    } else {
        $NumericUngroundedDropped = Remove-NumericallyUngroundedClaims -SummaryObject $SummaryObject -SnapshotText $SnapshotText -ThisDocId $ThisDocId
        if ($NumericUngroundedDropped -gt 0) {
            Write-Host "  │  numeric-grounding: $NumericUngroundedDropped factual claim(s) dropped" -ForegroundColor DarkYellow
        }
    }
    return $NumericUngroundedDropped
}

function Invoke-FinalizeVerbatimGrounding {
    # Keeps each key_point quote that is in the source text and drops the rest; returns Snapped, Dropped, Interleaved and Quotes (all $null when the guard cannot run).
    param($SummaryObject, [string]$SnapshotText, [string]$ThisDocId)
    $VerbatimSnapped = $null
    $VerbatimDropped = $null
    $VerbatimInterleaved = $null
    $VerbatimQuotes = $null
    if ([string]::IsNullOrWhiteSpace($SnapshotText)) {
        Write-Warning "Finalize-Summary: $ThisDocId : no snapshot text available; verbatim-grounding guard skipped (t/389)"
    } else {
        $VerbatimResult = Repair-SummaryKeyPointVerbatim -SummaryObject $SummaryObject -SnapshotText $SnapshotText -ThisDocId $ThisDocId
        $VerbatimSnapped = $VerbatimResult.Snapped
        $VerbatimDropped = $VerbatimResult.Dropped
        $VerbatimInterleaved = $VerbatimResult.Interleaved
        $VerbatimQuotes = $VerbatimResult.Quotes
        if ($VerbatimSnapped -gt 0 -or $VerbatimDropped -gt 0 -or $VerbatimInterleaved -gt 0) {
            Write-Host "  │  verbatim-grounding: $VerbatimSnapped snapped, $VerbatimDropped dropped, $VerbatimInterleaved kept as written (interleaved layout)" -ForegroundColor DarkYellow
        }
        # t/1146: observation only (WARN per key_point and one line per run); nothing is dropped, edited or stored.
        $S1Result = Measure-SummarySentenceOneNumber -SummaryObject $SummaryObject -ThisDocId $ThisDocId
        if ($S1Result.Flagged -gt 0) {
            Write-Host "  │  s1_number_not_in_quote: $($S1Result.Flagged) of $($S1Result.Checked) key_points (sentence 1 has a number its quote lacks; observation only)" -ForegroundColor DarkYellow
        }
    }
    return [PSCustomObject]@{ Snapped = $VerbatimSnapped; Dropped = $VerbatimDropped; Interleaved = $VerbatimInterleaved; Quotes = $VerbatimQuotes }
}

function Invoke-FinalizeClaimSentenceCheck {
    # t/3395: on a topic other than AI, whose request asks a claim with a figure for the document's sentence, the claim is checked against it.
    param($SummaryObject, [string]$SnapshotText, [string]$ThisDocId)
    $TopicId = [string](Get-AITriadTopicManifestForRead -DataRoot ([string](Get-DataRoot)))['topic']['id']
    if ($TopicId -ceq 'ai-policy') { return }
    if ([string]::IsNullOrWhiteSpace($SnapshotText)) {
        Write-Warning "Finalize-Summary: $ThisDocId : no snapshot text available; claims with figures were not checked against the document (t/3395)"
        return
    }
    $Check = Repair-SummaryClaimSentence -SummaryObject $SummaryObject -SnapshotText $SnapshotText -ThisDocId $ThisDocId
    if ($Check.Checked) { Write-Host "  │  claim-sentence: $($Check.Checked) claim(s) with a figure checked, $($Check.Dropped) dropped" -ForegroundColor DarkYellow }
}

function Invoke-FinalizeKeyPointReadingCheck {
    # t/3395: only a topic other than AI asks for a marked camp reading. $null for the AI topic, so its model_info is unchanged.
    param($SummaryObject, [string]$ThisDocId)
    $TopicId = [string](Get-AITriadTopicManifestForRead -DataRoot ([string](Get-DataRoot)))['topic']['id']
    if ($TopicId -ceq 'ai-policy') { return $null }
    Test-SummaryKeyPointReading -SummaryObject $SummaryObject -ThisDocId $ThisDocId
}

function Invoke-SummaryGroundingGuards {
    <#
    .SYNOPSIS
        The guards every summary passes before it is written, on both write paths (Finalize-Summary and Invoke-POVSummary, t/2926):
        the camp-bridge filter (t/4742), then numeric grounding (t/375), then verbatim grounding (t/389). The order is pinned here.
        With no snapshot text the last two cannot run: they WARN and report $null.
    #>
    param($SummaryObject, [string]$SnapshotText, [string]$ThisDocId, $PovTags, [string]$Caller = 'Finalize-Summary')
    # The guards' warnings name Finalize-Summary; another write path names itself (t/2926).
    $Result = $null
    # 'Continue' only around the guards, so every warning reaches the redirect; the re-emit below follows the caller's own preference.
    & {
        $WarningPreference = 'Continue'
        Invoke-SummaryGroundingGuardSet -SummaryObject $SummaryObject -SnapshotText $SnapshotText -ThisDocId $ThisDocId -PovTags $PovTags
    } 3>&1 | ForEach-Object {
        if ($_ -is [System.Management.Automation.WarningRecord]) { Write-Warning ($_.Message -replace '^Finalize-Summary:', "${Caller}:") } else { $Result = $_ }
    }
    $Result
}

function Invoke-SummaryGroundingGuardSet {
    # The guard calls themselves, in the pinned order; Invoke-SummaryGroundingGuards is the entry point.
    param($SummaryObject, [string]$SnapshotText, [string]$ThisDocId, $PovTags)
    # Drops, not flags, so what the two grounding guards see is what persists.
    $Stats = @{ Trimmed = 0 }
    $Dropped = Invoke-SummaryCampBridgeFilter -SummaryObject $SummaryObject -ThisDocId $ThisDocId -PovTags $PovTags -Stats $Stats
    if ($Dropped -gt 0) { Write-Host "  │  camp-bridge: $Dropped key_point(s) dropped" -ForegroundColor DarkYellow }
    $Numeric = Invoke-FinalizeNumericGrounding -SummaryObject $SummaryObject -SnapshotText $SnapshotText -ThisDocId $ThisDocId
    $Verbatim = Invoke-FinalizeVerbatimGrounding -SummaryObject $SummaryObject -SnapshotText $SnapshotText -ThisDocId $ThisDocId
    Invoke-FinalizeClaimSentenceCheck -SummaryObject $SummaryObject -SnapshotText $SnapshotText -ThisDocId $ThisDocId
    $Unhedged = Invoke-FinalizeKeyPointReadingCheck -SummaryObject $SummaryObject -ThisDocId $ThisDocId
    @{
        ReadingsUnhedged         = $Unhedged
        CampBridgeDropped        = $Dropped
        CampBridgeTrimmed        = $(if ($null -eq $Dropped) { $null } else { [int]$Stats['Trimmed'] })   # both $null: the filter was not applied
        NumericUngroundedDropped = $Numeric
        VerbatimSnapped          = $Verbatim.Snapped
        VerbatimDropped          = $Verbatim.Dropped
        VerbatimInterleaved      = $Verbatim.Interleaved
        VerbatimQuotes           = $Verbatim.Quotes
    }
}

function Get-FinalizeClaimsAndConcepts {
    # The summary's factual claims and unmapped concepts, each @() when absent or null.
    param($SummaryObject)
    $SoProps = $SummaryObject.PSObject.Properties
    if ($SoProps['factual_claims'] -and $null -ne $SummaryObject.factual_claims) { $FactualClaims = $SummaryObject.factual_claims } else { $FactualClaims = @() }
    if ($SoProps['unmapped_concepts'] -and $null -ne $SummaryObject.unmapped_concepts) { $UnmappedConcs = $SummaryObject.unmapped_concepts } else { $UnmappedConcs = @() }
    return [PSCustomObject]@{ FactualClaims = $FactualClaims; UnmappedConcs = $UnmappedConcs }
}

function Get-FinalizeZeroKeyPointNote {
    # The warning note when no camp has any key point (t/1076), or $null; the WARN is written here.
    param($SummaryObject, $DocPovTags, [string]$ThisDocId)
    $ZeroKpNote = $null
    # Not wrapped in @(): the helper returns the array with a unary comma, so @() would count 1.
    $FinalKeyPoints = Get-SummaryCampKeyPoints -SummaryObject $SummaryObject
    if ($FinalKeyPoints.Count -eq 0) {
        $TagList = @($DocPovTags) -join ', '
        $KnownCamps = @($DocPovTags | Where-Object { $_ -in (Get-TopicNodePrefixMap).CampKeys })
        if ($KnownCamps.Count -eq 0) {
            $ZeroKpNote = "0 key_points: all camps untagged (pov_tags: $TagList)"
        } else {
            $ZeroKpNote = "0 key_points (pov_tags: $TagList)"
        }
        Write-Warning "Finalize-Summary: $ThisDocId : $ZeroKpNote"
    }
    return $ZeroKpNote
}

function Finalize-Summary {
    param(
        [object]$SummaryObject,
        [string]$ThisDocId,
        [string]$TaxonomyVersion,
        [string]$Model,
        [double]$Temperature,
        [string]$Now,
        [string]$SummariesDir,
        [hashtable]$Doc,
        [TimeSpan]$Elapsed,
        [int]$ChunkCount = 0,
        [string]$TaxonomyJson = '',
        [object]$FireStats = $null,
        # The extraction call's MaxTokens, recorded as model_info.max_tokens (t/4079). Both callers pass
        # it; when it is not passed it is unknown here, so it is recorded as null, not guessed.
        [object]$MaxTokens = $null,
        # Explicit since t/4136: it used to resolve from the caller's scope. Default matches
        # Invoke-DocumentSummary's (gate ON, t/2912); both callers pass it.
        [bool]$EnablePolarityGate = $true,
        # t/4479: forensic/additive observability fields, nothing branches on them -- the exemption
        # lapses the moment a consumer branches on json_repaired/truncated/output_tokens. $null
        # means "unknown to this caller", never a guessed value.
        [object]$JsonRepaired = $false,
        [object]$Truncated = $null,
        [object]$OutputTokens = $null,
        [object]$Usage = $null,
        [int]$TotalApiCalls = 0,
        # t/375: the text the model summarized, for the numeric-grounding guard. Both callers pass it.
        [string]$SnapshotText = ''
    )

    # -- Schema validation and normalization (Gap 3.4) -------------------------
    # Steps live in FinalizeSummarySteps.ps1 (t/4136). Both callers pass a PSCustomObject; the steps
    # also accept an IDictionary.
    $SchemaErrors = Repair-SummarySchema -SummaryObject $SummaryObject -Model $Model
    if ($SchemaErrors.Count -gt 0 -and -not (Test-SummaryField $SummaryObject 'pov_summaries')) {
        $failure = @{ Success = $false; DocId = $ThisDocId; Error = "Schema validation failed: $($SchemaErrors -join '; ')" }
        if ($null -ne $Usage) { $failure['Usage'] = $Usage }
        if ($TotalApiCalls -gt 0) { $failure['total_api_calls'] = $TotalApiCalls }
        return $failure
    }

    # -- Validate stance values and gather counts --------------------------------
    $StanceCounts = Update-SummaryStances -SummaryObject $SummaryObject
    $TotalPoints  = $StanceCounts.TotalPoints
    $NullNodes    = $StanceCounts.NullNodes

    # -- Validate taxonomy_node_id existence (Gap 3.1) ---------------------------
    # Each rerouted key_point is one more unmapped point.
    $InvalidNodeIds = Move-HallucinatedNodeIdsToUnmapped -SummaryObject $SummaryObject
    $NullNodes += $InvalidNodeIds.Count

    # -- Cross-camp consistency check (Gap 3.3) --------------------------------
    $CrossCampWarnings = Get-CrossCampAgreementWarnings -SummaryObject $SummaryObject
    foreach ($Warn in $CrossCampWarnings) {
        Write-Host "  │  ⚠ $Warn" -ForegroundColor Yellow
    }

    # -- Enrichment passes, in the pinned order (t/2288, t/2739, t/2357, t/2286, t/4742) --
    # Each lives in FinalizeSummarySteps.ps1 (t/4136 B2) with its own skip guard.
    Invoke-SummaryRetrievalConfidencePass -SummaryObject $SummaryObject
    Invoke-SummaryPolarityGate -SummaryObject $SummaryObject -EnablePolarityGate $EnablePolarityGate
    Invoke-SummaryMechanism5Pass -SummaryObject $SummaryObject
    Invoke-SummaryExcludesVetoPass -SummaryObject $SummaryObject
    # Camp-bridge mechanical post-check (t/4742, CL spec t/4600#6) -- runs last so every point that
    # reaches it has already run the gauntlet of the earlier passes; drops, not flags, so TotalPoints
    # below reflects what actually persists.
    # Get-SummaryField, not $Doc.PovTags: some callers' $Doc hashtable fixtures carry no 'PovTags'
    # key at all, and dot-access on an absent hashtable key throws under StrictMode (t/4742).
    $DocPovTags = Get-SummaryField $Doc 'PovTags'
    $SnapshotText = Get-FinalizeSnapshotText -SnapshotText $SnapshotText -Doc $Doc -ThisDocId $ThisDocId
    # The three grounding guards, shared with Invoke-POVSummary (t/2926), in one order.
    $Guards = Invoke-SummaryGroundingGuards -SummaryObject $SummaryObject -SnapshotText $SnapshotText -ThisDocId $ThisDocId -PovTags $DocPovTags
    $CampBridgeDropped = $Guards.CampBridgeDropped
    $CampBridgeTrimmed = $Guards.CampBridgeTrimmed
    if ($null -ne $CampBridgeDropped) { $TotalPoints -= $CampBridgeDropped }
    $NumericUngroundedDropped = $Guards.NumericUngroundedDropped
    $VerbatimSnapped = $Guards.VerbatimSnapped
    $VerbatimDropped = $Guards.VerbatimDropped
    $VerbatimInterleaved = $Guards.VerbatimInterleaved
    $VerbatimQuotes = $Guards.VerbatimQuotes

    $ClaimsAndConcepts = Get-FinalizeClaimsAndConcepts -SummaryObject $SummaryObject
    $FactualClaims = $ClaimsAndConcepts.FactualClaims
    $UnmappedConcs = $ClaimsAndConcepts.UnmappedConcs
    $FactualCount   = @($FactualClaims).Count
    $UnmappedCount  = @($UnmappedConcs).Count
    # empty_cells (t/4473/t/4519): forensic/additive, default [] — point-of-use exemption, lib/ai-client/types.ts model.
    $EmptyCellsVal = Get-SummaryProp $SummaryObject 'empty_cells'
    if (-not $EmptyCellsVal) { $EmptyCellsVal = @() }

    if ($ChunkCount -gt 0) { $ChunkLabel = " ($ChunkCount chunks)" } else { $ChunkLabel = '' }
    Write-Host "  │  points: $TotalPoints ($NullNodes unmapped)  factual: $FactualCount  new_concepts: $UnmappedCount$ChunkLabel" -ForegroundColor Gray

    # -- Cross-POV fuzzy match on unmapped concepts ----------------------------
    $Unmapped      = Resolve-SummaryUnmappedConcepts -SummaryObject $SummaryObject -UnmappedConcs $UnmappedConcs -UnmappedCount $UnmappedCount
    $UnmappedConcs = $Unmapped.Concepts
    $UnmappedCount = $Unmapped.Count

    # -- Write summaries/<doc-id>.json ----------------------------------------
    $ModelInfo = New-SummaryModelInfo -Model $Model -Temperature $Temperature -TaxonomyJson $TaxonomyJson `
        -ChunkCount $ChunkCount -FireStats $FireStats -MaxTokens $MaxTokens `
        -JsonRepaired $JsonRepaired -Truncated $Truncated -OutputTokens $OutputTokens `
        -CampBridgeDropped $CampBridgeDropped -CampBridgeTrimmed $CampBridgeTrimmed -NumericUngroundedDropped $NumericUngroundedDropped -ReadingsUnhedged $Guards['ReadingsUnhedged'] `
        -VerbatimSnapped $VerbatimSnapped -VerbatimDropped $VerbatimDropped `
        -VerbatimInterleaved $VerbatimInterleaved -VerbatimQuotes $VerbatimQuotes

    # -- Build context-rot metrics from stages collected during processing ----
    $ContextRotStages = @($script:ContextRotStages)
    $ContextRotObj = if ($ContextRotStages.Count -gt 0) {
        New-ContextRotMetrics -Pipeline 'summary' -DocId $ThisDocId -Stages $ContextRotStages
    } else { $null }

    $FinalSummary = New-SummaryDocument -DocId $ThisDocId -TaxonomyVersion $TaxonomyVersion -Now $Now `
        -ModelInfo $ModelInfo -ContextRot $ContextRotObj -SummaryObject $SummaryObject `
        -FactualClaims $FactualClaims -UnmappedConcepts $UnmappedConcs -EmptyCells $EmptyCellsVal `
        -SchemaErrors $SchemaErrors -InvalidNodeIds $InvalidNodeIds -CrossCampWarnings $CrossCampWarnings
    $WriteFailure = Write-SummaryDocument -SummariesDir $SummariesDir -DocId $ThisDocId -Document $FinalSummary
    if ($WriteFailure) {
        if ($null -ne $Usage) { $WriteFailure['Usage'] = $Usage }
        if ($TotalApiCalls -gt 0) { $WriteFailure['total_api_calls'] = $TotalApiCalls }
        return $WriteFailure
    }

    # -- Update metadata.json -------------------------------------------------
    Update-SummaryMetadata -Doc $Doc -TaxonomyVersion $TaxonomyVersion -Now $Now -FactualClaims $FactualClaims `
        -FactualCount $FactualCount -TotalPoints $TotalPoints -UnmappedCount $UnmappedCount `
        -ContextRot $ContextRotObj -ContextRotStages $ContextRotStages

    # -- Zero key_points across all three camps (t/1076) -----------------------
    # Counted after every drop above, from what was written. Nothing on disk changes: the summary is
    # still saved, but the outcome says so instead of reporting a silent success. A doc with no camp
    # tag (none of accelerationist/safetyist/skeptic) can legitimately end here.
    $ZeroKpNote = Get-FinalizeZeroKeyPointNote -SummaryObject $SummaryObject -DocPovTags $DocPovTags -ThisDocId $ThisDocId

    Write-Host "  └─ ✓ Done: summaries/$ThisDocId.json" -ForegroundColor Green

    $Outcome = @{
        Success       = $true
        DocId         = $ThisDocId
        TotalPoints   = $TotalPoints
        NullNodes     = $NullNodes
        FactualCount  = $FactualCount
        UnmappedCount = $UnmappedCount
        ElapsedSecs   = [int]$Elapsed.TotalSeconds
        ChunkCount    = $ChunkCount
    }
    if ($ZeroKpNote) { $Outcome['Warning'] = $ZeroKpNote }
    # t/3710: a saved summary with no key points or no claims is listed in the run's report.
    $Empty = Get-EmptySummaryNotice -Summary $FinalSummary -DocId $ThisDocId -MetaFile (Get-SummaryField $Doc 'MetaFile')
    if ($Empty) { $Outcome['EmptyNotice'] = $Empty }
    if ($null -ne $Usage) { $Outcome['Usage'] = $Usage }
    if ($TotalApiCalls -gt 0) { $Outcome['total_api_calls'] = $TotalApiCalls }
    return $Outcome
}
