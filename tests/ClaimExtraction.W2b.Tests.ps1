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
        $r = Run $fx @('{"claims":[{"p":"Missed visits dropped 10 percent.","e":["s1"],"t":"emp"}]}', '{"action":"fix","p":"Missed visits fell by 10 percentage points, from 40% to 30%."}')
        @($r.Calls).Count | Should -Be 2
        $r.Result.Claims[0].repaired | Should -BeTrue
        $r.Result.Claims[0].status | Should -Be 'unjudged'
        $r.Result.Claims[0].proposition | Should -Match 'percentage points'
        $r.Calls[1] | Should -Match 'numeral_in_evidence'
    }
    It 'rejects after a second failure, and when the repair says drop' {
        $fx = Fx 'num-percent-vs-points'
        $bad = '{"claims":[{"p":"Missed visits dropped 10 percent.","e":["s1"],"t":"emp"}]}'
        $r = Run $fx @($bad, '{"action":"fix","p":"Missed visits dropped 10 percent again."}')
        $r.Result.Claims[0].status | Should -Be 'rejected'
        $r2 = Run $fx @($bad, '{"action":"drop"}')
        $r2.Result.Claims[0].status | Should -Be 'rejected'
        @($r2.Calls).Count | Should -Be 2
    }
    It 'a p-only repair keeps the original attribution, speech act and unresolved list (CL #5989)' {
        $fx = Fx 'num-percent-vs-points'
        $bad = '{"claims":[{"p":"Critics argue visits dropped 10 percent.","e":["s1"],"t":"emp","a":"rep_disputed","s":"hyp","u":["Critics"]}]}'
        $fix = '{"action":"fix","p":"Critics argue visits fell by 10 percentage points."}'
        $r = Run $fx @($bad, $fix)
        $c = $r.Result.Claims[0]
        $c.repaired | Should -BeTrue
        $c.attribution | Should -Be 'reported_disputed'
        $c.speech_act | Should -Be 'hypothetical'
        @($c.unresolved) | Should -Be @('Critics')
        $c.status | Should -Be 'unresolved'   # u kept, so it is still unresolved (no retry context supplied)
        $r2 = Run $fx @($bad, $fix, '{"claims":[]}') { param($cl) 'ctx' }
        @($r2.Calls).Count | Should -Be 3     # extraction, repair, then the unresolved retry runs
    }
    It 'accepts an evidence-only repair (the other fields keep their values) and logs a drop' {
        $fx = Fx 'ref-antecedent-prior-window'
        # the model cites s50 only (context, not owned) -> check 1 fails -> repair returns only e
        $r = Run $fx @('{"claims":[{"p":"The Appointment Reminder Programme has reduced missed visits by 25%.","e":["s50","s51"],"t":"emp"}]}')
        $r.Result.Claims[0].status | Should -Be 'unjudged'   # s51 is owned, s50 context: still passes check 1
        $r2 = Run $fx @('{"claims":[{"p":"The programme reduced visits by 99%.","e":["s51"],"t":"emp"}]}', '{"action":"fix","e":["s50","s51"],"p":"The Appointment Reminder Programme has reduced missed visits by 25%."}')
        $r2.Result.Claims[0].repaired | Should -BeTrue
        $r2.Result.Claims[0].status | Should -Be 'unjudged'
        @($r2.Result.Claims[0].evidence) | Should -Contain 's50'
        ($r2.Calls[1]) | Should -Match '"action":"fix"'
    }
    It 'marks a fixture context segment (context: true) as (context), never owned, and sends the Section line (fixture ref-antecedent-prior-window)' {
        $fx = Fx 'ref-antecedent-prior-window'
        foreach ($sg in $fx.segments) { $sg | Add-Member -NotePropertyName heading_path -NotePropertyValue ([string]$fx.heading_path) -Force }
        $r = Run $fx @('{"claims":[]}')
        $r.Calls[0] | Should -Match '\[s50\] \(context\) The Appointment Reminder Programme began in 2019\.'
        $r.Calls[0] | Should -Match '
\[s51\] It has reduced'
        $r.Calls[0] | Should -Match 'Section: 2 > Findings'
        $w = & (Get-Module AITriad) { param($f) New-ClaimWindows -Segments $f.segments } $fx
        @($w[0].owned) | Should -Be @('s51')
        @($w[0].context_before) | Should -Be @('s50')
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
        # a retry that returns several claims: the one overlapping the original evidence is taken, and the log says so
        $multi = '{"claims":[{"p":"Another claim.","e":["s9"],"t":"emp"},{"p":"The mandatory-reporting approach has proved controversial.","e":["s1"],"t":"emp"}]}'
        $rm = Run $fx @($first, $multi) { param($c) 'ctx' }
        $rm.Result.Claims[0].proposition | Should -Be 'The mandatory-reporting approach has proved controversial.'
        ($rm.Result.Log -join "`n") | Should -Match 'retry_returned_2_claims'
        $rn = Run $fx @($first, '{"claims":[{"p":"Elsewhere.","e":["s9"],"t":"emp"}]}') { param($c) 'ctx' }
        $rn.Result.Claims[0].status | Should -Be 'unresolved'
        ($rn.Result.Log -join "`n") | Should -Match 'retry_no_claim_overlaps'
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
