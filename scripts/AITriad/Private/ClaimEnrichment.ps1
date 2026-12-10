# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1453 (t/1412 step E): the enrichment passes of claim-enrichment-spec-v2 over a stored claim run. Every pass reads runs/<run>/claims.jsonl,
# never edits it, and writes enrich/<pass>.<cfg12>.<ext> (E0): an existing file is never changed, and manifest.enrich_current points at the
# file readers should use. Model and embedding calls are injected (-Caller, -Embedder), so every test runs at $0; model calls go through the
# spend ledger (hard cap, resume) and need a pinned model id.
#
#   Get-ClaimEnrichRun           resolves a document's run directory (current.json, or -RunId) and reads claims and manifest
#   Write-ClaimEnrichFile        the immutable enrich file for one pass + config, and the manifest.enrich_current update
#   Invoke-ClaimEmbeddingPass    E7: enrich/embeddings.<cfg12>.npy + embeddings.index.<cfg12>.json (float32, L2-normalised, one row per claim)
#   Read-ClaimEmbeddingFile      the matrix and index of an E7 file
#   Invoke-ClaimStancePass       E1: top-3 nodes by cosine, 0.45 cut, one pairwise call per candidate, node_description_hash on every row

$script:ClaimStanceLabels = @('supports', 'disputes', 'qualifies', 'mentions', 'none')
$script:ClaimStanceSchema = @{ type = 'object'; properties = @{ stance = @{ type = 'string'; enum = @('supports', 'disputes', 'qualifies', 'mentions', 'none') }; reason = @{ type = 'string' } }; required = @('stance', 'reason') }
$script:ClaimStanceCut = 0.45
$script:ClaimStanceTopK = 3
$script:ClaimStanceReasonWords = 25

function Get-ClaimEnrichRun {
    <#
    .SYNOPSIS
        The run a pass works on: -RunId, or the one current.json names. Returns { RunDir; RunId; DocId; Manifest; Claims }.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$StoreRoot, [Parameter(Mandatory)][string]$DocId, [string]$RunId)
    Set-StrictMode -Version Latest
    Assert-ClaimDocIdV2 -DocId $DocId
    $docDir = Join-Path $StoreRoot $DocId
    if (-not $RunId) {
        $cur = Join-Path $docDir 'current.json'
        if (-not (Test-Path -LiteralPath $cur -PathType Leaf)) {
            throw (New-ActionableError -AsErrorRecord -Goal 'Enrich a claim run' -Problem "$DocId has no current.json: no run passed its checks." -Location 'ClaimEnrichment.ps1: Get-ClaimEnrichRun' -NextSteps @('Pass -RunId to enrich a run that is not current', 'Or fix the run so checks.passed is true'))
        }
        $RunId = [string](([System.IO.File]::ReadAllText($cur) | ConvertFrom-Json).run_id)
    }
    if ($RunId -cnotmatch '^[A-Za-z0-9._-]+$') {
        throw (New-ActionableError -AsErrorRecord -Goal 'Enrich a claim run' -Problem "Run id '$RunId' is not a plain file name." -Location 'ClaimEnrichment.ps1: Get-ClaimEnrichRun' -NextSteps @('Use the run id from current.json'))
    }
    $runDir = Join-Path (Join-Path $docDir 'runs') $RunId
    $mf = Join-Path $runDir 'manifest.json'
    if (-not (Test-Path -LiteralPath $mf -PathType Leaf)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Enrich a claim run' -Problem "No manifest at $mf." -Location 'ClaimEnrichment.ps1: Get-ClaimEnrichRun' -NextSteps @('Check the store root, doc id and run id'))
    }
    $claims = @(Get-Content -LiteralPath (Join-Path $runDir 'claims.jsonl') -Encoding utf8 | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
    [pscustomobject]@{ RunDir = $runDir; RunId = $RunId; DocId = $DocId; Manifest = ([System.IO.File]::ReadAllText($mf) | ConvertFrom-Json); Claims = $claims }
}

