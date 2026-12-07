# Tag: ingestion (t/1453)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    E5 vocabulary over the translation bridge (t/1453), against tests/fixtures/node-cli/mock-bridge.mjs (mode 'translation') and a mock model:
    locate -> resolve (phrase / embedding) -> the model stage only for the leftover, an unoffered model sense rejected to the camp default, the
    cap halt writes nothing and resumes without resending, lowercase_length_changed refused, a term in no claim span gets no row.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:M([scriptblock]$Block, [object[]]$Args2 = @()) { & (Get-Module AITriad) $Block @Args2 }
    $script:Mock = (Resolve-Path (Join-Path $PSScriptRoot 'fixtures' 'node-cli' 'mock-bridge.mjs')).Path
    $script:Node = (Get-Command node -ErrorAction SilentlyContinue)
    $script:Price = @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1.0; outputPer1M = 1.0 } }
    $script:Model = 'gemini-3.5-flash-lite'
    $script:Called = [System.Collections.Generic.List[string]]::new(); $script:Reply = '{"resolved_to":"bias-a","confidence":"medium","rationale":"r"}'
    $script:Caller = { param($Prompt, $System, $Schema) $script:Called.Add($Prompt); [pscustomobject]@{ Text = $script:Reply; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 10 } } }
    function script:NewRun([string]$Root) {
        $d = Join-Path $Root 'doc-a'; $r = Join-Path $d 'runs/run-1'; New-Item -ItemType Directory -Force -Path $r | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $d 'current.json'), '{"run_id":"run-1"}'); [System.IO.File]::WriteAllText((Join-Path $r 'manifest.json'), '{"run_id":"run-1","doc_id":"doc-a","enrich_current":{}}')
        # sentence 1 has an emoji (2 UTF-16 units) before 'bias'; sentence 3's 'bias' is outside every claim span
        $s1 = 'Alignment is hard ' + [char]::ConvertFromUtf32(0x1F600) + ' and bias matters.'; $s2 = ' Reward shapes behaviour.'; $s3 = ' Another bias elsewhere.'
        $canon = $s1 + $s2 + $s3; [System.IO.File]::WriteAllText((Join-Path $r 'canonical.txt'), $canon)
        $cl = @(@{ claim_id = 'doc-a@a#0'; evidence = @(@{ segment_id = 's1'; start = 0; end = $s1.Length }) }, @{ claim_id = 'doc-a@b#0'; evidence = @(@{ segment_id = 's2'; start = $s1.Length; end = $s1.Length + $s2.Length }) })
        [System.IO.File]::WriteAllText((Join-Path $r 'claims.jsonl'), ((($cl | ForEach-Object { $_ | ConvertTo-Json -Compress -Depth 6 }) -join "`n") + "`n"))
        $canon
    }
    function script:Vocab([int]$CapCalls = 100, [string]$Lower = '0') {
        $env:MOCK_MODE = 'translation'; $env:MOCK_LOWER = $Lower
        try {
            script:M { param($Node, $Mock, $Root, $Caller, $Model, $Price, $Led, $Cap)
                $s = Start-ClaimNodeCli -FilePath $Node -ArgumentList @($Mock) -TimeoutSeconds 20
                try { $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; $led = New-ClaimLedger -Path $Led -RunId 'run-1' -CapUsd 100 -CapCalls $Cap
                    Invoke-ClaimVocabularyPass -Run $run -Session $s -Ledger $led -Caller $Caller -Model $Model -Camp 'saf' -PriceTable $Price -WarningAction SilentlyContinue } finally { Stop-ClaimNodeCli -Session $s } } @($script:Node.Source, $script:Mock, $script:Root, $script:Caller, $script:Model, $script:Price, $script:LedgerPath, $CapCalls)
        }
        finally { Remove-Item Env:MOCK_MODE, Env:MOCK_LOWER -ErrorAction SilentlyContinue }
    }
}

