# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function New-SyntheticCorpus {
    <#
    .SYNOPSIS
        Generates synthetic statements for taxonomy nodes using archetype templates.
    .DESCRIPTION
        Orchestrates API calls to generate synthetic debate statements using
        CL-provided PromptAssembler templates. Prompts are grouped by archetype
        for prompt cache efficiency. Models are randomized per archetype group.

        Requires the CL prerequisite artifacts _pov_profile_{acc,saf,skp}.json. Confusable neighbors are computed from the
        taxonomy at generation time (t/3123).
    .PARAMETER Pov
        Generate for nodes in this POV camp (default: all).
    .PARAMETER PilotNodes
        Generate only for these specific node IDs (pilot mode).
    .PARAMETER Full
        Generate for all nodes in the specified POV(s). Safety switch to
        prevent accidental 57K+ API call runs.
    .PARAMETER CandidatesPerNode
        Target candidates per node before pruning (default: 48).
    .PARAMETER Models
        AI models for generation, registry ids only (Test-AIModelId refuses others). Default gemini-3.5-flash-lite. Randomized per archetype group.
    .PARAMETER MaxCostUsd
        Hard spend cap (t/1431). Measured from the provider's usage at the registry price (cached-input discounts are not applied, so
        the figure is an upper bound). Default 1.5 x the projection for the remaining prompts; an explicit cap below the projection
        is refused unless -Force. The run halts before the call that would cross the cap, writes what is done and says how to resume.
    .PARAMETER ReplaceExisting
        Drop the existing entries of each generated node (t/1435: stale nodes). Not applied when the run halted on the cap.
    .PARAMETER Temperature
        Generation temperature (default: 1.0 for diversity).
    .PARAMETER Concurrency
        Number of archetype groups to process in parallel (default: 1).
        Requires PowerShell 7+. Each parallel runspace reimports the module.
        Rate limit safe up to ~4 with Gemini free tier (60 RPM).
    .PARAMETER ResetCheckpoint
        Clears the crash-recovery checkpoint before starting. Use this to
        force regeneration of prompts that were previously completed in an
        interrupted run but not yet saved to corpus files.
    .EXAMPLE
        New-SyntheticCorpus -PilotNodes 'acc-beliefs-003', 'saf-beliefs-023'
    .EXAMPLE
        New-SyntheticCorpus -Pov acc -Full
    .LINK
        Show-AITriadHelp
    .LINK
        Invoke-AIByUsage
    .LINK
        Invoke-BDIWeightAssignment
    .LINK
        Invoke-EdgeWeightEvaluation
    .LINK
        Invoke-VernacularBatch
    .LINK
        Invoke-AphorismBatch
    .LINK
        Sync-SyntheticCorpus
    #>
    [CmdletBinding(DefaultParameterSetName = 'Pilot')]
    param(
        [ValidateSet([AITriadCampPrefixOrAllValues])]
        [string]$Pov = 'all',

        [Parameter(ParameterSetName = 'Pilot')]
        [string[]]$PilotNodes,

        [Parameter(ParameterSetName = 'Full', Mandatory)]
        [switch]$Full,

        [int]$CandidatesPerNode = 48,

        # t/1416: registry models only. The old default named claude-sonnet-4, which is not in ai-models.json. Test-AIModelId
        # refuses an unregistered id before any call is made. One registered model by Comp-Linguist's ruling (no run planned).
        [ValidateScript({ Test-AIModelId $_ })]
        [string[]]$Models = @('gemini-3.5-flash-lite'),

        [ValidateRange(0.0, 2.0)]
        [double]$Temperature = 1.0,

        [ValidateRange(1, 16)]
        [int]$Concurrency = 1,

        [switch]$ResetCheckpoint,

        # t/1431: a hard spend cap in USD. Default: 1.5 x the projected cost of the remaining prompts. Refuses to start when the
        # projection passes an explicit cap (-Force overrides). The run stops BEFORE the call that would cross it.
        [ValidateRange(0.01, 1000)]
        [double]$MaxCostUsd,

        [switch]$Force,

        # t/1435: replace (drop) the existing corpus entries of every node this run generates, instead of keeping them beside the new
        # ones. For stale nodes whose description changed. Nothing is replaced when the run halted on the cap.
        [switch]$ReplaceExisting
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'

    # ── Resolve paths ───────────────────────────────────────────────────
    $CorpusScript = Resolve-SyntheticCorpusScript
    $TaxDir = Get-TaxonomyDir
    $SyntheticDir = Join-Path $TaxDir 'synthetic'
    if (-not (Test-Path $SyntheticDir)) { New-Item -ItemType Directory -Path $SyntheticDir -Force | Out-Null }

    # ── Get prompts from PromptAssembler ────────────────────────────────
    $PromptArgs = Get-SyntheticCorpusPromptArgument -TaxDir $TaxDir -PilotNodes $PilotNodes -Full:$Full -Pov $Pov
    Write-Host "Models: $($Models -join ', ')  Temperature: $Temperature" -ForegroundColor DarkGray
    $AllPrompts = Get-SyntheticCorpusPrompt -CorpusScript $CorpusScript -PromptArgs $PromptArgs
    $TotalPrompts = $AllPrompts.Count

    if ($TotalPrompts -eq 0) {
        Write-Warning 'No prompts generated — check node IDs and prerequisite artifacts.'
        return
    }

    Show-SyntheticCorpusEstimate -AllPrompts $AllPrompts
    $ByArchetype = Group-SyntheticCorpusPrompt -AllPrompts $AllPrompts
    Write-Host "`n  Archetype groups: $($ByArchetype.Count)" -ForegroundColor DarkGray

    # ── Build resume state ──────────────────────────────────────────────
    $AllEntries = @{}
    if ($ResetCheckpoint) {
        @(Get-ChildItem $SyntheticDir -Filter '_checkpoint*.jsonl' -ErrorAction SilentlyContinue) |
            ForEach-Object { Remove-Item $_.FullName -Force }
        Write-Host "  Checkpoint reset." -ForegroundColor Yellow
    }
    $CompletedHashes = Get-SyntheticCorpusDoneHash -SyntheticDir $SyntheticDir -AllPrompts $AllPrompts -ReplaceExisting:$ReplaceExisting
    Restore-SyntheticCorpusCheckpoint -SyntheticDir $SyntheticDir -CompletedHashes $CompletedHashes -AllEntries $AllEntries
    $RemainingCount = Get-SyntheticCorpusRemainingCount -AllPrompts $AllPrompts -CompletedHashes $CompletedHashes

    # ── Spend: price, projection, cap (t/1431) ──────────────────────────
    $Prices = Get-SyntheticCorpusPrice -Models $Models
    $ProjectedUsd = Get-SyntheticCorpusProjection -AllPrompts $AllPrompts -CompletedHashes $CompletedHashes -Prices $Prices
    # Kept in $MaxCostUsd on purpose: assigning to it checks the default cap against the parameter's own range too.
    $MaxCostUsd = Resolve-SyntheticCorpusCap -ProjectedUsd $ProjectedUsd -MaxCostUsd $MaxCostUsd -CapGiven $PSBoundParameters.ContainsKey('MaxCostUsd') -Force:$Force -RemainingCount $RemainingCount
    Write-Host "  Projected cost: ~$([Math]::Round($ProjectedUsd, 2)) USD  Cap: $MaxCostUsd USD (hard stop)" -ForegroundColor White
    $Spend = [hashtable]::Synchronized(@{ Usd = 0.0; Pending = 0.0; InputTokens = 0L; OutputTokens = 0L; Calls = 0; Halted = '' })
    $CapUsd = $MaxCostUsd

    # ── Generation ──────────────────────────────────────────────────────
    $StatementCount = 0
    foreach ($vals in $AllEntries.Values) { $StatementCount += @($vals).Count }
    $StartTime = Get-Date
    $Run = @{ Models = $Models; Temperature = $Temperature; CompletedHashes = $CompletedHashes; Spend = $Spend; Prices = $Prices; CapUsd = $CapUsd; SyntheticDir = $SyntheticDir; StartTime = $StartTime }
    $Tally = Invoke-SyntheticCorpusGeneration -ByArchetype $ByArchetype -Run $Run -Concurrency $Concurrency -TotalPrompts $TotalPrompts -RemainingCount $RemainingCount
    Add-SyntheticCorpusEntry -AllEntries $AllEntries -Entries $Tally.Entries
    $StatementCount += $Tally.Statements

    $SpentUsd = [Math]::Round([double]$Spend.Usd, 4)
    Write-Host "  Spend (measured from provider usage, upper bound): $SpentUsd USD of $CapUsd USD cap; $($Spend.InputTokens) input and $($Spend.OutputTokens) output tokens" -ForegroundColor White
    if ($Spend.Halted) {
        Write-Warning "New-SyntheticCorpus HALTED: $($Spend.Halted). Prompts done so far are checkpointed; run the same command again (with a higher -MaxCostUsd) to resume without paying for them twice."
    }
    $Result = [ordered]@{
        NodesGenerated  = $AllEntries.Keys.Count
        TotalStatements = $StatementCount
        ApiCalls        = $Tally.Calls
        FailedCalls     = $Tally.Fails
        ElapsedSeconds  = [Math]::Round(((Get-Date) - $StartTime).TotalSeconds, 1)
        CorpusDir       = $SyntheticDir
        InputTokens     = $Spend.InputTokens
        OutputTokens    = $Spend.OutputTokens
        CostUsd         = $SpentUsd
        CapUsd          = $CapUsd
        Halted          = [string]$Spend.Halted
    }
    if ($Spend.Halted -and $ReplaceExisting) {
        Write-Warning 'New-SyntheticCorpus: -ReplaceExisting and the run halted: the corpus files were NOT written and no entry was replaced (checkpoints kept).'
        return [PSCustomObject]$Result
    }

    # ── Save per-POV corpus files ───────────────────────────────────────
    Write-Host "`n$('═' * 72)" -ForegroundColor Cyan
    Write-Host " GENERATION COMPLETE" -ForegroundColor Cyan
    Write-Host "$('═' * 72)" -ForegroundColor Cyan
    Write-Host "  Calls: $($Tally.Calls)  Skipped: $($Tally.Skips)  Failed: $($Tally.Fails)  Statements: $StatementCount  ($($Result.ElapsedSeconds)s)" -ForegroundColor White

    $PovGroups = Group-SyntheticCorpusEntry -AllEntries $AllEntries
    foreach ($PovKey in $PovGroups.Keys | Sort-Object) {
        Save-SyntheticCorpusPov -PovKey $PovKey -Entries $PovGroups[$PovKey] -CorpusPath (Join-Path $SyntheticDir "corpus_$PovKey.json") -AllEntries $AllEntries `
            -ReplaceExisting:$ReplaceExisting -Models $Models -Temperature $Temperature
    }

    @(Get-ChildItem $SyntheticDir -Filter '_checkpoint*.jsonl' -ErrorAction SilentlyContinue) |
        ForEach-Object {
            Write-Verbose "  Removing checkpoint: $($_.Name)"
            Remove-Item $_.FullName -Force
        }

    # ── Save metadata ───────────────────────────────────────────────────
    $MetadataPath = Join-Path $SyntheticDir 'metadata.json'
    $Metadata = [ordered]@{
        last_generation  = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        models           = $Models
        temperature      = $Temperature
        concurrency      = $Concurrency
        mode             = if ($PilotNodes) { 'pilot' } else { 'full' }
        nodes_generated  = $AllEntries.Keys.Count
        total_statements = $StatementCount
        api_calls        = $Tally.Calls
        skipped_calls    = $Tally.Skips
        failed_calls     = $Tally.Fails
        elapsed_seconds  = $Result.ElapsedSeconds
        input_tokens     = $Spend.InputTokens
        output_tokens    = $Spend.OutputTokens
        cost_usd         = $SpentUsd
        cap_usd          = $CapUsd
        halted           = [string]$Spend.Halted
    }
    $Metadata | ConvertTo-Json -Depth 5 | Set-Content -Path $MetadataPath -Encoding UTF8

    Write-Host "`n  Metadata: $MetadataPath" -ForegroundColor DarkGray
    Write-Host ""

    return [PSCustomObject]$Result
}

function Resolve-SyntheticCorpusScript {
    $CorpusScript = Join-Path $script:RepoRoot 'scripts/generate_corpus.py'
    if (-not (Test-Path $CorpusScript)) {
        throw (New-ActionableError -AsErrorRecord `
            -Goal    'Generate synthetic corpus' `
            -Problem "generate_corpus.py not found at $CorpusScript" `
            -Location 'New-SyntheticCorpus' `
            -NextSteps 'Ensure scripts/generate_corpus.py exists.')
    }
    $CorpusScript
}

function Get-SyntheticCorpusPromptArgument {
    param([string]$TaxDir, [string[]]$PilotNodes, [switch]$Full, [string]$Pov)
    $PromptArgs = @('get-prompts', '--taxonomy-dir', $TaxDir)
    $PromptArgs += Get-SyntheticCorpusArgument -Command 'get-prompts' -Manifest (Get-AITriadTopicContext).Manifest
    if ($PilotNodes) {
        $PromptArgs += @('--node-ids', ($PilotNodes -join ','))
        Write-Host "`nSynthetic Corpus — PILOT mode ($($PilotNodes.Count) nodes)" -ForegroundColor Cyan
    }
    elseif ($Full) {
        $PromptArgs += @('--pov', $Pov)
        Write-Host "`nSynthetic Corpus — FULL mode (pov=$Pov)" -ForegroundColor Cyan
    }
    else {
        throw (New-ActionableError -AsErrorRecord `
            -Goal    'Generate synthetic corpus' `
            -Problem 'Must specify -PilotNodes or -Full' `
            -Location 'New-SyntheticCorpus' `
            -NextSteps 'Use -PilotNodes for pilot generation or -Full for all nodes.')
    }
    $PromptArgs
}

function Get-SyntheticCorpusPrompt {
    param([string]$CorpusScript, [string[]]$PromptArgs)
    if (Get-Command python -ErrorAction SilentlyContinue) { $PythonCmd = 'python' } else { $PythonCmd = 'python3' }
    Write-Host "Fetching prompts from PromptAssembler..." -ForegroundColor DarkGray

    $PrevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { $RawOutput = & $PythonCmd $CorpusScript @PromptArgs 2>&1 }
    finally { $ErrorActionPreference = $PrevEAP }

    $StdOut = @($RawOutput | Where-Object { $_ -is [string] }) -join ''
    $StdErr = @($RawOutput | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] }) | ForEach-Object { $_.ToString() }
    if ($StdErr) { $StdErr | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkGray } }

    if ($LASTEXITCODE -ne 0) {
        throw (New-ActionableError -AsErrorRecord `
            -Goal    'Generate synthetic corpus' `
            -Problem "generate_corpus.py get-prompts failed (exit $LASTEXITCODE)" `
            -Location 'New-SyntheticCorpus' `
            -NextSteps "Check that scripts/_archetype_templates.py exists and that the taxonomy dir holds the topic's camp files`n$StdErr")
    }

    $PromptData = $StdOut | ConvertFrom-Json
    , @($PromptData.prompts)
}

