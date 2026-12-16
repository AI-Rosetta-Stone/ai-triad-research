# Tag: unit (t/2075 step 2, the first command slice: Test-TaxonomyDir)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterisation of Test-TaxonomyDir before it moves into RosettaStone (gate t/1944#7): the whole -PassThru object, the exact console
    transcript, the not-found error, the default directory, and the skip-list fallback. Passes on the current function; the wrapper must
    keep every assertion unchanged. tests/Test-TaxonomyDir.Tests.ps1 pins the per-file classification and stays as is.
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "tdchar-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $d }
    function script:Write-Json([string]$Dir, [string]$Name, [string]$Text) { [System.IO.File]::WriteAllText((Join-Path $Dir $Name), $Text, [System.Text.UTF8Encoding]::new($false)) }
    function script:New-MixedDir {
        $d = script:New-Dir
        script:Write-Json $d 'a-good.json' '{"nodes":[{"id":"x-1"},{"id":"x-2"}]}'
        script:Write-Json $d 'b-nonodes.json' '{"meta":1}'
        script:Write-Json $d 'c-objnodes.json' '{"nodes":{"x-1":[0.1]}}'
        script:Write-Json $d 'd-altkey.json' '{"nodes":[{"node_id":"x-1"},{"id":"x-2"},"stray"]}'
        script:Write-Json $d 'e-badjson.json' '{ "nodes": ['
        script:Write-Json $d 'embeddings.json' '{"nodes":{}}'
        script:Write-Json $d 'embeddings-idx-1.json' '{"nodes":{}}'
        script:Write-Json $d 'ignored.txt' 'not json'
        $d
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'Test-TaxonomyDir characterisation (t/2075 step 2)' -Tag 'unit' {
    It 'the -PassThru object: every field, for a directory with every shape' {
        $d = script:New-MixedDir
        $r = Test-TaxonomyDir -Path $d -PassThru 6>$null
        @($r.PSObject.Properties.Name) | Should -Be @('Ok', 'Directory', 'FileCount', 'IngestCount', 'SkipCount', 'Problems', 'Details')
        $r.Ok | Should -BeFalse
        $r.Directory | Should -Be $d
        $r.FileCount | Should -Be 7
        $r.IngestCount | Should -Be 5
        $r.SkipCount | Should -Be 2
        $r.Problems | Should -Be 3
        @($r.Details | ForEach-Object { "$($_.File)|$($_.Action)|$($_.Severity)|$($_.NodeCount)" }) | Should -Be @(
            'a-good.json|Ingest|Ok|2'
            'b-nonodes.json|Ingest|Warning|0'
            'c-objnodes.json|Ingest|Error|'
            'd-altkey.json|Ingest|Error|3'
            'e-badjson.json|Ingest|Error|'
            'embeddings-idx-1.json|Skip|Info|'
            'embeddings.json|Skip|Info|'
        )
        ($r.Details | Where-Object File -eq 'a-good.json').Reason | Should -Be 'valid POV nodes'
        ($r.Details | Where-Object File -eq 'b-nonodes.json').Reason | Should -Be "no 'nodes' array (ingested but contributes 0 nodes)"
        ($r.Details | Where-Object File -eq 'c-objnodes.json').Reason | Should -Be "'nodes' is an object, not an array of node dicts"
        ($r.Details | Where-Object File -eq 'd-altkey.json').Reason | Should -Be "2 of 3 'nodes' entries lack an 'id' field (entries carry 'node_id' instead of 'id') — this crashes the embedding run"
        ($r.Details | Where-Object File -eq 'e-badjson.json').Reason | Should -BeLike 'invalid JSON: *'
        ($r.Details | Where-Object File -eq 'embeddings.json').Reason | Should -Be 'in SKIP_FILES'
        ($r.Details | Where-Object File -eq 'embeddings-idx-1.json').Reason | Should -Be "embedding-index artifact ('embeddings-*')"
    }

    It 'the console transcript, line by line (information stream)' {
        $d = script:New-Dir
        script:Write-Json $d 'a-good.json' '{"nodes":[{"id":"x-1"}]}'
        script:Write-Json $d 'embeddings.json' '{"nodes":{}}'
        $lines = @(Test-TaxonomyDir -Path $d 6>&1 | ForEach-Object { "$_" })
        $lines | Should -Be @(
            ''
            '=== Taxonomy Directory Pre-Validation ==='
            "  Directory:   $d"
            '  JSON files:  2'
            '  Would ingest: 1    Would skip: 1'
            '  Problems:    0'
            ''
            '  [INGEST] a-good.json: valid POV nodes'
            '  [SKIP  ] embeddings.json: in SKIP_FILES'
            ''
            '  No ingest-blocking problems found — safe to run Update-TaxEmbeddings.'
            ''
        )
        # without -PassThru nothing is returned
        @(Test-TaxonomyDir -Path $d 6>$null).Count | Should -Be 0
    }

    It 'the failing transcript names the number of problem files' {
        $d = script:New-Dir
        script:Write-Json $d 'bad.json' '{"nodes":[{"node_id":"x"}]}'
        $lines = @(Test-TaxonomyDir -Path $d 6>&1 | ForEach-Object { "$_" })
        $lines[-2] | Should -Be '  1 file(s) would crash or degrade the embedding run. Fix or add to SKIP_FILES in embed_taxonomy.py before embedding.'
    }

    It 'a missing directory throws the ActionableError with this exact text and error id' {
        $missing = Join-Path ([System.IO.Path]::GetTempPath()) "tdchar-missing-$([guid]::NewGuid().ToString('N'))"
        $err = try { Test-TaxonomyDir -Path $missing } catch { $_ }
        $err.FullyQualifiedErrorId | Should -Be 'ActionableError'
        ($err.Exception.Message -replace "`r`n", "`n") | Should -Be ((@"

  Goal:     Pre-validate the taxonomy directory before embedding
  Error:    Taxonomy directory not found: $missing
  Location: Test-TaxonomyDir
  Resolve:
   1. Verify the data root is configured (.aitriad.json or `$env:AI_TRIAD_DATA_ROOT).
   2. Pass an explicit -Path to the taxonomy directory.
"@) -replace "`r`n", "`n")
    }

    It 'without -Path it scans Get-TaxonomyDir' {
        $d = script:New-Dir
        script:Write-Json $d 'a-good.json' '{"nodes":[{"id":"x-1"}]}'
        $r = InModuleScope AITriad -Parameters @{ D = $d } { param($D) Mock Get-TaxonomyDir { $D }; Test-TaxonomyDir -PassThru 6>$null }
        $r.Directory | Should -Be $d
        $r.IngestCount | Should -Be 1
    }

    It 'when embed_taxonomy.py cannot be found it warns once and uses the built-in skip list' {
        $d = script:New-Dir
        script:Write-Json $d 'embeddings.json' '{"nodes":{}}'
        script:Write-Json $d 'entity_extraction_log.json' '{"nodes":[{"node_id":"x"}]}'
        $empty = script:New-Dir
        # The loader script's location is the platform module's own (t/2075 step 2); before the move it was AITriad's RepoRoot/ModuleRoot.
        # Either way the observable behaviour pinned here is the same: no embed_taxonomy.py found -> one warning, built-in skip list.
        $rs = Get-Module RosettaStone
        $out = InModuleScope AITriad -Parameters @{ D = $d; E = $empty; RS = $rs } {
            param($D, $E, $RS)
            $saved = & $RS { $script:ModuleParent }
            & $RS { param($v) $script:ModuleParent = $v } $E
            try { $w = @(Test-TaxonomyDir -Path $D -PassThru 3>&1 6>$null) } finally { & $RS { param($v) $script:ModuleParent = $v } $saved }
            @{ Warnings = @($w | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message }); Result = @($w | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[0] }
        }
        @($out.Warnings).Count | Should -Be 1
        $out.Warnings[0] | Should -BeLike "Test-TaxonomyDir: could not parse SKIP_FILES from '*embed_taxonomy.py' — using the built-in default. If the loader's skip list has changed, results may be stale."
        $out.Result.SkipCount | Should -Be 1 -Because 'the built-in default has no entity_extraction_log.json'
        $out.Result.Problems | Should -Be 1
    }
}
