# Tag: ingestion (t/1452)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The v2 document run end to end on a mock model at $0 (t/1452, t/1412 step D): ids and spans, calls and windows files, the manifest,
    current.json only for a passed run, a cap halt that writes a failed run and a resume that does not pay for a finished window twice.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:M([scriptblock]$Block, [object[]]$Args2 = @()) { & (Get-Module AITriad) $Block @Args2 }
    $script:Price = @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1.0; outputPer1M = 1.0 } }   # 1M input tokens = $1 per call in these tests
    # The mock extractor: cites the first segment id it sees in the prompt ('[s7] text') and says something plain about it.
    $script:Seen = [System.Collections.Generic.List[string]]::new()
    $script:Mock = {
        param($Prompt, $System, $Schema)
        $script:Seen.Add([string]$Prompt)
        $m = [regex]::Match([string]$Prompt, '(?m)^\[(s\d+)\] (?!\(context\))')   # the first OWNED segment line
        $id = if ($m.Success) { $m.Groups[1].Value } else { 's1' }
        [pscustomobject]@{ Text = (@{ claims = @(@{ p = "The report says item $id matters."; e = @($id); t = 'emp' }) } | ConvertTo-Json -Depth 5 -Compress); FinishedByLength = $false
            Usage = [pscustomobject]@{ InputTokens = 1000000; OutputTokens = 10; ThoughtsTokens = 0; CachedTokens = 0 } }
    }
    function script:NewSources([string]$Root, [string]$Doc = 'doc-a') {
        $d = Join-Path $Root $Doc; New-Item -ItemType Directory -Force -Path $d | Out-Null
        $body = (1..8 | ForEach-Object { "Paragraph $_ explains one distinct point about the policy and its effects on firms." }) -join "`n`n"
        [System.IO.File]::WriteAllText((Join-Path $d 'snapshot.md'), "<!--`n  AI Triad Research Project - Document Snapshot`n  Title      : A Report`n  Source     : `n  Type       : pdf`n  Captured   : 2026-12-01`n-->`n`n# A Report`n`n---`n$body`n")
        [System.IO.File]::WriteAllText((Join-Path $d 'metadata.json'), '{"title":"A Report","source_type":"pdf"}')
    }
    function script:Run([hashtable]$P) {
        script:M { param($P) Invoke-ClaimDocumentRun @P -WarningAction SilentlyContinue 6>$null } @($P)
    }
}

