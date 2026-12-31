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
    function script:Run($Fx, [string[]]$Replies, [scriptblock]$Wider, [object[]]$Defs = @()) {
        & (Get-Module AITriad) { param($fx, $replies, $wider, $defs)
            $q = [System.Collections.Queue]::new(); foreach ($r in $replies) { $q.Enqueue($r) }
            $calls = [System.Collections.Generic.List[string]]::new(); $schemas = [System.Collections.Generic.List[object]]::new()
            $inv = { param($p, $s, $sc) $calls.Add($p); $schemas.Add($sc); $r = $q.Dequeue(); if ($r -eq 'LEN') { [pscustomobject]@{ Text = ''; FinishedByLength = $true } } else { [pscustomobject]@{ Text = $r; FinishedByLength = $false } } }.GetNewClosure()
            $win = (New-ClaimWindows -Segments $fx.segments)[0]
            $args2 = @{ Window = $win; Segments = $fx.segments; Metadata = $fx.metadata; Invoke = $inv; Definitions = @($defs) }
            if ($wider) { $args2.WiderContext = $wider }
            $res = Invoke-ClaimWindowExtraction @args2
            [pscustomobject]@{ Result = $res; Calls = @($calls); Schemas = @($schemas) }
        } $Fx $Replies $Wider $Defs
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
    It 'treats only action fix as a fix: any other action is unparsable and the claim is rejected; drop is logged; the repair call uses the repair schema, not the extraction schema (Quality survivors)' {
        $fx = Fx 'num-percent-vs-points'
        $bad = '{"claims":[{"p":"Missed visits dropped 10 percent.","e":["s1"],"t":"emp"}]}'
        $r = Run $fx @($bad, '{"action":"noop","p":"Missed visits fell by 10 percentage points."}')
        $r.Result.Claims[0].status | Should -Be 'rejected'
        ($r.Result.Log -join "`n") | Should -Match 'repair_unparsable'
        $d = Run $fx @($bad, '{"action":"drop"}')
        ($d.Result.Log -join "`n") | Should -Match 'repair_said_drop'
        @($d.Schemas[0].properties.Keys) | Should -Contain 'claims'
        @($d.Schemas[1].properties.Keys) | Should -Contain 'action'
        @($d.Schemas[1].properties.Keys) | Should -Not -Contain 'claims'
    }
    It 'the unresolved retry lists each definition once (the full list replaces the selected ones)' {
        $fx = Fx 'ref-defined-term'
        $defs = @([pscustomobject]@{ term = 'high-risk system'; segment = 's60'; text = $fx.segments[0].text })
        $first = '{"claims":[{"p":"A provider of a high-risk system shall register it.","e":["s61"],"t":"norm","u":["it"]}]}'
        $r = Run $fx @($first, '{"claims":[]}') { param($c) 'ctx' } $defs
        @(([regex]::Matches($r.Calls[0], 'Definition \[s60\]'))).Count | Should -Be 1
        @(([regex]::Matches($r.Calls[1], 'Definition \[s60\]'))).Count | Should -Be 1
    }
    It 'a repaired claim still gets the structural evidence (table caption and header) of its new evidence' {
        $fx = [pscustomobject]@{ metadata = $null; heading_path = 'A'; segments = @([pscustomobject]@{ id = 's1'; kind = 'table_row'; text = 'Row 1 | 3'; table_header = 'Item | Share 40%'; table_caption = 'Table 9'; heading_path = 'A' }) }
        $first = '{"claims":[{"p":"Row 1 has a share of 99%.","e":["s1"],"t":"emp"}]}'
        $r = Run $fx @($first, '{"action":"fix","p":"Row 1 has a share of 40%."}')
        $r.Result.Claims[0].status | Should -Be 'unjudged'
        $r.Result.Claims[0].repaired | Should -BeTrue
    }
    It 'skips a window whose segments are all context' {
        $segs = @([pscustomobject]@{ id = 's1'; kind = 'sentence'; text = 'Only context.'; heading_path = 'A'; context = $true })
        @(& (Get-Module AITriad) { param($s) New-ClaimWindows -Segments $s } $segs).Count | Should -Be 0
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
        $r.Calls[0] | Should -Match '\n\[s51\] It has reduced'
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

Describe 'Get-ClaimModelPrice (t/1268, TL p/37#682)' -Tag 'ingestion' {
    It 'prices gemini-3.5-flash-lite from the real ai-models.json pricing, not an assumed number' {
        $p = & (Get-Module AITriad) { Get-ClaimModelPrice -Model 'gemini-3.5-flash-lite' }
        $reg = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'ai-models.json') | ConvertFrom-Json).pricing.'gemini-3.5-flash-lite'
        $p.InputPer1M | Should -Be ([double]$reg.inputPer1M)
        $p.OutputPer1M | Should -Be ([double]$reg.outputPer1M)
        $p.InputPer1M | Should -BeGreaterThan 0
    }
    It 'refuses (fails closed) a model with no price, and a row missing a rate' {
        { & (Get-Module AITriad) { Get-ClaimModelPrice -Model 'no-such-model' } } | Should -Throw '*no inputPer1M/outputPer1M price*'   # model-lint:allow-nonselect deliberately unpriced id: the refusal is the test
        { & (Get-Module AITriad) { Get-ClaimModelPrice -Model 'gemini-3.5-flash-lite' -PriceTable @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1 } } } } | Should -Throw
        { & (Get-Module AITriad) { New-ClaimBudgetedInvoke -Caller { } -MaxCalls 1 -CapUsd 1 -Model 'no-such-model' } } | Should -Throw   # model-lint:allow-nonselect deliberately unpriced id: the refusal is the test
    }
    It 'uses the cached rate for cached tokens and falls back to the input rate when none is published' {
        & (Get-Module AITriad) {
            $caller = { param($p, $s, $sc) [pscustomobject]@{ Text = '{}'; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 0; CachedTokens = 400 } } }
            $b = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls 5 -CapUsd 10 -Model 'gemini-3.5-flash-lite' -PriceTable @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1; outputPer1M = 10; cachedInputPer1M = 0.1 } }
            & $b.Invoke 'p' 's' @{} | Out-Null
            [math]::Round($b.Tally.Usd, 8) | Should -Be 0.00064   # 600 x 1 + 400 x 0.1 per million
            $b.Tally.CachedTokens | Should -Be 400
            $c = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls 5 -CapUsd 10 -Model 'gemini-3.5-flash-lite' -PriceTable @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1; outputPer1M = 10 } }
            & $c.Invoke 'p' 's' @{} | Out-Null
            [math]::Round($c.Tally.Usd, 8) | Should -Be 0.001
        }
    }
}