# ── Cost estimate + confirmation ────────────────────────────────────
function Show-SyntheticCorpusEstimate {
    param([object[]]$AllPrompts)
    $TotalPrompts = $AllPrompts.Count
    $EstStatements = ($AllPrompts | ForEach-Object { $_.count } | Measure-Object -Sum).Sum
    Write-Host "`n  Prompts: $TotalPrompts" -ForegroundColor White
    Write-Host "  Estimated statements: $EstStatements" -ForegroundColor White
    Write-Host "  API calls: $TotalPrompts" -ForegroundColor White

    if ($TotalPrompts -gt 100) {
        Write-Host "`n  This will make $TotalPrompts API calls. Proceeding..." -ForegroundColor Yellow
    }
}

# ── Group by archetype for cache efficiency ─────────────────────────
function Group-SyntheticCorpusPrompt {
    param([object[]]$AllPrompts)
    $ByArchetype = @{}
    foreach ($p in $AllPrompts) {
        $Key = "$($p.archetype)|$($p.audience)"
        if (-not $ByArchetype.ContainsKey($Key)) { $ByArchetype[$Key] = @() }
        $ByArchetype[$Key] += $p
    }
    $ByArchetype
}

# The prompt hashes that the saved corpus files already hold.
function Get-SyntheticCorpusDoneHash {
    param([string]$SyntheticDir, [object[]]$AllPrompts, [switch]$ReplaceExisting)
    $CompletedHashes = [System.Collections.Generic.HashSet[string]]::new()
    # t/1435: with -ReplaceExisting the nodes being generated lose their old entries at the end, so their old prompt hashes are NOT
    # 'done': a node with some current and some stale entries must get ALL its prompts again, or the replace would drop entries.
    $PromptNodeIds = [System.Collections.Generic.HashSet[string]]::new([string[]]@($AllPrompts | ForEach-Object { [string]$_.node_id }), [System.StringComparer]::Ordinal)
    foreach ($cf in @(Get-ChildItem $SyntheticDir -Filter 'corpus_*.json' -ErrorAction SilentlyContinue)) {
        try {
            $data = Get-Content -Raw -Path $cf.FullName | ConvertFrom-Json
            $beforeCount = $CompletedHashes.Count
            foreach ($e in @($data.entries)) {
                if ($e.prompt_hash -and -not ($ReplaceExisting -and $PromptNodeIds.Contains([string]$e.node_id))) { [void]$CompletedHashes.Add($e.prompt_hash) }
            }
            Write-Verbose "  Corpus $($cf.Name): $($CompletedHashes.Count - $beforeCount) prompt hashes loaded"
        } catch { }
    }
    Write-Verbose "  Resume state: $($CompletedHashes.Count) total completed hashes from corpus files"
    , $CompletedHashes
}

