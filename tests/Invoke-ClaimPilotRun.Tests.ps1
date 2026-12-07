# Tag: ingestion (t/1452)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The multi-document pilot driver (t/1452 remainder): two documents through extraction and the enrichment passes under ONE ledger, a cap halt that
    stops the whole run, and a resume that totals exactly the calls an uninterrupted run makes. Mock model and embedder: $0.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Price = @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1.0; outputPer1M = 1.0 } }
    $script:Kinds = [System.Collections.Generic.List[string]]::new()
    # One mock for every call: told apart by the schema it is given.
    $script:Mock = {
        param($Prompt, $System, $Schema)
        $usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 10; ThoughtsTokens = 0; CachedTokens = 0 }
        $reply = { param($o) [pscustomobject]@{ Text = ($o | ConvertTo-Json -Depth 8 -Compress); FinishedByLength = $false; Usage = $usage } }
        $sj = $Schema | ConvertTo-Json -Depth 8 -Compress
        if ($sj -match '"action"') { $script:Kinds.Add('repair'); return (& $reply @{ action = 'drop' }) }
        if ($sj -match '"evidence_type"') { $script:Kinds.Add('evidence'); return (& $reply @{ evidence_type = 'assertion'; numbers = @(); refers_to_date = $null; named_sources = @() }) }
        if ($sj -match '"pairs"') { $script:Kinds.Add('relations'); return (& $reply @{ pairs = @(@{ n = 1; relation = 'supports'; reason = 'r' }) }) }
        if ($sj -match '"thesis"') { $script:Kinds.Add('analysis'); return (& $reply @{ thesis = 'T.'; argument_structure = @(); counterarguments_addressed = @(); concessions = @(); perspective_stance = @{ accelerationist = @{ stance = 'not_addressed'; basis = @() }; safetyist = @{ stance = 'not_addressed'; basis = @() }; skeptic = @{ stance = 'not_addressed'; basis = @() } }; schools_of_thought = @() }) }
        if ($sj -match '"stance"') { $script:Kinds.Add('stance'); return (& $reply @{ stance = 'supports'; reason = 'r' }) }
        $script:Kinds.Add('extract')
        $m = [regex]::Match([string]$Prompt, '(?m)^\[(s\d+)\] (?!\(context\))'); $id = if ($m.Success) { $m.Groups[1].Value } else { 's1' }
        & $reply @{ claims = @(@{ p = "The report says item $id matters."; e = @($id); t = 'emp' }) }
    }
    $script:Embedder = { param($t, $i) $h = @{}; for ($k = 0; $k -lt $t.Count; $k++) { $v = [double[]]::new(384); $v[0] = 1; $v[1] = 0.01 * $k; $h[$i[$k]] = $v }; $h }
    $script:NodeVec = @{ 'acc-b-001' = ([double[]](@(1) + @(0) * 383)) }
    $script:Nodes = @([pscustomobject]@{ id = 'acc-b-001'; label = 'Alpha'; description = 'alpha description' })
    function script:NewSources([string]$Root, [string]$Doc) {
        $d = Join-Path $Root $Doc; New-Item -ItemType Directory -Force -Path $d | Out-Null
        $body = (1..8 | ForEach-Object { "Paragraph $_ of $Doc explains one distinct point about the policy and its effects on firms." }) -join "`n`n"
        [System.IO.File]::WriteAllText((Join-Path $d 'snapshot.md'), "<!--`n  AI Triad Research Project - Document Snapshot`n  Title      : A Report`n  Source     : `n  Type       : pdf`n  Captured   : 2026-12-01`n-->`n`n# A Report`n`n---`n$body`n")
        [System.IO.File]::WriteAllText((Join-Path $d 'metadata.json'), '{"title":"A Report","source_type":"pdf"}')
    }
    function script:Pilot([hashtable]$Extra) {
        $p = @{ DocIds = @('doc-a', 'doc-b'); StoreRoot = $script:Store; LedgerPath = (Join-Path $script:Root 'ledger/ledger.jsonl'); RunId = '20261206T120000Z-aaaaaa'; CapUsd = 100; CapCalls = 1000
            Caller = $script:Mock; Model = 'gemini-3.5-flash-lite'; JudgeRate = 0.10; Nodes = $script:Nodes; NodeVectors = $script:NodeVec; Embedder = $script:Embedder; SourcesDir = $script:Src
            ArchiveRoot = (Join-Path $script:Root 'archive'); WindowTokens = 40; PriceTable = $script:Price }
        foreach ($k in $Extra.Keys) { $p[$k] = $Extra[$k] }
        Invoke-ClaimPilotRun @p -WarningAction SilentlyContinue 6>$null
    }
}

