# Tag: ingestion (t/587)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterization tests (t/587) for the orchestration of Invoke-IterativeExtraction (FIRE), written against the
    pre-refactor behaviour: the initial call, the parse and no-claim exits, the guardrail exits, the per-claim hand-off, drift
    and drop post-passes, the exact verbose lines and the returned FireStats. Race-safe: only the one Private file is
    dot-sourced; the per-claim, drift and guardrail collaborators are Pester mocks.
#>

BeforeAll {
    . "$PSScriptRoot/../scripts/AITriad/Private/Invoke-IterativeExtraction.ps1"

    function Invoke-AIApi { param($Prompt, $SystemInstruction, $Model, $ApiKey, $Temperature, $MaxTokens, [switch]$JsonMode, $TimeoutSec) }
    function Repair-TruncatedJson { param($Text) $null }
    function New-ActionableError { param($Goal, $Problem, $Location, $NextSteps, [switch]$Throw) throw "ACTIONABLE: $Goal | $Problem | $Location" }

    $script:TwoClaims = '{"factual_claims":[{"claim":"one","claim_label":"a"},{"claim":"two","claim_label":"longer-label"}]}'

    # Runs the orchestrator; returns @{ Result; Verbose; Error }.
    function script:Run {
        param($Ai = $null, [hashtable]$Splat = @{})
        $script:AiReturn = if ($PSBoundParameters.ContainsKey('Ai')) { $Ai } else { [PSCustomObject]@{ Text = $script:TwoClaims; Backend = 'stub-backend' } }
        $VerbosePreference = 'Continue'
        $args2 = @{ Prompt = 'the prompt'; Model = 'mdl'; ApiKey = 'key' } + $Splat
        $err = $null
        $out = @()
        try { $out = @(Invoke-IterativeExtraction @args2 4>&1) } catch { $err = $_.Exception.Message }
        @{
            Result  = @($out | Where-Object { $_ -isnot [System.Management.Automation.VerboseRecord] })[0]
            Verbose = @($out | Where-Object { $_ -is [System.Management.Automation.VerboseRecord] } | ForEach-Object { $_.Message })
            Error   = $err
        }
    }
}

