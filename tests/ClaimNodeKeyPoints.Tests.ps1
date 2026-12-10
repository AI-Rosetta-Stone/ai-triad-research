# Tag: ingestion (t/1522)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Get-ClaimNodeKeyPointGroup (t/1522): the $0 per-node key-point derivation from a t/1272 mapping file and the claims/v2 store. Pins the CL-confirmed
    rule: order by (document, first evidence start, claim id), duplicates collapse by proposition_sha256 keeping the earliest and carrying also_in,
    each entry keeps its link's ranks, no link is dropped by score, a claim with no span sorts last and is flagged no_span, and a node with no mapping
    output is the explicit 'not_mapped_yet' state.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:M([scriptblock]$Block, [object[]]$Args2 = @()) { & (Get-Module AITriad) $Block @Args2 }
    function script:Claim([string]$Id, [string]$Doc, [string]$Sha, $Start) {
        $ev = if ($null -eq $Start) { @() } else { @(@{ segment_id = 's1'; start = $Start; end = $Start + 10; text_sha256 = 'x' }) }
        @{ claim_id = $Id; doc_id = $Doc; proposition = "P $Id"; proposition_sha256 = $Sha; evidence = $ev; status = 'accepted'; speech_act = 'assertion'; attribution = 'document' }
    }
    function script:Doc([string]$Root, [string]$Doc, $Claims) {
        $r = Join-Path $Root "$Doc/runs/run-1"; New-Item -ItemType Directory -Force -Path $r | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $Root "$Doc/current.json"), '{"run_id":"run-1"}')
        [System.IO.File]::WriteAllText((Join-Path $r 'manifest.json'), "{`"run_id`":`"run-1`",`"doc_id`":`"$Doc`",`"enrich_current`":{}}")
        [System.IO.File]::WriteAllText((Join-Path $r 'claims.jsonl'), ((@($Claims) | ForEach-Object { $_ | ConvertTo-Json -Depth 6 -Compress }) -join "`n") + "`n")
    }
    function script:Link([string]$Id, [string]$Doc, [int]$Fused) { @{ claimId = $Id; docId = $Doc; relation = 'direct_support'; why = 'w'; faithfulness = 'accepted'; source = 'dense_only'; fusedRank = $Fused; denseRank = $Fused; bm25Rank = $null } }
    $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) ("t1522-" + [guid]::NewGuid().ToString('N'))
    $script:Map = Join-Path $script:Root 'map'; $script:Store = Join-Path $script:Root 'store'
    New-Item -ItemType Directory -Force -Path (Join-Path $script:Map 'nodes') | Out-Null
    script:Doc $script:Store 'doc-b' @((script:Claim 'doc-b@50#0' 'doc-b' ('b' * 64) 50), (script:Claim 'doc-b@x#0' 'doc-b' ('c' * 64) $null), (script:Claim 'doc-b@10#0' 'doc-b' ('d' * 64) 10))
    script:Doc $script:Store 'doc-a' @((script:Claim 'doc-a@90#0' 'doc-a' ('b' * 64) 90), (script:Claim 'doc-a@20#0' 'doc-a' ('a' * 64) 20), (script:Claim 'doc-a@20#1' 'doc-a' ('e' * 64) 20))
    $links = @((script:Link 'doc-b@50#0' 'doc-b' 1), (script:Link 'doc-b@x#0' 'doc-b' 2), (script:Link 'doc-b@10#0' 'doc-b' 3), (script:Link 'doc-a@90#0' 'doc-a' 4), (script:Link 'doc-a@20#1' 'doc-a' 5), (script:Link 'doc-a@20#0' 'doc-a' 6), (script:Link 'doc-a@gone#0' 'doc-a' 7))
    [System.IO.File]::WriteAllText((Join-Path $script:Map 'nodes/acc-beliefs-001.json'), (@{ nodeId = 'acc-beliefs-001'; links = $links } | ConvertTo-Json -Depth 6))
    $script:Res = script:M { param($m, $s) Get-ClaimNodeKeyPointGroup -NodeId 'acc-beliefs-001' -MappingDir $m -StoreRoot $s -WarningAction SilentlyContinue } @($script:Map, $script:Store)
}
AfterAll { if ($script:Root -and (Test-Path -LiteralPath $script:Root)) { Remove-Item -LiteralPath $script:Root -Recurse -Force } }

Describe 'Get-ClaimNodeKeyPointGroup' {
    It 'orders by document, first evidence start, then claim id, with a spanless claim last in its document' {
        @($script:Res.entries.claim_id) | Should -Be @('doc-a@20#0', 'doc-a@20#1', 'doc-a@90#0', 'doc-b@10#0', 'doc-b@x#0')
    }
    It 'collapses a duplicate proposition_sha256, keeps the earliest, and carries also_in with a count (A1)' {
        # doc-a@90#0 repeats doc-b's sha 'b...': doc-a sorts first, so it is the kept entry and doc-b@50#0 is folded into it.
        $res = $script:Res
        $res.collapsed_count | Should -Be 1
        $res.entries.claim_id | Should -Not -Contain 'doc-b@50#0'
        $kept = $res.entries | Where-Object claim_id -ceq 'doc-a@90#0'
        $kept.also_in_count | Should -Be 1
        $kept.also_in[0].claim_id | Should -Be 'doc-b@50#0'
        $kept.also_in[0].doc_id | Should -Be 'doc-b'
    }
    It 'keeps each link''s ranks and states the link count; drops no link by score (A2)' {
        $script:Res.link_count | Should -Be 7
        $e = $script:Res.entries | Where-Object claim_id -ceq 'doc-b@10#0'
        $e.fused_rank | Should -Be 3
        $e.relation | Should -Be 'direct_support'
    }
    It 'flags a claim with no evidence span as no_span instead of dropping it (A3)' {
        ($script:Res.entries | Where-Object claim_id -ceq 'doc-b@x#0').no_span | Should -BeTrue
        ($script:Res.entries | Where-Object claim_id -ceq 'doc-b@10#0').no_span | Should -BeFalse
    }
    It 'lists a link whose claim is not in the store as missing, not as an entry' {
        @($script:Res.missing_claims) | Should -Be @('doc-a@gone#0')
    }
    It 'returns the explicit not_mapped_yet state for a node with no mapping file' {
        $r = script:M { param($m, $s) Get-ClaimNodeKeyPointGroup -NodeId 'saf-beliefs-999' -MappingDir $m -StoreRoot $s } @($script:Map, $script:Store)
        $r.state | Should -Be 'not_mapped_yet'
        @($r.entries).Count | Should -Be 0
    }
    It 'refuses an id that is not a node id' {
        { script:M { param($m, $s) Get-ClaimNodeKeyPointGroup -NodeId '../x' -MappingDir $m -StoreRoot $s } @($script:Map, $script:Store) } | Should -Throw
    }
}
