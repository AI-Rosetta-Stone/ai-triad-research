# Tag: ingestion (t/1268)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Claim extraction r5, W2b (t/1268): the extractor call for one window, with a MOCK model (no spend): expansion, owned-evidence
    filter, one repair call and re-check, rejection, the unresolved retry, and a truncated/invalid response asking for a halved window.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:FixtureDir = Join-Path $PSScriptRoot '..' 'research' 'comp-linguist' 'analyses' 'r5-fixtures'
    function script:Fx([string]$Id) { Get-Content -Raw -LiteralPath (Join-Path $script:FixtureDir "$Id.json") | ConvertFrom-Json }
    # Runs one window of a fixture against a queue of canned model replies (JSON strings, or 'LEN' for a truncated reply).
    function script:Run($Fx, [string[]]$Replies, [scriptblock]$Wider) {
        & (Get-Module AITriad) { param($fx, $replies, $wider)
            $q = [System.Collections.Queue]::new(); foreach ($r in $replies) { $q.Enqueue($r) }
            $calls = [System.Collections.Generic.List[string]]::new()
            $inv = { param($p, $s, $sc) $calls.Add($p); $r = $q.Dequeue(); if ($r -eq 'LEN') { [pscustomobject]@{ Text = ''; FinishedByLength = $true } } else { [pscustomobject]@{ Text = $r; FinishedByLength = $false } } }.GetNewClosure()
            $win = (New-ClaimWindows -Segments $fx.segments)[0]
            $args2 = @{ Window = $win; Segments = $fx.segments; Metadata = $fx.metadata; Invoke = $inv }
            if ($wider) { $args2.WiderContext = $wider }
            $res = Invoke-ClaimWindowExtraction @args2
            [pscustomobject]@{ Result = $res; Calls = @($calls) }
        } $Fx $Replies $Wider
    }
}

Describe 'Invoke-ClaimWindowExtraction (mock model)' -Tag 'ingestion' {
    It 'expands a valid claim, keeps its evidence, and marks it unjudged (fixture act-assumption)' {
        $fx = Fx 'act-assumption'
        $r = Run $fx @('{"claims":[{"p":"The report assumes that clinics keep accurate attendance records.","e":["s1"],"t":"emp","s":"assume"}]}')
        @($r.Result.Claims).Count | Should -Be 1
        $c = $r.Result.Claims[0]
        $c.status | Should -Be 'unjudged'; $c.speech_act | Should -Be 'assumption'; $c.type | Should -Be 'empirical'; $c.attribution | Should -Be 'document'
        @($r.Calls).Count | Should -Be 1
        $r.Calls[0] | Should -Match '\[s1\] We assume that clinics keep accurate attendance records\.'
        $r.Calls[0] | Should -Match 'Document: Title: Clinic Access Report'
    }
    It 'drops a claim that cites no owned segment, and refuses an off-schema attribution, both logged' {
        $fx = Fx 'ref-antecedent-prior-window'
        $r = Run $fx @('{"claims":[{"p":"X.","e":["s99"],"t":"emp"},{"p":"Y.","e":["s1"],"t":"emp","a":"rep_agrees"}]}')
        @($r.Result.Claims).Count | Should -Be 0
        ($r.Result.Log -join "`n") | Should -Match 'claim_dropped_no_owned_evidence'
        ($r.Result.Log -join "`n") | Should -Match 'claim_invalid'
    }
    It 'asks for one repair call when a numeral check fails, and re-checks the repaired claim (fixture num-percent-vs-points)' {
        $fx = Fx 'num-percent-vs-points'
        $r = Run $fx @('{"claims":[{"p":"Missed visits dropped 10 percent.","e":["s1"],"t":"emp"}]}', '{"p":"Missed visits fell by 10 percentage points, from 40% to 30%.","e":["s1"],"t":"emp"}')
        @($r.Calls).Count | Should -Be 2
        $r.Result.Claims[0].repaired | Should -BeTrue
        $r.Result.Claims[0].status | Should -Be 'unjudged'
        $r.Result.Claims[0].proposition | Should -Match 'percentage points'
        $r.Calls[1] | Should -Match 'numeral_in_evidence'
    }
    It 'rejects after a second failure, and when the repair says drop' {
        $fx = Fx 'num-percent-vs-points'
        $bad = '{"claims":[{"p":"Missed visits dropped 10 percent.","e":["s1"],"t":"emp"}]}'
        $r = Run $fx @($bad, '{"p":"Missed visits dropped 10 percent again.","e":["s1"],"t":"emp"}')
        $r.Result.Claims[0].status | Should -Be 'rejected'
        $r2 = Run $fx @($bad, 'drop')
        $r2.Result.Claims[0].status | Should -Be 'rejected'
        @($r2.Calls).Count | Should -Be 2
    }
    It 'asks for a halved window when the reply is truncated or not JSON' {
        $fx = Fx 'act-assumption'
        (Run $fx @('LEN')).Result.NeedsHalving | Should -BeTrue
        (Run $fx @('not json at all')).Result.NeedsHalving | Should -BeTrue
        (Run $fx @('{"nothing":1}')).Result.NeedsHalving | Should -BeTrue
    }
    It 'retries an unresolved claim once with wider context; still unresolved is stored as unresolved (fixture ref-unresolvable)' {
        $fx = Fx 'ref-unresolvable'
        $first = '{"claims":[{"p":"This approach has proved controversial.","e":["s1"],"t":"emp","u":["This approach"]}]}'
        $r = Run $fx @($first, $first) { param($c) 'WIDER-CONTEXT-MARKER' }
        @($r.Calls).Count | Should -Be 2
        $r.Calls[1] | Should -Match 'WIDER-CONTEXT-MARKER'
        $r.Result.Claims[0].status | Should -Be 'unresolved'
        # resolved on the retry
        $ok = '{"claims":[{"p":"The mandatory-reporting approach has proved controversial.","e":["s1"],"t":"emp"}]}'
        $r2 = Run $fx @($first, $ok) { param($c) 'ctx' }
        $r2.Result.Claims[0].status | Should -Be 'unjudged'
        @($r2.Result.Claims[0].unresolved).Count | Should -Be 0
        # no wider context supplied: no second call, stored as unresolved with a log line
        $r3 = Run $fx @($first)
        @($r3.Calls).Count | Should -Be 1
        $r3.Result.Claims[0].status | Should -Be 'unresolved'
        ($r3.Result.Log -join "`n") | Should -Match 'unresolved_no_wider_context'
    }
    It 'sets flags as hints without rejecting' {
        $fx = Fx 'act-hypothetical'
        $r = Run $fx @('{"claims":[{"p":"They will work.","e":["s1"],"t":"emp"}]}')
        $r.Result.Claims[0].status | Should -Be 'unjudged'
        @($r.Result.Claims[0].flags) | Should -Contain 'pointing_word_start'
    }
}

