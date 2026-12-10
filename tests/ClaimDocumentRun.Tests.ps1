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
    # t/1787: pins that a call record takes the answering model from Get-ClaimCallModel, not from the request: swap the helper in the module scope for one that
    # answers 'sentinel-served', run the body, put the real helper back. (A Pester mock does not reach the function reference the capture sites take.)
    function script:WithSentinelModel([scriptblock]$Body) {
        $mod = Get-Module AITriad
        $orig = & $mod { ${function:Get-ClaimCallModel} }
        & $mod { Set-Item function:Get-ClaimCallModel -Value { param($Result, $Requested, [switch]$Assert) [pscustomobject]@{ Served = 'sentinel-served'; Reported = 'sentinel-reported'; Match = $true } } }
        try { & $Body } finally { & $mod { param($sb) Set-Item function:Get-ClaimCallModel -Value $sb } $orig }
    }    function script:M([scriptblock]$Block, [object[]]$Args2 = @()) { & (Get-Module AITriad) $Block @Args2 }
    $script:Price = @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1.0; outputPer1M = 1.0 } }   # 1M input tokens = $1 per call in these tests
    # The mock extractor: cites the first segment id it sees in the prompt ('[s7] text') and says something plain about it.
    $script:Seen = [System.Collections.Generic.List[string]]::new()
    $script:Mode = 'plain'; $script:PerId = @{}
    # The mock extractor: finds the first OWNED segment line ('[s7] text', not '(context)'), and answers by $script:Mode.
    $script:Mock = {
        param($Prompt, $System, $Schema)
        $script:Seen.Add([string]$Prompt)
        $usage = [pscustomobject]@{ InputTokens = 1000000; OutputTokens = 10; ThoughtsTokens = 0; CachedTokens = 0 }
        $reply = { param($o) [pscustomobject]@{ Text = ($o | ConvertTo-Json -Depth 6 -Compress); FinishedByLength = $false; Usage = $usage } }
        if ((($Schema | ConvertTo-Json -Depth 6 -Compress) -match '"action"')) { return (& $reply @{ action = 'drop' }) }   # the repair call: the document does not make the claim
        $m = [regex]::Match([string]$Prompt, '(?m)^\[(s\d+)\] (?!\(context\))')
        $id = if ($m.Success) { $m.Groups[1].Value } else { 's1' }
        $n = if ($script:PerId.ContainsKey($id)) { $script:PerId[$id] + 1 } else { 1 }; $script:PerId[$id] = $n
        switch ($script:Mode) {
            'drops'   { return (& $reply @{ claims = @(@{ p = 'A malformed claim.'; e = @("[$id]"); t = 'zz' }, @{ p = 'A claim on a segment that does not exist.'; e = @('s999'); t = 'emp' }, @{ p = "The report says item $id matters."; e = @("[$id]"); t = 'emp' }) }) }
            'numeral' { return (& $reply @{ claims = @(@{ p = 'The report says 47 firms matter.'; e = @($id); t = 'emp' }) }) }
            'retry'   { $c = @{ p = "The report says item $id matters."; e = @($id); t = 'emp' }; if ($n -eq 1) { $c['u'] = @('the policy') }; return (& $reply @{ claims = @($c) }) }
            default   { return (& $reply @{ claims = @(@{ p = "The report says item $id matters."; e = @($id); t = 'emp' }) }) }
        }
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
        script:NewSources $script:Src; $script:Seen.Clear(); $script:Mode = 'plain'; $script:PerId = @{}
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
    It 'each call record and each claim carries the model that ANSWERED (and the API-reported name), not a copy of the request (t/1787)' {
        $led = & $script:NewLedger 1000
        $inner = $script:Mock
        $served = { param($Prompt, $System, $Schema) $r = & $inner $Prompt $System $Schema; $r | Add-Member -NotePropertyName ServedModel -NotePropertyValue 'gemini-3.5-flash-lite' -Force; $r | Add-Member -NotePropertyName ReportedModel -NotePropertyValue 'gemini-3.5-flash-lite-001' -Force; $r }.GetNewClosure()
        $null = script:Run (& $script:MakeArgs $led @{ Caller = $served })
        $run = Join-Path (Join-Path $script:Store 'doc-a') 'runs/20261206T120000Z-aaaaaa'
        $calls = @([System.IO.File]::ReadAllLines((Join-Path $run 'calls.jsonl')) | ForEach-Object { $_ | ConvertFrom-Json })
        $calls.Count | Should -BeGreaterThan 0
        foreach ($c in $calls) { $c.model_requested | Should -Be 'gemini-3.5-flash-lite'; $c.model_resolved | Should -Be 'gemini-3.5-flash-lite'; $c.model_reported | Should -Be 'gemini-3.5-flash-lite-001' }
    }
    It 'the model that answered reaches each call record AND each claim''s provenance (the helper is the source, not the request)' {
        $led = & $script:NewLedger 1000
        script:WithSentinelModel {
        $null = script:Run (& $script:MakeArgs $led @{})
        $run = Join-Path (Join-Path $script:Store 'doc-a') 'runs/20261206T120000Z-aaaaaa'
        $calls = @([System.IO.File]::ReadAllLines((Join-Path $run 'calls.jsonl')) | ForEach-Object { $_ | ConvertFrom-Json })
        $calls.Count | Should -BeGreaterThan 0
        foreach ($c in $calls) { $c.model_resolved | Should -Be 'sentinel-served'; $c.model_reported | Should -Be 'sentinel-reported'; $c.model_requested | Should -Be 'gemini-3.5-flash-lite' }
        $claims = @([System.IO.File]::ReadAllLines((Join-Path $run 'claims.jsonl')) | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
        $claims.Count | Should -BeGreaterThan 0
        foreach ($cl in $claims) { $cl.provenance.model_resolved | Should -Be 'sentinel-served'; $cl.provenance.model_requested | Should -Be 'gemini-3.5-flash-lite' }
        }
    }
    It 'a call served by another model than the pinned one fails the document run: the answer is never turned into claims, and the call log says who answered' {
        $led = & $script:NewLedger 1000
        $inner = $script:Mock
        $wrong = { param($Prompt, $System, $Schema) $r = & $inner $Prompt $System $Schema; $r | Add-Member -NotePropertyName ServedModel -NotePropertyValue 'gemini-3.1-flash-lite' -Force; $r }.GetNewClosure()
        $res = $null; $threw = $null
        try { $res = script:Run (& $script:MakeArgs $led @{ Caller = $wrong }) } catch { $threw = $_.Exception.Message }
        $run = Join-Path (Join-Path $script:Store 'doc-a') 'runs/20261206T120000Z-aaaaaa'
        $outcome = if ($threw) { $threw } else { [string]($res | ConvertTo-Json -Depth 6 -Compress) }
        $outcome | Should -Match "gemini-3.1-flash-lite"
        $cur = Join-Path (Join-Path $script:Store 'doc-a') 'current.json'
        Test-Path $cur | Should -BeFalse -Because 'a run whose call came from another model is not made current'
        if (Test-Path (Join-Path $run 'claims.jsonl')) { @([System.IO.File]::ReadAllLines((Join-Path $run 'claims.jsonl')) | Where-Object { $_.Trim() }).Count | Should -Be 0 }
        if (Test-Path (Join-Path $run 'calls.jsonl')) {
            $calls = @([System.IO.File]::ReadAllLines((Join-Path $run 'calls.jsonl')) | ForEach-Object { $_ | ConvertFrom-Json })
            $calls[0].status | Should -Be 'error'; $calls[0].model_resolved | Should -Be 'gemini-3.1-flash-lite'; $calls[0].model_requested | Should -Be 'gemini-3.5-flash-lite'
        }
    }
    It 'an image data URI in the snapshot reaches neither canonical.txt nor claims.jsonl (the segment store strips it; the raw hash still covers the bytes)' {
        $snap = Join-Path (Join-Path $script:Src 'doc-a') 'snapshot.md'
        $raw = [System.IO.File]::ReadAllText($snap) + "`n`n![chart](data:image/png;base64,$('QUJD' * 400))`n`nParagraph 9 explains one distinct point about the policy and its effects on firms.`n"
        [System.IO.File]::WriteAllText($snap, $raw)
        $led = & $script:NewLedger 1000
        $r = script:Run (& $script:MakeArgs $led @{})
        $run = Join-Path $script:Store 'doc-a/runs/20261206T120000Z-aaaaaa'
        [System.IO.File]::ReadAllText((Join-Path $run 'canonical.txt')) | Should -Not -Match 'data:image|base64'
        [System.IO.File]::ReadAllText((Join-Path $run 'claims.jsonl')) | Should -Not -Match 'data:image|base64'
        @($script:Seen | Where-Object { $_ -match 'data:image|base64' }).Count | Should -Be 0
        $r.Manifest.snapshot_sha256 | Should -Not -BeNullOrEmpty
    }
    It 't/1799: the manifest records snapshot_blob_sha256, the git blob form (CRLF folded to LF, BOM kept), the same whatever the checkout wrote; snapshot_sha256 stays the raw file hash' {
        $snap = Join-Path (Join-Path $script:Src 'doc-a') 'snapshot.md'
        $lf = [System.IO.File]::ReadAllBytes($snap) -join ','
        $text = [System.IO.File]::ReadAllText($snap).Replace("`r`n", "`n")
        [System.IO.File]::WriteAllBytes($snap, [byte[]](@(0xEF, 0xBB, 0xBF) + [System.Text.UTF8Encoding]::new($false).GetBytes($text.Replace("`n", "`r`n"))))   # BOM + CRLF, as autocrlf checks out
        $expected = -join ([System.Security.Cryptography.SHA256]::HashData([byte[]](@(0xEF, 0xBB, 0xBF) + [System.Text.UTF8Encoding]::new($false).GetBytes($text))) | ForEach-Object { $_.ToString('x2') })
        $r = script:Run (& $script:MakeArgs (& $script:NewLedger 1000) @{})
        $r.Manifest.snapshot_blob_sha256 | Should -BeExactly $expected
        $r.Manifest.snapshot_sha256 | Should -Not -BeExactly $expected
    }
    It 'a cap halt mid-document writes a FAILED run, leaves current.json absent, and checkpoints the finished windows' {
        $led = & $script:NewLedger 3          # $1 per call: the third call reaches the cap
        $r = script:Run (& $script:MakeArgs $led @{})
        $r.Halted | Should -Match 'cap'
        $r.Manifest.checks.passed | Should -BeFalse
        Test-Path (Join-Path $script:Store 'doc-a/current.json') | Should -BeFalse
        Test-Path (Join-Path $script:Store 'doc-a/runs/20261206T120000Z-aaaaaa/manifest.json') | Should -BeTrue
        ($r.Manifest.faults -join ' ') | Should -Match 'halted on the cap before the document was finished'
        $r.Manifest.aborted | Should -BeNullOrEmpty                  # a cap halt is its own fault, not an abort
        $ck = Join-Path $script:Root 'ledger/windows'
        (@(Get-ChildItem $ck -Filter *.json).Name | Sort-Object) | Should -Be @('doc-a__w0.json', 'doc-a__w1.json', 'doc-a__w2.json')   # the halted window w3 is NOT checkpointed
        $script:Seen.Count | Should -Be 3
    }
    It 'a resume with the same ledger skips the finished windows: no duplicate charge, the same prompts are not sent again' {
        $led = & $script:NewLedger 3
        script:Run (& $script:MakeArgs $led @{}) | Out-Null
        $firstPrompts = @($script:Seen)
        $script:Seen.Clear()
        $led2 = & $script:NewLedger 1000      # same ledger file, a larger cap
        $r = script:Run (& $script:MakeArgs $led2 @{ RunId = '20261206T130000Z-bbbbbb' })
        $r.Resumed | Should -Be 3
        $script:Seen[0] | Should -Match '(?m)^\[s4\] (?!\(context\))'     # the halted window is sent again
        $r.Manifest.checks.passed | Should -BeTrue
        @($script:Seen | Where-Object { $_ -in $firstPrompts }).Count | Should -Be 0
        ([System.IO.File]::ReadAllText((Join-Path $script:Store 'doc-a/current.json')) | ConvertFrom-Json).run_id | Should -Be '20261206T130000Z-bbbbbb'
        $r.Manifest.spend.calls | Should -Be ($firstPrompts.Count + $script:Seen.Count)
    }
    It 'refuses an alias model id before the store is read and before any call (deliberate double cover with the ledger wrapper)' {
        Mock Get-ClaimSegmentStoreForDoc { throw 'the store must not be read' } -ModuleName AITriad
        $led = & $script:NewLedger 1000
        { script:Run (& $script:MakeArgs $led @{ Model = 'gemini-flash-lite-latest' }) } | Should -Throw -ExpectedMessage '*alias*'
        $script:Seen.Count | Should -Be 0
    }
    It 'refuses a document id that would break a claim id' {
        $led = & $script:NewLedger 1000
        { script:Run (& $script:MakeArgs $led @{ DocId = 'doc@a' }) } | Should -Throw
    }
    It 'keeps every dropped claim with its reason, the ids as the model wrote them, the ids after normalisation, and the window' {
        $script:Mode = 'drops'
        $led = & $script:NewLedger 1000
        $r = script:Run (& $script:MakeArgs $led @{})
        $run = Join-Path $script:Store 'doc-a/runs/20261206T120000Z-aaaaaa'
        $dr = @([System.IO.File]::ReadAllLines((Join-Path $run 'dropped.jsonl')) | ForEach-Object { $_ | ConvertFrom-Json })
        $bad = @($dr | Where-Object { $_.reason -eq 'invalid_schema' -and $_.window_id -eq 'w0' })[0]     # claim_invalid is stored as invalid_schema (B5)
        @($bad.raw_evidence) | Should -Be @('[s1]')
        @($bad.normalised_evidence) | Should -Be @('s1')                                                  # the bracket normalisation, recorded beside the raw ids
        $bad.proposition | Should -Be 'A malformed claim.'
        $none = @($dr | Where-Object { $_.reason -eq 'no_owned_evidence' -and $_.window_id -eq 'w0' })[0]
        @($none.raw_evidence) | Should -Be @('s999'); @($none.normalised_evidence) | Should -Be @('s999')
        $none.call_id | Should -Be '20261206T120000Z-aaaaaa:c1'
        $wins = @([System.IO.File]::ReadAllLines((Join-Path $run 'windows.jsonl')) | ForEach-Object { $_ | ConvertFrom-Json })
        $wins[0].normalised_ids | Should -Be 2;   # the malformed claim and the kept one both wrote [s1]
         $wins[0].dropped | Should -Be 2; $wins[0].kept | Should -Be 1
        @($r.Claims).Count | Should -Be $wins.Count                   # the third claim of each window is kept
    }
    It 'tags the repair call and counts it in the window row' {
        $script:Mode = 'numeral'
        $led = & $script:NewLedger 1000
        $r = script:Run (& $script:MakeArgs $led @{})
        $run = Join-Path $script:Store 'doc-a/runs/20261206T120000Z-aaaaaa'
        $calls = @([System.IO.File]::ReadAllLines((Join-Path $run 'calls.jsonl')) | ForEach-Object { $_ | ConvertFrom-Json })
        @($calls | Where-Object purpose -eq 'repair').Count | Should -Be $r.Windows.Count
        @($calls | Where-Object purpose -eq 'extract').Count | Should -Be $r.Windows.Count
        $wins = @([System.IO.File]::ReadAllLines((Join-Path $run 'windows.jsonl')) | ForEach-Object { $_ | ConvertFrom-Json })
        $wins[0].repairs | Should -Be 1; $wins[0].retries | Should -Be 0; $wins[0].calls | Should -Be 2
        @($r.Claims | Where-Object status -eq 'rejected').Count | Should -Be $r.Windows.Count     # the repair said drop
        $r.Claims[0].repaired | Should -BeTrue; @($r.Claims[0].hard_check_failures) | Should -Contain 'numeral_in_evidence'
    }
    It 'tags the retry of an unresolved claim and counts it in the window row' {
        $script:Mode = 'retry'
        $led = & $script:NewLedger 1000
        $r = script:Run (& $script:MakeArgs $led @{ RetryUnresolved = $true })
        $run = Join-Path $script:Store 'doc-a/runs/20261206T120000Z-aaaaaa'
        $calls = @([System.IO.File]::ReadAllLines((Join-Path $run 'calls.jsonl')) | ForEach-Object { $_ | ConvertFrom-Json })
        @($calls | Where-Object purpose -eq 'retry').Count | Should -Be $r.Windows.Count
        @($calls | Where-Object purpose -eq 'extract').Count | Should -Be $r.Windows.Count
        $wins = @([System.IO.File]::ReadAllLines((Join-Path $run 'windows.jsonl')) | ForEach-Object { $_ | ConvertFrom-Json })
        $wins[0].retries | Should -Be 1; $wins[0].repairs | Should -Be 0
        @($r.Claims | Where-Object status -eq 'unresolved').Count | Should -Be 0              # the retry resolved them
    }
}
