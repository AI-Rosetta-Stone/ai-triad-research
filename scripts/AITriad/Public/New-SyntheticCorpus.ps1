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
    $CorpusScript = Join-Path $script:RepoRoot 'scripts/generate_corpus.py'
    if (-not (Test-Path $CorpusScript)) {
        throw (New-ActionableError -AsErrorRecord `
            -Goal    'Generate synthetic corpus' `
            -Problem "generate_corpus.py not found at $CorpusScript" `
            -Location 'New-SyntheticCorpus' `
            -NextSteps 'Ensure scripts/generate_corpus.py exists.')
    }

    $TaxDir = Get-TaxonomyDir
    $SyntheticDir = Join-Path $TaxDir 'synthetic'
    if (-not (Test-Path $SyntheticDir)) { New-Item -ItemType Directory -Path $SyntheticDir -Force | Out-Null }

    if (Get-Command python -ErrorAction SilentlyContinue) { $PythonCmd = 'python' } else { $PythonCmd = 'python3' }

    # ── Get prompts from PromptAssembler ────────────────────────────────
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

    Write-Host "Models: $($Models -join ', ')  Temperature: $Temperature" -ForegroundColor DarkGray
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
    $AllPrompts = @($PromptData.prompts)
    $TotalPrompts = $AllPrompts.Count

    if ($TotalPrompts -eq 0) {
        Write-Warning 'No prompts generated — check node IDs and prerequisite artifacts.'
        return
    }

    # ── Cost estimate + confirmation ────────────────────────────────────
    $EstStatements = ($AllPrompts | ForEach-Object { $_.count } | Measure-Object -Sum).Sum
    Write-Host "`n  Prompts: $TotalPrompts" -ForegroundColor White
    Write-Host "  Estimated statements: $EstStatements" -ForegroundColor White
    Write-Host "  API calls: $TotalPrompts" -ForegroundColor White

    if ($TotalPrompts -gt 100) {
        Write-Host "`n  This will make $TotalPrompts API calls. Proceeding..." -ForegroundColor Yellow
    }

    # ── Group by archetype for cache efficiency ─────────────────────────
    $ByArchetype = @{}
    foreach ($p in $AllPrompts) {
        $Key = "$($p.archetype)|$($p.audience)"
        if (-not $ByArchetype.ContainsKey($Key)) { $ByArchetype[$Key] = @() }
        $ByArchetype[$Key] += $p
    }

    Write-Host "`n  Archetype groups: $($ByArchetype.Count)" -ForegroundColor DarkGray

    # ── Build resume state ──────────────────────────────────────────────
    $AllEntries = @{}
    $CompletedHashes = [System.Collections.Generic.HashSet[string]]::new()

    if ($ResetCheckpoint) {
        @(Get-ChildItem $SyntheticDir -Filter '_checkpoint*.jsonl' -ErrorAction SilentlyContinue) |
            ForEach-Object { Remove-Item $_.FullName -Force }
        Write-Host "  Checkpoint reset." -ForegroundColor Yellow
    }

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

    $CheckpointFiles = @(Get-ChildItem $SyntheticDir -Filter '_checkpoint*.jsonl' -ErrorAction SilentlyContinue)
    if ($CheckpointFiles.Count -gt 0) {
        Write-Verbose "  Loading crash checkpoints: $($CheckpointFiles.Count) file(s)"
        $RecoveredCount = 0
        $RecoveredStmts = 0
        foreach ($cpFile in $CheckpointFiles) {
            foreach ($line in @(Get-Content -Path $cpFile.FullName -ErrorAction SilentlyContinue)) {
                if (-not $line.Trim()) { continue }
                try {
                    $cp = $line | ConvertFrom-Json
                    if ($cp.prompt_hash) { [void]$CompletedHashes.Add($cp.prompt_hash) }
                    $entryCount = 0
                    foreach ($entry in @($cp.entries)) {
                        $nid = $entry.node_id
                        if (-not $AllEntries.ContainsKey($nid)) { $AllEntries[$nid] = @() }
                        $AllEntries[$nid] += $entry
                        $entryCount++
                        $RecoveredStmts++
                    }
                    $RecoveredCount++
                    Write-Verbose "    Checkpoint: $($cp.node_id) [$($cp.prompt_hash.Substring(0, [Math]::Min(8, $cp.prompt_hash.Length)))] — $entryCount entries"
                } catch { }
            }
        }
        if ($RecoveredCount -gt 0) {
            Write-Host "  Recovered $RecoveredCount prompt results ($RecoveredStmts statements) from interrupted run" -ForegroundColor Yellow
        }
    }

    $SkippableCount = @($AllPrompts | Where-Object { $CompletedHashes.Contains($_.prompt_hash) }).Count
    $RemainingCount = $TotalPrompts - $SkippableCount

    if ($SkippableCount -gt 0) {
        Write-Host "  Resuming: $SkippableCount/$TotalPrompts prompts already done, $RemainingCount remaining" -ForegroundColor Green
    }

    # ── Spend: price, projection, cap (t/1431) ──────────────────────────
    $Prices = @{}
    foreach ($m in $Models) { $pr = Get-ClaimModelPrice -Model $m; $Prices[$m] = @{ In = $pr.InputPer1M; Out = $pr.OutputPer1M } }
    $WorstIn = ($Prices.Values | ForEach-Object { $_.In } | Measure-Object -Maximum).Maximum
    $WorstOut = ($Prices.Values | ForEach-Object { $_.Out } | Measure-Object -Maximum).Maximum
    $ProjectedUsd = 0.0
    foreach ($p in $AllPrompts) {
        if ($CompletedHashes.Contains($p.prompt_hash)) { continue }
        $ProjectedUsd += (([string]$p.system).Length + ([string]$p.user).Length) / 4.0 * $WorstIn / 1e6 + [Math]::Max(200, [int]$p.count * 90) * $WorstOut / 1e6
    }
    if (-not $PSBoundParameters.ContainsKey('MaxCostUsd')) { $MaxCostUsd = [Math]::Max(0.01, [Math]::Ceiling($ProjectedUsd * 1.5 * 100) / 100) }
    elseif ($ProjectedUsd -gt $MaxCostUsd -and -not $Force) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Generate synthetic corpus within a spend cap' `
            -Problem "The projected cost of the $RemainingCount remaining prompt(s) is about $([Math]::Round($ProjectedUsd, 2)) USD, above -MaxCostUsd $MaxCostUsd." `
            -Location 'New-SyntheticCorpus' -NextSteps @('Raise -MaxCostUsd to cover the projection, or -Force to run under the cap and stop when it is reached', 'Or generate fewer nodes'))
    }
    Write-Host "  Projected cost: ~$([Math]::Round($ProjectedUsd, 2)) USD  Cap: $MaxCostUsd USD (hard stop)" -ForegroundColor White
    $Spend = [hashtable]::Synchronized(@{ Usd = 0.0; Pending = 0.0; InputTokens = 0L; OutputTokens = 0L; Calls = 0; Halted = '' })
    $CapUsd = $MaxCostUsd

    # ── Generation ──────────────────────────────────────────────────────
    $CallCount = 0
    $FailCount = 0
    $SkipCount = 0
    $StatementCount = 0
    foreach ($vals in $AllEntries.Values) { $StatementCount += @($vals).Count }
    $StartTime = Get-Date

    if ($RemainingCount -eq 0) {
        $SkipCount = $TotalPrompts
        Write-Host "`n  All prompts already completed. Use -ResetCheckpoint to regenerate." -ForegroundColor Green
    }
    elseif ($Concurrency -gt 1 -and $PSVersionTable.PSVersion.Major -ge 7) {
        # ── Parallel archetype groups ───────────────────────────────────
        Write-Host "  Concurrency: $Concurrency parallel archetype groups" -ForegroundColor DarkGray

        $ModulePath = Join-Path $script:ModuleRoot 'AITriad.psm1'
        $AIEnrichPath = Join-Path (Join-Path $script:ModuleRoot '..') 'AIEnrich.psm1'
        $GroupKeys = @($ByArchetype.Keys | Sort-Object)

        $ParallelResults = $GroupKeys | ForEach-Object -Parallel {
            $GroupKey = $_
            $ByArchetype = $using:ByArchetype
            $Models = $using:Models
            $Temperature = $using:Temperature
            $CompletedHashes = $using:CompletedHashes
            $Spend = $using:Spend
            $Prices = $using:Prices
            $CapUsd = $using:CapUsd
            $SyntheticDir = $using:SyntheticDir
            $VerbosePreference = $using:VerbosePreference
            $SafeGroupKey = ($GroupKey -replace '[^a-zA-Z0-9_-]', '_')
            $GroupCheckpointPath = Join-Path $SyntheticDir "_checkpoint_$SafeGroupKey.jsonl"

            Import-Module $using:ModulePath -Force
            Import-Module $using:AIEnrichPath -Force
            # t/2095: re-importing AIEnrich -Force drops the logger AITriad registered; register it again (the block is made in AITriad's scope).
            Set-AIDefaultCallLogger -Logger (& (Get-Module AITriad) { Get-AIPackCallLogger })
            Write-Verbose "  [$GroupKey] Module loaded in parallel runspace"

            $GroupPrompts = @($ByArchetype[$GroupKey])
            $ModelIdx = Get-Random -Minimum 0 -Maximum $Models.Count
            $GroupModel = $Models[$ModelIdx]

            $Parts = $GroupKey -split '\|'
            $ArchLabel = $Parts[0]
            $AudLabel = if ($Parts[1] -and $Parts[1] -ne '') { " ($($Parts[1]))" } else { '' }

            Write-Host "`n  [$ArchLabel$AudLabel] → $GroupModel ($($GroupPrompts.Count) prompts)" -ForegroundColor Cyan

            $gCalls = 0; $gFails = 0; $gSkips = 0; $gStmts = 0
            $gEntries = [System.Collections.ArrayList]::new()

            foreach ($Prompt in $GroupPrompts) {
                if ($CompletedHashes.Contains($Prompt.prompt_hash)) {
                    $gSkips++
                    Write-Verbose "    $($Prompt.node_id) — skipped (already completed)"
                    continue
                }

                # t/1431: reserve the projected cost; stop BEFORE the call that would cross the cap (in-flight calls are reserved too).
                $ProjUsd = (([string]$Prompt.system).Length + ([string]$Prompt.user).Length) / 4.0 * $Prices[$GroupModel].In / 1e6 + [Math]::Max(200, [int]$Prompt.count * 90) * $Prices[$GroupModel].Out / 1e6
                $SpendHalt = $false
                [System.Threading.Monitor]::Enter($Spend.SyncRoot)
                try {
                    if ($Spend.Halted -or ($Spend.Usd + $Spend.Pending + $ProjUsd) -gt $CapUsd) {
                        if (-not $Spend.Halted) { $Spend.Halted = "the next call would cross the cap of $CapUsd USD (measured so far $([Math]::Round($Spend.Usd, 4)) USD)" }
                        $SpendHalt = $true
                    }
                    else { $Spend.Pending += $ProjUsd }
                } finally { [System.Threading.Monitor]::Exit($Spend.SyncRoot) }
                if ($SpendHalt) { break }
                $Charged = $false

                $gCalls++
                $NodeId = $Prompt.node_id

                try {
                    $AIResult = Invoke-AIApi `
                        -SystemInstruction $Prompt.system `
                        -Prompt $Prompt.user `
                        -Model $GroupModel `
                        -Temperature $Temperature `
                        -JsonMode `
                        -MaxTokens 4096

                    # t/1431: charge the provider's reported usage at the registry price; with no usage reported, the projection stands.
                    $ActualUsd = $ProjUsd; $InTok = 0L; $OutTok = 0L
                    if ($AIResult -and $AIResult.PSObject.Properties['Usage'] -and $AIResult.Usage) {
                        $InTok = [long]$AIResult.Usage.InputTokens
                        $OutTok = [long]$AIResult.Usage.OutputTokens + $(if ($AIResult.Usage.PSObject.Properties['ThoughtsTokens'] -and $AIResult.Usage.ThoughtsTokens) { [long]$AIResult.Usage.ThoughtsTokens } else { 0L })
                        $ActualUsd = ($InTok * $Prices[$GroupModel].In + $OutTok * $Prices[$GroupModel].Out) / 1e6
                    }
                    [System.Threading.Monitor]::Enter($Spend.SyncRoot)
                    try { $Spend.Pending -= $ProjUsd; $Spend.Usd += $ActualUsd; $Spend.InputTokens += $InTok; $Spend.OutputTokens += $OutTok; $Spend.Calls++; $Charged = $true }
                    finally { [System.Threading.Monitor]::Exit($Spend.SyncRoot) }

                    if (-not $AIResult -or -not $AIResult.Text) {
                        Write-Host "    ⚠ $NodeId — empty response" -ForegroundColor Yellow
                        $gFails++
                        continue
                    }

                    $Parsed = $null
                    try { $Parsed = $AIResult.Text | ConvertFrom-Json }
                    catch {
                        $Repaired = Repair-TruncatedJson -Text $AIResult.Text
                        if ($Repaired) { try { $Parsed = $Repaired | ConvertFrom-Json } catch { } }
                    }

                    if (-not $Parsed) {
                        Write-Host "    ⚠ $NodeId — JSON parse failed" -ForegroundColor Yellow
                        $gFails++
                        continue
                    }

                    $Statements = @($Parsed)
                    if ($Parsed.PSObject.Properties['statements']) { $Statements = @($Parsed.statements) }
                    elseif ($Parsed -is [array]) { $Statements = @($Parsed) }
                    elseif ($Parsed.PSObject.Properties['statement']) { $Statements = @($Parsed) }

                    $Now = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
                    $promptEntries = @()
                    foreach ($s in $Statements) {
                        $StmtText = $null
                        if ($s.PSObject.Properties['statement']) { $StmtText = $s.statement }
                        elseif ($s -is [string]) { $StmtText = $s }
                        if (-not $StmtText) { continue }

                        $Entry = [ordered]@{
                            node_id              = $NodeId
                            statement            = $StmtText
                            archetype            = $Prompt.archetype
                            audience             = $Prompt.audience
                            model                = $GroupModel
                            generation_timestamp = $Now
                            prompt_hash          = $Prompt.prompt_hash
                            description_hash     = $Prompt.description_hash
                            rationale            = if ($s.PSObject.Properties['rationale']) { $s.rationale } else { $null }
                            pruned               = $false
                            prune_reason         = $null
                        }
                        $promptEntries += $Entry
                        [void]$gEntries.Add($Entry)
                        $gStmts++
                    }

                    if ($promptEntries.Count -gt 0) {
                        $cpLine = @{ prompt_hash = $Prompt.prompt_hash; node_id = $NodeId; entries = $promptEntries } |
                            ConvertTo-Json -Compress -Depth 5
                        Add-Content -Path $GroupCheckpointPath -Value $cpLine -Encoding UTF8
                        Write-Verbose "    $NodeId — checkpointed $($promptEntries.Count) entries ($($Prompt.prompt_hash.Substring(0, 8)))"
                    }

                    $Got = @($Statements).Count
                    $Color = if ($Got -ge $Prompt.count) { 'Green' } else { 'Yellow' }
                    Write-Host "    $NodeId — $Got statements" -ForegroundColor $Color
                }
                catch {
                    if (-not $Charged) {   # a provider may charge before it fails: flat 0.001 USD, as New-ClaimBudgetedInvoke does
                        [System.Threading.Monitor]::Enter($Spend.SyncRoot)
                        try { $Spend.Pending -= $ProjUsd; $Spend.Usd += 0.001; $Spend.Calls++; $Charged = $true } finally { [System.Threading.Monitor]::Exit($Spend.SyncRoot) }
                    }
                    Write-Host "    ⚠ $NodeId — API error: $($_.Exception.Message)" -ForegroundColor Red
                    $gFails++
                }
            }

            Write-Host "  [$ArchLabel$AudLabel] done — $gCalls calls, $gStmts statements" -ForegroundColor DarkGray

            [PSCustomObject]@{
                Entries        = @($gEntries)
                CallCount      = $gCalls
                FailCount      = $gFails
                SkipCount      = $gSkips
                StatementCount = $gStmts
            }
        } -ThrottleLimit $Concurrency

        foreach ($result in @($ParallelResults)) {
            if (-not $result) { continue }
            $CallCount += $result.CallCount
            $FailCount += $result.FailCount
            $SkipCount += $result.SkipCount
            $StatementCount += $result.StatementCount
            foreach ($entry in @($result.Entries)) {
                $nid = $entry.node_id
                if (-not $AllEntries.ContainsKey($nid)) { $AllEntries[$nid] = @() }
                $AllEntries[$nid] += $entry
            }
        }
    }
    else {
        # ── Sequential archetype groups ─────────────────────────────────
        if ($Concurrency -gt 1) {
            Write-Warning "ForEach-Object -Parallel requires PowerShell 7+. Using sequential mode."
        }

        $SeqCheckpointPath = Join-Path $SyntheticDir '_checkpoint_seq.jsonl'
        foreach ($GroupKey in $ByArchetype.Keys | Sort-Object) {
            $GroupPrompts = @($ByArchetype[$GroupKey])
            $ModelIdx = Get-Random -Minimum 0 -Maximum $Models.Count
            $GroupModel = $Models[$ModelIdx]

            $Parts = $GroupKey -split '\|'
            $ArchLabel = $Parts[0]
            $AudLabel = if ($Parts[1] -and $Parts[1] -ne '') { " ($($Parts[1]))" } else { '' }

            Write-Host "`n  [$ArchLabel$AudLabel] → $GroupModel ($($GroupPrompts.Count) prompts)" -ForegroundColor Cyan

            foreach ($Prompt in $GroupPrompts) {
                if ($CompletedHashes.Contains($Prompt.prompt_hash)) {
                    $SkipCount++
                    Write-Verbose "    $($Prompt.node_id) — skipped (already completed)"
                    continue
                }

                # t/1431: reserve the projected cost; stop BEFORE the call that would cross the cap (in-flight calls are reserved too).
                $ProjUsd = (([string]$Prompt.system).Length + ([string]$Prompt.user).Length) / 4.0 * $Prices[$GroupModel].In / 1e6 + [Math]::Max(200, [int]$Prompt.count * 90) * $Prices[$GroupModel].Out / 1e6
                $SpendHalt = $false
                [System.Threading.Monitor]::Enter($Spend.SyncRoot)
                try {
                    if ($Spend.Halted -or ($Spend.Usd + $Spend.Pending + $ProjUsd) -gt $CapUsd) {
                        if (-not $Spend.Halted) { $Spend.Halted = "the next call would cross the cap of $CapUsd USD (measured so far $([Math]::Round($Spend.Usd, 4)) USD)" }
                        $SpendHalt = $true
                    }
                    else { $Spend.Pending += $ProjUsd }
                } finally { [System.Threading.Monitor]::Exit($Spend.SyncRoot) }
                if ($SpendHalt) { break }
                $Charged = $false

                $CallCount++
                $NodeId = $Prompt.node_id

                try {
                    $AIResult = Invoke-AIApi `
                        -SystemInstruction $Prompt.system `
                        -Prompt $Prompt.user `
                        -Model $GroupModel `
                        -Temperature $Temperature `
                        -JsonMode `
                        -MaxTokens 4096

                    # t/1431: charge the provider's reported usage at the registry price; with no usage reported, the projection stands.
                    $ActualUsd = $ProjUsd; $InTok = 0L; $OutTok = 0L
                    if ($AIResult -and $AIResult.PSObject.Properties['Usage'] -and $AIResult.Usage) {
                        $InTok = [long]$AIResult.Usage.InputTokens
                        $OutTok = [long]$AIResult.Usage.OutputTokens + $(if ($AIResult.Usage.PSObject.Properties['ThoughtsTokens'] -and $AIResult.Usage.ThoughtsTokens) { [long]$AIResult.Usage.ThoughtsTokens } else { 0L })
                        $ActualUsd = ($InTok * $Prices[$GroupModel].In + $OutTok * $Prices[$GroupModel].Out) / 1e6
                    }
                    [System.Threading.Monitor]::Enter($Spend.SyncRoot)
                    try { $Spend.Pending -= $ProjUsd; $Spend.Usd += $ActualUsd; $Spend.InputTokens += $InTok; $Spend.OutputTokens += $OutTok; $Spend.Calls++; $Charged = $true }
                    finally { [System.Threading.Monitor]::Exit($Spend.SyncRoot) }

                    if (-not $AIResult) {
                        Write-Host "    ⚠ $NodeId — null API response (missing key?)" -ForegroundColor Yellow
                        $FailCount++
                        continue
                    }
                    $ResponseText = $AIResult.Text
                    if (-not $ResponseText) {
                        Write-Host "    ⚠ $NodeId — empty response" -ForegroundColor Yellow
                        $FailCount++
                        continue
                    }

                    $Parsed = $null
                    try { $Parsed = $ResponseText | ConvertFrom-Json }
                    catch {
                        $Repaired = Repair-TruncatedJson -Text $ResponseText
                        if ($Repaired) { try { $Parsed = $Repaired | ConvertFrom-Json } catch { } }
                    }

                    if (-not $Parsed) {
                        Write-Host "    ⚠ $NodeId — JSON parse failed" -ForegroundColor Yellow
                        $FailCount++
                        continue
                    }

                    $Statements = @($Parsed)
                    if ($Parsed.PSObject.Properties['statements']) { $Statements = @($Parsed.statements) }
                    elseif ($Parsed -is [array]) { $Statements = @($Parsed) }
                    elseif ($Parsed.PSObject.Properties['statement']) { $Statements = @($Parsed) }

                    $Now = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
                    $promptEntries = @()
                    foreach ($s in $Statements) {
                        $StmtText = $null
                        if ($s.PSObject.Properties['statement']) { $StmtText = $s.statement }
                        elseif ($s -is [string]) { $StmtText = $s }
                        if (-not $StmtText) { continue }

                        $Entry = [ordered]@{
                            node_id              = $NodeId
                            statement            = $StmtText
                            archetype            = $Prompt.archetype
                            audience             = $Prompt.audience
                            model                = $GroupModel
                            generation_timestamp = $Now
                            prompt_hash          = $Prompt.prompt_hash
                            description_hash     = $Prompt.description_hash
                            rationale            = if ($s.PSObject.Properties['rationale']) { $s.rationale } else { $null }
                            pruned               = $false
                            prune_reason         = $null
                        }
                        $promptEntries += $Entry

                        if (-not $AllEntries.ContainsKey($NodeId)) { $AllEntries[$NodeId] = @() }
                        $AllEntries[$NodeId] += $Entry
                        $StatementCount++
                    }

                    if ($promptEntries.Count -gt 0) {
                        $cpLine = @{ prompt_hash = $Prompt.prompt_hash; node_id = $NodeId; entries = $promptEntries } |
                            ConvertTo-Json -Compress -Depth 5
                        Add-Content -Path $SeqCheckpointPath -Value $cpLine -Encoding UTF8
                        Write-Verbose "    $NodeId — checkpointed $($promptEntries.Count) entries ($($Prompt.prompt_hash.Substring(0, 8)))"
                    }

                    $Got = @($Statements).Count
                    $Color = if ($Got -ge $Prompt.count) { 'Green' } else { 'Yellow' }
                    Write-Host "    $NodeId — $Got statements" -ForegroundColor $Color
                }
                catch {
                    if (-not $Charged) {   # a provider may charge before it fails: flat 0.001 USD, as New-ClaimBudgetedInvoke does
                        [System.Threading.Monitor]::Enter($Spend.SyncRoot)
                        try { $Spend.Pending -= $ProjUsd; $Spend.Usd += 0.001; $Spend.Calls++; $Charged = $true } finally { [System.Threading.Monitor]::Exit($Spend.SyncRoot) }
                    }
                    Write-Host "    ⚠ $NodeId — API error: $($_.Exception.Message)" -ForegroundColor Red
                    $FailCount++
                }

                if ($CallCount % 20 -eq 0 -and $CallCount -gt 0) {
                    $Elapsed = ((Get-Date) - $StartTime).TotalSeconds
                    $Rate = [Math]::Round($CallCount / $Elapsed * 60, 1)
                    Write-Host "    ── $CallCount calls, $SkipCount skipped ($Rate/min) ──" -ForegroundColor DarkGray
                }
            }
        }
    }

    $SpentUsd = [Math]::Round([double]$Spend.Usd, 4)
    Write-Host "  Spend (measured from provider usage, upper bound): $SpentUsd USD of $CapUsd USD cap; $($Spend.InputTokens) input and $($Spend.OutputTokens) output tokens" -ForegroundColor White
    if ($Spend.Halted) {
        Write-Warning "New-SyntheticCorpus HALTED: $($Spend.Halted). Prompts done so far are checkpointed; run the same command again (with a higher -MaxCostUsd) to resume without paying for them twice."
    }
    if ($Spend.Halted -and $ReplaceExisting) {
        Write-Warning 'New-SyntheticCorpus: -ReplaceExisting and the run halted: the corpus files were NOT written and no entry was replaced (checkpoints kept).'
        return [PSCustomObject]@{ NodesGenerated = $AllEntries.Keys.Count; TotalStatements = $StatementCount; ApiCalls = $CallCount; FailedCalls = $FailCount; ElapsedSeconds = [Math]::Round(((Get-Date) - $StartTime).TotalSeconds, 1)
            CorpusDir = $SyntheticDir; InputTokens = $Spend.InputTokens; OutputTokens = $Spend.OutputTokens; CostUsd = $SpentUsd; CapUsd = $CapUsd; Halted = [string]$Spend.Halted }
    }

    # ── Save per-POV corpus files ───────────────────────────────────────
    $Elapsed = [Math]::Round(((Get-Date) - $StartTime).TotalSeconds, 1)
    Write-Host "`n$('═' * 72)" -ForegroundColor Cyan
    Write-Host " GENERATION COMPLETE" -ForegroundColor Cyan
    Write-Host "$('═' * 72)" -ForegroundColor Cyan
    Write-Host "  Calls: $CallCount  Skipped: $SkipCount  Failed: $FailCount  Statements: $StatementCount  ($($Elapsed)s)" -ForegroundColor White

    $PovGroups = @{}
    foreach ($NodeId in $AllEntries.Keys) {
        $PovKey = $NodeId.Split('-')[0]
        if (-not $PovGroups.ContainsKey($PovKey)) { $PovGroups[$PovKey] = @() }
        $PovGroups[$PovKey] += $AllEntries[$NodeId]
    }

    foreach ($PovKey in $PovGroups.Keys | Sort-Object) {
        $Entries = @($PovGroups[$PovKey])
        $CorpusPath = Join-Path $SyntheticDir "corpus_$PovKey.json"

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
        api_calls        = $CallCount
        skipped_calls    = $SkipCount
        failed_calls     = $FailCount
        elapsed_seconds  = $Elapsed
        input_tokens     = $Spend.InputTokens
        output_tokens    = $Spend.OutputTokens
        cost_usd         = $SpentUsd
        cap_usd          = $CapUsd
        halted           = [string]$Spend.Halted
    }
    $Metadata | ConvertTo-Json -Depth 5 | Set-Content -Path $MetadataPath -Encoding UTF8

    Write-Host "`n  Metadata: $MetadataPath" -ForegroundColor DarkGray
    Write-Host ""

    return [PSCustomObject]@{
        NodesGenerated  = $AllEntries.Keys.Count
        TotalStatements = $StatementCount
        ApiCalls        = $CallCount
        FailedCalls     = $FailCount
        ElapsedSeconds  = $Elapsed
        CorpusDir       = $SyntheticDir
        InputTokens     = $Spend.InputTokens
        OutputTokens    = $Spend.OutputTokens
        CostUsd         = $SpentUsd
        CapUsd          = $CapUsd
        Halted          = [string]$Spend.Halted
    }
}
