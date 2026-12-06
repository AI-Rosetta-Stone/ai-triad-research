# Tag: ingestion (t/1418)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The completeness guard for t/1415: a POV node with no plain description, no non-pruned synthetic phrase or no
    index row is reported; only a gap outside the baseline fails.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:NewTax([string]$Root) {
        $long = 'A Belief within accelerationist discourse that something plausible holds.'
        $mk = { param($id, $plain) $o = [ordered]@{ id = $id; description = $long }; if ($plain) { $o.plain_description = $plain }; $o }
        $acc = @(
            (& $mk 'acc-beliefs-001' 'plain one'),    # complete
            (& $mk 'acc-beliefs-002' $null),          # no plain
            (& $mk 'acc-beliefs-003' 'plain three'),  # only pruned phrases
            (& $mk 'acc-beliefs-004' 'plain four'),   # phrases but no index row
            [ordered]@{ id = 'acc-beliefs-005'; description = $long; superseded_by = 'acc-beliefs-001' },   # ignored
            [ordered]@{ id = 'acc-beliefs-006'; description = '[DEPRECATED] gone gone gone gone' },         # ignored
            (& $mk 'acc-beliefs-007' '   '),          # whitespace-only plain is no plain
            [ordered]@{ id = 'acc-beliefs-008'; description = 'too short' }                                 # under 20 chars: ignored
        )
        $saf = @((& $mk 'saf-beliefs-001' 'plain saf'))   # no phrases and no index row, in the safetyist arm
        $skp = @((& $mk 'skp-beliefs-001' 'plain skp'))   # complete, in the skeptic arm
        foreach ($f in 'accelerationist', 'safetyist', 'skeptic') {
            $nodes = switch ($f) { 'accelerationist' { $acc } 'safetyist' { $saf } default { $skp } }
            [System.IO.File]::WriteAllText((Join-Path $Root "$f.json"), (@{ nodes = $nodes } | ConvertTo-Json -Depth 6))
        }
        $syn = Join-Path $Root 'synthetic'; New-Item -ItemType Directory -Force -Path $syn | Out-Null
        $entries = @(
            @{ node_id = 'acc-beliefs-001'; pruned = $false }, @{ node_id = 'acc-beliefs-002'; pruned = $false },
            @{ node_id = 'acc-beliefs-003'; pruned = $true }, @{ node_id = 'acc-beliefs-004'; pruned = $false }, @{ node_id = 'acc-beliefs-007'; pruned = $false })
        [System.IO.File]::WriteAllText((Join-Path $syn 'corpus_acc.json'), (@{ entries = $entries } | ConvertTo-Json -Depth 6))
        [System.IO.File]::WriteAllText((Join-Path $syn 'index_acc.json'), (@{ 'acc-beliefs-001' = @{ start = 0; count = 1 }; 'acc-beliefs-002' = @{ start = 1; count = 1 }; 'acc-beliefs-003' = @{ start = 2; count = 1 }; 'acc-beliefs-007' = @{ start = 3; count = 1 } } | ConvertTo-Json -Depth 6))
        [System.IO.File]::WriteAllText((Join-Path $syn 'corpus_saf.json'), '{"entries":[]}')
        [System.IO.File]::WriteAllText((Join-Path $syn 'index_saf.json'), '{}')
        [System.IO.File]::WriteAllText((Join-Path $syn 'corpus_skp.json'), (@{ entries = @(@{ node_id = 'skp-beliefs-001'; pruned = $false }) } | ConvertTo-Json -Depth 6))
        [System.IO.File]::WriteAllText((Join-Path $syn 'index_skp.json'), (@{ 'skp-beliefs-001' = @{ start = 0; count = 1 } } | ConvertTo-Json -Depth 6))
    }
}