Describe 'Invoke-ClaimPilotRun' -Tag 'ingestion' {
    BeforeEach {
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $script:Src = Join-Path $script:Root 'sources'; $script:Store = Join-Path $script:Root 'claims-v2'
        script:NewSources $script:Src 'doc-a'; script:NewSources $script:Src 'doc-b'; $script:Kinds.Clear()
    }
    It 'runs two documents through extraction and every pass under one ledger, with each manifest pointing at its enrich files' {
        $r = script:Pilot @{}
        $r.Halted | Should -BeNullOrEmpty
        @($r.Documents).Count | Should -Be 2
        foreach ($d in $r.Documents) {
            $d.checks_passed | Should -BeTrue
            @($d.passes.Keys) | Should -Be @('embeddings', 'stance', 'evidence_profile', 'relations', 'doc_analysis', 'keypoints')
            $m = Get-Content -Raw (Join-Path $script:Store "$($d.doc_id)/runs/20261206T120000Z-aaaaaa/manifest.json") | ConvertFrom-Json
            foreach ($k in 'embeddings', 'stance', 'evidence_profile', 'relations', 'doc_analysis', 'keypoints') { $m.enrich_current.$k | Should -Not -BeNullOrEmpty -Because $k }
        }
        $r.Calls | Should -Be $script:Kinds.Count
        $r.SpendUsd | Should -BeGreaterThan 0
        # one ledger: both documents' charges are in the same file
        @([System.IO.File]::ReadAllLines((Join-Path $script:Root 'ledger/ledger.jsonl')) | Where-Object { $_ -match '"doc_id":"doc-b"' -and $_ -match '"kind":"call"' }).Count | Should -BeGreaterThan 0
    }
    It 'a cap halt stops the whole run (no later document is touched) and a resume totals the calls of an uninterrupted run, with none charged twice' {
        $full = script:Pilot @{}
        $fullCalls = $full.Calls
        # fresh store and ledger, same documents
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $script:Store = Join-Path $script:Root 'claims-v2'
        $script:Kinds.Clear()
        $cut = script:Pilot @{ CapCalls = 6 }
        $cut.Halted | Should -Not -BeNullOrEmpty
        @($cut.Documents | Where-Object doc_id -eq 'doc-b').Count | Should -Be 0
        $done = $script:Kinds.Count
        $script:Kinds.Count | Should -BeLessOrEqual 6
        $res = script:Pilot @{}
        $res.Halted | Should -BeNullOrEmpty
        $res.Calls | Should -Be $fullCalls
        ($done + (@($script:Kinds).Count - $done)) | Should -Be $fullCalls
    }
    It 'a rerun over finished runs extracts nothing and sends nothing (already_done), and a document whose run failed its checks gets no pass' {
        $first = script:Pilot @{}
        $calls1 = $script:Kinds.Count
        $second = script:Pilot @{}
        $script:Kinds.Count | Should -Be $calls1 -Because 'every extraction and pass unit is finished'
        @($second.Documents | ForEach-Object extraction | Select-Object -Unique) | Should -Be @('already_done')
        # a failed-checks run on disk (no cap-halt fault): no pass, no call
        $rd = Join-Path $script:Store 'doc-c/runs/20261206T120000Z-aaaaaa'; New-Item -ItemType Directory -Force -Path $rd | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $rd 'manifest.json'), '{"run_id":"20261206T120000Z-aaaaaa","doc_id":"doc-c","checks":{"passed":false,"traceable_rate":0.5},"faults":["canonical_sha256 hash check failed"],"enrich_current":{}}')
        $before = $script:Kinds.Count
        $third = script:Pilot @{ DocIds = @('doc-c') }
        $third.Documents[0].checks_passed | Should -BeFalse
        @($third.Documents[0].passes.Keys).Count | Should -Be 0
        $script:Kinds.Count | Should -Be $before
        Test-Path (Join-Path $rd 'enrich') | Should -BeFalse
    }

    It 'a halt inside a pass of document 1 stops the run: its later passes and document 2 are untouched' {
        # probe: how many calls document 1's extraction makes (no passes), in a separate store and ledger
        $probeRoot = $script:Root; $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $script:Store = Join-Path $script:Root 'claims-v2'; $script:Src = $probeRoot + '/sources'
        $script:Kinds.Clear(); [void](script:Pilot @{ DocIds = @('doc-a'); Passes = @(); LedgerPath = (Join-Path $script:Root 'probe/ledger.jsonl') })
        $extractCalls = $script:Kinds.Count
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $script:Store = Join-Path $script:Root 'claims-v2'; $script:Kinds.Clear()
        $r = script:Pilot @{ CapCalls = ($extractCalls + 1) }
        $r.Halted | Should -Not -BeNullOrEmpty
        @($r.Documents).Count | Should -Be 1
        $r.Documents[0].doc_id | Should -Be 'doc-a'
        @($r.Documents[0].passes.Keys) | Should -Be @('embeddings', 'stance') -Because 'the stance pass halted; evidence_profile and later passes did not run'
        Test-Path (Join-Path $script:Store 'doc-b') | Should -BeFalse
        @($script:Kinds | Where-Object { $_ -in @('evidence', 'relations', 'analysis') }).Count | Should -Be 0
    }

    It 'the keypoints pass without a stance pass is recorded as not shipped (a not_shipped warning, no file) and the run goes on to the next document' {
        $r = script:Pilot @{ Passes = @('embeddings', 'keypoints') }
        $r.Halted | Should -BeNullOrEmpty
        @($r.Documents).Count | Should -Be 2
        foreach ($d in $r.Documents) {
            $d.passes['keypoints'].warnings.not_shipped | Should -BeLike '*no stance pass*'
            $d.passes['keypoints'].file | Should -BeNullOrEmpty
        }
    }
    It 'a stop file halts the run cleanly before the first document: nothing written, Halted names the file; without it the run proceeds' {
        $stop = Join-Path $script:Root 'STOP'; Set-Content -LiteralPath $stop -Value 'BLOCK t/1480'
        $r = script:Pilot @{ StopFile = $stop; Passes = @() }
        $r.Halted | Should -BeLike 'stop file *STOP'
        @($r.Documents).Count | Should -Be 0
        Test-Path (Join-Path $script:Store 'doc-a') | Should -BeFalse
        Remove-Item -LiteralPath $stop
        $r2 = script:Pilot @{ StopFile = $stop; Passes = @() }
        $r2.Halted | Should -BeNullOrEmpty
        @($r2.Documents).Count | Should -Be 2
    }
    It 'a stop file that appears while the first document runs halts after it, before the second' {
        $stop = Join-Path $script:Root 'STOP2'
        $mock = $script:Mock; $r = script:Pilot @{ StopFile = $stop; Passes = @(); Caller = { param($Prompt, $System, $Schema) Set-Content -LiteralPath $stop -Value x; & $mock $Prompt $System $Schema }.GetNewClosure() }
        @($r.Documents).Count | Should -BeLessOrEqual 1
        $r.Halted | Should -BeLike 'stop file *'
    }
    It 'a stop file that appears during the stance pass halts at the PASS boundary: stance finishes, evidence_profile and later passes and document 2 do not run' {
        $stop = Join-Path $script:Root 'STOP3'
        $mock = $script:Mock
        $caller = { param($Prompt, $System, $Schema) if (($Schema | ConvertTo-Json -Depth 8 -Compress) -match '"stance"') { Set-Content -LiteralPath $stop -Value x }; & $mock $Prompt $System $Schema }.GetNewClosure()
        $r = script:Pilot @{ StopFile = $stop; Caller = $caller }
        $r.Halted | Should -BeLike 'stop file *STOP3'
        @($r.Documents).Count | Should -Be 1
        @($r.Documents[0].passes.Keys) | Should -Be @('embeddings', 'stance')
        @($script:Kinds | Where-Object { $_ -in @('evidence', 'relations', 'analysis') }).Count | Should -Be 0
        Test-Path (Join-Path $script:Store 'doc-b') | Should -BeFalse
    }
    It 'a bridge that dies on every call fails the entities pass for each document with a WARN and the run goes on (no throw, no halt)' -Skip:(-not (Get-Command node -ErrorAction SilentlyContinue)) {
        $mock = (Resolve-Path (Join-Path $PSScriptRoot 'fixtures' 'node-cli' 'mock-bridge.mjs')).Path
        $env:MOCK_MODE = 'die_always'
        try { $r = script:Pilot @{ EntitiesFile = 'x.json'; Passes = @('entities'); EntityBridgeLaunch = @{ FilePath = (Get-Command node).Source; ArgumentList = @($mock) } } }
        finally { Remove-Item Env:MOCK_MODE -ErrorAction SilentlyContinue }
        @($r.Documents).Count | Should -Be 2
        foreach ($d in $r.Documents) { $d.passes['entities'].warnings.failed | Should -Match 'failed twice'; $d.passes['entities'].file | Should -BeNullOrEmpty }
        $r.Halted | Should -BeNullOrEmpty
    }

    It 'with an explicit -Passes entities and a -DictionaryDir the vocabulary pass and its bridge are not started' -Skip:(-not (Get-Command node -ErrorAction SilentlyContinue)) {
        $mock = (Resolve-Path (Join-Path $PSScriptRoot 'fixtures' 'node-cli' 'mock-bridge.mjs')).Path
        $env:MOCK_MODE = 'entity'
        try { $r = script:Pilot @{ EntitiesFile = 'x.json'; Passes = @('entities'); DictionaryDir = 'not-started'; EntityBridgeLaunch = @{ FilePath = (Get-Command node).Source; ArgumentList = @($mock) } } }
        finally { Remove-Item Env:MOCK_MODE -ErrorAction SilentlyContinue }
        foreach ($d in $r.Documents) { @($d.passes.Keys) | Should -Be @('entities') }
    }

    It 'with -EntitiesFile the entities pass runs for each document over ONE bridge process, and the process is stopped afterwards' -Skip:(-not (Get-Command node -ErrorAction SilentlyContinue)) {
        $mock = (Resolve-Path (Join-Path $PSScriptRoot 'fixtures' 'node-cli' 'mock-bridge.mjs')).Path
        $env:MOCK_MODE = 'entity'
        try {
            $r = script:Pilot @{ EntitiesFile = 'ignored-by-the-mock.json'; EntityBridgeLaunch = @{ FilePath = (Get-Command node).Source; ArgumentList = @($mock) } }
        }
        finally { Remove-Item Env:MOCK_MODE -ErrorAction SilentlyContinue }
        foreach ($d in $r.Documents) {
            $d.passes.Keys | Should -Contain 'entities'
            $m = Get-Content -Raw (Join-Path $script:Store "$($d.doc_id)/runs/20261206T120000Z-aaaaaa/manifest.json") | ConvertFrom-Json
            $m.enrich_current.entities | Should -Match '^enrich/entities\.'
        }
        @(Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*mock-bridge.mjs*' }).Count | Should -Be 0
    }

    It 'with -DictionaryDir the vocabulary pass runs for each document over ONE translation bridge process, with the camp from -CampByDoc' -Skip:(-not (Get-Command node -ErrorAction SilentlyContinue)) {
        $mock = (Resolve-Path (Join-Path $PSScriptRoot 'fixtures' 'node-cli' 'mock-bridge.mjs')).Path
        $env:MOCK_MODE = 'translation'; $reqLog = Join-Path $TestDrive 'camp-req.log'; $env:MOCK_REQLOG = $reqLog; $env:MOCK_FORCE_OCC = '1'
        try {
            $r = script:Pilot @{ DictionaryDir = 'ignored-by-the-mock'; VocabularyBridgeLaunch = @{ FilePath = (Get-Command node).Source; ArgumentList = @($mock) }; CampByDoc = @{ 'doc-a' = 'safetyist' } }
        }
        finally { Remove-Item Env:MOCK_MODE, Env:MOCK_REQLOG, Env:MOCK_FORCE_OCC -ErrorAction SilentlyContinue }
        $resolves = @(Get-Content $reqLog | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.PSObject.Properties['term'] -and -not $_.PSObject.Properties['op'] -and $_.id -like 'doc-a*' })
        $resolves.Count | Should -BeGreaterThan 0
        foreach ($q in $resolves) { $q.camp | Should -Be 'safetyist' }
        foreach ($d in $r.Documents) {
            $d.passes.Keys | Should -Contain 'vocabulary'
            (Get-Content -Raw (Join-Path $script:Store "$($d.doc_id)/runs/20261206T120000Z-aaaaaa/manifest.json") | ConvertFrom-Json).enrich_current.vocabulary | Should -Match '^enrich/vocabulary\.'
        }
    }

    It 'refuses a duplicate document id and a model alias before any call' {
        { script:Pilot @{ DocIds = @('doc-a', 'doc-a') } } | Should -Throw '*duplicate*'
        { script:Pilot @{ Model = 'gemini-latest' } } | Should -Throw   # model-lint:allow-nonselect an alias must be refused
        $script:Kinds.Count | Should -Be 0
    }
}
