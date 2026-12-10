# Tag: ingestion (t/1453)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The enrichment passes over a stored claim run (t/1453, t/1412 step E): E7 embeddings and E1 stance. A mock embedder and a mock model
    caller: $0. Pins: claims.jsonl is never edited, an enrich file is never rewritten, the 0.45 cut makes no call, a cap halt writes nothing
    and a resume does not charge a finished claim twice.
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
    $script:Price = @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1.0; outputPer1M = 1.0 } }
    # Unit vectors on axes: claim c1 = axes 0 and 1 and 2 with weights, so its cosines to node vectors on those axes are known.
    function script:Vec([hashtable]$W) { $v = [double[]]::new(384); foreach ($k in $W.Keys) { $v[[int]$k] = [double]$W[$k] }; , $v }
    # A run on disk: current.json, manifest.json, claims.jsonl.
    function script:NewRun([string]$Root, [string[]]$Props) {
        $d = Join-Path $Root 'doc-a'; $r = Join-Path $d 'runs/run-1'; New-Item -ItemType Directory -Force -Path $r | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $d 'current.json'), '{"run_id":"run-1"}')
        [System.IO.File]::WriteAllText((Join-Path $r 'manifest.json'), '{"run_id":"run-1","doc_id":"doc-a","enrich_current":{}}')
        $i = 0; $lines = foreach ($p in $Props) { $i++; (@{ claim_id = "doc-a@s$i#0"; proposition = $p; proposition_sha256 = ('{0:x64}' -f $i) } | ConvertTo-Json -Compress) }
        [System.IO.File]::WriteAllText((Join-Path $r 'claims.jsonl'), (($lines -join "`n") + "`n"))
        $r
    }
    $script:Vectors = @{ 'alpha' = (script:Vec @{ 0 = 1 }); 'beta' = (script:Vec @{ 1 = 1 }); 'gamma' = (script:Vec @{ 2 = 1 }); 'delta' = (script:Vec @{ 3 = 1 })
        'claim one' = (script:Vec @{ 0 = 0.9; 1 = 0.3; 2 = 0.2 }); 'claim two' = (script:Vec @{ 0 = 0.1; 1 = 0.1; 2 = 0.1; 4 = 1 }); 'claim three' = (script:Vec @{ 3 = 0.8; 0 = 0.1 }) }
    $script:Nodes = @(
        [pscustomobject]@{ id = 'acc-b-001'; label = 'Alpha'; description = 'alpha description' }, [pscustomobject]@{ id = 'saf-b-001'; label = 'Beta'; description = 'beta description' }
        [pscustomobject]@{ id = 'skp-b-001'; label = 'Gamma'; description = 'gamma description' }, [pscustomobject]@{ id = 'cc-b-001'; label = 'Delta'; description = 'delta description' })
    $script:NodeVec = @{ 'acc-b-001' = $script:Vectors['alpha']; 'saf-b-001' = $script:Vectors['beta']; 'skp-b-001' = $script:Vectors['gamma']; 'cc-b-001' = $script:Vectors['delta'] }
    $script:Embedder = { param($t, $i) $h = @{}; for ($k = 0; $k -lt $t.Count; $k++) { $h[$i[$k]] = $script:Vectors[$t[$k]] }; $h }
    $script:Called = [System.Collections.Generic.List[string]]::new()
    $script:Reply = '{"stance":"supports","reason":"it says so"}'
    $script:Caller = { param($Prompt, $System, $Schema) $script:Called.Add($Prompt); [pscustomobject]@{ Text = $script:Reply; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 10 } } }
    function script:RunStance([double]$CapUsd = 100, [int]$CapCalls = 100) {
        script:M {
            param($Root, $LedgerPath, $Nodes, $NodeVec, $Caller, $Model, $Price, $CapUsd, $CapCalls)
            $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'
            $led = New-ClaimLedger -Path $LedgerPath -RunId 'run-1' -CapUsd $CapUsd -CapCalls $CapCalls
            Invoke-ClaimStancePass -Run $run -Nodes $Nodes -NodeVectors $NodeVec -Ledger $led -Caller $Caller -Model $Model -PriceTable $Price
        } @($script:Root, $script:LedgerPath, $script:Nodes, $script:NodeVec, $script:Caller, $script:Model, $script:Price, $CapUsd, $CapCalls)
    }

    $script:Model = 'gemini-3.5-flash-lite'   # model-lint:allow-nonselect registered pin for a mock-priced run
}