function Write-ClaimEnrichFile {
    <#
    .SYNOPSIS
        Writes enrich/<Pass>.<cfg12>.<Ext> once (E0: never edits an existing file) and points manifest.enrich_current[<Key>] at it.
        A file of that name that already exists is the same config on the same run: it is kept, not rewritten, and only the pointer moves.
    .PARAMETER Text
        The file body (UTF-8, no BOM). Ignored when -Bytes is given.
    .OUTPUTS
        { File; Written ($false when the file already existed) }
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Run, [Parameter(Mandatory)][string]$Pass, [Parameter(Mandatory)][string]$ConfigSha256, [Parameter(Mandatory)][string]$Ext,
        [string]$Text, [byte[]]$Bytes, [string]$Key, [hashtable]$ManifestExtra = @{}
    )
    Set-StrictMode -Version Latest
    if (-not $Key) { $Key = $Pass }
    $dir = Join-Path $Run.RunDir 'enrich'
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $name = "$Pass.$($ConfigSha256.Substring(0, 12)).$Ext"
    $path = Join-Path $dir $name
    $written = $false
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        if ($PSBoundParameters.ContainsKey('Bytes')) { [System.IO.File]::WriteAllBytes($path, $Bytes) } else { Write-Utf8NoBom -Path $path -Value $Text -NoNewline }
        $written = $true
    }
    $mfPath = Join-Path $Run.RunDir 'manifest.json'
    $m = [System.IO.File]::ReadAllText($mfPath) | ConvertFrom-Json -AsHashtable
    if (-not $m.ContainsKey('enrich_current') -or $null -eq $m['enrich_current']) { $m['enrich_current'] = [ordered]@{} }
    $m['enrich_current'][$Key] = "enrich/$name"
    foreach ($k in $ManifestExtra.Keys) { $m[$k] = $ManifestExtra[$k] }
    Write-Utf8NoBom -Path $mfPath -Value ($m | ConvertTo-Json -Depth 12)
    [pscustomobject]@{ File = $path; Written = $written }
}

function ConvertTo-ClaimNpyBytes {
    # NumPy .npy v1.0, little-endian float32, C order. Header padded with spaces to a multiple of 64 bytes and ended with LF.
    [CmdletBinding()]
    [OutputType([byte[]])]
    param([Parameter(Mandatory)][AllowEmptyCollection()][double[][]]$Rows, [int]$Dim = 384)
    Set-StrictMode -Version Latest
    $n = @($Rows).Count
    $hdr = "{'descr': '<f4', 'fortran_order': False, 'shape': ($n, $Dim), }"
    $pad = 64 - ((10 + $hdr.Length + 1) % 64); if ($pad -eq 64) { $pad = 0 }
    $hdr = $hdr + (' ' * $pad) + "`n"
    $ms = [System.IO.MemoryStream]::new()
    $ms.Write([byte[]]@(0x93, 0x4E, 0x55, 0x4D, 0x50, 0x59, 1, 0), 0, 8)
    $hl = [System.BitConverter]::GetBytes([uint16]$hdr.Length); $ms.Write($hl, 0, 2)
    $hb = [System.Text.Encoding]::ASCII.GetBytes($hdr); $ms.Write($hb, 0, $hb.Length)
    foreach ($r in $Rows) {
        if ($r.Count -ne $Dim) { throw (New-ActionableError -AsErrorRecord -Goal 'Write an embedding matrix' -Problem "A vector has $($r.Count) values, not $Dim." -Location 'ClaimEnrichment.ps1: ConvertTo-ClaimNpyBytes' -NextSteps @('Use all-MiniLM-L6-v2 (384 dimensions)')) }
        foreach ($v in $r) { $b = [System.BitConverter]::GetBytes([single]$v); $ms.Write($b, 0, 4) }
    }
    $ms.ToArray()
}