# Adds each entry to its node's list in $AllEntries.
function Add-SyntheticCorpusEntry {
    param([hashtable]$AllEntries, $Entries)
    foreach ($entry in $Entries) {
        $nid = $entry.node_id
        if (-not $AllEntries.ContainsKey($nid)) { $AllEntries[$nid] = @() }
        $AllEntries[$nid] += $entry
    }
}

# Takes the results an interrupted run left in its checkpoint files into $CompletedHashes and $AllEntries.
function Restore-SyntheticCorpusCheckpoint {
    param([string]$SyntheticDir, [System.Collections.Generic.HashSet[string]]$CompletedHashes, [hashtable]$AllEntries)
    $CheckpointFiles = @(Get-ChildItem $SyntheticDir -Filter '_checkpoint*.jsonl' -ErrorAction SilentlyContinue)
    if ($CheckpointFiles.Count -eq 0) { return }
    Write-Verbose "  Loading crash checkpoints: $($CheckpointFiles.Count) file(s)"
    $Recovered = @{ Prompts = 0; Statements = 0 }
    foreach ($cpFile in $CheckpointFiles) {
        foreach ($line in @(Get-Content -Path $cpFile.FullName -ErrorAction SilentlyContinue)) {
            if (-not $line.Trim()) { continue }
            Restore-SyntheticCorpusCheckpointLine -Line $line -CompletedHashes $CompletedHashes -AllEntries $AllEntries -Recovered $Recovered
        }
    }
    if ($Recovered.Prompts -gt 0) {
        Write-Host "  Recovered $($Recovered.Prompts) prompt results ($($Recovered.Statements) statements) from interrupted run" -ForegroundColor Yellow
    }
}

