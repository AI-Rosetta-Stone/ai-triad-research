# Tag: ingestion (t/587)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterization tests (t/587) for Invoke-FireClaimProcessing and Invoke-FireClaimRefinementLoop
    (Invoke-IterativeExtraction.ps1), written against the pre-refactor behaviour. Race-safe: only the one Private file is
    dot-sourced; the collaborators are Pester mocks, and the tests record the verbose and warning text exactly.
#>

BeforeAll {
    . "$PSScriptRoot/../scripts/AITriad/Private/Invoke-IterativeExtraction.ps1"

    function Invoke-AIApi { param($Prompt, $SystemInstruction, $Model, $ApiKey, $Temperature, $MaxTokens, $ResponseSchema, $TimeoutSec) }

    function script:NewCtx { @{ TotalIter = 0; TotalApiCalls = 0; TerminationReason = $null; ClaimsConfident = 0; ClaimsIterated = 0; ClaimsExhausted = 0 } }

    # Runs Invoke-FireClaimProcessing and returns @{ Verbose; Warnings; Ctx; Drift; Dropped }.
    function script:Process {
        param($Claim, $Index = 3, [double]$Threshold = 0.8, [int]$MaxIter = 3, [int]$Column = 20, $Ctx = $null)
        if ($null -eq $Ctx) { $Ctx = script:NewCtx }
        $drift = [System.Collections.ArrayList]::new()
        $dropped = [System.Collections.ArrayList]::new()
        $VerbosePreference = 'Continue'
        $out = @(Invoke-FireClaimProcessing -Claim $Claim -Index $Index -ConfidenceThreshold $Threshold -ConfColumn $Column -Indent '    ' -MaxIterPerClaim $MaxIter `
                -Stopwatch $null -WallClockSeconds 100 -MaxIterPerDoc 50 -MaxApiCalls 60 -Model 'gemini-3.5-flash-lite' -ApiKey 'k' -SystemInstruction 'sys' -Temperature 0.1 `
                -Ctx $Ctx -DriftChecks $drift -DroppedIndices $dropped 3>&1 4>&1)
        @{
            Verbose  = @($out | Where-Object { $_ -is [System.Management.Automation.VerboseRecord] } | ForEach-Object { $_.Message })
            Warnings = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message })
            Ctx = $Ctx; Drift = $drift; Dropped = $dropped
        }
    }

    # Runs Invoke-FireClaimRefinementLoop and returns @{ Result; Verbose; Ctx }.
    function script:Loop {
        param($Claim = $null, [double]$Confidence = 0.4, [double]$Threshold = 0.8, [int]$MaxIter = 3, $Ctx = $null, [string]$Text = 'the claim')
        if ($null -eq $Claim) { $Claim = [PSCustomObject]@{ claim = $Text } }
        if ($null -eq $Ctx) { $Ctx = script:NewCtx }
        $VerbosePreference = 'Continue'
        $out = @(Invoke-FireClaimRefinementLoop -Claim $Claim -ClaimLabel 'L1' -ClaimText $Text -Confidence $Confidence -ConfidenceThreshold $Threshold -MaxIterPerClaim $MaxIter `
                -Stopwatch $null -WallClockSeconds 100 -MaxIterPerDoc 50 -MaxApiCalls 60 -Model 'gemini-3.5-flash-lite' -ApiKey 'key' -SystemInstruction 'sys' -Temperature 0.2 `
                -Index 7 -Indent '  ' -Ctx $Ctx -DroppedIndices ([System.Collections.ArrayList]::new()) 4>&1)
        @{
            Result  = @($out | Where-Object { $_ -isnot [System.Management.Automation.VerboseRecord] })[0]
            Verbose = @($out | Where-Object { $_ -is [System.Management.Automation.VerboseRecord] } | ForEach-Object { $_.Message })
            Ctx = $Ctx
        }
    }
    function script:Upd([double]$Conf, [string]$Text = 'the claim', [bool]$Dropped = $false, [string[]]$Changes = @()) {
        [PSCustomObject]@{ Confidence = $Conf; ClaimText = $Text; Dropped = $Dropped; Changes = $Changes }
    }
}