Describe 'Invoke-ClaimDocumentRun' -Tag 'ingestion' {
    BeforeEach {
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $script:Src = Join-Path $script:Root 'sources'; $script:Store = Join-Path $script:Root 'claims-v2'
        script:NewSources $script:Src; $script:Seen.Clear()
        $script:NewLedger = { param($cap) script:M { param($p, $cap) New-ClaimLedger -Path $p -RunId 'run-1' -CapUsd $cap -CapCalls 500 } @((Join-Path $script:Root 'ledger/ledger.jsonl'), $cap) }
        $script:MakeArgs = { param($led, $extra) $h = @{ DocId = 'doc-a'; StoreRoot = $script:Store; Ledger = $led; Caller = $script:Mock; Model = 'gemini-3.5-flash-lite'; JudgeRate = 0.10; SourcesDir = $script:Src
            WindowTokens = 40; PriceTable = $script:Price; ArchiveRoot = (Join-Path $script:Root 'archive'); RunId = '20261206T120000Z-aaaaaa' }; foreach ($k in $extra.Keys) { $h[$k] = $extra[$k] }; $h }
    }
    It 'writes a passed run: v2 claim ids on placed spans, calls and windows files, the manifest, and moves current.json' {
        $led = & $script:NewLedger 1000
        $r = script:Run (& $script:MakeArgs $led @{})
        $r.Manifest.checks.passed | Should -BeTrue
        $r.Manifest.checks.traceable_rate | Should -Be 1
        $r.Manifest.judge_rate | Should -Be 0.1
        $r.Manifest.spec_version | Should -Be 'r5.2'
        $d = Join-Path $script:Store 'doc-a'
        ([System.IO.File]::ReadAllText((Join-Path $d 'current.json')) | ConvertFrom-Json).run_id | Should -Be '20261206T120000Z-aaaaaa'
        $run = Join-Path $d 'runs/20261206T120000Z-aaaaaa'
        $claims = @([System.IO.File]::ReadAllLines((Join-Path $run 'claims.jsonl')) | ForEach-Object { $_ | ConvertFrom-Json })
        $claims.Count | Should -BeGreaterThan 1
        $claims[0].claim_id | Should -Match '^doc-a@\d+-\d+#0$'
        $claims[0].evidence[0].start | Should -BeLessThan $claims[0].evidence[0].end
        $claims[0].type | Should -Be 'empirical'; $claims[0].status | Should -Be 'unjudged'
        $calls = @([System.IO.File]::ReadAllLines((Join-Path $run 'calls.jsonl')) | ForEach-Object { $_ | ConvertFrom-Json })
        $calls.Count | Should -Be $script:Seen.Count
        $calls[0].purpose | Should -Be 'extract'; $calls[0].call_id | Should -Be '20261206T120000Z-aaaaaa:c1'
        $calls[0].response_text | Should -Match 'claims'
        $wins = @([System.IO.File]::ReadAllLines((Join-Path $run 'windows.jsonl')) | ForEach-Object { $_ | ConvertFrom-Json })
        $wins.Count | Should -Be $r.Windows.Count
        ($wins | Measure-Object -Property calls -Sum).Sum | Should -Be $calls.Count
        ([System.IO.File]::ReadAllText((Join-Path $run 'canonical.txt'))) | Should -BeExactly (script:M { param($p) (Get-ClaimSegmentStoreForDoc -DocId 'doc-a' -SourcesDir $p).canonical_text } @($script:Src))
    }
    It 'a cap halt mid-document writes a FAILED run, leaves current.json absent, and checkpoints the finished windows' {
        $led = & $script:NewLedger 3          # $1 per call: the third call reaches the cap
        $r = script:Run (& $script:MakeArgs $led @{})
        $r.Halted | Should -Match 'cap'
        $r.Manifest.checks.passed | Should -BeFalse
        Test-Path (Join-Path $script:Store 'doc-a/current.json') | Should -BeFalse
        Test-Path (Join-Path $script:Store 'doc-a/runs/20261206T120000Z-aaaaaa/manifest.json') | Should -BeTrue
        $r.Manifest.faults -join ' ' | Should -Match 'cap'
        $script:Seen.Count | Should -Be 3
    }
    It 'a resume with the same ledger skips the finished windows: no duplicate charge, the same prompts are not sent again' {
        $led = & $script:NewLedger 3
        script:Run (& $script:MakeArgs $led @{}) | Out-Null
        $firstPrompts = @($script:Seen)
        $script:Seen.Clear()
        $led2 = & $script:NewLedger 1000      # same ledger file, a larger cap
        $r = script:Run (& $script:MakeArgs $led2 @{ RunId = '20261206T130000Z-bbbbbb' })
        $r.Resumed | Should -BeGreaterThan 0
        $r.Manifest.checks.passed | Should -BeTrue
        @($script:Seen | Where-Object { $_ -in $firstPrompts }).Count | Should -Be 0
        ([System.IO.File]::ReadAllText((Join-Path $script:Store 'doc-a/current.json')) | ConvertFrom-Json).run_id | Should -Be '20261206T130000Z-bbbbbb'
        $r.Manifest.spend.calls | Should -Be ($firstPrompts.Count + $script:Seen.Count)
    }
    It 'refuses an alias model id before any call' {
        $led = & $script:NewLedger 1000
        { script:Run (& $script:MakeArgs $led @{ Model = 'gemini-flash-lite-latest' }) } | Should -Throw
        $script:Seen.Count | Should -Be 0
    }
    It 'refuses a document id that would break a claim id' {
        $led = & $script:NewLedger 1000
        { script:Run (& $script:MakeArgs $led @{ DocId = 'doc@a' }) } | Should -Throw
    }
}