function Restore-SyntheticCorpusCheckpointLine {
    param([string]$Line, [System.Collections.Generic.HashSet[string]]$CompletedHashes, [hashtable]$AllEntries, [hashtable]$Recovered)
    try {
        $cp = $Line | ConvertFrom-Json
        if ($cp.prompt_hash) { [void]$CompletedHashes.Add($cp.prompt_hash) }
        $entryCount = 0
        foreach ($entry in @($cp.entries)) {
            Add-SyntheticCorpusEntry -AllEntries $AllEntries -Entries (, $entry)
            $entryCount++
            $Recovered.Statements++
        }
        $Recovered.Prompts++
        Write-Verbose "    Checkpoint: $($cp.node_id) [$($cp.prompt_hash.Substring(0, [Math]::Min(8, $cp.prompt_hash.Length)))] — $entryCount entries"
    } catch { }
}

function Get-SyntheticCorpusRemainingCount {
    param([object[]]$AllPrompts, [System.Collections.Generic.HashSet[string]]$CompletedHashes)
    $TotalPrompts = $AllPrompts.Count
    $SkippableCount = @($AllPrompts | Where-Object { $CompletedHashes.Contains($_.prompt_hash) }).Count
    $RemainingCount = $TotalPrompts - $SkippableCount

    if ($SkippableCount -gt 0) {
        Write-Host "  Resuming: $SkippableCount/$TotalPrompts prompts already done, $RemainingCount remaining" -ForegroundColor Green
    }
    $RemainingCount
}

