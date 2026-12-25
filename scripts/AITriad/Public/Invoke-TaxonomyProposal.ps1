# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Invoke-TaxonomyProposal {
    <#
    .SYNOPSIS
        Uses AI to generate structured taxonomy improvement proposals based on health data.
    .DESCRIPTION
        Feeds taxonomy health metrics (orphan nodes, unmapped concepts, stance variance,
        coverage imbalances) to an AI model which returns structured NEW/SPLIT/MERGE/RELABEL
        proposals in JSON format.

        Proposals are written to <data root>/taxonomy/proposals/proposal-{timestamp}.json.
    .PARAMETER Model
        AI model to use. Defaults to env default or 'gemini-3.5-flash-lite'.
    .PARAMETER ApiKey
        AI API key. If omitted, resolved via the backend-specific env var (AI_API_KEY is a fallback for gemini models only).
    .PARAMETER Temperature
        Sampling temperature (0.0-1.0). Default: 0.3 (slightly creative).
    .PARAMETER RepoRoot
        Path to the repository root. Defaults to the module-resolved repo root.
    .PARAMETER DryRun
        Build and display the prompt preview, but do NOT call the API or write files.
    .PARAMETER OutputFile
        Path for the proposal JSON. Defaults to <data root>/taxonomy/proposals/proposal-{timestamp}.json (t/1978; a path inside the code repo gets a WARN).
    .PARAMETER HealthData
        Pre-computed health data hashtable from Get-TaxonomyHealth -PassThru.
        If omitted, health data is computed fresh.
    .EXAMPLE
        Invoke-TaxonomyProposal -DryRun
    .EXAMPLE
        Invoke-TaxonomyProposal -Model 'gemini-3.5-flash-lite'
    .EXAMPLE
        $h = Get-TaxonomyHealth -PassThru
        Invoke-TaxonomyProposal -HealthData $h
    .LINK
        Show-AITriadHelp
    .LINK
        Approve-TaxonomyProposal
    .LINK
        Invoke-HierarchyProposal
    .LINK
        Set-TaxonomyHierarchy
    #>
    [CmdletBinding(SupportsShouldProcess)]
    param(
        [ValidateScript({ Test-AIModelId $_ })]
        [ArgumentCompleter({ param($cmd, $param, $word) $script:ValidModelIds | Where-Object { $_ -like "$word*" } })]
        [string]$Model       = (Get-AITierModel -Tier basic),

        [string]$ApiKey      = '',

        [ValidateRange(0.0, 1.0)]
        [double]$Temperature = 0.3,

        [string]$RepoRoot    = $script:RepoRoot,
        [switch]$DryRun,
        [switch]$IncludeHarvestQueue,
        [Alias('OutputPath')]
        [string]$OutputFile  = '',
        [hashtable]$HealthData = $null
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'

    # Each step lives in Private/InvokeTaxonomyProposalSteps.ps1 (t/3910). Behaviour is pinned by
    # tests/Invoke-TaxonomyProposal.Characterization.Tests.ps1.

    # ── 1. Validate environment ────────────────────────────────────────────────
    Write-Step "Validating environment"

    if (-not (Test-Path $RepoRoot)) {
        Write-Fail "Repo root not found: $RepoRoot"
        throw "Repo root not found: $RepoRoot"
    }
    # The topic the proposals are for (t/2975), read strictly and BEFORE the paid model call: a broken topic.json must not cost a call and then lose the answer.
    $TopicId = [string](Get-AITriadTopicManifest -DataRoot (Get-DataRoot))['topic']['id']

    if (-not $DryRun -and -not $WhatIfPreference) {
        $ApiKey = Resolve-TaxonomyProposalApiKey -Model $Model -ApiKey $ApiKey
    }

    Write-OK "Model       : $Model"
    Write-OK "Temperature : $Temperature"
    if ($DryRun) { Write-Warn "DRY RUN — no API call, no file writes" }

    # ── 2. Compute or accept health data ───────────────────────────────────────
    Write-Step "Preparing health data"

    if ($HealthData) {
        Write-OK "Using pre-computed health data ($($HealthData.SummaryCount) summaries)"
    } else {
        $HealthData = Get-TaxonomyHealthData -RepoRoot $RepoRoot
        Write-OK "Computed fresh health data ($($HealthData.SummaryCount) summaries)"
    }

    # ── 3. Build compact data representations ──────────────────────────────────
    Write-Step "Building prompt context"

    $CompactNodes      = Get-TaxonomyProposalCompactNodeList
    $UnmappedForPrompt = Get-TaxonomyProposalUnmapped -HealthData $HealthData -CompactNodes $CompactNodes
    $CitationStats     = Get-TaxonomyProposalCitationStatistic -HealthData $HealthData
    $Context = @{
        TaxonomyNodesJson   = $CompactNodes | ConvertTo-Json -Depth 5 -Compress
        UnmappedJson        = $UnmappedForPrompt | ConvertTo-Json -Depth 5 -Compress
        CitationStatsJson   = $CitationStats | ConvertTo-Json -Depth 5 -Compress
        CoverageBalanceJson = $HealthData.CoverageBalance | ConvertTo-Json -Depth 10 -Compress
    }

    Write-OK "Compact nodes       : $($CompactNodes.Count)"
    Write-OK "Unmapped for prompt : $($UnmappedForPrompt.Count)"
    Write-OK "Orphan nodes        : $($CitationStats.orphan_nodes.Count)"
    Write-OK "High-variance nodes : $($CitationStats.high_variance.Count)"

    # ── 3b. Load vocabulary/dictionary ────────────────────────────────────────
    $Vocabulary = Get-TaxonomyProposalVocabulary
    $Context.StandardizedJson = $Vocabulary.Standardized
    $Context.ColloquialJson   = $Vocabulary.Colloquial

    # ── 4. Load prompt template ────────────────────────────────────────────────
    $Context.SystemPrompt = Get-Prompt -Name 'taxonomy-proposal' -Replacements @{
        TAXONOMY_VERSION = $HealthData.TaxonomyVersion
        SUMMARY_COUNT    = $HealthData.SummaryCount.ToString()
    }

    # ── 5. Assemble full prompt ────────────────────────────────────────────────
    $FullPrompt = ConvertTo-TaxonomyProposalPrompt -Context $Context
    if ($IncludeHarvestQueue) {
        $FullPrompt = Add-TaxonomyProposalHarvestQueue -FullPrompt $FullPrompt
    }

    $PromptLength = $FullPrompt.Length
    $EstTokens    = [int]($PromptLength / 4)
    Write-OK "Prompt assembled: $PromptLength chars (~$EstTokens tokens est.)"

    # ── 6. DRY RUN — print and return ─────────────────────────────────────────
    if ($DryRun) {
        Show-TaxonomyProposalDryRun -Context $Context -NodeCount $CompactNodes.Count -UnmappedCount $UnmappedForPrompt.Count
        return
    }

    # ── 6b. WhatIf returns the call-and-cost contract without resolving a key or spending (t/3175) ──
    $OutputFile = Resolve-TaxonomyProposalOutputPath -RepoRoot $RepoRoot -OutputFile $OutputFile
    if ($WhatIfPreference) {
        $state = Get-TopicBudgetState
        $plan = if ($state.Exists -or (Test-TopicModelPriced -Model $Model)) {
            New-TopicCallPlan -BudgetUsd $state.BudgetUsd -SpentUsd $state.SpentUsd -Part @{
                Part = 'taxonomy-proposal'; Model = $Model; InputTokens = $EstTokens
                ExpectedOutputTokens = 2000; MaxOutputTokens = 8000
            }
        } else {
            Write-Warning "Topic budget: model '$Model' has no price and no setup flow; skipping the USD estimate because no budget cap applies."
            $null
        }
        Write-Info "Not called (WhatIf/Confirm): no model call made, no proposal file written; it would write to $OutputFile"
        return $plan
    }

    # ── 6c. ShouldProcess gate BEFORE the model call (t/1993) ──────────────────
    # The gate covers the whole spending-and-writing step: under -WhatIf nothing is called, no
    # directory is created and nothing reports a write or a call that did not happen. (It used to sit
    # after the call, so -WhatIf still spent money.) -Confirm declined behaves the same way.
    if (-not $PSCmdlet.ShouldProcess($OutputFile, "Call $Model (about $EstTokens prompt tokens) and write taxonomy proposal file")) {
        Write-Info "Not called (WhatIf/Confirm): no model call made, no proposal file written; it would write to $OutputFile"
        return
    }

    # ── 7–8. Call the AI, then parse and validate the response ────────────────
    $AiResult = Invoke-TopicBudgetedCall -Command 'Invoke-TaxonomyProposal' -Stage 6 -Part @{
        Part = 'taxonomy-proposal'; Model = $Model; InputTokens = $EstTokens
        ExpectedOutputTokens = 2000; MaxOutputTokens = 8000
    } -Caller {
        Invoke-TaxonomyProposalAI -FullPrompt $FullPrompt -Model $Model -ApiKey $ApiKey -Temperature $Temperature
    }
    $ProposalObject = ConvertFrom-TaxonomyProposalResponse -AiResult $AiResult -RepoRoot $RepoRoot

    $ValidatedProposals = Select-ValidTaxonomyProposal -Proposals @($ProposalObject.proposals)
    $ExistingProposals  = Get-ExistingTaxonomyProposal -RepoRoot $RepoRoot
    $ValidatedProposals = Select-NonDuplicateTaxonomyProposal -ValidatedProposals $ValidatedProposals -ExistingProposals $ExistingProposals

    $ProposalObject.proposals = @($ValidatedProposals)
    $ProposalCount = $ValidatedProposals.Count
    Write-OK "$ProposalCount proposal(s) after validation"

    # ── 9–10. Write the proposal file and print the summary (the gate above already passed) ──
    $OutputFile = Save-TaxonomyProposalFile -RepoRoot $RepoRoot -OutputFile $OutputFile -Model $Model -TopicId $TopicId -HealthData $HealthData -Proposals $ProposalObject.proposals
    Show-TaxonomyProposalSummary -Proposals $ProposalObject.proposals -Model $Model -HealthData $HealthData -ProposalCount $ProposalCount -OutputFile $OutputFile
}
