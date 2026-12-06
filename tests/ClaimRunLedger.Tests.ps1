# Tag: ingestion (t/1434)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The spend ledger, hard cap and resume (t/1434, t/1412 step C): the cap stops mid-run, a resume continues without a duplicate charge,
    pins refuse an alias, and the judge sample is seeded, stratified and reproducible. A mock caller and a mock price table: $0.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:M([scriptblock]$Block, [object[]]$Args2 = @()) { & (Get-Module AITriad) $Block @Args2 }
    # 1,000,000 input tokens at $1.00/M = $1.00 per call.
    $script:Price = @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1.0; outputPer1M = 1.0 } }
    $script:Called = [System.Collections.Generic.List[string]]::new()
    function script:Caller { { param($Prompt, $System, $Schema) $script:Called.Add($Prompt); [pscustomobject]@{ Text = '{}'; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1000000; OutputTokens = 0 } } } }
    # Runs windows w1..wN of doc-a through a ledger; returns how many were charged this call and the halt reason.
    function script:RunWindows([string]$Path, [int]$N, [double]$CapUsd) {
        script:M {
            param($Path, $N, $CapUsd, $Price, $Caller)
            $led = New-ClaimLedger -Path $Path -RunId 'run-1' -CapUsd $CapUsd -CapCalls 100
            $inv = New-ClaimLedgerInvoke -Ledger $led -Caller $Caller -Model 'gemini-3.5-flash-lite' -PriceTable $Price
            $ran = 0; $skipped = 0; $halt = ''
            foreach ($i in 1..$N) {
                $w = "w$i"
                if (Get-ClaimWindowCheckpoint -Ledger $led -DocId 'doc-a' -WindowId $w) { $skipped++; continue }
                $inv.Context.doc_id = 'doc-a'; $inv.Context.window_id = $w
                try { [void](& $inv.Invoke "prompt-$w" 'sys' $null) } catch { $halt = $led.Halted; break }
                Save-ClaimWindowCheckpoint -Ledger $led -DocId 'doc-a' -WindowId $w -Result @{ window = $w; claims = @() }
                $ran++
            }
            [pscustomobject]@{ Ran = $ran; Skipped = $skipped; Halt = $halt; Spent = $led.Spent; Calls = $led.Calls }
        } @($Path, $N, $CapUsd, $script:Price, (script:Caller))
    }
}