function Get-SyntheticCorpusPrice {
    param([string[]]$Models)
    $Prices = @{}
    foreach ($m in $Models) { $pr = Get-ClaimModelPrice -Model $m; $Prices[$m] = @{ In = $pr.InputPer1M; Out = $pr.OutputPer1M } }
    $Prices
}

# The projected cost of the prompts not yet done, at the dearest of the models.
function Get-SyntheticCorpusProjection {
    param([object[]]$AllPrompts, [System.Collections.Generic.HashSet[string]]$CompletedHashes, [hashtable]$Prices)
    $Worst = @{
        In  = ($Prices.Values | ForEach-Object { $_.In } | Measure-Object -Maximum).Maximum
        Out = ($Prices.Values | ForEach-Object { $_.Out } | Measure-Object -Maximum).Maximum
    }
    $ProjectedUsd = 0.0
    foreach ($p in $AllPrompts) {
        if ($CompletedHashes.Contains($p.prompt_hash)) { continue }
        $ProjectedUsd += Get-SyntheticCorpusPromptCost -Prompt $p -Price $Worst
    }
    $ProjectedUsd
}

function Resolve-SyntheticCorpusCap {
    param([double]$ProjectedUsd, [double]$MaxCostUsd, [bool]$CapGiven, [switch]$Force, [int]$RemainingCount)
    if (-not $CapGiven) { return [Math]::Max(0.01, [Math]::Ceiling($ProjectedUsd * 1.5 * 100) / 100) }
    if ($ProjectedUsd -gt $MaxCostUsd -and -not $Force) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Generate synthetic corpus within a spend cap' `
            -Problem "The projected cost of the $RemainingCount remaining prompt(s) is about $([Math]::Round($ProjectedUsd, 2)) USD, above -MaxCostUsd $MaxCostUsd." `
            -Location 'New-SyntheticCorpus' -NextSteps @('Raise -MaxCostUsd to cover the projection, or -Force to run under the cap and stop when it is reached', 'Or generate fewer nodes'))
    }
    $MaxCostUsd
}

# The counts and entries of a run, or of one group in a parallel worker. OneAtATime is false in a worker.
function New-SyntheticCorpusTally {
    param([bool]$OneAtATime)
    @{ Calls = 0; Fails = 0; Skips = 0; Statements = 0; Entries = [System.Collections.ArrayList]::new(); OneAtATime = $OneAtATime }
}

# Runs every remaining prompt and returns the run's tally.
function Invoke-SyntheticCorpusGeneration {
    param([hashtable]$ByArchetype, [hashtable]$Run, [int]$Concurrency, [int]$TotalPrompts, [int]$RemainingCount)
    if ($RemainingCount -eq 0) {
        $Tally = New-SyntheticCorpusTally -OneAtATime $true
        $Tally.Skips = $TotalPrompts
        Write-Host "`n  All prompts already completed. Use -ResetCheckpoint to regenerate." -ForegroundColor Green
        return $Tally
    }
    if ($Concurrency -gt 1 -and $PSVersionTable.PSVersion.Major -ge 7) {
        return Invoke-SyntheticCorpusParallel -ByArchetype $ByArchetype -Run $Run -Concurrency $Concurrency
    }

    # ── Sequential archetype groups ─────────────────────────────────
    if ($Concurrency -gt 1) {
        Write-Warning "ForEach-Object -Parallel requires PowerShell 7+. Using sequential mode."
    }
    $Tally = New-SyntheticCorpusTally -OneAtATime $true
    $SeqCheckpointPath = Join-Path $Run.SyntheticDir '_checkpoint_seq.jsonl'
    foreach ($GroupKey in $ByArchetype.Keys | Sort-Object) {
        Invoke-SyntheticCorpusGroup -GroupKey $GroupKey -GroupPrompts $ByArchetype[$GroupKey] -Run $Run -Tally $Tally -CheckpointPath $SeqCheckpointPath
    }
    $Tally
}