Describe 'New-ClaimBudgetedInvoke' -Tag 'ingestion' {
    It 'tallies tokens and cost, and aborts at the call limit and at the cap' {
        & (Get-Module AITriad) {
            $caller = { param($p, $s, $sc) [pscustomobject]@{ Text = '{}'; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 100; ThoughtsTokens = 0 } } }
            $b = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls 3 -CapUsd 1.0 -InputUsdPerMillion 1 -OutputUsdPerMillion 10
            1..3 | ForEach-Object { & $b.Invoke 'p' 's' @{} | Out-Null }
            $b.Tally.Calls | Should -Be 3; $b.Tally.InputTokens | Should -Be 3000; $b.Tally.OutputTokens | Should -Be 300
            [math]::Round($b.Tally.Usd, 6) | Should -Be 0.006
            { & $b.Invoke 'p' 's' @{} } | Should -Throw
            $b.Tally.Calls | Should -Be 3
            $b.Tally.Aborted | Should -Match 'MaxCalls'
            $c = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls 100 -CapUsd 0.0035 -InputUsdPerMillion 1 -OutputUsdPerMillion 10
            & $c.Invoke 'p' 's' @{} | Out-Null; & $c.Invoke 'p' 's' @{} | Out-Null
            { & $c.Invoke 'p' 's' @{} } | Should -Throw
            $c.Tally.Calls | Should -Be 2
            $c.Tally.Aborted | Should -Match 'cap'
        }
    }
    It 'counts a flat amount when the provider reports no usage' {
        & (Get-Module AITriad) {
            $b = New-ClaimBudgetedInvoke -Caller { [pscustomobject]@{ Text = '{}'; FinishedByLength = $false } } -MaxCalls 10 -CapUsd 0.0015 -InputUsdPerMillion 1 -OutputUsdPerMillion 1
            & $b.Invoke 'p' 's' @{} | Out-Null; & $b.Invoke 'p' 's' @{} | Out-Null
            { & $b.Invoke 'p' 's' @{} } | Should -Throw
        }
    }
}

Describe 'Invoke-ClaimModelCall' -Tag 'ingestion' {
    It 'passes the explicit model, temperature 0 and the schema to Invoke-AIApi and returns text, truncation and usage' {
        InModuleScope AITriad {
            Mock Invoke-AIApi { @{ Text = '{"claims":[]}'; Truncated = $true; Usage = [pscustomobject]@{ InputTokens = 11; OutputTokens = 3; ThoughtsTokens = 0 } } }
            $r = Invoke-ClaimModelCall -Prompt 'P' -System 'S' -Model 'gemini-3.5-flash-lite' -Schema @{ type = 'object' }
            $r.Text | Should -Be '{"claims":[]}'
            $r.FinishedByLength | Should -BeTrue
            $r.Usage.InputTokens | Should -Be 11
            Should -Invoke Invoke-AIApi -Times 1 -Exactly -ParameterFilter { $Model -eq 'gemini-3.5-flash-lite' -and $Temperature -eq 0 -and $JsonMode -and $ResponseSchema.type -eq 'object' -and $SystemInstruction -eq 'S' }
        }
    }
}

Describe 'Prompts' -Tag 'ingestion' {
    It 'the extraction prompt is the spec Appendix A text and the repair prompt takes its five fields' {
        $sys = & (Get-Module AITriad) { Get-Prompt -Name 'claim-extract-r5' }
        $sys | Should -Match '^You list the claims a document makes\.'
        $sys | Should -Match 'Wrong: "Appointment reminders reduce missed visits by 31%"'
        $rp = & (Get-Module AITriad) { Get-Prompt -Name 'claim-repair-r5' -Replacements @{ claim = 'C'; ids = 's1'; label = 'L'; reason = 'R'; evidence_text = 'E' } }
        $rp | Should -Match 'Your claim: "C" citing s1\. It failed: L: R\. The cited segments say: "E"\.'
    }
}
