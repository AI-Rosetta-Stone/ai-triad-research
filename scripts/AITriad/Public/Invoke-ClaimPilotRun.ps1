# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Invoke-ClaimPilotRun {
    <#
    .SYNOPSIS
        Runs the v2 claim reprocessing over a list of documents (the 12-document pilot, t/1413) under ONE spend ledger: extraction
        (Invoke-ClaimDocumentRun), then the enrichment passes, per document, stopping the whole run the moment the ledger's cap halts a call.
    .DESCRIPTION
        Order per document: extraction -> E7 embeddings -> E1 stance -> E3 evidence profile -> E2 relations -> E6 document analysis -> E8 key points.
        Resumable: run it again with the same ledger path and run id. A document whose run directory for this run id already exists is not
        extracted again; every pass rereads its ledger checkpoints, so no finished window or unit is charged twice, and an enrich file that
        exists is kept. A document whose extraction fails its checks (not a cap halt) is reported and skipped by the enrichment passes; the
        run continues with the next document. The judge sample is PLANNED per document (manifest.judge_plan, D-40) but no judge call is made
        here: the judge prompt and the cross-family judge model belong to Comp-Linguist's t/1413 scoring.
        No model is chosen here and no call is made without -Caller: the caller passes pinned model ids and the ledger's caps.
    .PARAMETER Caller
        Scriptblock ($Prompt, $System, $Schema) returning { Text; FinishedByLength; Usage }. Used for extraction and every model pass.
    .PARAMETER EnrichModel
        Pinned model id for the enrichment passes when it differs from -Model (the pilot's P4 sets the stance tier). Default: -Model.
    .PARAMETER Nodes
        { id; label; description } of every taxonomy node, and NodeVectors id -> double[] (their description vectors); both for E1.
    .PARAMETER Embedder
        Scriptblock ($Texts, $Ids) -> hashtable id -> double[]; default Get-TextEmbedding (local MiniLM).
    .PARAMETER Passes
        Which enrichment passes to run, in the fixed order above. Default: the six model-and-view passes. 'entities' (E4) is added when -EntitiesFile (the entity registry json) is given:
        it starts Shared Lib's lib/entities/cli.ts once for the whole run and costs $0.
    .PARAMETER StopFile
        A path. If a file exists there, the run halts cleanly at the next document or pass boundary (Halted = 'stop file ...'): nothing half-written,
        resumable with the same -LedgerPath and -RunId. This is how a quality BLOCK (t/1480) stops the full run without killing the process.
    .PARAMETER DictionaryDir
        The dictionary directory for E5 (vocabulary); makes 'vocabulary' part of the run: it starts Shared Lib's lib/translation/cli.ts once for the run. Leftover terms go to the model under the ledger.
    .PARAMETER CampByDoc
        doc_id -> camp name (for example 'safetyist') passed to resolve for the camp default; a document not listed gets no camp (camp_default is then null).
    .PARAMETER VocabularyBridgeLaunch
        Overrides the translation bridge command; tests pass a mock.
    .PARAMETER EntityBridgeLaunch
        Overrides the bridge command ({ FilePath; ArgumentList; WorkingDirectory }); tests pass a mock. Default: Shared Lib's lib/entities/cli.ts.
    .PARAMETER EntitiesFile
        The entity registry (entities.json) for E4; makes 'entities' part of the run.
    .OUTPUTS
        { RunId; Documents = @{ doc_id, extraction, checks_passed, passes = @{ pass -> halted/rows/warnings } }; Halted; SpendUsd; Calls }
    .EXAMPLE
        Invoke-ClaimPilotRun -DocIds $twelve -StoreRoot $store -LedgerPath $led -RunId $run -CapUsd 5 -CapCalls 4000 -Caller $c -Model $m -JudgeRate 0.10 -Nodes $n -NodeVectors $v -ArchiveRoot $arch
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string[]]$DocIds,
        [Parameter(Mandatory)][string]$StoreRoot,
        [Parameter(Mandatory)][string]$LedgerPath,
        [Parameter(Mandatory)][string]$RunId,
        [Parameter(Mandatory)][double]$CapUsd,
        [Parameter(Mandatory)][int]$CapCalls,
        [Parameter(Mandatory)][scriptblock]$Caller,
        [Parameter(Mandatory)][string]$Model,
        [Parameter(Mandatory)][double]$JudgeRate,
        [Parameter(Mandatory)][object[]]$Nodes,
        [Parameter(Mandatory)][hashtable]$NodeVectors,
        [string]$EnrichModel,
        [string]$SourcesDir,
        [string]$ArchiveRoot,
        [string]$StopFile,
        [string]$EntitiesFile,
        [hashtable]$EntityBridgeLaunch,
        [string]$DictionaryDir,
        [hashtable]$CampByDoc = @{},
        [hashtable]$VocabularyBridgeLaunch,
        [scriptblock]$Embedder,
        [ValidateSet('embeddings', 'stance', 'evidence_profile', 'relations', 'doc_analysis', 'keypoints', 'entities', 'vocabulary')][string[]]$Passes = @('embeddings', 'stance', 'evidence_profile', 'relations', 'doc_analysis', 'keypoints'),
        [int]$WindowTokens = 1500,
        [string]$TaxonomyVersion = '',
        [string]$RunnerCommit = '',
        [string]$LedgerTicket = '',
        [hashtable]$PriceTable,
        [int]$MaxOutputTokensPerCall = 0
    )
    Set-StrictMode -Version Latest
    if (@($DocIds | Select-Object -Unique).Count -ne $DocIds.Count) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Run the claim pilot' -Problem 'The document list has a duplicate id.' -Location 'Invoke-ClaimPilotRun.ps1' -NextSteps @('Pass each document once'))
    }
    if (-not $EnrichModel) { $EnrichModel = $Model }
    $mod = $ExecutionContext.SessionState.Module
    $ledger = New-ClaimLedger -Path $LedgerPath -RunId $RunId -CapUsd $CapUsd -CapCalls $CapCalls
    $order = @('embeddings', 'stance', 'evidence_profile', 'relations', 'doc_analysis', 'keypoints')
    # -EntitiesFile / -DictionaryDir add their pass only when -Passes was not given: an explicit -Passes entities starts the entity bridge only.
    if (-not $PSBoundParameters.ContainsKey('Passes')) {
        if ($EntitiesFile -and $Passes -notcontains 'entities') { $Passes = @($Passes) + 'entities' }
        if ($DictionaryDir -and $Passes -notcontains 'vocabulary') { $Passes = @($Passes) + 'vocabulary' }
    }
    $order += 'entities'; $order += 'vocabulary'
    $want = @($order | Where-Object { $Passes -contains $_ })
    $entitySession = $null
    if ($want -contains 'entities') {
        if (-not $EntitiesFile) { throw (New-ActionableError -AsErrorRecord -Goal 'Run the claim pilot' -Problem "Pass 'entities' needs -EntitiesFile." -Location 'Invoke-ClaimPilotRun.ps1' -NextSteps @('Pass -EntitiesFile <entities.json>')) }
        $launch = if ($EntityBridgeLaunch) { $EntityBridgeLaunch } else { & $mod { param($f) Get-ClaimBridgeLaunch -Bridge entities -DataPath $f } $EntitiesFile }
        $entitySession = & $mod { param($l) Start-ClaimNodeCli @l } $launch
    }
    $docs = [System.Collections.Generic.List[object]]::new(); $halted = ''

    $vocabSession = $null
    if ($want -contains 'vocabulary') {
        if (-not $DictionaryDir) { throw (New-ActionableError -AsErrorRecord -Goal 'Run the claim pilot' -Problem "Pass 'vocabulary' needs -DictionaryDir." -Location 'Invoke-ClaimPilotRun.ps1' -NextSteps @('Pass -DictionaryDir <dictionary dir>')) }
        $vlaunch = if ($VocabularyBridgeLaunch) { $VocabularyBridgeLaunch } else { & $mod { param($f) Get-ClaimBridgeLaunch -Bridge translation -DataPath $f } $DictionaryDir }
        $vocabSession = & $mod { param($l) Start-ClaimNodeCli @l } $vlaunch
    }
    try {
        foreach ($doc in $DocIds) {
            if ($StopFile -and (Test-Path -LiteralPath $StopFile)) { $halted = "stop file $StopFile"; break }
            $rec = [ordered]@{ doc_id = $doc; run_id = ''; extraction = ''; checks_passed = $false; passes = [ordered]@{} }
            # The run id this document is written under: $RunId, or $RunId-r2, -r3 ... when an earlier attempt halted on the cap (a written run is
            # immutable, so a resume writes the next id; the ledger's window checkpoints carry the finished windows across).
            $docRun = $RunId; $attempt = 1; $state = 'new'
            while ($true) {
                $mfPath = Join-Path (Join-Path (Join-Path (Join-Path $StoreRoot $doc) 'runs') $docRun) 'manifest.json'
                if (-not (Test-Path -LiteralPath $mfPath -PathType Leaf)) { break }
                $prev = [System.IO.File]::ReadAllText($mfPath) | ConvertFrom-Json
                $capHalt = $prev.PSObject.Properties['faults'] -and (@($prev.faults) -match 'halted on the cap').Count -gt 0
                if ($prev.checks.passed -or -not $capHalt) { $state = 'already_done'; break }
                $attempt++; $docRun = "$RunId-r$attempt"
            }
            $rec.run_id = $docRun
            $runDir = Join-Path (Join-Path (Join-Path $StoreRoot $doc) 'runs') $docRun
            if ($state -eq 'already_done') { $rec.extraction = 'already_done' }
            else {
                $x = Invoke-ClaimDocumentRun -DocId $doc -StoreRoot $StoreRoot -Ledger $ledger -Caller $Caller -Model $Model -JudgeRate $JudgeRate -SourcesDir $SourcesDir -RunId $docRun `
                    -WindowTokens $WindowTokens -ArchiveRoot $ArchiveRoot -TaxonomyVersion $TaxonomyVersion -RunnerCommit $RunnerCommit -LedgerTicket $LedgerTicket -PriceTable $PriceTable -MaxOutputTokensPerCall $MaxOutputTokensPerCall
                $rec.extraction = if ($x.Halted) { 'halted' } else { 'done' }
                if ($x.Halted) { $halted = [string]$x.Halted; $docs.Add([pscustomobject]$rec); break }
            }
            $mf = [System.IO.File]::ReadAllText((Join-Path $runDir 'manifest.json')) | ConvertFrom-Json
            $rec.checks_passed = [bool]$mf.checks.passed
            if (-not $rec.checks_passed) { Write-Warning "Invoke-ClaimPilotRun: $doc extraction failed its checks (traceable_rate $($mf.checks.traceable_rate)); no enrichment for it."; $docs.Add([pscustomobject]$rec); continue }

            foreach ($pass in $want) {
                if ($StopFile -and (Test-Path -LiteralPath $StopFile)) { $halted = "stop file $StopFile"; break }
                $args2 = @{ Doc = $doc; Pass = $pass; Store = $StoreRoot; RunId = $docRun; Ledger = $ledger; Caller = $Caller; Model = $EnrichModel; Nodes = $Nodes; NodeVectors = $NodeVectors; Embedder = $Embedder; EntitySession = $entitySession; VocabSession = $vocabSession; Camp = $(if ($CampByDoc.ContainsKey($doc)) { [string]$CampByDoc[$doc] } else { '' }); Price = $PriceTable; MaxOut = $MaxOutputTokensPerCall; Sources = $SourcesDir }
                try {
                $r = & $mod {
                    param($a)
                    $run = Get-ClaimEnrichRun -StoreRoot $a.Store -DocId $a.Doc -RunId $a.RunId
                    $common = @{ Run = $run; Ledger = $a.Ledger; Caller = $a.Caller; Model = $a.Model; PriceTable = $a.Price; MaxOutputTokensPerCall = $a.MaxOut }
                    switch ($a.Pass) {
                        'embeddings' { $e = @{ Run = $run }; if ($a.Embedder) { $e.Embedder = $a.Embedder }; $o = Invoke-ClaimEmbeddingPass @e; [pscustomobject]@{ Halted = ''; Rows = $o.Claims; Warnings = @{}; File = $o.Matrix } }
                        'stance' { Invoke-ClaimStancePass @common -Nodes $a.Nodes -NodeVectors $a.NodeVectors }
                        'evidence_profile' { Invoke-ClaimEvidenceProfilePass @common }
                        'relations' { Invoke-ClaimRelationPass @common }
                        'doc_analysis' { Invoke-ClaimDocAnalysisPass @common -SourcesDir $a.Sources }
                        'entities' { Invoke-ClaimEntityPass -Run $run -Session $a.EntitySession }
                    'vocabulary' { Invoke-ClaimVocabularyPass -Run $run -Session $a.VocabSession -Ledger $a.Ledger -Caller $a.Caller -Model $a.Model -Camp $a.Camp -PriceTable $a.Price -MaxOutputTokensPerCall $a.MaxOut }
                        'keypoints' { $o = Get-ClaimKeyPointView -Run $run; if ($null -eq $o) { [pscustomobject]@{ Halted = ''; Rows = 0; Warnings = @{ not_shipped = 'no stance pass (D-64: mentions links only)' }; File = $null } } else { [pscustomobject]@{ Halted = ''; Rows = @($o.View.groups).Count; Warnings = @{}; File = $o.File } } }
                    }
                } $args2
                }
                catch {
                    # A bridge pass (entities, vocabulary) that fails for ONE document (the bridge died twice, or never answered) is recorded and skipped with a WARN;
                    # the run goes on with the next document. Any other pass failure still stops the run (t/1412 pilot: one hang stalled all 12 documents).
                    if ($pass -notin 'entities', 'vocabulary' -or $_.Exception.Message -like '*carries id*') { throw }
                    Write-Warning "Invoke-ClaimPilotRun: the $pass pass FAILED for $doc and is skipped: $($_.Exception.Message -replace '\s+', ' ')"
                    $rec.passes[$pass] = [ordered]@{ halted = ''; rows = 0; warnings = @{ failed = ($_.Exception.Message -replace '\s+', ' ') }; file = $null }
                    continue
                }
                $rec.passes[$pass] = [ordered]@{ halted = [string]$r.Halted; rows = @($r.Rows).Count; warnings = $r.Warnings; file = $r.File }
                if ($r.Halted) { $halted = [string]$r.Halted; break }
            }
            $docs.Add([pscustomobject]$rec)
            if ($halted) { break }
        }
    }
    finally {
        foreach ($sess in @($entitySession, $vocabSession)) { if ($sess) { & $mod { param($x) Stop-ClaimNodeCli -Session $x } $sess } }
    }
    if ($halted) { Write-Warning "Invoke-ClaimPilotRun: halted ($halted). Rerun with the same -LedgerPath and -RunId to resume; nothing finished is charged again." }
    [pscustomobject]@{ RunId = $RunId; Documents = @($docs); Halted = $halted; SpendUsd = [Math]::Round([double]$ledger.Spent, 6); Calls = $ledger.Calls }
}