Describe 'Test-TaxonomyNodeCompleteness' -Tag 'ingestion' {
    BeforeEach { $script:Tax = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Path $script:Tax | Out-Null; script:NewTax $script:Tax }
    It 'reports each of the three gaps and ignores superseded and deprecated nodes' {
        $r = Test-TaxonomyNodeCompleteness -TaxonomyPath $script:Tax -WarningAction SilentlyContinue
        $r.NodeCount | Should -Be 7     # 5 acc (001-004, 007; 005 superseded, 006 deprecated, 008 too short), 1 saf, 1 skp
        @($r.Gaps.plain_description) | Should -Be @('acc-beliefs-002', 'acc-beliefs-007')   # blank and whitespace-only, sorted
        @($r.Gaps.phrases) | Should -Be @('acc-beliefs-003', 'saf-beliefs-001')             # pruned-only (acc) and none (saf); skp is complete
        @($r.Gaps.index_row) | Should -Be @('acc-beliefs-004', 'saf-beliefs-001')
        $r.Pass | Should -BeFalse
    }
    It 'warns with the count and the ids' {
        $null = Test-TaxonomyNodeCompleteness -TaxonomyPath $script:Tax -WarningVariable w -WarningAction SilentlyContinue
        ($w -join "`n") | Should -Match "2 POV node\(s\) with gap 'phrases'.*acc-beliefs-003, saf-beliefs-001"
    }
    It 'passes when every gap is in the baseline, and reports a baseline id that is fixed' {
        $b = @{ gaps = @{ plain_description = @('acc-beliefs-002', 'acc-beliefs-007'); phrases = @('acc-beliefs-003', 'saf-beliefs-001', 'acc-beliefs-001'); index_row = @('acc-beliefs-004', 'saf-beliefs-001') } } | ConvertTo-Json -Depth 5
        $bp = Join-Path $script:Tax 'b.json'; [System.IO.File]::WriteAllText($bp, $b)
        $r = Test-TaxonomyNodeCompleteness -TaxonomyPath $script:Tax -BaselinePath $bp -WarningAction SilentlyContinue
        $r.Pass | Should -BeTrue
        @($r.Fixed.phrases) | Should -Be @('acc-beliefs-001')
    }
    It 'fails (and -Strict throws naming the id) on a gap outside the baseline' {
        $bp = Join-Path $script:Tax 'b.json'; [System.IO.File]::WriteAllText($bp, (@{ gaps = @{ plain_description = @('acc-beliefs-002') } } | ConvertTo-Json -Depth 5))
        (Test-TaxonomyNodeCompleteness -TaxonomyPath $script:Tax -BaselinePath $bp -WarningAction SilentlyContinue).Pass | Should -BeFalse
        { Test-TaxonomyNodeCompleteness -TaxonomyPath $script:Tax -BaselinePath $bp -Strict -WarningAction SilentlyContinue } | Should -Throw -ExpectedMessage '*acc-beliefs-003*'
    }
    It 'passes on a complete taxonomy with no baseline file' {
        $r = Test-TaxonomyNodeCompleteness -TaxonomyPath $script:Tax -WarningAction SilentlyContinue
        # complete the fixture: fix each gap
        $acc = [System.IO.File]::ReadAllText((Join-Path $script:Tax 'accelerationist.json')) | ConvertFrom-Json
        $acc.nodes | Where-Object { $_.id -in 'acc-beliefs-002', 'acc-beliefs-007' } | ForEach-Object { $_ | Add-Member plain_description 'now plain' -Force }
        [System.IO.File]::WriteAllText((Join-Path $script:Tax 'accelerationist.json'), ($acc | ConvertTo-Json -Depth 6))
        $c = [System.IO.File]::ReadAllText((Join-Path $script:Tax 'synthetic' 'corpus_acc.json')) | ConvertFrom-Json
        $c.entries | ForEach-Object { $_.pruned = $false }
        [System.IO.File]::WriteAllText((Join-Path $script:Tax 'synthetic' 'corpus_acc.json'), ($c | ConvertTo-Json -Depth 6))
        $i = @{}; foreach ($n in 1, 2, 3, 4, 7) { $i["acc-beliefs-00$n"] = @{ start = $n; count = 1 } }
        [System.IO.File]::WriteAllText((Join-Path $script:Tax 'synthetic' 'index_acc.json'), ($i | ConvertTo-Json -Depth 5))
        [System.IO.File]::WriteAllText((Join-Path $script:Tax 'synthetic' 'corpus_saf.json'), (@{ entries = @(@{ node_id = 'saf-beliefs-001'; pruned = $false }) } | ConvertTo-Json -Depth 6))
        [System.IO.File]::WriteAllText((Join-Path $script:Tax 'synthetic' 'index_saf.json'), (@{ 'saf-beliefs-001' = @{ start = 0; count = 1 } } | ConvertTo-Json -Depth 5))
        (Test-TaxonomyNodeCompleteness -TaxonomyPath $script:Tax -Strict -WarningAction SilentlyContinue).Pass | Should -BeTrue
    }
    It 'caps the warned ids at 25 with an ellipsis, and sorts them' {
        $nodes = 1..30 | ForEach-Object { [ordered]@{ id = ('acc-beliefs-{0:D3}' -f (31 - $_)); description = 'A Belief within accelerationist discourse that many things hold.' } }
        [System.IO.File]::WriteAllText((Join-Path $script:Tax 'accelerationist.json'), (@{ nodes = $nodes } | ConvertTo-Json -Depth 6))
        $null = Test-TaxonomyNodeCompleteness -TaxonomyPath $script:Tax -WarningVariable w -WarningAction SilentlyContinue
        $line = @($w | Where-Object { $_ -match "gap 'plain_description'" })[0]
        $line | Should -Match "30 POV node\(s\) with gap 'plain_description' \(30 new"
        $line | Should -Match 'acc-beliefs-001, acc-beliefs-002, '
        $line | Should -Match 'acc-beliefs-025, \.\.\.$'
        $line | Should -Not -Match 'acc-beliefs-026'
    }
}