Describe 'Invoke-FireClaimProcessing' {
    BeforeEach {
        Mock Invoke-FireClaimRefinementLoop { [PSCustomObject]@{ Confidence = 0.3; ClaimText = $ClaimText; ClaimIter = 0 } }
    }

    It 'labels the claim claim-<index> when it has no claim_label, and uses claim_label when it has one' {
        $a = script:Process ([PSCustomObject]@{ claim = 'x'; evidence_criteria = [PSCustomObject]@{ specificity = 'precise'; has_warrant = $true; internally_consistent = $true } }) -Index 4
        $a.Verbose[0] | Should -BeLike 'FIRE: claim-4*'
        $b = script:Process ([PSCustomObject]@{ claim = 'x'; claim_label = 'my-label'; evidence_criteria = [PSCustomObject]@{ specificity = 'precise'; has_warrant = $true; internally_consistent = $true } })
        $b.Verbose[0] | Should -BeLike 'FIRE: my-label*'
    }

    It 'sets fire_confidence on a claim that has none, and overwrites one that has it' {
        $c1 = [PSCustomObject]@{ claim = 'x' }
        $null = script:Process $c1
        $c1.fire_confidence | Should -Be 0.5
        $c2 = [PSCustomObject]@{ claim = 'x'; fire_confidence = 0.99 }
        $null = script:Process $c2
        $c2.fire_confidence | Should -Be 0.5
    }

    It 'counts a confident claim, logs a tick and does not iterate' {
        $claim = [PSCustomObject]@{ claim = 'x'; claim_label = 'lab'; evidence_criteria = [PSCustomObject]@{ specificity = 'precise'; has_warrant = $true; internally_consistent = $true } }
        # 0.3 + 0.2 + 0.2 + 0.1 sums to 0.7999999999999999 in floating point, so the threshold sits just under it.
        $r = script:Process $claim -Threshold 0.79 -Column 12
        $r.Ctx.ClaimsConfident | Should -Be 1
        $r.Ctx.ClaimsIterated | Should -Be 0
        $r.Verbose | Should -Be @('FIRE: lab    0.8 ✓')
        Should -Invoke Invoke-FireClaimRefinementLoop -Times 0 -Exactly
    }

    It 'treats a confidence exactly at the threshold as confident' {
        $r = script:Process ([PSCustomObject]@{ claim = 'x' }) -Threshold 0.5
        $r.Ctx.ClaimsConfident | Should -Be 1
    }

    It 'pads the label to the column and the rounded confidence to 4 characters' {
        $r = script:Process ([PSCustomObject]@{ claim = 'x'; claim_label = 'ab' }) -Threshold 0.5 -Column 8
        $r.Verbose[0] | Should -Be 'FIRE: ab 0.5 ✓'
        $r2 = script:Process ([PSCustomObject]@{ claim = 'x'; claim_label = 'ab'; evidence_criteria = [PSCustomObject]@{ specificity = 'precise' } }) -Threshold 0.4 -Column 8
        $r2.Verbose[0] | Should -Be 'FIRE: ab 0.5 ✓'
    }

    It 'logs the iterating line and the quoted claim text, then calls the refinement loop with its inputs' {
        $claim = [PSCustomObject]@{ claim = 'short claim'; claim_label = 'lab' }
        $r = script:Process $claim -Index 9 -Threshold 0.8 -MaxIter 4 -Column 12
        $r.Verbose[0] | Should -Be 'FIRE: lab    0.5 → iterating'
        $r.Verbose[1] | Should -Be '    "short claim"'
        Should -Invoke Invoke-FireClaimRefinementLoop -Times 1 -Exactly -ParameterFilter {
            $ClaimLabel -eq 'lab' -and $ClaimText -eq 'short claim' -and $Confidence -eq 0.5 -and $ConfidenceThreshold -eq 0.8 -and $MaxIterPerClaim -eq 4 -and
            $Index -eq 9 -and $Indent -eq '    ' -and $Model -eq 'gemini-3.5-flash-lite' -and $ApiKey -eq 'k' -and $SystemInstruction -eq 'sys' -and $Temperature -eq 0.1 -and
            $WallClockSeconds -eq 100 -and $MaxIterPerDoc -eq 50 -and $MaxApiCalls -eq 60
        }
        $r.Ctx.ClaimsIterated | Should -Be 1
    }

    It 'shortens a claim text of 71 or more characters to 70 plus an ellipsis, and keeps 70 whole' {
        $t70 = 'a' * 70
        $t71 = 'b' * 71
        (script:Process ([PSCustomObject]@{ claim = $t70 })).Verbose[1] | Should -Be ('    "' + $t70 + '"')
        (script:Process ([PSCustomObject]@{ claim = $t71 })).Verbose[1] | Should -Be ('    "' + ('b' * 70) + '..."')
    }

    It 'uses an empty claim text when the claim has none' {
        $r = script:Process ([PSCustomObject]@{ other = 1 })
        $r.Verbose[1] | Should -Be '    ""'
        Should -Invoke Invoke-FireClaimRefinementLoop -Times 1 -Exactly -ParameterFilter { $ClaimText -eq '' }
    }

    It 'uses the confidence the loop returns for the exhausted check' {
        Mock Invoke-FireClaimRefinementLoop { [PSCustomObject]@{ Confidence = 0.9; ClaimText = $ClaimText; ClaimIter = 3 } }
        $r = script:Process ([PSCustomObject]@{ claim = 'x' }) -MaxIter 3
        $r.Ctx.ClaimsExhausted | Should -Be 0
        $r.Warnings.Count | Should -Be 0
        $r.Ctx.ClaimsIterated | Should -Be 1
    }

    It 'warns and counts when the loop ends below the threshold having used every iteration' {
        Mock Invoke-FireClaimRefinementLoop { [PSCustomObject]@{ Confidence = 0.61; ClaimText = $ClaimText; ClaimIter = 3 } }
        $r = script:Process ([PSCustomObject]@{ claim = 'x'; claim_label = 'lab' }) -MaxIter 3 -Threshold 0.8
        $r.Ctx.ClaimsExhausted | Should -Be 1
        $r.Warnings | Should -Be @('FIRE: lab exhausted 3 iterations (final=0.61, threshold=0.8)')
        $r.Ctx.ClaimsIterated | Should -Be 1
    }

    It 'does not warn when the loop stopped before the iteration budget (guardrail or drop)' {
        Mock Invoke-FireClaimRefinementLoop { [PSCustomObject]@{ Confidence = 0.5; ClaimText = $ClaimText; ClaimIter = 2 } }
        $r = script:Process ([PSCustomObject]@{ claim = 'x' }) -MaxIter 3
        $r.Ctx.ClaimsExhausted | Should -Be 0
        $r.Warnings.Count | Should -Be 0
    }

    It 'logs a changed claim text, shortened the same way' {
        Mock Invoke-FireClaimRefinementLoop { [PSCustomObject]@{ Confidence = 0.5; ClaimText = ('n' * 80); ClaimIter = 1 } }
        $r = script:Process ([PSCustomObject]@{ claim = 'old text' })
        $r.Verbose | Should -Contain ('    → "' + ('n' * 70) + '..."')
        Mock Invoke-FireClaimRefinementLoop { [PSCustomObject]@{ Confidence = 0.5; ClaimText = 'short new'; ClaimIter = 1 } }
        (script:Process ([PSCustomObject]@{ claim = 'old text' })).Verbose | Should -Contain '    → "short new"'
    }

    It 'logs nothing about the text when it is unchanged' {
        $r = script:Process ([PSCustomObject]@{ claim = 'same' })
        ($r.Verbose | Where-Object { $_ -like '*→ "*' }).Count | Should -Be 0
    }

    It 'queues a drift check for a refined claim that has a taxonomy node' {
        Mock Invoke-FireClaimRefinementLoop { [PSCustomObject]@{ Confidence = 0.5; ClaimText = 'refined text'; ClaimIter = 1 } }
        $r = script:Process ([PSCustomObject]@{ claim = 'old'; claim_label = 'lab'; taxonomy_node_id = 'acc-x-001' }) -Index 6
        $r.Drift.Count | Should -Be 1
        $r.Drift[0].Index | Should -Be 6
        $r.Drift[0].ClaimLabel | Should -Be 'lab'
        $r.Drift[0].RefinedText | Should -Be 'refined text'
        $r.Drift[0].TaxonomyNodeId | Should -Be 'acc-x-001'
    }

    It 'queues no drift check without a taxonomy node, with an empty one, or without a text change' {
        Mock Invoke-FireClaimRefinementLoop { [PSCustomObject]@{ Confidence = 0.5; ClaimText = 'refined'; ClaimIter = 1 } }
        (script:Process ([PSCustomObject]@{ claim = 'old' })).Drift.Count | Should -Be 0
        (script:Process ([PSCustomObject]@{ claim = 'old'; taxonomy_node_id = '' })).Drift.Count | Should -Be 0
        Mock Invoke-FireClaimRefinementLoop { [PSCustomObject]@{ Confidence = 0.5; ClaimText = 'old'; ClaimIter = 1 } }
        (script:Process ([PSCustomObject]@{ claim = 'old'; taxonomy_node_id = 'acc-x-001' })).Drift.Count | Should -Be 0
    }
}

