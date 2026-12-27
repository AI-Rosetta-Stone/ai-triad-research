# Tag: summarization (t/1076)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Finalize-Summary reports a summary with 0 key_points across all three camps (t/1076).
.DESCRIPTION
    A doc whose Doc.PovTags holds none of accelerationist/safetyist/skeptic can end with no key_points.
    The summary is still written (nothing on disk changes), but Finalize-Summary WARNs naming the doc id
    and its pov_tags, and the returned outcome carries the text in Warning. The enrichment passes and the
    writers are mocked; no AI call is made.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue

    function script:Invoke-Finalize([string]$Json, [string[]]$PovTags) {
        $p = @{
            SummaryObject = ($Json | ConvertFrom-Json); ThisDocId = 'zero-doc'; TaxonomyVersion = 'v'
            Model = 'gemini-3.5-flash-lite'; Temperature = 0.1; Now = '2026-01-02T03:04:05Z'
            SummariesDir = (Join-Path $TestDrive 'summaries')
            Doc = @{ DocId = 'zero-doc'; PovTags = $PovTags }
            Elapsed = [TimeSpan]::FromSeconds(1); SnapshotText = 'The text of the document.'
            EnablePolarityGate = $false
        }
        $out = @(& (Get-Module AITriad) { param($P) $script:ContextRotStages = @(); $script:CachedEmbeddings = $null; Finalize-Summary @P 3>&1 6>$null } $p)
        [pscustomobject]@{
            Warnings = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message })
            Result   = @($out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[-1]
        }
    }
    $script:Empty = '{"pov_summaries":{"accelerationist":{"key_points":[]},"safetyist":{"key_points":[]},"skeptic":{"key_points":[]}},"factual_claims":[],"unmapped_concepts":[]}'
    $script:WithKp = '{"pov_summaries":{"accelerationist":{"key_points":[]},"safetyist":{"key_points":[{"taxonomy_node_id":null,"category":"Beliefs","point":"The text of the document.","stance":"aligned"}]},"skeptic":{"key_points":[]}},"factual_claims":[],"unmapped_concepts":[]}'
}

Describe 'Finalize-Summary 0 key_points (t/1076)' -Tag 'summarization' {

    BeforeEach {
        Mock Invoke-SummaryRetrievalConfidencePass -ModuleName AITriad { }
        Mock Invoke-SummaryPolarityGate -ModuleName AITriad { }
        Mock Invoke-SummaryMechanism5Pass -ModuleName AITriad { }
        Mock Invoke-SummaryExcludesVetoPass -ModuleName AITriad { }
        Mock Write-SummaryDocument -ModuleName AITriad { $null }
        Mock Update-SummaryMetadata -ModuleName AITriad { }
    }

    It 'warns "0 key_points: all camps untagged" with the doc id and pov_tags, and the outcome carries it' {
        $r = script:Invoke-Finalize $script:Empty @('policy', 'law')
        $r.Result.Success | Should -BeTrue
        $r.Result.Warning | Should -Match '0 key_points: all camps untagged'
        $w = @($r.Warnings | Where-Object { $_ -match '0 key_points' })
        $w.Count | Should -Be 1
        $w[0] | Should -Match 'zero-doc'
        $w[0] | Should -Match 'policy, law'
        $w[0] | Should -Match 'all camps untagged'
        Should -Invoke Write-SummaryDocument -ModuleName AITriad -Times 1 -Exactly
    }

    It 'warns a different "0 key_points" when a camp is tagged' {
        $r = script:Invoke-Finalize $script:Empty @('safetyist', 'policy')
        $r.Result.Warning | Should -Match '^0 key_points \(pov_tags: safetyist, policy\)'
        $r.Result.Warning | Should -Not -Match 'untagged'
        @($r.Warnings | Where-Object { $_ -match 'zero-doc.*0 key_points' }).Count | Should -Be 1
    }

    It 'does not warn, and carries no Warning, when the doc has key_points' {
        $r = script:Invoke-Finalize $script:WithKp @('safetyist')
        $r.Result.Success | Should -BeTrue
        $r.Result.ContainsKey('Warning') | Should -BeFalse
        @($r.Warnings | Where-Object { $_ -match '0 key_points' }).Count | Should -Be 0
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
