# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Topic summary usage accounting (t/3278)' -Tag 'ingestion','cost' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
        $script:IsoRoot = Enter-IsolatedDataRoot
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        Assert-DataRootIsolated -Root $script:IsoRoot

        function New-SummaryText {
            param([switch]$FireClaim)
            $claims = if ($FireClaim) {
                @(@{ claim_label = 'Uncertain claim'; claim = 'The document makes a test claim.'; evidence_criteria = @{} })
            }
            else { @() }
            @{
                pov_summaries = @{
                    accelerationist = @{ key_points = @() }
                    safetyist = @{ key_points = @() }
                    skeptic = @{ key_points = @() }
                }
                factual_claims = $claims
                unmapped_concepts = @()
            } | ConvertTo-Json -Depth 10
        }

        function New-AiResponse {
            param([Parameter(Mandatory)][string]$Text, [int]$InputTokens = 1000, [int]$OutputTokens = 100, [int]$Thoughts = 10, [int]$Cached = 100)
            return @{
                Text = $Text; Backend = 'gemini'; Truncated = $false
                Usage = [pscustomobject]@{ InputTokens = $InputTokens; OutputTokens = $OutputTokens; ThoughtsTokens = $Thoughts; CachedTokens = $Cached }
            }
        }

        function Get-ExpectedCost {
            param([Parameter(Mandatory)][object[]]$Responses)
            $price = & (Get-Module AITriad) { Get-ClaimModelPrice -Model 'gemini-3.6-flash' }
            $total = 0.0
            foreach ($response in $Responses) {
                $u = $response.Usage
                $total += (([long]$u.InputTokens - [long]$u.CachedTokens) * $price.InputPer1M + [long]$u.CachedTokens * $price.CachedInputPer1M + ([long]$u.OutputTokens + [long]$u.ThoughtsTokens) * $price.OutputPer1M) / 1000000.0
            }
            return $total
        }

        function Add-TestDocument {
            param([Parameter(Mandatory)][string]$Id, [string]$Text = '# Doc')
            $dir = Join-Path $script:SourcesDir $Id
            New-Item -ItemType Directory -Path $dir -Force | Out-Null
            [System.IO.File]::WriteAllText((Join-Path $dir 'snapshot.md'), $Text)
            @{ id = $Id; title = "Doc $Id"; pov_tags = @('accelerationist'); summary_status = 'pending' } |
                ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dir 'metadata.json')
        }

        function Get-StageSix {
            return (Get-RSTopicFlow -Path $script:Root)['stages']['6']
        }
    }
    AfterAll { Exit-IsolatedDataRoot }

    BeforeEach {
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null = New-TopicPack -Path $script:Root -Name 'Real usage' 6>$null
        Use-TopicPack -Path $script:Root 6>$null | Out-Null
        $script:SourcesDir = Join-Path $script:Root 'sources'
        Add-TestDocument -Id 'd1'
        $script:TaxonomyDir = Join-Path $script:Root 'taxonomy'
        New-Item -ItemType Directory -Path $script:TaxonomyDir -Force | Out-Null
        foreach ($file in 'accelerationist', 'safetyist', 'skeptic', 'situations') {
            Set-Content -LiteralPath (Join-Path $script:TaxonomyDir "$file.json") -Value '{"nodes":[{"id":"x"}]}'
        }
        Set-Content -LiteralPath (Join-Path $script:Root 'TAXONOMY_VERSION') -Value '2.0.0'
        $script:AiResponses = @()
        $script:AiCallIndex = 0
        $script:AiMaxTokens = @()

        Mock Resolve-AIApiKey -ModuleName AITriad { 'fake-key' }
        Mock Assert-DataWriteAllowed -ModuleName AITriad { }
        Mock Get-Prompt -ModuleName AITriad { "PROMPT:$Name" }
        Mock Update-AITSourceIndex -ModuleName AITriad { }
        Mock Invoke-QbafConflictAnalysis -ModuleName AITriad { }
        Mock Get-UnregisteredPolicyActionNodeIds -ModuleName AITriad { @() }
        Mock Write-BatchExtractionMetric -ModuleName AITriad { }
        Mock Get-PipelineDocWindows -ModuleName AITriad { @{ Texts = @(); Vectors = [System.Collections.Generic.List[double[]]]::new() } }
        Mock Invoke-PipelineRagSelection -ModuleName AITriad { '{"accelerationist":{"nodes":[]}}' }
        Mock Invoke-SummaryRetrievalConfidencePass -ModuleName AITriad { }
        Mock Invoke-SummaryPolarityGate -ModuleName AITriad { }
        Mock Invoke-SummaryMechanism5Pass -ModuleName AITriad { }
        Mock Invoke-SummaryExcludesVetoPass -ModuleName AITriad { }
        Mock Invoke-SummaryGroundingGuards -ModuleName AITriad {
            @{
                CampBridgeDropped = 0; CampBridgeTrimmed = 0; NumericUngroundedDropped = 0
                VerbatimSnapped = 0; VerbatimDropped = 0; VerbatimInterleaved = 0; VerbatimQuotes = 0
            }
        }
        Mock Merge-ChunkSummaries -ModuleName AITriad {
            [ordered]@{
                pov_summaries = [ordered]@{
                    accelerationist = @{ key_points = @() }; safetyist = @{ key_points = @() }; skeptic = @{ key_points = @() }
                }
                factual_claims = @(); unmapped_concepts = @()
            }
        }
        Mock Invoke-POVSummaryConflictDetection -ModuleName AITriad { }
        Mock Invoke-AIApi -ModuleName AITriad {
            $script:AiMaxTokens += $MaxTokens
            $response = $script:AiResponses[$script:AiCallIndex]
            $script:AiCallIndex++
            return $response
        }
    }

    It 'charges the exact provider usage of a single-call document' {
        $script:AiResponses = @((New-AiResponse -Text (New-SummaryText) -InputTokens 1000 -OutputTokens 100 -Thoughts 10 -Cached 100))
        Invoke-BatchSummary -ForceAll -Model 'gemini-3.6-flash' 6>$null
        $stage = Get-StageSix
        $stage['calls'] | Should -Be 1
        [double]$stage['costUsd'] | Should -Be (Get-ExpectedCost $script:AiResponses)
        $script:AiMaxTokens | Should -Be @(32768)
    }

    It 'sums every chunk call, including a failed chunk, and uses the chunk output limit' {
        Add-TestDocument -Id 'large' -Text ('x' * 48004)
        Remove-Item -LiteralPath (Join-Path $script:SourcesDir 'd1') -Recurse -Force
        Mock Split-DocumentChunks -ModuleName AITriad { @('first chunk', 'second chunk', 'third chunk') }
        Mock Get-ChunkTaxonomyContext -ModuleName AITriad { '{"nodes":[]}' }
        $script:AiResponses = @(
            (New-AiResponse -Text (New-SummaryText) -InputTokens 1000 -OutputTokens 100 -Thoughts 10 -Cached 100),
            (New-AiResponse -Text (New-SummaryText) -InputTokens 2000 -OutputTokens 200 -Thoughts 20 -Cached 200),
            (New-AiResponse -Text 'not json' -InputTokens 3000 -OutputTokens 300 -Thoughts 30 -Cached 300)
        )
        Invoke-BatchSummary -ForceAll -Model 'gemini-3.6-flash' 6>$null
        $stage = Get-StageSix
        $stage['calls'] | Should -Be 3
        [double]$stage['costUsd'] | Should -Be (Get-ExpectedCost $script:AiResponses)
        $script:AiMaxTokens | Should -Be @(65536, 65536, 65536)
    }

    It 'charges the FIRE initial call and each refinement through the real file statistics path' {
        $script:AiResponses = @(
            (New-AiResponse -Text (New-SummaryText -FireClaim) -InputTokens 1000 -OutputTokens 100 -Thoughts 10 -Cached 100),
            (New-AiResponse -Text '{"confidence":0.95}' -InputTokens 500 -OutputTokens 50 -Thoughts 5 -Cached 50)
        )
        Invoke-BatchSummary -ForceAll -IterativeExtraction -Model 'gemini-3.6-flash' 6>$null
        $stage = Get-StageSix
        $stage['calls'] | Should -Be 2
        [double]$stage['costUsd'] | Should -Be (Get-ExpectedCost $script:AiResponses)
        $script:AiMaxTokens | Should -Be @(32768, 2048)
    }

    It 'charges an unreported FIRE refinement at the plan estimate, on top of the reported call' {
        $unreported = New-AiResponse -Text '{"confidence":0.95}'
        $unreported.Usage = $null
        $script:AiResponses = @((New-AiResponse -Text (New-SummaryText -FireClaim) -InputTokens 1000 -OutputTokens 100 -Thoughts 10 -Cached 100), $unreported)
        Invoke-BatchSummary -ForceAll -IterativeExtraction -Model 'gemini-3.6-flash' 6>$null 3>$null
        $stage = Get-StageSix
        $stage['calls'] | Should -Be 2
        [double]$stage['costUsd'] | Should -BeGreaterThan (Get-ExpectedCost @($script:AiResponses[0]))
    }

    It 'keeps the call and unreported counts when a total is added to a total' {
        $total = & (Get-Module AITriad) {
            $inner = New-TopicUsageTotal
            Add-TopicUsage -Total $inner -Usage $null
            Add-TopicUsage -Total $inner -Usage $null
            $outer = New-TopicUsageTotal
            Add-TopicResultUsage -Total $outer -Result @{ Usage = (ConvertTo-TopicUsageObject -Total $inner) }
            $outer
        }
        $total.Calls | Should -Be 2
        $total.IncompleteCalls | Should -Be 2
    }

    It 'charges every FIRE parse-retry when both replies fail' {
        $script:AiResponses = @(
            (New-AiResponse -Text 'not json' -InputTokens 1000 -OutputTokens 100 -Thoughts 10 -Cached 100),
            (New-AiResponse -Text 'still not json' -InputTokens 2000 -OutputTokens 200 -Thoughts 20 -Cached 200)
        )
        { Invoke-BatchSummary -ForceAll -IterativeExtraction -Model 'gemini-3.6-flash' 6>$null } |
            Should -Throw '1 document(s) failed during batch summarization.'
        $stage = Get-StageSix
        $stage['calls'] | Should -Be 2
        [double]$stage['costUsd'] | Should -Be (Get-ExpectedCost $script:AiResponses)
        $script:AiCallIndex | Should -Be 2
    }

    It 'adds the plan high estimate for calls with incomplete usage' {
        $parts = @(
            @{ Part = 'one'; Model = 'gemini-3.6-flash'; InputTokens = 100; ExpectedOutputTokens = 10; MaxOutputTokens = 100 },
            @{ Part = 'two'; Model = 'gemini-3.6-flash'; InputTokens = 200; ExpectedOutputTokens = 20; MaxOutputTokens = 200 }
        )
        $plan = & (Get-Module AITriad) { param($P) New-TopicCallPlan -Part $P } $parts
        $usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 100; ThoughtsTokens = 10; CachedTokens = 100; IncompleteCalls = 1; Calls = 2 }
        $result = [pscustomobject]@{ Usage = $usage }
        $expected = (Get-ExpectedCost @([pscustomobject]@{ Usage = $usage })) + [double]$plan.Parts[1].CostUsdHigh
        $cost = & (Get-Module AITriad) { param($R, $P) Get-TopicCallCost -Model 'gemini-3.6-flash' -Result $R -Plan $P } $result $plan
        $cost | Should -Be $expected
    }

    It 'charges real usage for a small document whose response is invalid JSON' {
        $script:AiResponses = @((New-AiResponse -Text 'not json' -InputTokens 1000 -OutputTokens 100 -Thoughts 10 -Cached 100))
        { Invoke-BatchSummary -ForceAll -Model 'gemini-3.6-flash' 6>$null } |
            Should -Throw '1 document(s) failed during batch summarization.'
        $stage = Get-StageSix
        $stage['calls'] | Should -Be 1
        [double]$stage['costUsd'] | Should -Be (Get-ExpectedCost $script:AiResponses)
    }

    It 'reads statistics when model_info is null' {
        $path = Join-Path $script:Root 'summaries' 'null-info.json'
        @{ doc_id = 'null-info'; model_info = $null; pov_summaries = @{}; factual_claims = @(); unmapped_concepts = @() } |
            ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $path
        { & (Get-Module AITriad) { param($P) Get-BatchSummaryFileStat -SummaryPath $P } $path } | Should -Not -Throw
    }

    It 'stops the second document after charging the first document real usage' {
        Add-TestDocument -Id 'd2'
        $script:AiResponses = @((New-AiResponse -Text (New-SummaryText) -InputTokens 1000 -OutputTokens 100 -Thoughts 10 -Cached 100))
        $preview = Invoke-BatchSummary -ForceAll -Model 'gemini-3.6-flash' -WhatIf 6>$null 3>$null
        & (Get-Module RosettaStone) { param($P, $B)
            Update-RSSetupFlow -Path $P -Change { param($f) $f['budgetUsd'] = $B }
        } $script:Root ([double]$preview.CostUsdHigh / 2.0)
        { Invoke-BatchSummary -ForceAll -Model 'gemini-3.6-flash' 6>$null } |
            Should -Throw '1 document(s) failed during batch summarization.'
        $stage = Get-StageSix
        $stage['calls'] | Should -Be 1
        [double]$stage['costUsd'] | Should -Be (Get-ExpectedCost $script:AiResponses)
        $script:AiCallIndex | Should -Be 1
    }
}