Describe 'the ledger and its hard cap' -Tag 'ingestion' {
    BeforeEach { $script:Led = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')) 'ledger.jsonl'; $script:Called.Clear() }
    It 'stops mid-run at the cap, once the cap is reached, and persisted every charge' {
        $r = script:RunWindows $script:Led 10 3.0
        $r.Ran | Should -Be 3
        $r.Halt | Should -Match 'cap'
        $script:Called.Count | Should -Be 3         # the cap (3.0) was reached by the third call; the fourth is never sent
        $r.Spent | Should -Be 3
        @([System.IO.File]::ReadAllLines($script:Led) | Where-Object { ($_ | ConvertFrom-Json).kind -eq 'call' }).Count | Should -Be 3
    }
    It 'resumes without a duplicate charge: done windows are skipped and their calls are not repeated' {
        script:RunWindows $script:Led 10 3.0 | Out-Null
        $script:Called.Clear()
        $r = script:RunWindows $script:Led 5 5.0    # a larger cap for the rest; $3 already spent, $2 left
        $r.Skipped | Should -Be 3
        $r.Ran | Should -Be 2
        $script:Called | Should -Be @('prompt-w4', 'prompt-w5')
        $r.Spent | Should -Be 5
        $r.Calls | Should -Be 5
    }
    It 'enforces the cap on the REMAINING budget after a resume' {
        script:RunWindows $script:Led 10 3.0 | Out-Null
        $r = script:RunWindows $script:Led 10 4.0    # $3 spent: one more call reaches 4.0, then the cap stops it
        $r.Ran | Should -Be 1
        $r.Halt | Should -Match 'cap'
        $r.Spent | Should -Be 4
    }
    It 'refuses every call when the persisted spend already reached the cap' {
        script:RunWindows $script:Led 10 3.0 | Out-Null
        $script:Called.Clear()
        $r = script:RunWindows $script:Led 10 3.0
        $r.Ran | Should -Be 0
        $script:Called.Count | Should -Be 0
    }
    It 'records a failed call (the provider may have charged) and counts it against the cap' {
        $r = script:M {
            param($Path, $Price)
            $led = New-ClaimLedger -Path $Path -RunId 'run-1' -CapUsd 1.0 -CapCalls 10
            $inv = New-ClaimLedgerInvoke -Ledger $led -Caller { throw 'boom' } -Model 'gemini-3.5-flash-lite' -PriceTable $Price
            try { [void](& $inv.Invoke 'p' 's' $null) } catch { }
            $led.Spent
        } @($script:Led, $script:Price)
        $r | Should -BeGreaterThan 0
    }
    It 'returns $true for a new call id and $false for a repeat' {
        $r = script:M { param($p) $l = New-ClaimLedger -Path $p -RunId 'r' -CapUsd 5 -CapCalls 5; "$(Add-ClaimLedgerCall -Ledger $l -CallId 'x' -Usd 1) $(Add-ClaimLedgerCall -Ledger $l -CallId 'x' -Usd 1)" } @($script:Led)
        $r | Should -Be 'True False'
    }
    It 'marks a ledger opened from an existing file as Resumed, and a new one as not' {
        $fresh = script:M { param($p) (New-ClaimLedger -Path $p -RunId 'r' -CapUsd 5 -CapCalls 5).Resumed } @($script:Led)
        $fresh | Should -BeFalse
        script:RunWindows $script:Led 1 5.0 | Out-Null
        $again = script:M { param($p) (New-ClaimLedger -Path $p -RunId 'r' -CapUsd 5 -CapCalls 5).Resumed } @($script:Led)
        $again | Should -BeTrue
    }
    It 'does not double count a call id' {
        $n = script:M { param($p) $l = New-ClaimLedger -Path $p -RunId 'r' -CapUsd 5 -CapCalls 5; [void](Add-ClaimLedgerCall -Ledger $l -CallId 'x' -Usd 1); $again = Add-ClaimLedgerCall -Ledger $l -CallId 'x' -Usd 1; "$again $($l.Spent)" } @($script:Led)
        $n | Should -Be 'False 1'
    }
    It 'refuses a damaged ledger line instead of understating the spend' {
        New-Item -ItemType Directory -Force -Path (Split-Path $script:Led -Parent) | Out-Null
        [System.IO.File]::WriteAllText($script:Led, "{not json`n")
        { script:M { param($p) New-ClaimLedger -Path $p -RunId 'r' -CapUsd 5 -CapCalls 5 } @($script:Led) } | Should -Throw -ExpectedMessage '*does not parse*'
    }
    It 'refuses to resume a done window whose result file is missing' {
        script:RunWindows $script:Led 2 5.0 | Out-Null
        Remove-Item (Join-Path (Split-Path $script:Led -Parent) 'windows') -Recurse -Force
        { script:RunWindows $script:Led 2 5.0 } | Should -Throw -ExpectedMessage '*marked done*'
    }
    It 'needs a positive cap' {
        { script:M { param($p) New-ClaimLedger -Path $p -RunId 'r' -CapUsd 0 -CapCalls 5 } @($script:Led) } | Should -Throw
    }
}

Describe 'Assert-ClaimModelPinned' -Tag 'ingestion' {
    It 'refuses <Id>' -ForEach @(@{ Id = 'gemini-flash-lite-latest' }, @{ Id = 'Gemini-Pro-LATEST' }, @{ Id = '' }, @{ Id = 'no-such-model-xyz' }) {
        { script:M { param($m) Assert-ClaimModelPinned -Model $m } @($Id) } | Should -Throw
    }
    It 'refuses an alias even when the registry knows the id (the check must not depend on the registry)' {
        Mock Test-AIModelId { $true } -ModuleName AITriad
        { script:M { Assert-ClaimModelPinned -Model 'some-model-latest' } } | Should -Throw -ExpectedMessage '*alias*'  # model-lint:allow-nonselect an alias is the invalid input under test
        { script:M { Assert-ClaimModelPinned -Model '' } } | Should -Throw
    }
    It 'accepts a registered concrete id' {
        { script:M { Assert-ClaimModelPinned -Model 'gemini-3.5-flash-lite' } } | Should -Not -Throw
    }
}

Describe 'Get-ClaimJudgeSample' -Tag 'ingestion' {
    BeforeAll {
        function script:Recs {
            $a = 1..100 | ForEach-Object { [pscustomobject]@{ claim_id = "d@$_-$($_ + 1)#0"; type = $(if ($_ % 2) { 'empirical' } else { 'normative' }); attribution = 'document' } }
            $b = 1..5 | ForEach-Object { [pscustomobject]@{ claim_id = "d@s$_#0"; type = 'strategic'; attribution = 'reported_neutral' } }
            @($a) + @($b)
        }
    }
    It 'judges every claim at rate 1.0' {
        $s = script:M { param($r) Get-ClaimJudgeSample -Records $r -RunId 'run-1' -JudgeRate 1.0 } @(, @(script:Recs))
        @($s.Sampled).Count | Should -Be 105
    }
    It 'at 0.10 takes ceil(10%) of a stratum of 10 or more and all of a smaller stratum' {
        $s = script:M { param($r) Get-ClaimJudgeSample -Records $r -RunId 'run-1' -JudgeRate 0.10 } @(, @(script:Recs))
        @($s.Sampled).Count | Should -Be (5 + 5 + 5)      # 50 empirical -> 5, 50 normative -> 5, the 5-claim stratum in full
        $s.Strata['unknown|strategic|reported_neutral'].k | Should -Be 5
        $s.Strata['unknown|empirical|document'].k | Should -Be 5
    }
    It 'is reproducible for a run id and differs for another, with the seed recorded' {
        $a = script:M { param($r) Get-ClaimJudgeSample -Records $r -RunId 'run-1' -JudgeRate 0.10 } @(, @(script:Recs))
        $b = script:M { param($r) Get-ClaimJudgeSample -Records $r -RunId 'run-1' -JudgeRate 0.10 } @(, @(script:Recs))
        $c = script:M { param($r) Get-ClaimJudgeSample -Records $r -RunId 'run-2' -JudgeRate 0.10 } @(, @(script:Recs))
        $a.Sampled | Should -Be $b.Sampled
        $a.Seed | Should -Be $b.Seed
        ($a.Sampled -join ',') | Should -Not -Be ($c.Sampled -join ',')
        $a.Seed | Should -Match '^\d+$'
    }
    It 'refuses a rate other than 0.10 or 1.0' {
        { script:M { param($r) Get-ClaimJudgeSample -Records $r -RunId 'r' -JudgeRate 0.5 } @(, @()) } | Should -Throw -ExpectedMessage '*D-40*'
    }
}
