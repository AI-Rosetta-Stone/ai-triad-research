# Tag: ingestion (t/1186)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue
}

Describe 'Remove-DuplicateClaims' -Tag 'ingestion' {

    It 'Returns unchanged summary when fewer than 2 items' {
        InModuleScope AITriad {
            $Summary = [PSCustomObject]@{
                pov_summaries = [PSCustomObject]@{
                    accelerationist = [PSCustomObject]@{
                        key_points = @(
                            [PSCustomObject]@{ point = 'AI should be open-sourced'; taxonomy_node_id = 'acc-desires-001'; extraction_confidence = 0.9 }
                        )
                    }
                    safetyist = [PSCustomObject]@{ key_points = @() }
                    skeptic   = [PSCustomObject]@{ key_points = @() }
                }
                factual_claims = @()
            }

            Mock Get-TextEmbedding { return $null }

            $Result = Remove-DuplicateClaims -SummaryObject $Summary
            $Result.Metrics.points_removed | Should -Be 0
            $Result.Metrics.points_before | Should -Be 1
            $Result.Metrics.points_after | Should -Be 1
        }
    }

    It 'Removes string-prefix duplicates when embeddings unavailable' {
        InModuleScope AITriad {
            $Summary = [PSCustomObject]@{
                pov_summaries = [PSCustomObject]@{
                    accelerationist = [PSCustomObject]@{
                        key_points = @(
                            [PSCustomObject]@{ point = 'Open-source AI democratizes access to cognitive tools and reduces monopolistic control over AI systems'; taxonomy_node_id = 'acc-desires-001'; extraction_confidence = 0.9 }
                            [PSCustomObject]@{ point = 'Open-source AI democratizes access to cognitive tools and reduces monopolistic control over AI systems'; taxonomy_node_id = 'acc-desires-001'; extraction_confidence = 0.8 }
                        )
                    }
                    safetyist = [PSCustomObject]@{ key_points = @() }
                    skeptic   = [PSCustomObject]@{ key_points = @() }
                }
                factual_claims = @()
            }

            Mock Get-TextEmbedding { return $null }

            $Result = Remove-DuplicateClaims -SummaryObject $Summary
            $Result.Metrics.points_removed | Should -Be 1
            $Result.Metrics.points_after | Should -Be 1
            $Result.Metrics.used_embeddings | Should -BeFalse
        }
    }

    It 'Does not crash under StrictMode when an untagged camp is omitted entirely (t/4553)' {
        InModuleScope AITriad {
            Set-StrictMode -Version Latest
            # #3867/t/4519 license the model to omit an untagged camp's key from pov_summaries
            # outright, not just return it empty. accelerationist is absent here, not @().
            $Summary = [PSCustomObject]@{
                pov_summaries = [PSCustomObject]@{
                    safetyist = [PSCustomObject]@{
                        key_points = @(
                            [PSCustomObject]@{ point = 'p1'; taxonomy_node_id = 'saf-beliefs-001'; extraction_confidence = 0.9 }
                        )
                    }
                    skeptic = [PSCustomObject]@{ key_points = @() }
                }
                factual_claims = @()
            }

            Mock Get-TextEmbedding { return $null }

            { Remove-DuplicateClaims -SummaryObject $Summary } | Should -Not -Throw
            $Result = Remove-DuplicateClaims -SummaryObject $Summary
            $Result.Metrics.points_before | Should -Be 1
        }
    }

    It 'Removes embedding-based duplicates and keeps higher-confidence version' {
        InModuleScope AITriad {
            $Summary = [PSCustomObject]@{
                pov_summaries = [PSCustomObject]@{
                    accelerationist = [PSCustomObject]@{
                        key_points = @(
                            [PSCustomObject]@{ point = 'AI should be open sourced for security'; taxonomy_node_id = 'acc-desires-001'; extraction_confidence = 0.7 }
                            [PSCustomObject]@{ point = 'Open sourcing AI is a security imperative'; taxonomy_node_id = 'acc-desires-001'; extraction_confidence = 0.95 }
                        )
                    }
                    safetyist = [PSCustomObject]@{ key_points = @() }
                    skeptic   = [PSCustomObject]@{ key_points = @() }
                }
                factual_claims = @()
            }

            # Return near-identical embeddings for the two semantically similar claims
            $Vec1 = [double[]](@(0.5) * 384)
            $Vec2 = [double[]](@(0.5) * 383 + @(0.51))  # cosine > 0.99
            Mock Get-TextEmbedding {
                return @{
                    'kp-accelerationist-0' = $Vec1
                    'kp-accelerationist-1' = $Vec2
                }
            }

            $Result = Remove-DuplicateClaims -SummaryObject $Summary
            $Result.Metrics.points_removed | Should -Be 1
            $Result.Metrics.points_after | Should -Be 1
            $Result.Metrics.used_embeddings | Should -BeTrue
            # Should keep the higher-confidence version (0.95)
            $Result.Summary.pov_summaries.accelerationist.key_points[0].extraction_confidence | Should -Be 0.95
            # t/1250: the dropped pair is recorded (kept, dropped, cosine, camp)
            @($Result.Metrics.dropped_point_pairs).Count | Should -Be 1
            $Pair = @($Result.Metrics.dropped_point_pairs)[0]
            $Pair.camp | Should -Be 'accelerationist'
            $Pair.cosine | Should -BeGreaterThan 0.99
            $Pair.kept | Should -Be 'Open sourcing AI is a security imperative'
            $Pair.dropped | Should -Not -Be $Pair.kept
        }
    }

    It 'Deduplicates factual_claims by embedding similarity' {
        InModuleScope AITriad {
            $Summary = [PSCustomObject]@{
                pov_summaries = [PSCustomObject]@{
                    accelerationist = [PSCustomObject]@{ key_points = @() }
                    safetyist = [PSCustomObject]@{ key_points = @() }
                    skeptic   = [PSCustomObject]@{ key_points = @() }
                }
                factual_claims = @(
                    [PSCustomObject]@{ claim = 'GPT-4 scored 90th percentile on the bar exam'; claim_label = 'bar-exam-score'; extraction_confidence = 0.9 }
                    [PSCustomObject]@{ claim = 'GPT-4 achieved 90th percentile performance on the bar examination'; claim_label = 'bar-exam-performance'; extraction_confidence = 0.85 }
                    [PSCustomObject]@{ claim = 'AI systems consume significant energy resources'; claim_label = 'energy-use'; extraction_confidence = 0.8 }
                )
            }

            $VecBar1 = [double[]](@(0.7) * 384)
            $VecBar2 = [double[]](@(0.7) * 383 + @(0.71))   # near-identical to VecBar1
            # Orthogonal vector — genuinely different direction, not just different magnitude
            $VecEnergy = [double[]](@(1.0) + @(0.0) * 383)
            Mock Get-TextEmbedding {
                return @{
                    'fc-0' = $VecBar1
                    'fc-1' = $VecBar2
                    'fc-2' = $VecEnergy
                }
            }

            $Result = Remove-DuplicateClaims -SummaryObject $Summary
            $Result.Metrics.claims_removed | Should -Be 1
            $Result.Metrics.claims_after | Should -Be 2
        }
    }

    It 'Keeps distinct claims that happen to share taxonomy node' {
        InModuleScope AITriad {
            $Summary = [PSCustomObject]@{
                pov_summaries = [PSCustomObject]@{
                    safetyist = [PSCustomObject]@{
                        key_points = @(
                            [PSCustomObject]@{ point = 'AI alignment requires interpretability research'; taxonomy_node_id = 'saf-beliefs-001'; extraction_confidence = 0.9 }
                            [PSCustomObject]@{ point = 'Current neural networks are opaque black boxes'; taxonomy_node_id = 'saf-beliefs-001'; extraction_confidence = 0.85 }
                        )
                    }
                    accelerationist = [PSCustomObject]@{ key_points = @() }
                    skeptic = [PSCustomObject]@{ key_points = @() }
                }
                factual_claims = @()
            }

            # Orthogonal embeddings — different claims despite same taxonomy node
            $Vec1 = [double[]](@(1.0) + @(0.0) * 383)
            $Vec2 = [double[]](@(0.0) + @(1.0) + @(0.0) * 382)
            Mock Get-TextEmbedding {
                return @{
                    'kp-safetyist-0' = $Vec1
                    'kp-safetyist-1' = $Vec2
                }
            }

            $Result = Remove-DuplicateClaims -SummaryObject $Summary
            $Result.Metrics.points_removed | Should -Be 0
            $Result.Metrics.points_after | Should -Be 2
        }
    }

    # t/1246 (CL, R5): the numeric-token guard shared with Merge-ChunkSummaries. The 0.85 cutoff is unchanged.
    It 'Keeps factual_claims whose numbers contradict even at cosine ~1 (57% vs 36%)' {
        InModuleScope AITriad {
            $Summary = [PSCustomObject]@{
                pov_summaries = [PSCustomObject]@{ accelerationist = [PSCustomObject]@{ key_points = @() }; safetyist = [PSCustomObject]@{ key_points = @() }; skeptic = [PSCustomObject]@{ key_points = @() } }
                factual_claims = @(
                    [PSCustomObject]@{ claim = 'Asian adults (57%) say AI will help them'; claim_label = 'a'; extraction_confidence = 0.9 }
                    [PSCustomObject]@{ claim = 'Asian adults (36%) say AI will help them'; claim_label = 'b'; extraction_confidence = 0.9 }
                )
            }
            Mock Get-TextEmbedding { @{ 'fc-0' = [double[]](@(0.7) * 384); 'fc-1' = [double[]](@(0.7) * 383 + @(0.71)) } }
            $Result = Remove-DuplicateClaims -SummaryObject $Summary
            $Result.Metrics.claims_removed | Should -Be 0
            $Result.Metrics.claims_after | Should -Be 2
        }
    }

    # t/1246 follow-up (Quality): a decimal is one token, not two integers.
    It 'Keeps factual_claims 3.5 vs 3 and 3.5 vs 5 apart (a decimal is one numeric token)' {
        InModuleScope AITriad {
            @(Get-CmNumericTokens 'growth of 3.5 percent').Count | Should -Be 1
            @(Get-CmNumericTokens 'growth of 3.5 percent')[0] | Should -Be '3.5'
            foreach ($other in '3', '5') {
                $Summary = [PSCustomObject]@{
                    pov_summaries = [PSCustomObject]@{ accelerationist = [PSCustomObject]@{ key_points = @() }; safetyist = [PSCustomObject]@{ key_points = @() }; skeptic = [PSCustomObject]@{ key_points = @() } }
                    factual_claims = @(
                        [PSCustomObject]@{ claim = 'Output grew 3.5 percent last year'; claim_label = 'a'; extraction_confidence = 0.9 }
                        [PSCustomObject]@{ claim = "Output grew $other percent last year"; claim_label = 'b'; extraction_confidence = 0.9 }
                    )
                }
                Mock Get-TextEmbedding { @{ 'fc-0' = [double[]](@(0.7) * 384); 'fc-1' = [double[]](@(0.7) * 383 + @(0.71)) } }
                $Result = Remove-DuplicateClaims -SummaryObject $Summary
                $Result.Metrics.claims_removed | Should -Be 0 -Because "3.5 vs $other must not fold"
            }
        }
    }

    It 'Still folds a near-identical claim when one side carries every number of the other' {
        InModuleScope AITriad {
            $Summary = [PSCustomObject]@{
                pov_summaries = [PSCustomObject]@{ accelerationist = [PSCustomObject]@{ key_points = @() }; safetyist = [PSCustomObject]@{ key_points = @() }; skeptic = [PSCustomObject]@{ key_points = @() } }
                factual_claims = @(
                    [PSCustomObject]@{ claim = 'Asian adults (57%) say AI will help them'; claim_label = 'a'; extraction_confidence = 0.9 }
                    [PSCustomObject]@{ claim = 'Asian adults (57%) of 2,000 surveyed say AI will help them in 2025'; claim_label = 'b'; extraction_confidence = 0.8 }
                )
            }
            Mock Get-TextEmbedding { @{ 'fc-0' = [double[]](@(0.7) * 384); 'fc-1' = [double[]](@(0.7) * 383 + @(0.71)) } }
            $Result = Remove-DuplicateClaims -SummaryObject $Summary
            $Result.Metrics.claims_removed | Should -Be 1
        }
    }

    It 'Key points are not number-guarded: two near-identical key points still fold (documented, t/1246)' {
        InModuleScope AITriad {
            $Summary = [PSCustomObject]@{
                pov_summaries = [PSCustomObject]@{
                    accelerationist = [PSCustomObject]@{ key_points = @(
                        [PSCustomObject]@{ point = '57% of adults back open models'; taxonomy_node_id = 'acc-desires-001'; extraction_confidence = 0.9 }
                        [PSCustomObject]@{ point = '36% of adults back open models'; taxonomy_node_id = 'acc-desires-001'; extraction_confidence = 0.8 }) }
                    safetyist = [PSCustomObject]@{ key_points = @() }; skeptic = [PSCustomObject]@{ key_points = @() }
                }
                factual_claims = @()
            }
            Mock Get-TextEmbedding { @{ 'kp-accelerationist-0' = [double[]](@(0.7) * 384); 'kp-accelerationist-1' = [double[]](@(0.7) * 383 + @(0.71)) } }
            (Remove-DuplicateClaims -SummaryObject $Summary).Metrics.points_removed | Should -Be 1
        }
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