Describe 'E7 embeddings' {
    BeforeEach { $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) ("enr-" + [guid]::NewGuid().ToString('N')); $script:RunDir = script:NewRun $script:Root @('claim one', 'claim two') }
    AfterEach { Remove-Item -Recurse -Force $script:Root -ErrorAction SilentlyContinue }

    It 'writes an L2-normalised float32 matrix and an index, points enrich_current at them, and leaves claims.jsonl byte-identical' {
        $before = [System.IO.File]::ReadAllBytes((Join-Path $script:RunDir 'claims.jsonl'))
        $res = script:M { param($Root, $E) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; Invoke-ClaimEmbeddingPass -Run $run -Embedder $E } @($script:Root, $script:Embedder)
        $res.Claims | Should -Be 2
        $res.Matrix | Should -Match 'embeddings\.[0-9a-f]{12}\.npy$'
        $rows = script:M { param($p) Read-ClaimNpyRows -Path $p } @($res.Matrix)
        @($rows).Count | Should -Be 2
        $rows[0].Count | Should -Be 384
        ($rows[0] | ForEach-Object { $_ * $_ } | Measure-Object -Sum).Sum | Should -BeGreaterThan 0.999
        [Math]::Abs($rows[0][0] - (0.9 / [Math]::Sqrt(0.81 + 0.09 + 0.04))) | Should -BeLessThan 1e-6
        $m = Get-Content -Raw (Join-Path $script:RunDir 'manifest.json') | ConvertFrom-Json
        $m.enrich_current.embeddings | Should -Match '^enrich/embeddings\.'
        $m.embedding_model | Should -Be 'all-MiniLM-L6-v2'
        $m.embedding_matrix_sha256 | Should -Be $res.MatrixSha256
        $idx = Get-Content -Raw $res.Index | ConvertFrom-Json
        @($idx.claim_ids) | Should -Be @('doc-a@s1#0', 'doc-a@s2#0')
        [System.IO.File]::ReadAllBytes((Join-Path $script:RunDir 'claims.jsonl')) | Should -Be $before
    }

    It 'never rewrites an existing enrich file: a rerun keeps the file (same bytes, same timestamp) and the pointer' {
        $run1 = script:M { param($Root, $E) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; Invoke-ClaimEmbeddingPass -Run $run -Embedder $E } @($script:Root, $script:Embedder)
        $t1 = (Get-Item $run1.Matrix).LastWriteTimeUtc; Start-Sleep -Milliseconds 50
        $run2 = script:M { param($Root, $E) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; Invoke-ClaimEmbeddingPass -Run $run -Embedder $E } @($script:Root, $script:Embedder)
        $run2.Matrix | Should -Be $run1.Matrix
        (Get-Item $run2.Matrix).LastWriteTimeUtc | Should -Be $t1
    }

    It 'fails with no fallback vectors when the embedder returns nothing' {
        { script:M { param($Root) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; Invoke-ClaimEmbeddingPass -Run $run -Embedder { param($t, $i) $null } } @($script:Root) } | Should -Throw '*embedder returned nothing*'
        Get-ChildItem (Join-Path $script:RunDir 'enrich') -ErrorAction SilentlyContinue | Should -BeNullOrEmpty
    }

    It 'never invents a vector: an all-zero vector and a missing id both throw, and nothing is written' {
        { script:M { param($Root) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; Invoke-ClaimEmbeddingPass -Run $run -Embedder { param($t, $i) $h = @{}; foreach ($x in $i) { $h[$x] = [double[]]::new(384) }; $h } } @($script:Root) } | Should -Throw '*all zeros*'
        { script:M { param($Root) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; Invoke-ClaimEmbeddingPass -Run $run -Embedder { param($t, $i) $v = [double[]]::new(384); $v[0] = 1; @{ $i[0] = $v } } } @($script:Root) } | Should -Throw '*No vector for*'
        Get-ChildItem (Join-Path $script:RunDir 'enrich') -ErrorAction SilentlyContinue | Should -BeNullOrEmpty
    }

    It 'refuses a run id that is not a plain file name' {
        foreach ($bad in @('../x', 'a/b', ('a' + [char]92 + 'b'))) {
            { script:M { param($Root, $R) Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a' -RunId $R } @($script:Root, $bad) } | Should -Throw
        }
        (script:M { param($Root) (Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a' -RunId 'run-1').RunId } @($script:Root)) | Should -Be 'run-1'
    }
}

Describe 'E1 stance' {
    BeforeEach {
        $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) ("enr-" + [guid]::NewGuid().ToString('N')); $script:RunDir = script:NewRun $script:Root @('claim one', 'claim three', 'claim two')
        script:M { param($Root, $E) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; [void](Invoke-ClaimEmbeddingPass -Run $run -Embedder $E) } @($script:Root, $script:Embedder)
        $script:Called.Clear(); $script:Reply = '{"stance":"supports","reason":"it says so"}'
        $script:LedgerPath = Join-Path $script:Root 'ledger/ledger.jsonl'
    }
    AfterEach { Remove-Item -Recurse -Force $script:Root -ErrorAction SilentlyContinue }
    It 'takes the top 3 by cosine, makes no call under the 0.45 cut, and stamps the node description hash' {
        $res = script:RunStance 3>$null
        # claim one: cosines alpha .9/.964=.933, beta .3/.964=.311, gamma .207, delta 0 -> top 3 = alpha, beta, gamma; only alpha is over .45.
        # claim two: all four are under .45 -> three 'none' rows. claim three: delta .992 -> one call, two 'none'.
        @($res.Rows).Count | Should -Be 9
        $script:Called.Count | Should -Be 2
        $script:Called[0] | Should -Be "Position: Alpha`nalpha description`n`nClaim: claim one"
        $r1 = @($res.Rows | Where-Object claim_id -eq 'doc-a@s1#0')
        $r1[0].node_id | Should -Be 'acc-b-001'; $r1[0].rank | Should -Be 1; $r1[0].stance | Should -Be 'supports'; $r1[0].call_id | Should -Match ':e1:1$'
        @($r1 | Select-Object -Skip 1 | ForEach-Object stance) | Should -Be @('none', 'none')
        $r1[1].call_id | Should -BeNullOrEmpty
        $r1[0].node_description_hash | Should -Be (script:M { Get-ClaimSha256Hex -Text 'alpha description' })
        $r1[0].stance_config_sha256 | Should -Be $res.ConfigSha256
        $m = Get-Content -Raw (Join-Path $script:RunDir 'manifest.json') | ConvertFrom-Json
        $m.enrich_current.stance | Should -Match '^enrich/stance\.[0-9a-f]{12}\.jsonl$'
    }

    It 'the stance call records name the model that answered and the API-reported name; a pinned-model answer is recorded as itself (t/1787)' {
        $keep = $script:Caller
        $script:Caller = { param($Prompt, $System, $Schema) [pscustomobject]@{ Text = $script:Reply; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 10 }; ServedModel = 'gemini-3.5-flash-lite'; ReportedModel = 'gemini-3.5-flash-lite-001' } }
        try { $null = script:RunStance 3>$null } finally { $script:Caller = $keep }
        $f = @(Get-ChildItem (Join-Path $script:RunDir 'enrich') -Filter 'stance.calls.*.jsonl')[0]
        $recs = @([System.IO.File]::ReadAllLines($f.FullName) | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
        $recs.Count | Should -BeGreaterThan 0
        foreach ($r in $recs) { $r.model_requested | Should -Be 'gemini-3.5-flash-lite'; $r.model_resolved | Should -Be 'gemini-3.5-flash-lite'; $r.model_reported | Should -Be 'gemini-3.5-flash-lite-001' }
    }
    It 'the stance call record takes model_resolved and model_reported from the call, not from the request (the helper is the source)' {
        script:WithSentinelModel {
        $null = script:RunStance 3>$null
        $f = @(Get-ChildItem (Join-Path $script:RunDir 'enrich') -Filter 'stance.calls.*.jsonl')[0]
        $recs = @([System.IO.File]::ReadAllLines($f.FullName) | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
        $recs.Count | Should -BeGreaterThan 0
        foreach ($r in $recs) { $r.model_resolved | Should -Be 'sentinel-served'; $r.model_reported | Should -Be 'sentinel-reported'; $r.model_requested | Should -Be 'gemini-3.5-flash-lite' }
        }
    }
    It 'a stance call answered by ANOTHER model than the pinned one halts the pass and writes nothing' {
        $keep = $script:Caller
        $script:Caller = { param($Prompt, $System, $Schema) [pscustomobject]@{ Text = $script:Reply; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 10 }; ServedModel = 'gemini-3.1-flash-lite' } }
        try { $res = script:RunStance 3>$null } finally { $script:Caller = $keep }
        $res.Halted | Should -BeLike "*'gemini-3.1-flash-lite' answered*"
        $res.File | Should -BeNullOrEmpty
        Get-ChildItem (Join-Path $script:RunDir 'enrich') -Filter 'stance*' -ErrorAction SilentlyContinue | Should -BeNullOrEmpty
    }
    It 'writes no row for a reply that does not parse or names a sixth label, and counts it' {
        $script:Reply = 'not json'
        $res = script:RunStance 3>$null
        $res.Warnings.unparsed | Should -Be 2
        @($res.Rows | Where-Object stance -ne 'none').Count | Should -Be 0
        Remove-Item -Recurse -Force (Join-Path $script:RunDir 'enrich/stance*'); Remove-Item -Force $script:LedgerPath; Remove-Item -Recurse -Force (Join-Path $script:Root 'ledger')
        $script:Reply = '{"stance":"agrees","reason":"x"}'
        $res2 = script:RunStance 3>$null
        $res2.Warnings.bad_label | Should -Be 2
    }

    It 'trims a reason past 25 words and counts it' {
        $script:Reply = (@{ stance = 'disputes'; reason = ((1..40 | ForEach-Object { "w$_" }) -join ' ') } | ConvertTo-Json -Compress)
        $res = script:RunStance 3>$null
        $res.Warnings.reason_trimmed | Should -Be 2
        @((@($res.Rows | Where-Object stance -eq 'disputes')[0]).reason -split ' ').Count | Should -Be 25
    }

    It 'a cap halt stops at the halting claim, writes nothing and keeps the finished claim checkpoint; a resume re-sends nothing finished' {
        # order: claim one (1 call, allowed), claim three (call refused by the call cap -> halt), claim two (no call; must NOT be processed after the halt).
        $res = script:RunStance 100 1 3>$null
        $res.Halted | Should -Not -BeNullOrEmpty
        $res.File | Should -BeNullOrEmpty
        Get-ChildItem (Join-Path $script:RunDir 'enrich') -Filter 'stance*' -ErrorAction SilentlyContinue | Should -BeNullOrEmpty
        $script:Called.Count | Should -Be 1
        $first = $script:Called[0]
        $b = script:RunStance 100 100 3>$null
        $b.Halted | Should -BeNullOrEmpty
        $b.Resumed | Should -Be 1 -Because 'only claim one was finished before the halt; a loop that ran on past the halt would have checkpointed claim two too'
        $script:Called.Count | Should -Be 2
        @($script:Called | Where-Object { $_ -eq $first }).Count | Should -Be 1 -Because 'the finished claim is not sent again'
        @($b.Rows).Count | Should -Be 9
    }

    It 'a resume does not re-call a claim the ledger finished' {
        $a = script:RunStance 3>$null
        $a.Halted | Should -BeNullOrEmpty
        $callsAfterFirst = $script:Called.Count
        Remove-Item -Recurse -Force (Join-Path $script:RunDir 'enrich/stance*')
        $b = script:RunStance 3>$null
        $b.Resumed | Should -Be 3
        $script:Called.Count | Should -Be $callsAfterFirst
        @($b.Rows).Count | Should -Be @($a.Rows).Count
    }

    It 'refuses a model alias before any call' {
        { script:M { param($Root, $LedgerPath, $Nodes, $NodeVec, $Caller) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; $led = New-ClaimLedger -Path $LedgerPath -RunId 'run-1' -CapUsd 1 -CapCalls 10
                Invoke-ClaimStancePass -Run $run -Nodes $Nodes -NodeVectors $NodeVec -Ledger $led -Caller $Caller -Model 'gemini-latest' } @($script:Root, $script:LedgerPath, $script:Nodes, $script:NodeVec, $script:Caller) } | Should -Throw '*alias*'  # model-lint:allow-nonselect an alias must be refused
        $script:Called.Count | Should -Be 0
    }
}

Describe 'Survivors from the Quality sweep (E1 order, run-id check)' {
    It 'E1 candidates: equal cosines rank by node id, and only the top K are kept' {
        $v = [double[]]@(1) + [double[]]@(0) * 383
        $nodes = @('z-node', 'a-node', 'm-node', 'b-node') | ForEach-Object { [pscustomobject]@{ id = $_; label = $_; description = $_ } }
        $vec = @{ 'z-node' = $v; 'a-node' = $v; 'm-node' = $v; 'b-node' = $v }
        $top = script:M { param($cv, $n, $nv) @(Get-ClaimStanceCandidates -ClaimVector $cv -Nodes $n -NodeVectors $nv) } @($v, $nodes, $vec)
        @($top | ForEach-Object { $_.Node.id }) | Should -Be @('a-node', 'b-node', 'm-node')
        @($top | ForEach-Object Rank) | Should -Be @(1, 2, 3)
    }
    It 'the run-id check is what refuses a path out of runs/: a planted sibling directory with a manifest is not read' {
        $root = Join-Path ([System.IO.Path]::GetTempPath()) ("enr-" + [guid]::NewGuid().ToString('N'))
        try {
            $runDir = script:NewRun $root @('claim one')
            $planted = Join-Path $root 'doc-a/planted'; New-Item -ItemType Directory -Force -Path $planted | Out-Null
            [System.IO.File]::WriteAllText((Join-Path $planted 'manifest.json'), '{"run_id":"planted","doc_id":"doc-a","enrich_current":{}}'); [System.IO.File]::WriteAllText((Join-Path $planted 'claims.jsonl'), '')
            { script:M { param($R) Get-ClaimEnrichRun -StoreRoot $R -DocId 'doc-a' -RunId '../planted' } @($root) } | Should -Throw '*not a plain file name*'
        }
        finally { Remove-Item -Recurse -Force $root -ErrorAction SilentlyContinue }
    }
}