# ── Parallel archetype groups ───────────────────────────────────
function Invoke-SyntheticCorpusParallel {
    param([hashtable]$ByArchetype, [hashtable]$Run, [int]$Concurrency)
    Write-Host "  Concurrency: $Concurrency parallel archetype groups" -ForegroundColor DarkGray

    $ModulePath = Join-Path $script:ModuleRoot 'AITriad.psm1'
    $AIEnrichPath = Join-Path (Join-Path $script:ModuleRoot '..') 'AIEnrich.psm1'
    $GroupKeys = @($ByArchetype.Keys | Sort-Object)
    # A worker can't see the module's private functions, so it gets the text of the ones a group needs: Invoke-SyntheticCorpusGroup
    # and all it calls. They run in the worker's own scope, so Invoke-AIApi there is the one the worker imported.
    $GroupFunctions = @{}
    foreach ($Name in 'New-SyntheticCorpusTally', 'Invoke-SyntheticCorpusGroup', 'Get-SyntheticCorpusPromptCost', 'Request-SyntheticCorpusSpend', 'Invoke-SyntheticCorpusPrompt',
        'Add-SyntheticCorpusCharge', 'Read-SyntheticCorpusAnswer', 'Get-SyntheticCorpusStatement', 'Add-SyntheticCorpusStatement') {
        $GroupFunctions[$Name] = (Get-Item "function:$Name").ScriptBlock.ToString()
    }

    $ParallelResults = $GroupKeys | ForEach-Object -Parallel {
        $GroupKey = $_
        $ByArchetype = $using:ByArchetype
        $Run = $using:Run
        $GroupFunctions = $using:GroupFunctions
        $VerbosePreference = $using:VerbosePreference
        $SafeGroupKey = ($GroupKey -replace '[^a-zA-Z0-9_-]', '_')
        $GroupCheckpointPath = Join-Path $Run.SyntheticDir "_checkpoint_$SafeGroupKey.jsonl"

        Import-Module $using:ModulePath -Force
        Import-Module $using:AIEnrichPath -Force
        # t/2095: re-importing AIEnrich -Force drops the logger AITriad registered; register it again (the block is made in AITriad's scope).
        Set-AIDefaultCallLogger -Logger (& (Get-Module AITriad) { Get-AIPackCallLogger })
        Write-Verbose "  [$GroupKey] Module loaded in parallel runspace"

        foreach ($Name in $GroupFunctions.Keys) { Set-Item -Path "function:$Name" -Value ([scriptblock]::Create($GroupFunctions[$Name])) }
        $Tally = New-SyntheticCorpusTally -OneAtATime $false
        Invoke-SyntheticCorpusGroup -GroupKey $GroupKey -GroupPrompts $ByArchetype[$GroupKey] -Run $Run -Tally $Tally -CheckpointPath $GroupCheckpointPath
        [PSCustomObject]$Tally
    } -ThrottleLimit $Concurrency

    $Total = New-SyntheticCorpusTally -OneAtATime $false
    foreach ($result in @($ParallelResults)) {
        if (-not $result) { continue }
        $Total.Calls += $result.Calls
        $Total.Fails += $result.Fails
        $Total.Skips += $result.Skips
        $Total.Statements += $result.Statements
        $Total.Entries.AddRange($result.Entries)
    }
    $Total
}

# One archetype group, prompt by prompt, until it ends or the spend cap halts the run.
function Invoke-SyntheticCorpusGroup {
    param([string]$GroupKey, [object[]]$GroupPrompts, [hashtable]$Run, [hashtable]$Tally, [string]$CheckpointPath)
    $ModelIdx = Get-Random -Minimum 0 -Maximum $Run.Models.Count
    $GroupModel = $Run.Models[$ModelIdx]

    $Parts = $GroupKey -split '\|'
    $ArchLabel = $Parts[0]
    $AudLabel = if ($Parts[1] -and $Parts[1] -ne '') { " ($($Parts[1]))" } else { '' }

    Write-Host "`n  [$ArchLabel$AudLabel] → $GroupModel ($($GroupPrompts.Count) prompts)" -ForegroundColor Cyan

    foreach ($Prompt in $GroupPrompts) {
        if ($Run.CompletedHashes.Contains($Prompt.prompt_hash)) {
            $Tally.Skips++
            Write-Verbose "    $($Prompt.node_id) — skipped (already completed)"
            continue
        }

        $ProjUsd = Get-SyntheticCorpusPromptCost -Prompt $Prompt -Price $Run.Prices[$GroupModel]
        if (-not (Request-SyntheticCorpusSpend -Spend $Run.Spend -ProjUsd $ProjUsd -CapUsd $Run.CapUsd)) { break }

        $Tally.Calls++
        $Answered = Invoke-SyntheticCorpusPrompt -Prompt $Prompt -Model $GroupModel -ProjUsd $ProjUsd -Run $Run -Tally $Tally -CheckpointPath $CheckpointPath

        if ($Answered -and $Tally.OneAtATime -and $Tally.Calls % 20 -eq 0) {
            $Elapsed = ((Get-Date) - $Run.StartTime).TotalSeconds
            $Rate = [Math]::Round($Tally.Calls / $Elapsed * 60, 1)
            Write-Host "    ── $($Tally.Calls) calls, $($Tally.Skips) skipped ($Rate/min) ──" -ForegroundColor DarkGray
        }
    }

    if (-not $Tally.OneAtATime) { Write-Host "  [$ArchLabel$AudLabel] done — $($Tally.Calls) calls, $($Tally.Statements) statements" -ForegroundColor DarkGray }
}

# The projected cost of one prompt in USD.
function Get-SyntheticCorpusPromptCost {
    param($Prompt, [hashtable]$Price)
    (([string]$Prompt.system).Length + ([string]$Prompt.user).Length) / 4.0 * $Price.In / 1e6 + [Math]::Max(200, [int]$Prompt.count * 90) * $Price.Out / 1e6
}

