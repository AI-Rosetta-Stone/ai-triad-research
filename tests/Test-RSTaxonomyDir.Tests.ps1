# Tag: unit (t/2075 step 2, Test-TaxonomyDir moves to RosettaStone)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Test-RSTaxonomyDir works on a topic context (PA t/2075#7): the taxonomy directory is a context fact, the loader script is platform code,
    and the AITriad wrapper's context agrees with Get-TaxonomyDir for the AI pack.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "rstd-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
}

Describe 'TaxonomyDir is a context fact' -Tag 'unit' {
    It 'is PackRoot plus the manifest topic.taxonomyDir; absolute stays; empty without a PackRoot' {
        $m = script:Get-Pack
        $m['topic']['taxonomyDir'] = 'pack/tax'
        (New-RSTopicContext -Manifest $m -DataRoot 'd' -PackRoot (Join-Path 'C:' 'p')).TaxonomyDir | Should -Be (Join-Path (Join-Path 'C:' 'p') 'pack/tax')
        $abs = Join-Path ([System.IO.Path]::GetTempPath()) 'abs-tax'
        $m['topic']['taxonomyDir'] = $abs
        (New-RSTopicContext -Manifest $m -DataRoot 'd' -PackRoot 'x').TaxonomyDir | Should -Be $abs
        $m['topic']['taxonomyDir'] = 'pack/tax'
        (New-RSTopicContext -Manifest $m -DataRoot 'd').TaxonomyDir | Should -Be ''
        { (New-RSTopicContext -Manifest $m -DataRoot 'd' -PackRoot 'x').TaxonomyDir = 'z' } | Should -Throw
    }

    It 'for the AI pack the wrapper context and Get-TaxonomyDir agree' {
        $root = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            Mock Get-DataRoot { $R }
            @{ Ctx = (Get-AITriadTopicContext -DataRoot $R 3>$null).TaxonomyDir; Dir = (Get-TaxonomyDir) }
        }
        [System.IO.Path]::GetFullPath($r.Ctx).TrimEnd('\', '/') | Should -Be ([System.IO.Path]::GetFullPath($r.Dir).TrimEnd('\', '/'))
    }
}

Describe 'Test-RSTaxonomyDir (t/2075 step 2)' -Tag 'unit' {
    BeforeEach { Use-RSTopic -Clear }
    AfterAll { Use-RSTopic -Clear }

    It 'CONTEXT SWAP: with no -Path it scans the directory the manifest names under the PackRoot, and sees nothing of the AI layout' {
        $pack = script:New-Dir
        New-Item -ItemType Directory -Path (Join-Path $pack 'my-tax') | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $pack 'my-tax' 'red.json'), '{"nodes":[{"id":"rd-1"}]}')
        [System.IO.File]::WriteAllText((Join-Path $pack 'my-tax' 'bad.json'), '{"nodes":[{"node_id":"rd-2"}]}')
        $m = script:Get-Pack
        $m['topic']['taxonomyDir'] = 'my-tax'
        $ctx = New-RSTopicContext -Manifest $m -DataRoot $pack -PackRoot $pack
        $r = Test-RSTaxonomyDir -TopicContext $ctx -PassThru 6>$null
        $r.Directory | Should -Be (Join-Path $pack 'my-tax')
        $r.FileCount | Should -Be 2
        $r.Problems | Should -Be 1
        # the session default works too
        Use-RSTopic -TopicContext $ctx
        (Test-RSTaxonomyDir -PassThru 6>$null).Directory | Should -Be (Join-Path $pack 'my-tax')
    }

    It 'with no context and no session default it refuses; it never falls back to the AI pack' {
        { Test-RSTaxonomyDir -Path $TestDrive } | Should -Throw '*No topic was given and no session topic is set*'
    }

    It 'a missing directory is refused with text that names no AITriad config (the wrapper keeps its own text)' {
        $m = script:Get-Pack
        $ctx = New-RSTopicContext -Manifest $m -DataRoot 'd'
        $err = try { Test-RSTaxonomyDir -TopicContext $ctx } catch { $_ }
        $err.FullyQualifiedErrorId | Should -Be 'ActionableError'
        $err.Exception.Message | Should -BeLike '*Taxonomy directory not found:*'
        $err.Exception.Message | Should -Not -Match 'aitriad\.json|AI_TRIAD'
    }

    It 'finds the loader script next to the module folder, and uses its SKIP_FILES (no AITriad variable involved)' {
        $d = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $d 'entity_extraction_log.json'), '{"nodes":[{"node_id":"x"}]}')
        $ctx = New-RSTopicContext -Manifest (script:Get-Pack) -DataRoot 'd'
        $r = Test-RSTaxonomyDir -TopicContext $ctx -Path $d -PassThru 6>$null
        $r.SkipCount | Should -Be 1 -Because 'embed_taxonomy.py lists entity_extraction_log.json'
        $r.Ok | Should -BeTrue
    }
}
