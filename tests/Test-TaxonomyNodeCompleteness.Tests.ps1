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
            [ordered]@{ id = 'acc-beliefs-006'; description = '[DEPRECATED] gone gone gone gone' }          # ignored
        )
        foreach ($f in 'accelerationist', 'safetyist', 'skeptic') {
            $nodes = if ($f -eq 'accelerationist') { $acc } else { @() }
            [System.IO.File]::WriteAllText((Join-Path $Root "$f.json"), (@{ nodes = $nodes } | ConvertTo-Json -Depth 6))
        }
        $syn = Join-Path $Root 'synthetic'; New-Item -ItemType Directory -Force -Path $syn | Out-Null
        $entries = @(
            @{ node_id = 'acc-beliefs-001'; pruned = $false }, @{ node_id = 'acc-beliefs-002'; pruned = $false },
            @{ node_id = 'acc-beliefs-003'; pruned = $true }, @{ node_id = 'acc-beliefs-004'; pruned = $false })
        [System.IO.File]::WriteAllText((Join-Path $syn 'corpus_acc.json'), (@{ entries = $entries } | ConvertTo-Json -Depth 6))
        [System.IO.File]::WriteAllText((Join-Path $syn 'index_acc.json'), (@{ 'acc-beliefs-001' = @{ start = 0; count = 1 }; 'acc-beliefs-002' = @{ start = 1; count = 1 }; 'acc-beliefs-003' = @{ start = 2; count = 1 } } | ConvertTo-Json -Depth 6))
        foreach ($p in 'saf', 'skp') {
            [System.IO.File]::WriteAllText((Join-Path $syn "corpus_$p.json"), '{"entries":[]}')
            [System.IO.File]::WriteAllText((Join-Path $syn "index_$p.json"), '{}')
        }
    }
}

Describe 'Test-TaxonomyNodeCompleteness' -Tag 'ingestion' {
    BeforeEach { $script:Tax = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Path $script:Tax | Out-Null; script:NewTax $script:Tax }
    It 'reports each of the three gaps and ignores superseded and deprecated nodes' {
        $r = Test-TaxonomyNodeCompleteness -TaxonomyPath $script:Tax -WarningAction SilentlyContinue
        $r.NodeCount | Should -Be 4
        @($r.Gaps.plain_description) | Should -Be @('acc-beliefs-002')
        @($r.Gaps.phrases) | Should -Be @('acc-beliefs-003')
        @($r.Gaps.index_row) | Should -Be @('acc-beliefs-004')
        $r.Pass | Should -BeFalse
    }
    It 'warns with the count and the ids' {
        $null = Test-TaxonomyNodeCompleteness -TaxonomyPath $script:Tax -WarningVariable w -WarningAction SilentlyContinue
        ($w -join "`n") | Should -Match "1 POV node\(s\) with gap 'phrases'.*acc-beliefs-003"
    }
    It 'passes when every gap is in the baseline, and reports a baseline id that is fixed' {
        $b = @{ gaps = @{ plain_description = @('acc-beliefs-002'); phrases = @('acc-beliefs-003', 'acc-beliefs-001'); index_row = @('acc-beliefs-004') } } | ConvertTo-Json -Depth 5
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
        $acc.nodes | Where-Object id -eq 'acc-beliefs-002' | ForEach-Object { $_ | Add-Member plain_description 'now plain' -Force }
        [System.IO.File]::WriteAllText((Join-Path $script:Tax 'accelerationist.json'), ($acc | ConvertTo-Json -Depth 6))
        $c = [System.IO.File]::ReadAllText((Join-Path $script:Tax 'synthetic' 'corpus_acc.json')) | ConvertFrom-Json
        $c.entries | ForEach-Object { $_.pruned = $false }
        [System.IO.File]::WriteAllText((Join-Path $script:Tax 'synthetic' 'corpus_acc.json'), ($c | ConvertTo-Json -Depth 6))
        $i = @{}; foreach ($n in 1..4) { $i["acc-beliefs-00$n"] = @{ start = $n; count = 1 } }
        [System.IO.File]::WriteAllText((Join-Path $script:Tax 'synthetic' 'index_acc.json'), ($i | ConvertTo-Json -Depth 5))
        (Test-TaxonomyNodeCompleteness -TaxonomyPath $script:Tax -Strict -WarningAction SilentlyContinue).Pass | Should -BeTrue
    }
}
