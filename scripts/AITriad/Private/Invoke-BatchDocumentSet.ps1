# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Invoke-BatchDocumentSet {
    <#
    .SYNOPSIS
        Invoke-BatchSummary STEP 6 (t/3910): summarize every doc down one of three paths,
        adding one result object per doc to -Results.
    .DESCRIPTION
        - -IterativeExtraction or -AutoFire: FIRE, via Invoke-POVSummary (sequential).
        - -MaxConcurrent 1: sequential Invoke-DocSummaryWithCapture, with debate context.
        - otherwise: parallel Invoke-DocSummaryWithCapture runspaces.
        Results go into the caller's bag rather than being returned, so anything the
        summarizers write to the pipeline still flows out of Invoke-BatchSummary unchanged.
    #>
    [CmdletBinding()]
    param(
        [AllowEmptyCollection()][System.Collections.Generic.List[hashtable]]$Doc,
        [Parameter(Mandatory)][hashtable]$SharedParams,
        [Parameter(Mandatory)][hashtable]$DebateContext,
        [Parameter(Mandatory)][System.Collections.Concurrent.ConcurrentBag[object]]$Results,
        [int]$MaxConcurrent = 1,
        [switch]$IterativeExtraction,
        [switch]$AutoFire
    )

    $stageLocked = $false
    $fireMode = if ($IterativeExtraction) { 'Fire' } elseif ($AutoFire) { 'AutoFire' } else { 'None' }
    $flow = Get-RSTopicFlow -Path (Get-DataRoot)
    if ($null -ne $flow) {
        Lock-RSTopicStage -Path (Get-DataRoot) -Stage 6
        $stageLocked = $true
    }
    try {
        if ($IterativeExtraction -or $AutoFire) {
        Invoke-BatchFireSummarySet -Doc $Doc -SharedParams $SharedParams -Results $Results -IterativeExtraction:$IterativeExtraction -AutoFire:$AutoFire
    }
    elseif ($MaxConcurrent -le 1 -or $null -ne $flow) {
        if ($null -ne $flow -and $MaxConcurrent -gt 1) {
            Write-Warn 'Topic budget accounting is active; running documents sequentially so each call sees the recorded spend.'
        }
        $SystemPrompt = Get-BatchDebateSystemPrompt -BaseTemplate $SharedParams['SystemPromptTemplate'] -DebateContext $DebateContext
        foreach ($Item in $Doc) {
            $DocSharedParams = $SharedParams.Clone()
            $DocSharedParams['SystemPromptTemplate'] = $SystemPrompt
            $callPlan = if ($null -ne $flow) {
                New-TopicBatchSummaryPlan -Doc @($Item) -Model $DocSharedParams['Model'] -FireMode $fireMode `
                    -SystemPrompt $DocSharedParams['SystemPromptTemplate'] -OutputSchema $DocSharedParams['OutputSchema'] -TaxonomyJson $DocSharedParams['TaxonomyJson']
            } else { $null }
            # t/1774 — shared capture: never throws, returns a failure record on error.
            try {
                $Result = if ($null -eq $callPlan -or $callPlan.Parts.Count -eq 0) {
                    & (Get-Module AITriad) { param($D, $P) Invoke-DocSummaryWithCapture -Doc $D -Params $P } $Item $DocSharedParams
                } else {
                    & (Get-Module AITriad) { param($Plan, $D, $P)
                        Invoke-TopicBudgetedCall -Plan $Plan -Part $Plan.Parts[0] -Command 'Invoke-BatchSummary' -StageAlreadyLocked -Caller {
                            Invoke-DocSummaryWithCapture -Doc $D -Params $P
                        }
                    } $callPlan $Item $DocSharedParams
                }
            }
            catch {
                $Result = [PSCustomObject]@{ Success = $false; DocId = $Item.DocId; Error = $_.Exception.Message }
            }
            if ($Result.PSObject.Properties['Success'] -and -not $Result.Success) {
                Write-Warn "  ✗ $($Item.DocId) — $($Result.Error)"
            }
            $Results.Add($Result)
        }
    }
    else {
        Invoke-BatchParallelSummarySet -Doc $Doc -SharedParams $SharedParams -Results $Results -MaxConcurrent $MaxConcurrent
    }
    }
    finally {
        if ($stageLocked) { Unlock-RSTopicStage -Path (Get-DataRoot) -Stage 6 }
    }
}
