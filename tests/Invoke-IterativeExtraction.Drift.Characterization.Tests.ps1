# Tag: ingestion (t/587)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterization tests (t/587) for Invoke-FireDriftDetection (Invoke-IterativeExtraction.ps1), written against the
    pre-refactor behaviour. Race-safe: only the one Private file is dot-sourced, and every module dependency is a
    deterministic stub defined here.
#>

BeforeAll {
    . "$PSScriptRoot/../scripts/AITriad/Private/Invoke-IterativeExtraction.ps1"

    $script:TaxonomyData = @{}
    $script:CachedEmbeddings = $null
    $script:EmbeddingResult = $null
    $script:EmbeddingCalls = @()

    function Get-TextEmbedding {
        param($Texts, $Ids)
        $script:EmbeddingCalls += , @{ Texts = @($Texts); Ids = @($Ids) }
        $script:EmbeddingResult
    }
    function Get-WordTokens { param([string]$Text) @($Text.ToLowerInvariant() -split '\W+' | Where-Object { $_ }) }
    function Get-JaccardSimilarity {
        param($A, $B)
        $sa = [System.Collections.Generic.HashSet[string]]::new([string[]]@($A))
        $sb = [System.Collections.Generic.HashSet[string]]::new([string[]]@($B))
        $inter = [System.Collections.Generic.HashSet[string]]::new($sa); $inter.IntersectWith($sb)
        $union = [System.Collections.Generic.HashSet[string]]::new($sa); $union.UnionWith($sb)
        if ($union.Count -eq 0) { return 0.0 }
        [double]$inter.Count / [double]$union.Count
    }

    # Runs the detection and returns @{ Count; Warnings; Verbose } with the streams captured.
    function script:Drift {
        param($Claims, $Checks)
        $VerbosePreference = 'Continue'
        $out = @(Invoke-FireDriftDetection -Claims $Claims -DriftChecks $Checks 3>&1 4>&1)
        @{
            Count    = @($out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] -and $_ -isnot [System.Management.Automation.VerboseRecord] })[0]
            Warnings = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message })
            Verbose  = @($out | Where-Object { $_ -is [System.Management.Automation.VerboseRecord] } | ForEach-Object { $_.Message })
        }
    }
    function script:Claim { [PSCustomObject]@{ claim = 'c' } }
    function script:Check([int]$Index, [string]$Text, [string]$Node, [string]$Label = 'claim-1') {
        [PSCustomObject]@{ Index = $Index; RefinedText = $Text; TaxonomyNodeId = $Node; ClaimLabel = $Label }
    }
    function script:Taxonomy([hashtable]$NodeText) {
        $nodes = foreach ($k in $NodeText.Keys) { [PSCustomObject]@{ id = $k; label = 'Label'; description = $NodeText[$k] } }
        $script:TaxonomyData = @{ accelerationist = [PSCustomObject]@{ nodes = @($nodes) } }
    }
}