function Read-ClaimNpyRows {
    # Reads a v1.0 float32 2-D .npy into an array of double[] rows.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path)
    Set-StrictMode -Version Latest
    $b = [System.IO.File]::ReadAllBytes($Path)
    if ($b.Length -lt 10 -or $b[0] -ne 0x93 -or [System.Text.Encoding]::ASCII.GetString($b, 1, 5) -ne 'NUMPY') { throw (New-ActionableError -AsErrorRecord -Goal 'Read an embedding matrix' -Problem "$Path is not a .npy file." -Location 'ClaimEnrichment.ps1: Read-ClaimNpyRows' -NextSteps @('Regenerate it with Invoke-ClaimEmbeddingPass')) }
    $hl = [System.BitConverter]::ToUInt16($b, 8)
    $hdr = [System.Text.Encoding]::ASCII.GetString($b, 10, $hl)
    $shapeOk = $hdr -match "shape': \((\d+), (\d+)\)"
    $n = if ($shapeOk) { [int]$Matches[1] } else { 0 }; $d = if ($shapeOk) { [int]$Matches[2] } else { 0 }
    if (-not $shapeOk -or $hdr -notmatch '<f4') { throw (New-ActionableError -AsErrorRecord -Goal 'Read an embedding matrix' -Problem "Unsupported .npy header: $hdr" -Location 'ClaimEnrichment.ps1: Read-ClaimNpyRows' -NextSteps @('Regenerate it with Invoke-ClaimEmbeddingPass')) }
    $rows = [System.Collections.Generic.List[double[]]]::new()
    for ($i = 0; $i -lt $n; $i++) {
        $r = [double[]]::new($d)
        for ($j = 0; $j -lt $d; $j++) { $r[$j] = [double][System.BitConverter]::ToSingle($b, 10 + $hl + 4 * ($i * $d + $j)) }
        $rows.Add($r)
    }
    , @($rows)
}

function Get-ClaimCosine {
    # Cosine of two vectors (both normalised in practice; normalised again here so a stored node vector need not be).
    [CmdletBinding()]
    [OutputType([double])]
    param([Parameter(Mandatory)][double[]]$A, [Parameter(Mandatory)][double[]]$B)
    $dot = 0.0; $na = 0.0; $nb = 0.0
    for ($i = 0; $i -lt $A.Length; $i++) { $dot += $A[$i] * $B[$i]; $na += $A[$i] * $A[$i]; $nb += $B[$i] * $B[$i] }
    if ($na -eq 0 -or $nb -eq 0) { return 0.0 }
    $dot / ([Math]::Sqrt($na) * [Math]::Sqrt($nb))
}

