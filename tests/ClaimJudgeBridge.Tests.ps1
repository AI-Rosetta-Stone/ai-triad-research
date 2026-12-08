# Tag: ingestion (t/1460)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The bridge to the claim judge CLI (t/1460, t/1412 step F): Export-ClaimJudgeItems writes the seeded sample in the CLI's items shape; Import-ClaimJudgeVerdicts
    writes claim.judge and status, the audit with its Wilson lower bound, the CLI's cost on the ledger once, and reports a document that needs the full-judge fallback.
    No model is called: verdict files are written by the test.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:M([scriptblock]$Block, [object[]]$Args2 = @()) { & (Get-Module AITriad) $Block @Args2 }
    # A hand-built run: 30 claims of one type and attribution (so one stratum with k = ceil(3.0) = 3), claim 30 with an unplaced span.
    function script:NewRun([string]$Root, [double]$Rate, [switch]$AllPlaced) {
        $d = Join-Path $Root 'doc-a'; $r = Join-Path $d 'runs/run-1'; New-Item -ItemType Directory -Force -Path $r | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $d 'current.json'), '{"run_id":"run-1"}')
        $sents = 1..30 | ForEach-Object { "Sentence number $_ says that item $_ matters." }; $canon = $sents -join ' '
        [System.IO.File]::WriteAllText((Join-Path $r 'canonical.txt'), $canon)
        $pos = 0; $claims = [System.Collections.Generic.List[object]]::new()
        for ($i = 1; $i -le 30; $i++) {
            $s = $sents[$i - 1]; $start = $pos; $end = $pos + $s.Length; $pos = $end + 1
            $ev = if ($i -eq 30 -and -not $AllPlaced) { @(@{ segment_id = 's30'; start = $null; end = $null; text_sha256 = $null }) } else { @(@{ segment_id = "s$i"; start = $start; end = $end; text_sha256 = 'x' }) }
            $claims.Add(@{ claim_id = ("doc-a@s{0}#0" -f $i); doc_id = 'doc-a'; proposition = "Item $i matters."; evidence = $ev; type = 'empirical'; attribution = 'document'; status = 'unjudged'; judge = $null
                provenance = @{ run_id = 'run-1'; window_id = "w$([int][Math]::Ceiling($i / 10))" } })
        }
        [System.IO.File]::WriteAllText((Join-Path $r 'claims.jsonl'), ((($claims | ForEach-Object { $_ | ConvertTo-Json -Compress -Depth 8 }) -join "`n") + "`n"))
        $plan = script:M { param($cl, $rate) Get-ClaimJudgeSample -Records @($cl | ForEach-Object { [pscustomobject]$_ }) -RunId 'run-1' -JudgeRate $rate -Genre 'unknown' } @($claims, $Rate)
        $m = @{ run_id = 'run-1'; doc_id = 'doc-a'; judge_rate = $Rate; audit = $null; enrich_current = @{}; judge_plan = @{ seed = $plan.Seed; sampled = @($plan.Sampled).Count } }
        [System.IO.File]::WriteAllText((Join-Path $r 'manifest.json'), ($m | ConvertTo-Json -Depth 8))
        $r
    }
    function script:Export([string]$Out, [switch]$Remaining) {
        script:M { param($Root, $Out, $Rem) Export-ClaimJudgeItems -Documents @([pscustomobject]@{ doc_id = 'doc-a'; run_id = 'run-1' }) -StoreRoot $Root -OutFile $Out -Remaining:$Rem -WarningAction SilentlyContinue 3>$null } @($script:Root, $Out, [bool]$Remaining)
    }
    function script:WriteVerdicts([string]$Dir, [string[]]$Ids, [string]$Verdict = 'accept', [string[]]$Absent = @(), [string[]]$FailIds = @()) {
        New-Item -ItemType Directory -Force -Path $Dir | Out-Null
        $v = [ordered]@{}; $dt = [ordered]@{}
        foreach ($id in $Ids) {
            if ($Absent -contains $id) { $dt[$id] = @{ verdict = 'error'; reason = 'x' }; continue }
            $vv = if ($FailIds -contains $id) { 'fail' } else { $Verdict }
            $v[$id] = $vv; $dt[$id] = if ($vv -eq 'fail') { @{ verdict = 'fail'; label = 'unsupported'; reason = 'r'; cached = $false } } else { @{ verdict = 'accept'; cached = $false } }
        }
        [System.IO.File]::WriteAllText((Join-Path $Dir 'verdicts.json'), ($v | ConvertTo-Json)); [System.IO.File]::WriteAllText((Join-Path $Dir 'verdicts-detail.json'), ($dt | ConvertTo-Json -Depth 5))
    }
    function script:Import([string]$Dir, [double]$Cost = 0.5, [double]$Cap = 5) {
        script:M { param($Root, $Dir, $Cost, $Cap, $Led) Import-ClaimJudgeVerdicts -Documents @([pscustomobject]@{ doc_id = 'doc-a'; run_id = 'run-1' }) -StoreRoot $Root -VerdictsFile (Join-Path $Dir 'verdicts.json') -DetailFile (Join-Path $Dir 'verdicts-detail.json') `
                -JudgeModel 'gemini-3.1-pro-preview' -JudgePromptSha256 ('a' * 64) -CostUsd $Cost -LedgerPath $Led -RunId 'run-1' -CapUsd $Cap -CapCalls 100 -WarningAction SilentlyContinue 3>$null } @($script:Root, $Dir, $Cost, $Cap, (Join-Path $script:Root 'ledger/ledger.jsonl'))
    }
    function script:Claims { @([System.IO.File]::ReadAllLines((Join-Path $script:RunDir 'claims.jsonl')) | ForEach-Object { $_ | ConvertFrom-Json }) }
}

Describe 'Claim judge bridge' -Tag 'ingestion' {
    BeforeEach { $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $script:RunDir = script:NewRun $script:Root 0.10 }

    It 'exports only the seeded sample, in the CLI shape: no expected field, evidence text from canonical.txt, an unplaced span skipped' {
        $res = script:Export (Join-Path $script:Root 'out/items.json')
        $res.Items | Should -Be 3
        $f = Get-Content -Raw $res.File | ConvertFrom-Json
        @($f.mutations).Count | Should -Be 0
        @($f.paraphrases).Count | Should -Be 3
        $i = $f.paraphrases[0]
        $n = [int]([regex]::Match($i.id, '#|s(\d+)#').Groups[1].Value)
        $i.claim | Should -Be "Item $n matters."
        $i.evidence[0].text | Should -Be "Sentence number $n says that item $n matters."
        $i.window | Should -Match '^w[123]$'
        $i.PSObject.Properties['expected'] | Should -BeNullOrEmpty
        # the same draw twice
        (script:Export (Join-Path $script:Root 'out/items2.json')).Items | Should -Be 3
        (Get-Content -Raw (Join-Path $script:Root 'out/items2.json')) | Should -Be (Get-Content -Raw $res.File)
    }

    It 'a sample of 3 accepts cannot pass the audit (Wilson lower 0.44): the document needs the full judge, and the fallback recomputes the audit over all 30' {
        $e = script:Export (Join-Path $script:Root 'out/items.json')
        $ids = @((Get-Content -Raw $e.File | ConvertFrom-Json).paraphrases.id)
        script:WriteVerdicts (Join-Path $script:Root 'v1') $ids
        $r1 = script:Import (Join-Path $script:Root 'v1')
        $r1.Documents[0].audit.n | Should -Be 3; $r1.Documents[0].audit.accepted | Should -Be 3; $r1.Documents[0].audit.passed | Should -BeFalse
        $r1.Documents[0].audit.wilson_lower | Should -BeGreaterThan 0.43; $r1.Documents[0].audit.wilson_lower | Should -BeLessThan 0.45
        @($r1.NeedsFullJudge) | Should -Be @('doc-a')
        @(script:Claims | Where-Object { $_.status -eq 'accepted' }).Count | Should -Be 3
        @(script:Claims | Where-Object { $_.judge -and $_.judge.sampled }).Count | Should -Be 3
        # the fallback: everything else with offsets (29 claims minus the 3 judged = 26; claim 30 is skipped)
        $e2 = script:Export (Join-Path $script:Root 'out/rest.json') -Remaining
        $e2.Items | Should -Be 26; $e2.Skipped | Should -Be 1
        $ids2 = @((Get-Content -Raw $e2.File | ConvertFrom-Json).paraphrases.id)
        script:WriteVerdicts (Join-Path $script:Root 'v2') $ids2
        $r2 = script:Import (Join-Path $script:Root 'v2')
        $r2.Documents[0].audit.n | Should -Be 29; $r2.Documents[0].audit.accepted | Should -Be 29
        $r2.Documents[0].audit.passed | Should -BeTrue
        @($r2.NeedsFullJudge).Count | Should -Be 0
        @(script:Claims | Where-Object { $_.judge -and -not $_.judge.sampled }).Count | Should -Be 26
        (script:Claims | Where-Object claim_id -eq 'doc-a@s30#0').status | Should -Be 'unjudged'
        (Get-Content -Raw (Join-Path $script:RunDir 'manifest.json') | ConvertFrom-Json).audit.passed | Should -BeTrue
    }

    It 'audit gate: 28 of 30 accepted (Wilson lower 0.787) fails at 0.80 and, with every claim judged, is NOT sent to the full judge; 29 of 30 (0.833) passes' {
        foreach ($case in @(@{ Fails = 2; Passed = $false }, @{ Fails = 1; Passed = $true })) {
            $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $script:RunDir = script:NewRun $script:Root 0.10 -AllPlaced
            $e1 = script:Export (Join-Path $script:Root 'out/items.json'); $ids1 = @((Get-Content -Raw $e1.File | ConvertFrom-Json).paraphrases.id)
            script:WriteVerdicts (Join-Path $script:Root 'v1') $ids1
            [void](script:Import (Join-Path $script:Root 'v1'))
            $e2 = script:Export (Join-Path $script:Root 'out/rest.json') -Remaining; $ids2 = @((Get-Content -Raw $e2.File | ConvertFrom-Json).paraphrases.id)
            $e2.Items | Should -Be 27
            script:WriteVerdicts (Join-Path $script:Root 'v2') $ids2 'accept' @() @($ids2 | Select-Object -First $case.Fails)
            $r = script:Import (Join-Path $script:Root 'v2')
            $r.Documents[0].audit.n | Should -Be 30
            $r.Documents[0].audit.accepted | Should -Be (30 - $case.Fails)
            $r.Documents[0].audit.passed | Should -Be $case.Passed
            @($r.NeedsFullJudge).Count | Should -Be 0 -Because 'every claim is already judged; a full judge would judge nothing new'
            @(script:Claims | Where-Object { $_.status -eq 'rejected' }).Count | Should -Be $case.Fails
        }
    }

    It 'Export refuses when the redrawn sample size differs from the one the run recorded' {
        $m = Join-Path $script:RunDir 'manifest.json'
        $j = Get-Content -Raw $m | ConvertFrom-Json -AsHashtable; $j['judge_plan']['sampled'] = 99
        [System.IO.File]::WriteAllText($m, ($j | ConvertTo-Json -Depth 8))
        { script:Export (Join-Path $script:Root 'out/items.json') } | Should -Throw '*manifest recorded 99*'
        Test-Path (Join-Path $script:Root 'out/items.json') | Should -BeFalse
    }

    It 'a fail verdict sets status rejected and keeps the label as reason_code; an item the judge errored on stays unjudged' {
        $e = script:Export (Join-Path $script:Root 'out/items.json'); $ids = @((Get-Content -Raw $e.File | ConvertFrom-Json).paraphrases.id)
        script:WriteVerdicts (Join-Path $script:Root 'v') $ids 'fail' @($ids[2])
        $r = script:Import (Join-Path $script:Root 'v')
        $c = script:Claims
        ($c | Where-Object claim_id -eq $ids[0]).status | Should -Be 'rejected'
        ($c | Where-Object claim_id -eq $ids[0]).judge.reason_code | Should -Be 'unsupported'
        ($c | Where-Object claim_id -eq $ids[0]).judge.judge_config_sha256 | Should -Match '^[0-9a-f]{64}$'
        ($c | Where-Object claim_id -eq $ids[2]).status | Should -Be 'unjudged'
        ($c | Where-Object claim_id -eq $ids[2]).judge | Should -BeNullOrEmpty
        $r.Documents[0].audit.n | Should -Be 2; $r.Documents[0].audit.accepted | Should -Be 0
    }

    It 'records the CLI cost on the ledger once, even if the same files are imported twice, and reports a spend over the cap' {
        $e = script:Export (Join-Path $script:Root 'out/items.json'); $ids = @((Get-Content -Raw $e.File | ConvertFrom-Json).paraphrases.id)
        script:WriteVerdicts (Join-Path $script:Root 'v') $ids
        (script:Import (Join-Path $script:Root 'v') 0.5 5).SpendUsd | Should -Be 0.5
        $again = script:Import (Join-Path $script:Root 'v') 0.5 5
        $again.SpendUsd | Should -Be 0.5
        $again.CapExceeded | Should -BeFalse
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $script:RunDir = script:NewRun $script:Root 0.10
        $e = script:Export (Join-Path $script:Root 'out/items.json'); script:WriteVerdicts (Join-Path $script:Root 'v') @((Get-Content -Raw $e.File | ConvertFrom-Json).paraphrases.id)
        (script:Import (Join-Path $script:Root 'v') 9 5).CapExceeded | Should -BeTrue
    }

    It 'takes the cost from the CLI cost.json, and refuses one with unpriced calls or both/neither cost inputs' {
        $e = script:Export (Join-Path $script:Root 'out/items.json'); script:WriteVerdicts (Join-Path $script:Root 'v') @((Get-Content -Raw $e.File | ConvertFrom-Json).paraphrases.id)
        $v = Join-Path $script:Root 'v'
        $imp = { param($extra) script:M { param($Root, $Dir, $Led, $Extra) Import-ClaimJudgeVerdicts -Documents @([pscustomobject]@{ doc_id = 'doc-a'; run_id = 'run-1' }) -StoreRoot $Root -VerdictsFile (Join-Path $Dir 'verdicts.json') -DetailFile (Join-Path $Dir 'verdicts-detail.json') `
                -JudgeModel 'gemini-3.1-pro-preview' -JudgePromptSha256 ('a' * 64) -LedgerPath $Led -RunId 'run-1' -CapUsd 5 -CapCalls 100 @Extra -WarningAction SilentlyContinue 3>$null } @($script:Root, $v, (Join-Path $script:Root 'ledger/ledger.jsonl'), $extra) }
        [System.IO.File]::WriteAllText((Join-Path $v 'cost.json'), '{"usd":0.75,"unpriced_calls":0,"priced_calls":2}')
        (& $imp @{ CostFile = (Join-Path $v 'cost.json') }).SpendUsd | Should -Be 0.75
        [System.IO.File]::WriteAllText((Join-Path $v 'cost.json'), '{"usd":0.75,"unpriced_calls":1}')
        { & $imp @{ CostFile = (Join-Path $v 'cost.json') } } | Should -Throw '*unpriced*'
        { & $imp @{} } | Should -Throw '*exactly one*'
        { & $imp @{ CostFile = (Join-Path $v 'cost.json'); CostUsd = 1 } } | Should -Throw '*exactly one*'
    }

    It 'judge_rate 1.0 exports every claim with offsets and leaves audit null' {
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $script:RunDir = script:NewRun $script:Root 1.0
        $e = script:Export (Join-Path $script:Root 'out/items.json'); $e.Items | Should -Be 29
        script:WriteVerdicts (Join-Path $script:Root 'v') @((Get-Content -Raw $e.File | ConvertFrom-Json).paraphrases.id)
        $r = script:Import (Join-Path $script:Root 'v')
        $r.Documents[0].audit | Should -BeNullOrEmpty
        @($r.NeedsFullJudge).Count | Should -Be 0
        (Get-Content -Raw (Join-Path $script:RunDir 'manifest.json') | ConvertFrom-Json).audit | Should -BeNullOrEmpty
    }

    It 'a zero-claim document (checks passed, no claims) imports without throwing and stays an empty claims.jsonl (t/1271: batch 1 halted on it)' {
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $script:RunDir = script:NewRun $script:Root 1.0
        [System.IO.File]::WriteAllText((Join-Path $script:RunDir 'claims.jsonl'), '')
        $plan = script:M { Get-ClaimJudgeSample -Records @() -RunId 'run-1' -JudgeRate 1.0 -Genre 'unknown' }
        $mp = Join-Path $script:RunDir 'manifest.json'; $m = Get-Content -Raw $mp | ConvertFrom-Json -AsHashtable
        $m['judge_plan'] = @{ seed = $plan.Seed; sampled = 0 }; [System.IO.File]::WriteAllText($mp, ($m | ConvertTo-Json -Depth 8))
        script:WriteVerdicts (Join-Path $script:Root 'v') @()
        { script:Import (Join-Path $script:Root 'v') } | Should -Not -Throw
        (Get-Item (Join-Path $script:RunDir 'claims.jsonl')).Length | Should -Be 0
    }

    It 'Wilson lower bound matches known values' {
        (script:M { Get-ClaimWilsonLower -Accepted 3 -N 3 }) | Should -BeGreaterThan 0.438 
        (script:M { Get-ClaimWilsonLower -Accepted 29 -N 29 }) | Should -BeGreaterThan 0.88
        (script:M { Get-ClaimWilsonLower -Accepted 0 -N 0 }) | Should -Be 0
        (script:M { Get-ClaimWilsonLower -Accepted 8 -N 10 }) | Should -BeLessThan 0.5
    }
}