# t/1431: reserve the projected cost; stop BEFORE the call that would cross the cap (in-flight calls are reserved too).
# Returns whether the call may go ahead.
function Request-SyntheticCorpusSpend {
    param([hashtable]$Spend, [double]$ProjUsd, [double]$CapUsd)
    $SpendHalt = $false
    [System.Threading.Monitor]::Enter($Spend.SyncRoot)
    try {
        if ($Spend.Halted -or ($Spend.Usd + $Spend.Pending + $ProjUsd) -gt $CapUsd) {
            if (-not $Spend.Halted) { $Spend.Halted = "the next call would cross the cap of $CapUsd USD (measured so far $([Math]::Round($Spend.Usd, 4)) USD)" }
            $SpendHalt = $true
        }
        else { $Spend.Pending += $ProjUsd }
    } finally { [System.Threading.Monitor]::Exit($Spend.SyncRoot) }
    -not $SpendHalt
}

# One call, from request to checkpoint. Returns false when the answer held nothing to read; true otherwise, also after an error.
function Invoke-SyntheticCorpusPrompt {
    param($Prompt, [string]$Model, [double]$ProjUsd, [hashtable]$Run, [hashtable]$Tally, [string]$CheckpointPath)
    $Spend = $Run.Spend
    $Charge = @{ Done = $false }
    $NodeId = $Prompt.node_id

    try {
        $AIResult = Invoke-AIApi `
            -SystemInstruction $Prompt.system `
            -Prompt $Prompt.user `
            -Model $Model `
            -Temperature $Run.Temperature `
            -JsonMode `
            -MaxTokens 4096

        Add-SyntheticCorpusCharge -AIResult $AIResult -ProjUsd $ProjUsd -Price $Run.Prices[$Model] -Spend $Spend -Charge $Charge

        $Parsed = Read-SyntheticCorpusAnswer -AIResult $AIResult -NodeId $NodeId -OneAtATime $Tally.OneAtATime
        if (-not $Parsed) {
            $Tally.Fails++
            return $false
        }

        $Statements = Get-SyntheticCorpusStatement -Parsed $Parsed
        $promptEntries = Add-SyntheticCorpusStatement -Statements $Statements -Prompt $Prompt -Model $Model -Tally $Tally

        if ($promptEntries.Count -gt 0) {
            $cpLine = @{ prompt_hash = $Prompt.prompt_hash; node_id = $NodeId; entries = $promptEntries } |
                ConvertTo-Json -Compress -Depth 5
            Add-Content -Path $CheckpointPath -Value $cpLine -Encoding UTF8
            Write-Verbose "    $NodeId — checkpointed $($promptEntries.Count) entries ($($Prompt.prompt_hash.Substring(0, 8)))"
        }

        $Got = @($Statements).Count
        $Color = if ($Got -ge $Prompt.count) { 'Green' } else { 'Yellow' }
        Write-Host "    $NodeId — $Got statements" -ForegroundColor $Color
    }
    catch {
        if (-not $Charge.Done) {   # a provider may charge before it fails: flat 0.001 USD, as New-ClaimBudgetedInvoke does
            [System.Threading.Monitor]::Enter($Spend.SyncRoot)
            try { $Spend.Pending -= $ProjUsd; $Spend.Usd += 0.001; $Spend.Calls++; $Charge.Done = $true } finally { [System.Threading.Monitor]::Exit($Spend.SyncRoot) }
        }
        Write-Host "    ⚠ $NodeId — API error: $($_.Exception.Message)" -ForegroundColor Red
        $Tally.Fails++
    }
    $true
}

# t/1431: charge the provider's reported usage at the registry price; with no usage reported, the projection stands.
function Add-SyntheticCorpusCharge {
    param($AIResult, [double]$ProjUsd, [hashtable]$Price, [hashtable]$Spend, [hashtable]$Charge)
    $ActualUsd = $ProjUsd; $InTok = 0L; $OutTok = 0L
    if ($AIResult -and $AIResult.PSObject.Properties['Usage'] -and $AIResult.Usage) {
        $InTok = [long]$AIResult.Usage.InputTokens
        $OutTok = [long]$AIResult.Usage.OutputTokens + $(if ($AIResult.Usage.PSObject.Properties['ThoughtsTokens'] -and $AIResult.Usage.ThoughtsTokens) { [long]$AIResult.Usage.ThoughtsTokens } else { 0L })
        $ActualUsd = ($InTok * $Price.In + $OutTok * $Price.Out) / 1e6
    }
    [System.Threading.Monitor]::Enter($Spend.SyncRoot)
    try { $Spend.Pending -= $ProjUsd; $Spend.Usd += $ActualUsd; $Spend.InputTokens += $InTok; $Spend.OutputTokens += $OutTok; $Spend.Calls++; $Charge.Done = $true }
    finally { [System.Threading.Monitor]::Exit($Spend.SyncRoot) }
}