function Invoke-ClaimEmbeddingPass {
    <#
    .SYNOPSIS
        E7: one L2-normalised all-MiniLM-L6-v2 vector per claim (the proposition), local, no model spend. Writes enrich/embeddings.<cfg12>.npy
        and embeddings.index.<cfg12>.json ({ model, dim, claim_ids }), records embedding_model and the matrix sha256 in the manifest.
    .PARAMETER Embedder
        Scriptblock ($Texts, $Ids) -> hashtable id -> double[]; defaults to Get-TextEmbedding. A $null return is an error: a pass never invents vectors.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Run, [scriptblock]$Embedder, [string]$EmbeddingModel = 'all-MiniLM-L6-v2')  # model-lint:allow-pin embedding model (sentence-transformers), not an ai-models.json LLM backend
    Set-StrictMode -Version Latest
    if (-not $Embedder) { $Embedder = { param($t, $i) Get-TextEmbedding -Texts $t -Ids $i } }
    $claims = @($Run.Claims)
    $ids = @($claims | ForEach-Object { [string]$_.claim_id }); $texts = @($claims | ForEach-Object { [string]$_.proposition })
    $emb = if ($claims.Count -gt 0) { & $Embedder $texts $ids } else { @{} }
    if ($null -eq $emb) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Embed the claims of a run (E7)' -Problem 'The embedder returned nothing (Python or sentence-transformers is unavailable).' -Location 'ClaimEnrichment.ps1: Invoke-ClaimEmbeddingPass' -NextSteps @('Run Test-DepPythonEmbeddings', 'No fallback vectors are written'))
    }
    $rows = [System.Collections.Generic.List[double[]]]::new()
    foreach ($id in $ids) {
        if (-not $emb.ContainsKey($id)) { throw (New-ActionableError -AsErrorRecord -Goal 'Embed the claims of a run (E7)' -Problem "No vector for $id." -Location 'ClaimEnrichment.ps1: Invoke-ClaimEmbeddingPass' -NextSteps @('Rerun; a partial matrix is never written')) }
        $v = [double[]]$emb[$id]; $norm = [Math]::Sqrt(($v | ForEach-Object { $_ * $_ } | Measure-Object -Sum).Sum)
        if ($norm -eq 0) { throw (New-ActionableError -AsErrorRecord -Goal 'Embed the claims of a run (E7)' -Problem "The vector for $id is all zeros." -Location 'ClaimEnrichment.ps1: Invoke-ClaimEmbeddingPass' -NextSteps @('Check the claim proposition')) }
        $rows.Add([double[]]@($v | ForEach-Object { $_ / $norm }))
    }
    $bytes = ConvertTo-ClaimNpyBytes -Rows @($rows)
    $matrixSha = [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::HashData($bytes)).Replace('-', '').ToLowerInvariant()
    $cfg = Get-ClaimSha256Hex -Text (@('embeddings', $EmbeddingModel, 384, ($ids -join ',') , (($claims | ForEach-Object { $_.proposition_sha256 }) -join ',')) -join '|')
    $index = [ordered]@{ model = $EmbeddingModel; dim = 384; matrix_sha256 = $matrixSha; claim_ids = @($ids) }
    $npy = Write-ClaimEnrichFile -Run $Run -Pass 'embeddings' -ConfigSha256 $cfg -Ext 'npy' -Bytes $bytes -Key 'embeddings' -ManifestExtra @{ embedding_model = $EmbeddingModel; embedding_matrix_sha256 = $matrixSha }
    $idx = Write-ClaimEnrichFile -Run $Run -Pass 'embeddings.index' -ConfigSha256 $cfg -Ext 'json' -Text ($index | ConvertTo-Json -Depth 4) -Key 'embeddings_index'
    [pscustomobject]@{ Matrix = $npy.File; Index = $idx.File; Claims = $ids.Count; MatrixSha256 = $matrixSha; Config = $cfg }
}

function Read-ClaimEmbeddingFile {
    # The E7 matrix a run's manifest points at, as { Ids; Vectors (hashtable id -> double[]) }.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Run)
    Set-StrictMode -Version Latest
    $cur = $Run.Manifest.enrich_current
    if ($null -eq $cur -or -not $cur.PSObject.Properties['embeddings'] -or -not $cur.PSObject.Properties['embeddings_index']) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Read the claim embeddings' -Problem "Run $($Run.RunId) has no E7 embeddings in manifest.enrich_current." -Location 'ClaimEnrichment.ps1: Read-ClaimEmbeddingFile' -NextSteps @('Run Invoke-ClaimEmbeddingPass first'))
    }
    $idx = [System.IO.File]::ReadAllText((Join-Path $Run.RunDir $cur.embeddings_index)) | ConvertFrom-Json
    $rows = Read-ClaimNpyRows -Path (Join-Path $Run.RunDir $cur.embeddings)
    $ids = @($idx.claim_ids)
    if ($rows.Count -ne $ids.Count) { throw (New-ActionableError -AsErrorRecord -Goal 'Read the claim embeddings' -Problem "The matrix has $($rows.Count) rows but the index lists $($ids.Count) claims." -Location 'ClaimEnrichment.ps1: Read-ClaimEmbeddingFile' -NextSteps @('Regenerate with Invoke-ClaimEmbeddingPass')) }
    $h = @{}; for ($i = 0; $i -lt $ids.Count; $i++) { $h[[string]$ids[$i]] = $rows[$i] }
    [pscustomobject]@{ Ids = $ids; Vectors = $h }
}