Describe 'Invoke-IterativeExtraction orchestration' {
    BeforeEach {
        $script:AiReturn = $null
        Mock Invoke-AIApi { $script:AiReturn }
        Mock Test-FireGuardrailTrip { $null }
        Mock Invoke-FireClaimProcessing { }
        Mock Invoke-FireDriftDetection { 0 }
    }

    Context 'initial call' {
        It 'sends the prompt, settings and JSON mode with a 600 second timeout' {
            $null = script:Run -Splat @{ SystemInstruction = 'be careful'; Temperature = 0.3; MaxTokens = 1234 }
            Should -Invoke Invoke-AIApi -Times 1 -Exactly -ParameterFilter {
                $Prompt -eq 'the prompt' -and $SystemInstruction -eq 'be careful' -and $Model -eq 'mdl' -and $ApiKey -eq 'key' -and
                $Temperature -eq 0.3 -and $MaxTokens -eq 1234 -and $JsonMode -and $TimeoutSec -eq 600
            }
        }

        It 'defaults to temperature 0.1 and 32768 output tokens' {
            $null = script:Run
            Should -Invoke Invoke-AIApi -Times 1 -Exactly -ParameterFilter { $Temperature -eq 0.1 -and $MaxTokens -eq 32768 -and $SystemInstruction -eq '' }
        }

        It 'throws an actionable error naming the goal when the API returns null' {
            $r = script:Run -Ai $null
            $r.Error | Should -Be 'ACTIONABLE: FIRE initial extraction | AI API returned null | Invoke-IterativeExtraction'
        }

        It 'logs the phase 1 header lines with the settings in play' {
            $r = script:Run -Splat @{ Temperature = 0.2; MaxTokens = 999; MaxIterPerClaim = 4; MaxIterPerDoc = 11; WallClockSeconds = 30; MaxApiCalls = 8; ConfidenceThreshold = 0.6 }
            $r.Verbose[0] | Should -Be 'FIRE Phase 1: Initial extraction'
            $r.Verbose[1] | Should -Be '  Model: mdl | Temperature: 0.2 | MaxTokens: 999'
            $r.Verbose[2] | Should -Be '  Guardrails: max 4 iter/claim, 11 iter/doc, 30s wall-clock, 8 API calls'
            $r.Verbose[3] | Should -Be '  Confidence threshold: 0.6'
            $r.Verbose[4] | Should -Be '  API call #1 — initial extraction starting...'
            $r.Verbose[5] | Should -BeLike '  Phase 1 complete — stub-backend responded in *s'
        }
    }

    Context 'parse failure' {
        It 'returns no summary, the raw text, the backend and a parse_failed stats record' {
            $r = script:Run -Ai ([PSCustomObject]@{ Text = 'not json'; Backend = 'b1' }) -Splat @{ ConfidenceThreshold = 0.6; MaxIterPerClaim = 4; MaxIterPerDoc = 11; WallClockSeconds = 30; MaxApiCalls = 8 }
            $r.Result.Summary | Should -BeNullOrEmpty
            $r.Result.RawText | Should -Be 'not json'
            $r.Result.Backend | Should -Be 'b1'
            $s = $r.Result.FireStats
            $s.termination_reason | Should -Be 'parse_failed'
            $s.phase1_only | Should -BeTrue
            $s.parse_failed | Should -BeTrue
            $s.total_api_calls | Should -Be 1
            $s.claims_total | Should -Be 0
            $s.confidence_threshold | Should -Be 0.6
            $s.guardrails.max_iter_per_claim | Should -Be 4
            $s.guardrails.max_iter_per_doc | Should -Be 11
            $s.guardrails.wall_clock_seconds | Should -Be 30
            $s.guardrails.max_api_calls | Should -Be 8
            Should -Invoke Invoke-FireClaimProcessing -Times 0 -Exactly
        }
    }

    Context 'no claims' {
        It 'returns the summary as parsed with a no_claims stats record and says so' {
            $r = script:Run -Ai ([PSCustomObject]@{ Text = '{"other":1}'; Backend = 'b2' })
            $r.Verbose | Should -Contain '  No factual_claims in response — nothing to iterate on'
            $r.Result.Summary.other | Should -Be 1
            $r.Result.RawText | Should -Be '{"other":1}'
            $r.Result.Backend | Should -Be 'b2'
            $r.Result.FireStats.termination_reason | Should -Be 'no_claims'
            $r.Result.FireStats.total_api_calls | Should -Be 1
            $r.Result.FireStats.claims_drifted | Should -Be 0
            Should -Invoke Invoke-FireClaimProcessing -Times 0 -Exactly
        }

        It 'treats an empty factual_claims list the same way' {
            $r = script:Run -Ai ([PSCustomObject]@{ Text = '{"factual_claims":[]}'; Backend = 'b' })
            $r.Result.FireStats.termination_reason | Should -Be 'no_claims'
        }

        It 'treats an empty JSON array as no claims' {
            $r = script:Run -Ai ([PSCustomObject]@{ Text = '[]'; Backend = 'b' })
            $r.Result.FireStats.termination_reason | Should -Be 'no_claims'
        }
    }

    Context 'claims loop' {
        It 'announces the claim count and hands every claim to the per-claim step with its index, column and settings' {
            $r = script:Run -Splat @{ ConfidenceThreshold = 0.6; MaxIterPerClaim = 4; MaxIterPerDoc = 11; WallClockSeconds = 30; MaxApiCalls = 8; Temperature = 0.3; SystemInstruction = 'sys' }
            $r.Verbose | Should -Contain 'FIRE Phase 2-3: Assessing 2 claims...'
            Should -Invoke Invoke-FireClaimProcessing -Times 2 -Exactly
            Should -Invoke Invoke-FireClaimProcessing -Times 1 -Exactly -ParameterFilter {
                $Index -eq 0 -and $Claim.claim -eq 'one' -and $ConfidenceThreshold -eq 0.6 -and $ConfColumn -eq 20 -and $Indent -eq '      ' -and $MaxIterPerClaim -eq 4 -and
                $WallClockSeconds -eq 30 -and $MaxIterPerDoc -eq 11 -and $MaxApiCalls -eq 8 -and $Model -eq 'mdl' -and $ApiKey -eq 'key' -and $SystemInstruction -eq 'sys' -and $Temperature -eq 0.3
            }
            Should -Invoke Invoke-FireClaimProcessing -Times 1 -Exactly -ParameterFilter { $Index -eq 1 -and $Claim.claim -eq 'two' }
        }

        It 'ends with the all_confident reason and the stats the per-claim step left in the shared state' {
            Mock Invoke-FireClaimProcessing {
                $Ctx.ClaimsConfident++; if ($Index -eq 1) { $Ctx.ClaimsIterated++; $Ctx.TotalIter += 2; $Ctx.TotalApiCalls += 2 }
            }
            $r = script:Run
            $s = $r.Result.FireStats
            $s.termination_reason | Should -Be 'all_confident'
            $s.claims_total | Should -Be 2
            $s.claims_confident | Should -Be 2
            $s.claims_iterated | Should -Be 1
            $s.total_iterations | Should -Be 2
            $s.total_api_calls | Should -Be 3
            $s.claims_drifted | Should -Be 0
            $s.confidence_threshold | Should -Be 0.7
            $s.mode | Should -Be 'fire'
            $s.guardrails.max_iter_per_claim | Should -Be 5
            $s.guardrails.max_iter_per_doc | Should -Be 20
            $s.guardrails.wall_clock_seconds | Should -Be 60
            $s.guardrails.max_api_calls | Should -Be 25
            $r.Result.RawText | Should -Be $script:TwoClaims
            $r.Result.Backend | Should -Be 'stub-backend'
            @($r.Result.Summary.factual_claims).Count | Should -Be 2
        }

        It 'asks the guardrail check once per claim with the running totals' {
            Mock Invoke-FireClaimProcessing { $Ctx.TotalIter += 3; $Ctx.TotalApiCalls += 1 }
            $null = script:Run -Splat @{ MaxIterPerDoc = 50; MaxApiCalls = 60; WallClockSeconds = 90 }
            Should -Invoke Test-FireGuardrailTrip -Times 2 -Exactly
            Should -Invoke Test-FireGuardrailTrip -Times 1 -Exactly -ParameterFilter { $TotalIter -eq 0 -and $TotalApiCalls -eq 1 -and $MaxIterPerDoc -eq 50 -and $MaxApiCalls -eq 60 -and $WallClockSeconds -eq 90 }
            Should -Invoke Test-FireGuardrailTrip -Times 1 -Exactly -ParameterFilter { $TotalIter -eq 3 -and $TotalApiCalls -eq 2 }
        }
    }

    Context 'guardrails between claims' {
        It 'stops at the tripped guardrail with its reason and message, skipping the remaining claims' {
            foreach ($case in @(
                    @{ Trip = 'wall_clock'; Reason = 'wall_clock_exceeded (45 s)'; Msg = 'FIRE: GUARDRAIL — wall-clock 45s reached (0/2 claims processed)' },
                    @{ Trip = 'doc_iter'; Reason = 'max_doc_iterations (13)'; Msg = 'FIRE: GUARDRAIL — doc iteration limit 13 reached (0/2 claims processed)' },
                    @{ Trip = 'api_budget'; Reason = 'api_budget_exceeded (7)'; Msg = 'FIRE: GUARDRAIL — API call budget 7 reached (0/2 claims processed)' })) {
                $script:TripValue = $case.Trip
                Mock Test-FireGuardrailTrip { $script:TripValue }
                $r = script:Run -Splat @{ WallClockSeconds = 45; MaxIterPerDoc = 13; MaxApiCalls = 7 }
                $r.Result.FireStats.termination_reason | Should -Be $case.Reason
                $r.Verbose | Should -Contain $case.Msg
                $r.Result.FireStats.claims_total | Should -Be 2
            }
            Should -Invoke Invoke-FireClaimProcessing -Times 0 -Exactly
        }

        It 'reports how many claims were processed when a guardrail trips part way' {
            $script:TripCalls = 0
            Mock Test-FireGuardrailTrip { $script:TripCalls++; if ($script:TripCalls -ge 2) { 'doc_iter' } else { $null } }
            $r = script:Run
            Should -Invoke Invoke-FireClaimProcessing -Times 1 -Exactly
            $r.Verbose | Should -Contain 'FIRE: GUARDRAIL — doc iteration limit 20 reached (1/2 claims processed)'
        }
    }

    Context 'post-passes' {
        It 'runs drift detection only when the per-claim step queued a check, and reports the count' {
            Mock Invoke-FireClaimProcessing { if ($Index -eq 0) { $null = $DriftChecks.Add([PSCustomObject]@{ Index = 0 }) } }
            Mock Invoke-FireDriftDetection { 2 }
            $r = script:Run
            Should -Invoke Invoke-FireDriftDetection -Times 1 -Exactly -ParameterFilter { @($Claims).Count -eq 2 -and $DriftChecks.Count -eq 1 }
            $r.Result.FireStats.claims_drifted | Should -Be 2
            $r.Verbose | Should -Contain '  WARNING: 2 claim(s) flagged for semantic drift after refinement'
        }

        It 'does not run drift detection, or warn, when nothing was queued' {
            $r = script:Run
            Should -Invoke Invoke-FireDriftDetection -Times 0 -Exactly
            ($r.Verbose | Where-Object { $_ -like '*semantic drift*' }).Count | Should -Be 0
        }

        It 'warns about a single drifted claim' {
            Mock Invoke-FireClaimProcessing { $null = $DriftChecks.Add([PSCustomObject]@{ Index = 0 }) }
            Mock Invoke-FireDriftDetection { 1 }
            (script:Run).Verbose | Should -Contain '  WARNING: 1 claim(s) flagged for semantic drift after refinement'
        }

        It 'removes the claims that failed verification, keeps the original total and records the drop' {
            Mock Invoke-FireClaimProcessing { if ($Index -eq 0) { [void]$DroppedIndices.Add(0); $Ctx.ClaimsDroppedVerification++ } }
            $r = script:Run
            @($r.Result.Summary.factual_claims).Count | Should -Be 1
            $r.Result.Summary.factual_claims[0].claim | Should -Be 'two'
            $r.Result.FireStats.claims_total | Should -Be 2
            $r.Result.FireStats.claims_dropped_verification | Should -Be 1
        }

        It 'leaves the claims alone when none was dropped' {
            $r = script:Run
            @($r.Result.Summary.factual_claims).Count | Should -Be 2
        }
    }

    Context 'closing log' {
        It 'logs the totals, the termination reason and the guardrails' {
            Mock Invoke-FireClaimProcessing {
                $Ctx.ClaimsConfident++; $Ctx.TotalIter += 2; $Ctx.TotalApiCalls += 1
            }
            $r = script:Run -Splat @{ MaxIterPerClaim = 4; MaxIterPerDoc = 11; WallClockSeconds = 30; MaxApiCalls = 8 }
            ($r.Verbose | Where-Object { $_ -like 'FIRE complete: *' }) | Should -BeLike 'FIRE complete: 2 claims | 2 confident | 0 iterated | 0 dropped (failed verification) | 4 total iterations | 3 API calls | *s'
            $r.Verbose | Should -Contain '  Termination: all_confident'
            $r.Verbose | Should -Contain '  Guardrails: max_iter_per_claim=4, max_iter_per_doc=11, wall_clock=30s, max_api_calls=8'
        }

        It 'warns about exhausted claims only when there are some' {
            Mock Invoke-FireClaimProcessing { if ($Index -eq 0) { $Ctx.ClaimsExhausted++ } }
            $r = script:Run
            $r.Verbose | Should -Contain '  WARNING: 1 claim(s) exhausted iteration budget without reaching threshold'
            $none = script:Run
            Mock Invoke-FireClaimProcessing { }
            ((script:Run).Verbose | Where-Object { $_ -like '*exhausted iteration budget*' }).Count | Should -Be 0
        }
    }
}