Describe 'E5 vocabulary pass' -Tag 'ingestion' -Skip:(-not (Get-Command node -ErrorAction SilentlyContinue)) {
    BeforeEach { $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $script:Canon = script:NewRun $script:Root; $script:Called.Clear(); $script:LedgerPath = Join-Path $script:Root 'ledger/ledger.jsonl'; $script:Reply = '{"resolved_to":"bias-a","confidence":"medium","rationale":"r"}' }

    It 'phrase and embedding senses come from the bridge, the leftover goes to the model once, and a term outside every claim span gets no row' {
        $res = script:Vocab
        $res.Occurrences | Should -Be 3
        $res.Leftovers | Should -Be 1
        $script:Called.Count | Should -Be 1
        $script:Called[0] | Should -Match 'Which sense of "bias"'
        $by = @{}; foreach ($r in $res.Rows) { $by[$r.term] = $r }
        $by['alignment'].method | Should -Be 'phrase'; $by['alignment'].sense | Should -Be 'alignment-a'; $by['alignment'].claim_id | Should -Be 'doc-a@a#0'
        $by['reward'].method | Should -Be 'embedding'; $by['reward'].claim_id | Should -Be 'doc-a@b#0'
        $by['bias'].method | Should -Be 'model'; $by['bias'].sense | Should -Be 'bias-a'; $by['bias'].prompt_sha256 | Should -Be ('p' * 64); $by['bias'].call_id | Should -Match ':e5:1$'
        @($res.Rows).Count | Should -Be 3
        foreach ($r in $res.Rows) { $script:Canon.Substring($r.start, $r.end - $r.start).ToLowerInvariant() | Should -Be $r.term; $r.dictionary_version | Should -Be 'dict123'; $r.resolver_version | Should -Be 'tr:test1+onnx:abc' }
        (Get-Content -Raw (Join-Path $script:Root 'doc-a/runs/run-1/manifest.json') | ConvertFrom-Json).enrich_current.vocabulary | Should -Match '^enrich/vocabulary\.[0-9a-f]{12}\.jsonl$'
    }
    It 'a model sense that was not offered, or null, falls back to the camp default and is logged' {
        foreach ($reply in '{"resolved_to":"made-up","confidence":"medium","rationale":"r"}', '{"resolved_to":null,"confidence":"ambiguous","rationale":"r"}') {
            $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $script:Canon = script:NewRun $script:Root; $script:LedgerPath = Join-Path $script:Root 'ledger/ledger.jsonl'; $script:Reply = $reply
            $res = script:Vocab
            $b = @($res.Rows | Where-Object term -eq 'bias')[0]
            $b.method | Should -Be 'camp_default'; $b.sense | Should -Be 'bias-default'
            $res.CampDefaults | Should -Be 1
        }
    }
    It 'a term with no stage answer and no camp default gets sense null and method unresolved' {
        $env:MOCK_NO_DEFAULT = '1'
        $script:Reply = '{"resolved_to":null,"confidence":"ambiguous","rationale":"r"}'
        try { $res = script:Vocab } finally { Remove-Item Env:MOCK_NO_DEFAULT -ErrorAction SilentlyContinue }
        $b = @($res.Rows | Where-Object term -eq 'bias')[0]
        $b.method | Should -Be 'unresolved'; $b.sense | Should -BeNullOrEmpty
    }
    It 'throws when the occurrence quote is not canonical.txt at [start, end), when locate has no occurrences array, and when info lacks its fields' {
        foreach ($case in @(@('badoffset', '*not canonical.txt at those offsets*'), @('noocc', '*no occurrences array*'), @('noinfo', '*info reply has no*'))) {
            $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $script:Canon = script:NewRun $script:Root; $script:LedgerPath = Join-Path $script:Root 'ledger/ledger.jsonl'
            $env:MOCK_FAULT = $case[0]
            try { { script:Vocab } | Should -Throw $case[1] } finally { Remove-Item Env:MOCK_FAULT -ErrorAction SilentlyContinue }
        }
    }
    It 'sends the camp with every resolve request when -Camp is set' {
        $script:ReqLog = Join-Path $script:Root 'req.log'; $env:MOCK_REQLOG = $script:ReqLog
        try { $null = script:Vocab } finally { Remove-Item Env:MOCK_REQLOG -ErrorAction SilentlyContinue }
        $resolves = @(Get-Content $script:ReqLog | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.PSObject.Properties['term'] -and -not $_.PSObject.Properties['op'] })
        $resolves.Count | Should -BeGreaterThan 0
        foreach ($q in $resolves) { $q.camp | Should -Be 'saf' }
    }
    It 'skips a document whose canonical.txt is not NFC with a WARN and writes no vocabulary file' {
        [System.IO.File]::WriteAllText((Join-Path $script:Root 'doc-a/runs/run-1/canonical.txt'), ('Alignment of Cafe' + [char]0x301 + ' bias.'))
        $res = script:Vocab
        $res.Warnings.skipped | Should -Be 'canonical_not_nfc'
        $res.File | Should -BeNullOrEmpty
        @($script:Called).Count | Should -Be 0
    }
    It 'a cap halt in the model stage writes nothing; a resume does not resend the finished unit' {
        # two leftover occurrences (a second claim with bias): cap 1 call
        $r = Join-Path $script:Root 'doc-a/runs/run-1'; $s1len = ('Alignment is hard ' + [char]::ConvertFromUtf32(0x1F600) + ' and bias matters.').Length
        $cl = @(@{ claim_id = 'doc-a@a#0'; evidence = @(@{ segment_id = 's1'; start = 0; end = $s1len }) }, @{ claim_id = 'doc-a@c#0'; evidence = @(@{ segment_id = 's3'; start = $script:Canon.IndexOf(' Another'); end = $script:Canon.Length }) })
        [System.IO.File]::WriteAllText((Join-Path $r 'claims.jsonl'), ((($cl | ForEach-Object { $_ | ConvertTo-Json -Compress -Depth 6 }) -join "`n") + "`n"))
        $a = script:Vocab 1
        $a.Halted | Should -Not -BeNullOrEmpty
        $a.File | Should -BeNullOrEmpty
        $script:Called.Count | Should -Be 1
        $first = $script:Called[0]
        $b = script:Vocab 100
        $b.Halted | Should -BeNullOrEmpty
        $script:Called.Count | Should -Be 2
        @($script:Called | Where-Object { $_ -eq $first }).Count | Should -Be 1
        @($b.Rows | Where-Object method -eq 'model').Count | Should -Be 2
    }
    It 'refuses a locate reply flagged lowercase_length_changed rather than store shifted offsets' {
        { script:Vocab 100 '1' } | Should -Throw '*different length*'
    }
}