function Get-ClaimStanceCandidates {
    <#
    .SYNOPSIS
        The top-K nodes by cosine across ALL nodes (every perspective and the cross-cutting ones, E1), ranked from 1. Ties break on node id so the
        order is deterministic.
    .PARAMETER Nodes
        Objects { id; label; description }. NodeVectors maps id -> double[].
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][double[]]$ClaimVector, [Parameter(Mandatory)][object[]]$Nodes, [Parameter(Mandatory)][hashtable]$NodeVectors, [int]$TopK = $script:ClaimStanceTopK)
    Set-StrictMode -Version Latest
    $scored = foreach ($n in $Nodes) {
        if (-not $NodeVectors.ContainsKey([string]$n.id)) { continue }
        [pscustomobject]@{ Node = $n; Cosine = (Get-ClaimCosine -A $ClaimVector -B ([double[]]$NodeVectors[[string]$n.id])) }
    }
    $top = @($scored | Sort-Object -Property @{ Expression = 'Cosine'; Descending = $true }, @{ Expression = { [string]$_.Node.id } } | Select-Object -First $TopK)
    $rank = 0
    foreach ($t in $top) { $rank++; $t | Add-Member -NotePropertyName Rank -NotePropertyValue $rank -PassThru }
}

function Get-ClaimStanceConfigSha256 {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$PromptSha256, [Parameter(Mandatory)][string]$Model, [Parameter(Mandatory)][string]$EmbeddingMatrixSha256, [double]$Cut = $script:ClaimStanceCut, [int]$TopK = $script:ClaimStanceTopK)
    Get-ClaimSha256Hex -Text (@('stance', $PromptSha256, $Model, $EmbeddingMatrixSha256, $Cut, $TopK, ($script:ClaimStanceSchema | ConvertTo-Json -Depth 6 -Compress)) -join '|')
}