Describe 'Invoke-FireClaimRefinementLoop' {
    BeforeEach {
        Mock Get-FireRefinementSchema { 'SCHEMA' }
        Mock Get-FireRefinementPrompt { "PROMPT:${Confidence}:${ClaimLabel}" }
        Mock Test-FireGuardrailTrip { $null }
        Mock Invoke-AIApi { [PSCustomObject]@{ Text = '{"confidence":0.9}' } }
        Mock Update-FireClaimFromRefinement { script:Upd 0.9 'the claim' }
    }

    It 'returns at once, with no API call, when the claim is already confident' {
        $r = script:Loop -Confidence 0.9 -Threshold 0.8
        $r.Result.ClaimIter | Should -Be 0
        $r.Result.Confidence | Should -Be 0.9
        $r.Result.ClaimText | Should -Be 'the claim'
        Should -Invoke Invoke-AIApi -Times 0 -Exactly
        $r.Ctx.TotalIter | Should -Be 0
    }

    It 'does not iterate when the per-claim budget is zero' {
        $r = script:Loop -MaxIter 0
        $r.Result.ClaimIter | Should -Be 0
        Should -Invoke Invoke-AIApi -Times 0 -Exactly
    }

    It 'makes one call that reaches the threshold, passing the settings through' {
        Mock Update-FireClaimFromRefinement { script:Upd 0.85 'the claim' -Changes @('a', 'b') }
        $r = script:Loop -Confidence 0.4 -Threshold 0.8
        $r.Result.Confidence | Should -Be 0.85
        $r.Result.ClaimIter | Should -Be 1
        $r.Ctx.TotalIter | Should -Be 1
        $r.Ctx.TotalApiCalls | Should -Be 1
        Should -Invoke Invoke-AIApi -Times 1 -Exactly -ParameterFilter {
            $Prompt -eq 'PROMPT:0.4:L1' -and $SystemInstruction -eq 'sys' -and $Model -eq 'gemini-3.5-flash-lite' -and $ApiKey -eq 'key' -and $Temperature -eq 0.2 -and
            $MaxTokens -eq 2048 -and $ResponseSchema -eq 'SCHEMA' -and $TimeoutSec -eq 30
        }
        $r.Verbose | Should -Be @('  iter 1/3: 0.4 → 0.85 ✓  (a, b)')
    }

    It 'logs an iteration that stays under the threshold without the tick or change list' {
        Mock Update-FireClaimFromRefinement { script:Upd 0.5 'the claim' }
        $r = script:Loop -Confidence 0.4 -Threshold 0.8 -MaxIter 2
        $r.Result.ClaimIter | Should -Be 2
        $r.Verbose | Should -Be @('  iter 1/2: 0.4 → 0.5', '  iter 2/2: 0.5 → 0.5')
        $r.Ctx.TotalApiCalls | Should -Be 2
    }

    It 'puts the tick on an iteration that lands exactly on the threshold' {
        Mock Update-FireClaimFromRefinement { script:Upd 0.8 'the claim' }
        $r = script:Loop -Confidence 0.4 -Threshold 0.8 -MaxIter 3
        $r.Verbose | Should -Be @('  iter 1/3: 0.4 → 0.8 ✓')
    }

    It 'lists a single change tag, in brackets after two spaces' {
        Mock Update-FireClaimFromRefinement { script:Upd 0.5 'the claim' -Changes @('only-one') }
        $r = script:Loop -Confidence 0.4 -Threshold 0.8 -MaxIter 1
        $r.Verbose | Should -Be @('  iter 1/1: 0.4 → 0.5  (only-one)')
    }

    It 'rounds both confidences to 2 places on the tick line' {
        Mock Update-FireClaimFromRefinement { script:Upd 0.8123 'the claim' }
        $r = script:Loop -Confidence 0.4567 -Threshold 0.8 -MaxIter 1
        $r.Verbose | Should -Be @('  iter 1/1: 0.46 → 0.81 ✓')
    }

    It 'passes the claim, parsed response and running state to the update step and takes its confidence and text' {
        Mock Update-FireClaimFromRefinement { script:Upd 0.6 'rewritten' }
        $r = script:Loop -Confidence 0.4 -Threshold 0.8 -MaxIter 1
        $r.Result.Confidence | Should -Be 0.6
        $r.Result.ClaimText | Should -Be 'rewritten'
        Should -Invoke Update-FireClaimFromRefinement -Times 1 -Exactly -ParameterFilter {
            $Refined.confidence -eq 0.9 -and $ClaimText -eq 'the claim' -and $Confidence -eq 0.4 -and $Index -eq 7 -and $ClaimLabel -eq 'L1' -and
            $ClaimIter -eq 1 -and $MaxIterPerClaim -eq 1 -and $Indent -eq '  '
        }
    }

    It 'strips a json code fence from the response before parsing' {
        Mock Invoke-AIApi { [PSCustomObject]@{ Text = ('```json' + "`n" + '{"confidence":0.77}' + "`n" + '```') } }
        $null = script:Loop -MaxIter 1
        Should -Invoke Update-FireClaimFromRefinement -Times 1 -Exactly -ParameterFilter { $Refined.confidence -eq 0.77 }
    }

    It 'stops at once on a dropped claim and logs no iteration line' {
        Mock Update-FireClaimFromRefinement { script:Upd 0.2 'the claim' -Dropped $true }
        $r = script:Loop -MaxIter 3
        $r.Result.ClaimIter | Should -Be 1
        $r.Result.Confidence | Should -Be 0.2
        $r.Verbose.Count | Should -Be 0
        Should -Invoke Invoke-AIApi -Times 1 -Exactly
    }

    It 'stops on each guardrail with its reason and message, before any call' {
        foreach ($case in @(
                @{ Trip = 'wall_clock'; Reason = 'wall_clock_exceeded'; Msg = '  GUARDRAIL — wall-clock in iteration loop' },
                @{ Trip = 'doc_iter'; Reason = 'max_doc_iterations'; Msg = '  GUARDRAIL — doc iterations in iteration loop' },
                @{ Trip = 'api_budget'; Reason = 'api_budget_exceeded'; Msg = '  GUARDRAIL — API budget in iteration loop' })) {
            $script:TripValue = $case.Trip
            Mock Test-FireGuardrailTrip { $script:TripValue }
            $r = script:Loop
            $r.Ctx.TerminationReason | Should -Be $case.Reason
            $r.Verbose | Should -Be @($case.Msg)
            $r.Result.ClaimIter | Should -Be 0
            $r.Ctx.TotalIter | Should -Be 0
        }
        Should -Invoke Invoke-AIApi -Times 0 -Exactly
    }

    It 'passes the running totals and limits to the guardrail check' {
        $ctx = script:NewCtx; $ctx.TotalIter = 4; $ctx.TotalApiCalls = 9
        $null = script:Loop -Ctx $ctx -MaxIter 1
        Should -Invoke Test-FireGuardrailTrip -Times 1 -Exactly -ParameterFilter {
            $WallClockSeconds -eq 100 -and $TotalIter -eq 4 -and $MaxIterPerDoc -eq 50 -and $TotalApiCalls -eq 9 -and $MaxApiCalls -eq 60
        }
    }

    It 'records an empty API response and goes round again' {
        Mock Invoke-AIApi { $null }
        $r = script:Loop -MaxIter 2
        $r.Verbose | Should -Be @('  iter 1/2: empty API response', '  iter 2/2: empty API response')
        $r.Result.ClaimIter | Should -Be 2
        $r.Ctx.TotalApiCalls | Should -Be 2
    }

    It 'treats a response with empty text as empty' {
        Mock Invoke-AIApi { [PSCustomObject]@{ Text = '' } }
        (script:Loop -MaxIter 1).Verbose | Should -Be @('  iter 1/1: empty API response')
    }

    It 'records an API error and goes round again' {
        Mock Invoke-AIApi { throw 'backend down' }
        $r = script:Loop -MaxIter 2
        $r.Verbose | Should -Be @('  iter 1/2: API error — backend down', '  iter 2/2: API error — backend down')
    }

    It 'records a response that is not JSON as a parse failure' {
        Mock Invoke-AIApi { [PSCustomObject]@{ Text = 'not json at all' } }
        $r = script:Loop -MaxIter 1
        $r.Verbose.Count | Should -Be 1
        $r.Verbose[0] | Should -BeLike '  iter 1/1: parse failed — *'
        Should -Invoke Update-FireClaimFromRefinement -Times 0 -Exactly
    }

    It 'records a failure inside the update step as a parse failure' {
        Mock Update-FireClaimFromRefinement { throw 'update broke' }
        $r = script:Loop -MaxIter 1
        $r.Verbose | Should -Be @('  iter 1/1: parse failed — update broke')
    }

    It 'returns the confidence and text as they stood when the loop ended' {
        Mock Invoke-AIApi { $null }
        $r = script:Loop -Confidence 0.33 -Text 'orig' -MaxIter 1
        $r.Result.Confidence | Should -Be 0.33
        $r.Result.ClaimText | Should -Be 'orig'
        ($r.Result.PSObject.Properties.Name -join ',') | Should -Be 'Confidence,ClaimText,ClaimIter'
    }
}
