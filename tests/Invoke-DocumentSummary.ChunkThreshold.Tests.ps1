# Tag: summarization (t/1076)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Chunk decision in Invoke-DocumentSummary (t/1076): -ChunkThresholdTokens (default 12,000, stipulated).
.DESCRIPTION
    Estimated tokens = snapshot Length / 4, chunked when strictly above the threshold. 47,996 chars is
    11,999 tokens (single call); 48,004 chars is 12,001 (chunked). Invoke-SummaryPipeline,
    Finalize-Summary and Invoke-ChunkedSummary are mocked; no AI call is made.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue

    function script:New-Params([int]$Chars, [hashtable]$Extra = @{}) {
        $snap = Join-Path $TestDrive "snap-$Chars.md"
        Set-Content -LiteralPath $snap -Value ('a' * $Chars) -NoNewline -Encoding utf8NoBOM
        $p = @{
            Doc = @{ DocId = 'thr-doc'; PovTags = @('safetyist'); SnapshotFile = $snap; Meta = [pscustomobject]@{ title = 'T' } }
            ApiKey = 'k'; Model = 'gemini-3.5-flash-lite'; Temperature = 0.1; TaxonomyVersion = 'v'
            TaxonomyJson = '{}'; SystemPromptTemplate = 'x'; OutputSchema = '{}'; SummariesDir = $TestDrive; Now = 'n'
        }
        foreach ($k in $Extra.Keys) { $p[$k] = $Extra[$k] }
        $p
    }
    function script:Invoke-Decision([hashtable]$P) {
        & (Get-Module AITriad) { param($P) Invoke-DocumentSummary @P 3>&1 6>$null } $P | Out-Null
    }
}

Describe 'Invoke-DocumentSummary chunk decision (t/1076)' -Tag 'summarization' {

    BeforeEach {
        Mock Invoke-ChunkedSummary -ModuleName AITriad { @{ Success = $true; Path = 'chunked' } }
        Mock Invoke-SummaryPipeline -ModuleName AITriad { @{ Success = $false; Error = 'stub' } }
        Mock Finalize-Summary -ModuleName AITriad { @{ Success = $true } }
    }

    It 'takes the single-call path at 11,999 est tokens (47,996 chars)' {
        Invoke-Decision (New-Params 47996)
        Should -Invoke Invoke-SummaryPipeline -ModuleName AITriad -Times 1 -Exactly
        Should -Invoke Invoke-ChunkedSummary -ModuleName AITriad -Times 0 -Exactly
    }

    It 'takes the chunked path at 12,001 est tokens (48,004 chars)' {
        Invoke-Decision (New-Params 48004)
        Should -Invoke Invoke-ChunkedSummary -ModuleName AITriad -Times 1 -Exactly
        Should -Invoke Invoke-SummaryPipeline -ModuleName AITriad -Times 0 -Exactly
    }

    It 'keeps a 5k-token document (20,000 chars) on the single-call path' {
        Invoke-Decision (New-Params 20000)
        Should -Invoke Invoke-SummaryPipeline -ModuleName AITriad -Times 1 -Exactly
        Should -Invoke Invoke-ChunkedSummary -ModuleName AITriad -Times 0 -Exactly
    }

    It 'moves the boundary when -ChunkThresholdTokens is passed (both directions)' {
        Invoke-Decision (New-Params 48004 @{ ChunkThresholdTokens = 20000 })
        Should -Invoke Invoke-SummaryPipeline -ModuleName AITriad -Times 1 -Exactly
        Should -Invoke Invoke-ChunkedSummary -ModuleName AITriad -Times 0 -Exactly
        Invoke-Decision (New-Params 20000 @{ ChunkThresholdTokens = 4000 })
        Should -Invoke Invoke-ChunkedSummary -ModuleName AITriad -Times 1 -Exactly
    }

    It 'does not forward -ChunkThresholdTokens to Invoke-ChunkedSummary and emits no WARN' {
        Mock Invoke-ChunkedSummary -ModuleName AITriad { param($Doc) @{ Success = $true } } -ParameterFilter { -not $PSBoundParameters.ContainsKey('ChunkThresholdTokens') }
        $out = @(& (Get-Module AITriad) { param($P) Invoke-DocumentSummary @P 3>&1 6>$null } (New-Params 48004 @{ ChunkThresholdTokens = 12000 }))
        @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }).Count | Should -Be 0
        Should -Invoke Invoke-ChunkedSummary -ModuleName AITriad -Times 1 -Exactly
    }
}

Describe 'Get-ChunkedSummaryParameters (t/1076)' -Tag 'summarization' {

    It 'drops ChunkThresholdTokens silently and keeps the other keys' {
        $r = & (Get-Module AITriad) {
            $w = @()
            $kept = Get-ChunkedSummaryParameters -BoundParameters @{
                Doc = @{ DocId = 'x' }; Model = 'm'; ChunkThresholdTokens = 12000; EnablePolarityGate = $false
            } -WarningVariable w -WarningAction SilentlyContinue
            @{ Keys = @($kept.Keys | Sort-Object); Warn = $w.Count }
        }
        $r.Keys | Should -Be @('Doc', 'EnablePolarityGate', 'Model')
        $r.Warn | Should -Be 0
    }
}