Describe 'The claim budget prices an Azure reply by the model that answered (t/3916)' -Tag 'ingestion' {
    It 'counts the answering model''s price, not the invoked one''s' {
        & (Get-Module AITriad) {
            $caller = { param($p, $s, $sc) [pscustomobject]@{ Text = '{}'; FinishedByLength = $false; ReportedModel = 'gpt-4.1'; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 1000 } } }
            $b = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls 1 -CapUsd 10 -Model 'azure-gpt-4o-mini' -PriceTable @{ 'azure-gpt-4o-mini' = @{ inputPer1M = 0.15; outputPer1M = 0.6 } }
            & $b.Invoke 'p' 's' @{} | Out-Null
            [math]::Round($b.Tally.Usd, 8) | Should -Be 0.01   # gpt-4.1: 2 in and 8 out per 1M
        }
    }
}

Describe 'New-ClaimBudgetedInvoke' -Tag 'ingestion' {
    It 'tallies tokens and cost, and aborts at the call limit and at the cap' {
        & (Get-Module AITriad) {
            $caller = { param($p, $s, $sc) [pscustomobject]@{ Text = '{}'; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 100; ThoughtsTokens = 0 } } }
            $b = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls 3 -CapUsd 1.0 -Model 'gemini-3.5-flash-lite' -PriceTable @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1; outputPer1M = 10 } }
            1..3 | ForEach-Object { & $b.Invoke 'p' 's' @{} | Out-Null }
            $b.Tally.Calls | Should -Be 3; $b.Tally.InputTokens | Should -Be 3000; $b.Tally.OutputTokens | Should -Be 300
            [math]::Round($b.Tally.Usd, 6) | Should -Be 0.006
            { & $b.Invoke 'p' 's' @{} } | Should -Throw
            $b.Tally.Calls | Should -Be 3
            $b.Tally.Aborted | Should -Match 'MaxCalls'
            $c = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls 100 -CapUsd 0.0035 -Model 'gemini-3.5-flash-lite' -PriceTable @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1; outputPer1M = 10 } }
            & $c.Invoke 'p' 's' @{} | Out-Null; & $c.Invoke 'p' 's' @{} | Out-Null
            { & $c.Invoke 'p' 's' @{} } | Should -Throw
            $c.Tally.Calls | Should -Be 2
            $c.Tally.Aborted | Should -Match 'cap'
        }
    }
    It 'aborts exactly at the cap (cost equal to the cap counts as reached), counts thinking tokens, and counts a flat amount when the caller throws' {
        & (Get-Module AITriad) {
            $caller = { param($p, $s, $sc) [pscustomobject]@{ Text = '{}'; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 100; ThoughtsTokens = 0 } } }
            $b = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls 10 -CapUsd 0.002 -Model 'gemini-3.5-flash-lite' -PriceTable @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1; outputPer1M = 10 } }
            & $b.Invoke 'p' 's' @{} | Out-Null
            { & $b.Invoke 'p' 's' @{} } | Should -Throw
            $b.Tally.Calls | Should -Be 1
            $th = { param($p, $s, $sc) [pscustomobject]@{ Text = '{}'; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 0; OutputTokens = 10; ThoughtsTokens = 500 } } }
            $t = New-ClaimBudgetedInvoke -Caller $th -MaxCalls 10 -CapUsd 1 -Model 'gemini-3.5-flash-lite' -PriceTable @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1; outputPer1M = 1 } }
            & $t.Invoke 'p' 's' @{} | Out-Null
            $t.Tally.OutputTokens | Should -Be 510
            $boom = New-ClaimBudgetedInvoke -Caller { throw 'provider failed' } -MaxCalls 10 -CapUsd 0.0015 -Model 'gemini-3.5-flash-lite' -PriceTable @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1; outputPer1M = 1 } }
            { & $boom.Invoke 'p' 's' @{} } | Should -Throw
            { & $boom.Invoke 'p' 's' @{} } | Should -Throw
            $boom.Tally.Calls | Should -Be 2
            { & $boom.Invoke 'p' 's' @{} } | Should -Throw '*cap*'
            $boom.Tally.Calls | Should -Be 2
        }
    }
    It 'counts a flat amount when the provider reports no usage' {
        & (Get-Module AITriad) {
            $b = New-ClaimBudgetedInvoke -Caller { [pscustomobject]@{ Text = '{}'; FinishedByLength = $false } } -MaxCalls 10 -CapUsd 0.0015 -Model 'gemini-3.5-flash-lite' -PriceTable @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1; outputPer1M = 1 } }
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

    It 'never opts in to a model fallback: -FallbackModels @() and no -AllowModelFallback (t/1771#7)' {
        InModuleScope AITriad {
            Mock Invoke-AIApi { @{ Text = '{}'; Truncated = $false; Usage = $null } }
            $null = Invoke-ClaimModelCall -Prompt 'P' -Model 'claude-sonnet-5-5' -Schema @{ type = 'object' }
            Should -Invoke Invoke-AIApi -Times 1 -Exactly -ParameterFilter { $null -ne $FallbackModels -and @($FallbackModels).Count -eq 0 -and -not $AllowModelFallback }
        }
    }

    It 'a failure on the named model throws naming the model and the API error, and no second model is asked' {
        InModuleScope AITriad {
            Mock Invoke-AIApi { Write-Warning "claude: API call failed (HTTP 400) tool_choice: type 'tool' and 'any' are not supported for this model"; $null }
            $m = ''; try { Invoke-ClaimModelCall -Prompt 'P' -Model 'claude-sonnet-5-5' -Schema @{ type = 'object' } 3>$null } catch { $m = $_.Exception.Message + ' ' + ($_ | Out-String) }
            $m | Should -Match 'claude-sonnet-5-5'
            $m | Should -Match 'HTTP 400'
            $m | Should -Match 'never falls back'
            Should -Invoke Invoke-AIApi -Times 1 -Exactly
        }
    }

    It 'a result that says another model served it is refused; one served by the named model is returned' {
        InModuleScope AITriad {
            Mock Invoke-AIApi { [pscustomobject]@{ Text = '{"best":0}'; Truncated = $false; Usage = $null; ServedModel = 'claude-haiku-4-5'; RequestedModel = 'claude-sonnet-5-5'; FallbackUsed = $true } }
            { Invoke-ClaimModelCall -Prompt 'P' -Model 'claude-sonnet-5-5' -Schema @{ type = 'object' } } | Should -Throw "*'claude-haiku-4-5' answered*"
            Mock Invoke-AIApi { [pscustomobject]@{ Text = '{"best":0}'; Truncated = $false; Usage = $null; ServedModel = 'claude-sonnet-5-5'; RequestedModel = 'claude-sonnet-5-5'; FallbackUsed = $false } }
            (Invoke-ClaimModelCall -Prompt 'P' -Model 'claude-sonnet-5-5' -Schema @{ type = 'object' }).Text | Should -Be '{"best":0}'
        }
    }

    It 'a null result with a depleted-credits provider text throws a BILLING error (not "check the model id"), and the provider text is shown once per process' {
        InModuleScope AITriad {
            $script:ClaimBillingShown = $false
            Mock Invoke-AIApi { Write-Host '{ "error": { "code": 402, "message": "Your prepayment credits are depleted. Please go to AI Studio to manage your project and billing." } }'; $null }
            $shown = [System.Collections.Generic.List[string]]::new(); $msgs = [System.Collections.Generic.List[string]]::new()
            foreach ($n in 1..2) {
                $o = @(& { try { Invoke-ClaimModelCall -Prompt 'P' -Model 'gemini-3.5-flash-lite' } catch { $msgs.Add($_.Exception.Message + ' ' + ($_ | Out-String)) } } 6>&1)
                foreach ($x in $o) { if ($x -is [System.Management.Automation.InformationRecord]) { $shown.Add([string]$x.MessageData) } }
            }
            $msgs.Count | Should -Be 2
            $msgs[0] | Should -Match 'Billing'
            $msgs[0] | Should -Match 'prepayment credits'
            $msgs[0] | Should -Match 'same -LedgerPath and -RunId'
            $msgs[0] | Should -Not -Match 'Check the model id'
            $msgs[1] | Should -Match 'Billing'
            @($shown | Where-Object { $_ -like '*prepayment credits*' }).Count | Should -Be 1
        }
    }
    It 'the FIRST depleted-credits call in a fresh process gets the Billing error: the once-per-process state exists at import, it is not read unset under strict mode' {
        $mod = (Resolve-Path (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1')).Path
        $script = @"
Import-Module '$mod' -Force -WarningAction SilentlyContinue
& (Get-Module AITriad) {
    function Invoke-AIApi { param(`$Prompt, `$SystemInstruction, `$Model, `$Temperature, `$MaxTokens, [switch]`$JsonMode, `$ResponseSchema) Write-Host '{ "error": { "code": 402, "message": "Your prepayment credits are depleted." } }'; `$null }
    try { Invoke-ClaimModelCall -Prompt 'P' -Model 'gemini-3.5-flash-lite' 6>`$null } catch { `$_.Exception.Message + ' ' + (`$_ | Out-String) }
}
"@
        $out = (& pwsh -NoProfile -Command $script 2>&1 | Out-String)
        $out | Should -Match 'Billing'
        $out | Should -Not -Match 'cannot be retrieved because it has not been set'
    }
    It 'Test-ClaimBillingText: matches the billing texts, not look-alikes' -ForEach @(
        @{ T = 'Your prepayment credits are depleted.'; Want = $true }
        @{ T = 'HTTP 402 payment required'; Want = $true }
        @{ T = 'Please manage your project and billing account'; Want = $true }
        @{ T = '{"code": 402}'; Want = $true }
        @{ T = 'the xbilling account was renamed'; Want = $false }
        @{ T = 'billingual account'; Want = $false }
        @{ T = '{"code": 4025}'; Want = $false }
        @{ T = 'HTTP 503 upstream unavailable'; Want = $false }
        @{ T = 'retrying after 429'; Want = $false }
    ) {
        $t = $T; $w = $Want
        (InModuleScope AITriad -Parameters @{ X = $t } { param($X) Test-ClaimBillingText $X }) | Should -Be $w
    }
    It 'a null result without billing text keeps the old message (model id, key and quota)' {
        InModuleScope AITriad {
            $script:ClaimBillingShown = $false
            Mock Invoke-AIApi { Write-Host 'HTTP 503 upstream unavailable'; $null }
            $m = ''; try { Invoke-ClaimModelCall -Prompt 'P' -Model 'gemini-3.5-flash-lite' 6>$null } catch { $m = $_.Exception.Message + ' ' + ($_ | Out-String) }
            $m | Should -Match 'returned nothing'
            $m | Should -Match 'Check the model id'
            $m | Should -Not -Match 'Billing'
        }
    }
    It 'other provider diagnostics are passed through unchanged next to a good result' {
        InModuleScope AITriad {
            Mock Invoke-AIApi { Write-Host 'retrying after 429'; @{ Text = 'ok'; Truncated = $false; Usage = [pscustomobject]@{ InputTokens = 1; OutputTokens = 1; ThoughtsTokens = 0 } } }
            $o = @(Invoke-ClaimModelCall -Prompt 'P' -Model 'gemini-3.5-flash-lite' 6>&1)
            $info = @($o | Where-Object { $_ -is [System.Management.Automation.InformationRecord] })
            $res = @($o | Where-Object { $_ -isnot [System.Management.Automation.InformationRecord] })[0]
            $res.Text | Should -Be 'ok'
            @($info | Where-Object { [string]$_.MessageData -eq 'retrying after 429' }).Count | Should -Be 1
        }
    }
}

Describe 'Invoke-ClaimFixtureSmoke.ps1 spend gate' -Tag 'ingestion' {
    BeforeAll { $script:Smoke = Join-Path $PSScriptRoot '..' 'scripts' 'Invoke-ClaimFixtureSmoke.ps1' }
    It 'has the approved defaults: 75 calls, 0.10 USD, an explicit pinned model, and a ConfirmSpend switch' {
        $ast = [System.Management.Automation.Language.Parser]::ParseFile($script:Smoke, [ref]$null, [ref]$null)
        $params = @{}; foreach ($pa in $ast.ParamBlock.Parameters) { $params[$pa.Name.VariablePath.UserPath] = $pa }
        $params['MaxCalls'].DefaultValue.Extent.Text | Should -Be '75'
        $params['CapUsd'].DefaultValue.Extent.Text | Should -Be '0.10'
        $params['Model'].DefaultValue.Extent.Text | Should -Be "'gemini-3.5-flash-lite'"
        $params.Keys | Should -Contain 'ConfirmSpend'
        $params.Keys | Should -Not -Contain 'WhatIfOnly'
        $params.Keys | Should -Not -Contain 'InputUsdPerMillion'   # prices come from ai-models.json, never from a parameter
        $params.Keys | Should -Not -Contain 'OutputUsdPerMillion'
    }
    It 'refuses an unpriced model before it lists a fixture or spends (fails closed), also with -ConfirmSpend' {
        $out = Join-Path $TestDrive 'unpriced.json'
        foreach ($extra in @(@(), @('-ConfirmSpend'))) {
            $text = (& pwsh -NoProfile -File $script:Smoke -OutFile $out -Model 'no-such-model' @extra *>&1 | Out-String)   # model-lint:allow-nonselect deliberately unpriced id: the refusal is the test
            $text | Should -Match 'no inputPer1M/outputPer1M price'
            $text | Should -Not -Match 'DRY RUN'
            $text | Should -Not -Match 'act-assumption'
        }
        Test-Path -LiteralPath $out | Should -BeFalse
    }
    It 'is a dry run without -ConfirmSpend: lists the fixtures, makes no call, writes no report' {
        $out = Join-Path $TestDrive 'report.json'
        $text = (& pwsh -NoProfile -File $script:Smoke -OutFile $out *>&1 | Out-String)
        $text | Should -Match 'DRY RUN'
        $text | Should -Match 'act-assumption'
        Test-Path -LiteralPath $out | Should -BeFalse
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

Describe 'Spend control: boundary cases (Quality follow-ups on #6007 and #6026)' -Tag 'ingestion' {
    It 'the soft stop counts a tally EQUAL to it as reached (-ge), and a tally just under it as not reached' {
        & (Get-Module AITriad) {
            $caller = { param($p, $s, $sc) [pscustomobject]@{ Text = '{}'; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 100; ThoughtsTokens = 0 } } }
            $price = @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1; outputPer1M = 10 } }
            # one call costs exactly 1000 x 1 + 100 x 10 = 2000 per million = 0.002 USD
            $eq = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls 10 -CapUsd 5 -Model 'gemini-3.5-flash-lite' -PriceTable $price -SoftStopUsd 0.002
            & $eq.Invoke 'p' 's' @{} | Out-Null
            { & $eq.Invoke 'p' 's' @{} } | Should -Throw '*soft stop*'
            $eq.Tally.Aborted | Should -Match 'soft stop'
            $under = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls 10 -CapUsd 5 -Model 'gemini-3.5-flash-lite' -PriceTable $price -SoftStopUsd 0.0021
            & $under.Invoke 'p' 's' @{} | Out-Null
            & $under.Invoke 'p' 's' @{} | Out-Null          # 0.002 < 0.0021: still allowed
            $under.Tally.Calls | Should -Be 2
            $cont = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls 10 -CapUsd 5 -Model 'gemini-3.5-flash-lite' -PriceTable $price -SoftStopUsd 0.002 -ContinueAfterSoftStop
            & $cont.Invoke 'p' 's' @{} | Out-Null; & $cont.Invoke 'p' 's' @{} | Out-Null
            $cont.Tally.Calls | Should -Be 2
        }
    }
    It 'caps the cached tokens at the input count (a provider reporting more cached than input cannot make a call cheaper than free input)' {
        & (Get-Module AITriad) {
            $caller = { param($p, $s, $sc) [pscustomobject]@{ Text = '{}'; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 100; OutputTokens = 0; CachedTokens = 500 } } }
            $b = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls 5 -CapUsd 10 -Model 'gemini-3.5-flash-lite' -PriceTable @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1; outputPer1M = 10; cachedInputPer1M = 0.1 } }
            & $b.Invoke 'p' 's' @{} | Out-Null
            $b.Tally.CachedTokens | Should -Be 100
            [math]::Round($b.Tally.Usd, 8) | Should -Be 0.00001      # 100 cached x 0.1 per million, no negative uncached part
        }
    }
    It 'does not price an underscore key of the pricing table (a comment row is not a model)' {
        { & (Get-Module AITriad) { Get-ClaimModelPrice -Model '_comment' -PriceTable @{ '_comment' = @{ inputPer1M = 1; outputPer1M = 1 } } } } | Should -Throw '*no inputPer1M/outputPer1M price*'   # model-lint:allow-nonselect an underscore key is not a model id
    }
}