function Invoke-ClaimStancePass {
    <#
    .SYNOPSIS
        E1: links each claim to the top-3 taxonomy nodes by cosine with a stance. A candidate under the 0.45 cut gets stance 'none' and no call.
        One pairwise call per (claim, node) with the prompt text of Comp-Linguist's stance-v2a (the judge prompt that labelled the t/1409 gold set,
        unchanged): system = the prompt, user = "Position: <label>\n<description>\n\nClaim: <proposition>". A reply that does not parse, or names a
        label outside the five, writes no row and a WARN (E0). Each claim is checkpointed in the ledger, so a rerun with the same ledger pays for
        no finished claim twice. If the cap halts the pass nothing is written (a partial file must not become enrich_current); the checkpoints stay.
    .PARAMETER Nodes
        { id; label; description } per taxonomy node. NodeVectors: id -> double[] (the description vectors, same model as E7).
    .PARAMETER Caller
        Scriptblock ($Prompt, $System, $Schema) returning { Text; FinishedByLength; Usage }.
    .OUTPUTS
        { File; Rows; Calls; Warnings; Halted; Resumed; ConfigSha256 }
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Run, [Parameter(Mandatory)][object[]]$Nodes, [Parameter(Mandatory)][hashtable]$NodeVectors,
        [Parameter(Mandatory)]$Ledger, [Parameter(Mandatory)][scriptblock]$Caller, [Parameter(Mandatory)][string]$Model,
        [string]$PromptFile, [hashtable]$PriceTable, [int]$MaxOutputTokensPerCall = 0
    )
    Set-StrictMode -Version Latest
    Assert-ClaimModelPinned -Model $Model
    $emb = Read-ClaimEmbeddingFile -Run $Run
    $promptPath = if ($PromptFile) { $PromptFile } else { Join-Path (Join-Path $script:ModuleRoot 'Prompts') 'claim-stance-v2a.prompt' }
    if (-not (Test-Path -LiteralPath $promptPath -PathType Leaf)) { throw (New-ActionableError -AsErrorRecord -Goal 'Run the stance pass (E1)' -Problem "Prompt file not found: $promptPath" -Location 'ClaimEnrichment.ps1: Invoke-ClaimStancePass' -NextSteps @('Pass -PromptFile, or restore Prompts/claim-stance-v2a.prompt')) }
    $system = [System.IO.File]::ReadAllText($promptPath).TrimEnd()
    $promptSha = (Get-FileHash -LiteralPath $promptPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $matrixSha = [string]$Run.Manifest.embedding_matrix_sha256
    $cfg = Get-ClaimStanceConfigSha256 -PromptSha256 $promptSha -Model $Model -EmbeddingMatrixSha256 $matrixSha
    $descHash = @{}; foreach ($n in $Nodes) { $descHash[[string]$n.id] = Get-ClaimSha256Hex -Text ([string]$n.description) }

    $calls = [System.Collections.Generic.List[object]]::new(); $ctx = @{ purpose = 'stance'; claim = '' }
    $sha = ${function:Get-ClaimSha256Hex}; $modelOf = ${function:Get-ClaimCallModel}; $runId = $Run.RunId
    $capturing = {
        param($Prompt, $System, $Schema)
        $r = $null; $status = 'ok'
        try { $r = & $Caller $Prompt $System $Schema; $null = & $modelOf $r $Model -Assert; return $r } catch { $status = 'error'; throw }
        finally {
            $u = if ($null -ne $r -and $r.PSObject.Properties['Usage']) { $r.Usage } else { $null }
            $g = { param($o, $n) if ($null -ne $o -and $o.PSObject.Properties[$n] -and $null -ne $o.$n) { [long]$o.$n } else { 0L } }
            $calls.Add([ordered]@{ call_id = ("$runId`:e1:{0}" -f ($calls.Count + 1)); purpose = 'stance'; claim_id = $ctx.claim; model_requested = $Model; model_resolved = (& $modelOf $r $Model).Served; model_reported = (& $modelOf $r $Model).Reported
                prompt_sha256 = $promptSha; request_sha256 = (& $sha ([string]$Prompt)); response_text = $(if ($null -ne $r) { [string]$r.Text } else { $null })
                usage = [ordered]@{ input = (& $g $u 'InputTokens'); visible_output = (& $g $u 'OutputTokens'); thoughts = (& $g $u 'ThoughtsTokens'); cached_input = (& $g $u 'CachedTokens') }; status = $status })
        }
    }.GetNewClosure()
    $inv = New-ClaimLedgerInvoke -Ledger $Ledger -Caller $capturing -Model $Model -PriceTable $PriceTable -MaxOutputTokensPerCall $MaxOutputTokensPerCall
    $inv.Context.doc_id = $Run.DocId; $inv.Context.purpose = 'stance'

    $rows = [System.Collections.Generic.List[object]]::new(); $allCalls = [System.Collections.Generic.List[object]]::new()
    $warn = [ordered]@{ unparsed = 0; bad_label = 0; reason_trimmed = 0; no_vector = 0 }; $resumed = 0; $halted = ''
    foreach ($c in @($Run.Claims)) {
        $cid = [string]$c.claim_id
        $wid = 'e1-' + (Get-ClaimSha256Hex -Text "$cid|$cfg").Substring(0, 16)
        $done = Get-ClaimWindowCheckpoint -Ledger $Ledger -DocId $Run.DocId -WindowId $wid
        if ($null -ne $done) {
            $resumed++
            foreach ($r in @($done.rows)) { $rows.Add($r) }; foreach ($k in @($done.calls)) { $allCalls.Add($k) }
            foreach ($k in @('unparsed', 'bad_label', 'reason_trimmed', 'no_vector')) { $warn[$k] += [int]$done.warn.$k }
            continue
        }
        if (-not $emb.Vectors.ContainsKey($cid)) { $warn['no_vector']++; Write-Warning "Invoke-ClaimStancePass: no embedding for $cid; no stance row."; continue }
        $mineRows = [System.Collections.Generic.List[object]]::new(); $call0 = $calls.Count
        $w = [ordered]@{ unparsed = 0; bad_label = 0; reason_trimmed = 0; no_vector = 0 }
        $ctx.claim = $cid; $inv.Context.window_id = $wid
        try {
            foreach ($cand in @(Get-ClaimStanceCandidates -ClaimVector $emb.Vectors[$cid] -Nodes $Nodes -NodeVectors $NodeVectors)) {
                $nid = [string]$cand.Node.id
                $row = [ordered]@{ claim_id = $cid; node_id = $nid; rank = $cand.Rank; cosine = [Math]::Round($cand.Cosine, 6); stance = $null; reason = $null
                    node_description_hash = $descHash[$nid]; call_id = $null; stance_config_sha256 = $cfg }
                if ($cand.Cosine -lt $script:ClaimStanceCut) { $row.stance = 'none'; $row.reason = 'below the 0.45 cosine cut; no call'; $mineRows.Add($row); continue }
                $user = "Position: $($cand.Node.label)`n$($cand.Node.description)`n`nClaim: $($c.proposition)"
                $res = & $inv.Invoke $user $system $script:ClaimStanceSchema
                $callId = [string]$calls[$calls.Count - 1].call_id
                $o = $null; try { $o = [string]$res.Text | ConvertFrom-Json -ErrorAction Stop } catch { $o = $null }
                if ($null -eq $o -or -not $o.PSObject.Properties['stance']) { $w['unparsed']++; Write-Warning "Invoke-ClaimStancePass: reply for $cid / $nid did not parse; no row."; continue }
                if ($script:ClaimStanceLabels -cnotcontains [string]$o.stance) { $w['bad_label']++; Write-Warning "Invoke-ClaimStancePass: label '$($o.stance)' for $cid / $nid is not one of the five; no row."; continue }
                $reason = if ($o.PSObject.Properties['reason']) { [string]$o.reason } else { '' }
                $words = @($reason -split '\s+' | Where-Object { $_ })
                if ($words.Count -gt $script:ClaimStanceReasonWords) { $reason = ($words | Select-Object -First $script:ClaimStanceReasonWords) -join ' '; $w['reason_trimmed']++ }
                $row.stance = [string]$o.stance; $row.reason = $reason; $row.call_id = $callId; $mineRows.Add($row)
            }
        }
        catch {
            $halted = if ($Ledger.Halted) { [string]$Ledger.Halted } else { $_.Exception.Message -replace '\s+', ' ' }
            foreach ($k in @($calls | Select-Object -Skip $call0)) { $allCalls.Add($k) }
            break      # this claim is NOT checkpointed: it is redone on resume
        }
        $mineCalls = @($calls | Select-Object -Skip $call0)
        Save-ClaimWindowCheckpoint -Ledger $Ledger -DocId $Run.DocId -WindowId $wid -Result @{ rows = @($mineRows); calls = $mineCalls; warn = $w }
        foreach ($r in $mineRows) { $rows.Add($r) }; foreach ($k in $mineCalls) { $allCalls.Add($k) }
        foreach ($k in @($w.Keys)) { $warn[$k] += $w[$k] }
    }
    if ($halted) {
        Write-Warning "Invoke-ClaimStancePass: halted ($halted); nothing written, $resumed claims are checkpointed for a resume."
        return [pscustomobject]@{ File = $null; Rows = @(); Calls = $allCalls.Count; Warnings = $warn; Halted = $halted; Resumed = $resumed; ConfigSha256 = $cfg }
    }
    $f = Write-ClaimEnrichFile -Run $Run -Pass 'stance' -ConfigSha256 $cfg -Ext 'jsonl' -Text (ConvertTo-ClaimJsonl @($rows)) -Key 'stance'
    [void](Write-ClaimEnrichFile -Run $Run -Pass 'stance.calls' -ConfigSha256 $cfg -Ext 'jsonl' -Text (ConvertTo-ClaimJsonl @($allCalls)) -Key 'stance_calls')
    [pscustomobject]@{ File = $f.File; Rows = @($rows); Calls = $allCalls.Count; Warnings = $warn; Halted = ''; Resumed = $resumed; ConfigSha256 = $cfg }
}