# The answer's JSON, repaired when it was cut short, or nothing (and a message) when there is none to read.
function Read-SyntheticCorpusAnswer {
    param($AIResult, [string]$NodeId, [bool]$OneAtATime)
    if (-not $AIResult -and $OneAtATime) {
        Write-Host "    ⚠ $NodeId — null API response (missing key?)" -ForegroundColor Yellow
        return
    }
    if (-not $AIResult -or -not $AIResult.Text) {
        Write-Host "    ⚠ $NodeId — empty response" -ForegroundColor Yellow
        return
    }

    $Parsed = $null
    try { $Parsed = $AIResult.Text | ConvertFrom-Json }
    catch {
        $Repaired = Repair-TruncatedJson -Text $AIResult.Text
        if ($Repaired) { try { $Parsed = $Repaired | ConvertFrom-Json } catch { } }
    }

    if (-not $Parsed) {
        Write-Host "    ⚠ $NodeId — JSON parse failed" -ForegroundColor Yellow
        return
    }
    , $Parsed
}

function Get-SyntheticCorpusStatement {
    param($Parsed)
    $Statements = @($Parsed)
    if ($Parsed.PSObject.Properties['statements']) { $Statements = @($Parsed.statements) }
    elseif ($Parsed -is [array]) { $Statements = @($Parsed) }
    elseif ($Parsed.PSObject.Properties['statement']) { $Statements = @($Parsed) }
    , $Statements
}

# Makes an entry of each statement that has text, adds it to the tally and returns the prompt's entries.
function Add-SyntheticCorpusStatement {
    param($Statements, $Prompt, [string]$Model, [hashtable]$Tally)
    $Now = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    $promptEntries = @()
    foreach ($s in $Statements) {
        $StmtText = $null
        if ($s.PSObject.Properties['statement']) { $StmtText = $s.statement }
        elseif ($s -is [string]) { $StmtText = $s }
        if (-not $StmtText) { continue }

        $Entry = [ordered]@{
            node_id              = $Prompt.node_id
            statement            = $StmtText
            archetype            = $Prompt.archetype
            audience             = $Prompt.audience
            model                = Resolve-AIModelId -Model $Model
            generation_timestamp = $Now
            prompt_hash          = $Prompt.prompt_hash
            description_hash     = $Prompt.description_hash
            rationale            = if ($s.PSObject.Properties['rationale']) { $s.rationale } else { $null }
            pruned               = $false
            prune_reason         = $null
        }
        $promptEntries += $Entry
        [void]$Tally.Entries.Add($Entry)
        $Tally.Statements++
    }
    , $promptEntries
}

# The entries by camp: the first part of a node's id.
function Group-SyntheticCorpusEntry {
    param([hashtable]$AllEntries)
    $PovGroups = @{}
    foreach ($NodeId in $AllEntries.Keys) {
        $PovKey = $NodeId.Split('-')[0]
        if (-not $PovGroups.ContainsKey($PovKey)) { $PovGroups[$PovKey] = @() }
        $PovGroups[$PovKey] += $AllEntries[$NodeId]
    }
    $PovGroups
}

function Get-SyntheticCorpusSavedEntry {
    param([string]$CorpusPath)
    $ExistingEntries = @()
    if (Test-Path $CorpusPath) {
        try {
            $Existing = Get-Content -Raw -Path $CorpusPath | ConvertFrom-Json
            if ($Existing.PSObject.Properties['entries']) {
                $ExistingEntries = @($Existing.entries)
            }
        }
        catch { Write-Warning "Could not read existing corpus: $CorpusPath" }
    }
    , $ExistingEntries
}

# Writes one camp's corpus file: the saved entries this run doesn't replace, then the new ones.
function Save-SyntheticCorpusPov {
    param([string]$PovKey, [object[]]$Entries, [string]$CorpusPath, [hashtable]$AllEntries, [switch]$ReplaceExisting, [string[]]$Models, [double]$Temperature)
    $ExistingEntries = Get-SyntheticCorpusSavedEntry -CorpusPath $CorpusPath

    $NewHashes = [System.Collections.Generic.HashSet[string]]::new()
    foreach ($e in $Entries) {
        if ($e.prompt_hash) { [void]$NewHashes.Add($e.prompt_hash) }
    }

    $Preserved = @($ExistingEntries | Where-Object {
        (-not $_.prompt_hash -or -not $NewHashes.Contains($_.prompt_hash)) -and
        (-not $ReplaceExisting -or -not $AllEntries.ContainsKey([string]$_.node_id))
    })
    $MergedEntries = @($Preserved) + @($Entries)
    Write-Verbose "  $PovKey merge: $($Preserved.Count) preserved + $($Entries.Count) new = $($MergedEntries.Count) total"

    $UniqueNodes = @($MergedEntries | ForEach-Object { $_.node_id } | Select-Object -Unique)

    $Corpus = [ordered]@{
        pov         = $PovKey
        generated_at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        node_count  = $UniqueNodes.Count
        entry_count = $MergedEntries.Count
        models      = $Models
        temperature = $Temperature
        entries     = $MergedEntries
    }

    $Corpus | ConvertTo-Json -Depth 10 -Compress |
        Set-Content -Path $CorpusPath -Encoding UTF8

    Write-Host "  $PovKey — $($Entries.Count) new entries ($($UniqueNodes.Count) nodes) → $CorpusPath" -ForegroundColor Green
}