Describe 'Invoke-FireDriftDetection' {
    BeforeEach {
        $script:TaxonomyData = @{}
        $script:CachedEmbeddings = $null
        $script:EmbeddingResult = $null
        $script:EmbeddingCalls = @()
    }

    Context 'Jaccard word-overlap fallback (no node embeddings)' {
        It 'says embeddings are unavailable and never asks for embeddings' {
            script:Taxonomy @{ 'n-1' = 'alpha beta gamma' }
            $r = script:Drift @((script:Claim)) @((script:Check 0 'alpha beta gamma' 'n-1'))
            $r.Verbose | Should -Contain 'FIRE drift check: embeddings unavailable, using Jaccard word-overlap fallback'
            $script:EmbeddingCalls.Count | Should -Be 0
        }

        It 'flags a claim below 0.5 similarity, counts it and warns with the rounded similarity' {
            script:Taxonomy @{ 'n-1' = 'zebra yak' }
            $claims = @((script:Claim))
            $r = script:Drift $claims @((script:Check 0 'apple pear' 'n-1' 'claim-A'))
            $r.Count | Should -Be 1
            $claims[0].drift_warning | Should -BeTrue
            $r.Warnings.Count | Should -Be 1
            $r.Warnings[0] | Should -Be 'FIRE: claim-A may have drifted from n-1 after refinement (similarity=0)'
        }

        It 'reports a partial overlap rounded to 3 places' {
            # node tokens: label, a, b, c, d, e, f (7); claim tokens: a, b (2) => 2/7 = 0.2857
            script:Taxonomy @{ 'n-1' = 'a b c d e f' }
            $claims = @((script:Claim))
            $r = script:Drift $claims @((script:Check 0 'a b' 'n-1'))
            $r.Count | Should -Be 1
            $r.Warnings[0] | Should -Be 'FIRE: claim-1 may have drifted from n-1 after refinement (similarity=0.286)'
        }

        It 'does not flag a similarity of exactly 0.5' {
            # node tokens {a, b} (label 'a', description 'b'); claim tokens {a}: intersection 1, union 2 => exactly 0.5
            $script:TaxonomyData = @{ x = [PSCustomObject]@{ nodes = @([PSCustomObject]@{ id = 'n-1'; label = 'a'; description = 'b' }) } }
            $claims = @((script:Claim))
            $r = script:Drift $claims @((script:Check 0 'a' 'n-1'))
            $r.Count | Should -Be 0
            $claims[0].PSObject.Properties['drift_warning'] | Should -BeNullOrEmpty
            $r.Warnings.Count | Should -Be 0
        }

        It 'does not flag a claim above 0.5' {
            script:Taxonomy @{ 'n-1' = 'a b c' }
            $r = script:Drift @((script:Claim)) @((script:Check 0 'label a b c' 'n-1'))
            $r.Count | Should -Be 0
        }

        It 'skips a claim whose node has no description entry' {
            script:Taxonomy @{ 'n-1' = 'a b c' }
            $claims = @((script:Claim))
            $r = script:Drift $claims @((script:Check 0 'totally different' 'unknown-node'))
            $r.Count | Should -Be 0
            $claims[0].PSObject.Properties['drift_warning'] | Should -BeNullOrEmpty
        }

        It 'sets drift_warning on the claim at the check index, leaving the others alone' {
            script:Taxonomy @{ 'n-1' = 'zebra yak' }
            $claims = @((script:Claim), (script:Claim), (script:Claim))
            $r = script:Drift $claims @((script:Check 2 'apple pear' 'n-1'))
            $r.Count | Should -Be 1
            $claims[2].drift_warning | Should -BeTrue
            $claims[0].PSObject.Properties['drift_warning'] | Should -BeNullOrEmpty
            $claims[1].PSObject.Properties['drift_warning'] | Should -BeNullOrEmpty
        }

        It 'counts every drifted claim' {
            script:Taxonomy @{ 'n-1' = 'zebra yak' }
            $claims = @((script:Claim), (script:Claim))
            $r = script:Drift $claims @((script:Check 0 'apple' 'n-1' 'L0'), (script:Check 1 'pear' 'n-1' 'L1'))
            $r.Count | Should -Be 2
            $r.Warnings.Count | Should -Be 2
            $r.Warnings[1] | Should -BeLike 'FIRE: L1 may have drifted from n-1 *'
        }

        It 'overwrites an existing drift_warning flag' {
            script:Taxonomy @{ 'n-1' = 'zebra yak' }
            $claim = [PSCustomObject]@{ claim = 'c'; drift_warning = $false }
            $r = script:Drift @($claim) @((script:Check 0 'apple' 'n-1'))
            $claim.drift_warning | Should -BeTrue
            $r.Count | Should -Be 1
        }

        It 'returns 0 for an empty node embedding table too, and still falls back' {
            $script:CachedEmbeddings = @{}
            script:Taxonomy @{ 'n-1' = 'zebra yak' }
            $r = script:Drift @((script:Claim)) @((script:Check 0 'apple' 'n-1'))
            $script:EmbeddingCalls.Count | Should -Be 0
            $r.Verbose | Should -Contain 'FIRE drift check: embeddings unavailable, using Jaccard word-overlap fallback'
            $r.Count | Should -Be 1
        }
    }

    Context 'embedding similarity' {
        It 'asks for one embedding per refined claim with string ids and says it is using them' {
            $script:CachedEmbeddings = @{ 'n-1' = @(1.0, 0.0) }
            $script:EmbeddingResult = @{ '0' = @(1.0, 0.0); '1' = @(1.0, 0.0) }
            $r = script:Drift @((script:Claim), (script:Claim)) @((script:Check 0 'first text' 'n-1'), (script:Check 1 'second text' 'n-1'))
            $script:EmbeddingCalls.Count | Should -Be 1
            $script:EmbeddingCalls[0].Texts | Should -Be @('first text', 'second text')
            $script:EmbeddingCalls[0].Ids | Should -Be @('0', '1')
            $r.Verbose | Should -Contain 'FIRE drift check: using embedding similarity for 2 refined claim(s)'
            $r.Verbose | Should -Not -Contain 'FIRE drift check: embeddings unavailable, using Jaccard word-overlap fallback'
            $r.Count | Should -Be 0
        }

        It 'flags an orthogonal claim vector' {
            $script:CachedEmbeddings = @{ 'n-1' = @(1.0, 0.0) }
            $script:EmbeddingResult = @{ '0' = @(0.0, 1.0) }
            $claims = @((script:Claim))
            $r = script:Drift $claims @((script:Check 0 'text' 'n-1' 'claim-E'))
            $r.Count | Should -Be 1
            $claims[0].drift_warning | Should -BeTrue
            $r.Warnings[0] | Should -Be 'FIRE: claim-E may have drifted from n-1 after refinement (similarity=0)'
        }

        It 'reports the cosine rounded to 3 places' {
            $script:CachedEmbeddings = @{ 'n-1' = @(1.0, 0.0) }
            $script:EmbeddingResult = @{ '0' = @(1.0, 3.0) }   # cos = 1 / sqrt(10) = 0.316...
            $r = script:Drift @((script:Claim)) @((script:Check 0 'text' 'n-1'))
            $r.Warnings[0] | Should -Be 'FIRE: claim-1 may have drifted from n-1 after refinement (similarity=0.316)'
        }

        It 'does not flag an aligned vector' {
            $script:CachedEmbeddings = @{ 'n-1' = @(1.0, 1.0) }
            $script:EmbeddingResult = @{ '0' = @(2.0, 2.0) }
            (script:Drift @((script:Claim)) @((script:Check 0 'text' 'n-1'))).Count | Should -Be 0
        }

        It 'does not flag vectors of different lengths (similarity -1)' {
            $script:CachedEmbeddings = @{ 'n-1' = @(1.0, 0.0, 0.0) }
            $script:EmbeddingResult = @{ '0' = @(1.0, 0.0) }
            script:Taxonomy @{ 'n-1' = 'zebra yak' }
            $r = script:Drift @((script:Claim)) @((script:Check 0 'apple' 'n-1'))
            $r.Count | Should -Be 0
        }

        It 'falls back to Jaccard for a claim whose embedding is missing but whose node has a description' {
            $script:CachedEmbeddings = @{ 'n-1' = @(1.0, 0.0) }
            $script:EmbeddingResult = @{ '5' = @(1.0, 0.0) }   # no entry for '0'
            script:Taxonomy @{ 'n-1' = 'zebra yak' }
            $r = script:Drift @((script:Claim)) @((script:Check 0 'apple' 'n-1'))
            $r.Count | Should -Be 1
        }

        It 'falls back to Jaccard for a node with no embedding but a description' {
            $script:CachedEmbeddings = @{ 'other' = @(1.0, 0.0) }
            $script:EmbeddingResult = @{ '0' = @(1.0, 0.0) }
            script:Taxonomy @{ 'n-1' = 'zebra yak' }
            $r = script:Drift @((script:Claim)) @((script:Check 0 'apple' 'n-1'))
            $r.Count | Should -Be 1
        }

        It 'falls back to Jaccard everywhere when the embedding call returns nothing' {
            $script:CachedEmbeddings = @{ 'n-1' = @(1.0, 0.0) }
            $script:EmbeddingResult = $null
            script:Taxonomy @{ 'n-1' = 'zebra yak' }
            $r = script:Drift @((script:Claim)) @((script:Check 0 'apple' 'n-1'))
            $script:EmbeddingCalls.Count | Should -Be 1
            $r.Verbose | Should -Contain 'FIRE drift check: embeddings unavailable, using Jaccard word-overlap fallback'
            $r.Count | Should -Be 1
        }

        It 'falls back to Jaccard when the embedding call returns an empty table' {
            $script:CachedEmbeddings = @{ 'n-1' = @(1.0, 0.0) }
            $script:EmbeddingResult = @{}
            script:Taxonomy @{ 'n-1' = 'zebra yak' }
            $r = script:Drift @((script:Claim)) @((script:Check 0 'apple' 'n-1'))
            $r.Verbose | Should -Contain 'FIRE drift check: embeddings unavailable, using Jaccard word-overlap fallback'
            $r.Count | Should -Be 1
        }
    }
}
