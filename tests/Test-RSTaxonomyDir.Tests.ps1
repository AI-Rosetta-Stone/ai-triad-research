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

Describe 'the AITriad wrapper keeps its output (PA t/2075#9)' -Tag 'unit' {
    BeforeAll {
        function script:New-TaxDir { $d = script:New-Dir; [System.IO.File]::WriteAllText((Join-Path $d 'a.json'), '{"nodes":[{"id":"x-1"}]}'); $d }
        $script:WantProps = @('Ok', 'Directory', 'FileCount', 'IngestCount', 'SkipCount', 'Problems', 'Details')
    }

    It 'the platform -PassThru object carries TopicId, and the wrapper strips it: exactly the old properties, in the old order' {
        $d = script:New-TaxDir
        $ctx = New-RSTopicContext -Manifest (script:Get-Pack) -DataRoot 'x'
        $p = Test-RSTaxonomyDir -TopicContext $ctx -Path $d -PassThru 6>$null
        $p.TopicId | Should -Be 'ai-policy'
        $w = Test-TaxonomyDir -Path $d -PassThru 3>$null 6>$null
        @($w.PSObject.Properties.Name) | Should -Be $script:WantProps
        $w.PSObject.Properties['TopicId'] | Should -BeNullOrEmpty
        @($w.PSObject.TypeNames) | Should -Be @('System.Management.Automation.PSCustomObject', 'System.Object') -Because 'the strip is in place: no Selected.* re-typing, so a format view still applies'
        @($w.PSObject.TypeNames) | Should -Be @($p.PSObject.TypeNames)
        ($w | ConvertTo-Json -Depth 5 -Compress) | Should -Not -Match 'TopicId'
        $w.Ok | Should -BeTrue
    }

    It '<State> topic.json: the wrapper output and the messages it adds' -ForEach @(
        @{ State = 'valid'; Warns = 0; Match = $null }
        @{ State = 'absent'; Warns = 1; Match = 'topic.json not found at *' }
        @{ State = 'invalid'; Warns = 1; Match = 'ERROR: topic.json at * is invalid *' }
    ) {
        $root = script:New-Dir
        $tax = Join-Path $root 'taxonomy' 'Origin'
        New-Item -ItemType Directory -Path $tax -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $tax 'a.json'), '{"nodes":[{"id":"x-1"}]}')
        if ($State -eq 'valid') { [System.IO.File]::WriteAllText((Join-Path $root 'topic.json'), ((script:Get-Pack) | ConvertTo-Json -Depth 20)) }
        if ($State -eq 'invalid') { [System.IO.File]::WriteAllText((Join-Path $root 'topic.json'), '{ "packFormat": 1') }
        $r = InModuleScope AITriad -Parameters @{ R = $root; T = $tax } {
            param($R, $T)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-DataRoot { $R }
            $out = @(Test-TaxonomyDir -Path $T -PassThru 3>&1 6>$null)
            @{ Warns = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message })
               Result = @($out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] }) }
        }
        @($r.Result).Count | Should -Be 1
        @($r.Result[0].PSObject.Properties.Name) | Should -Be $script:WantProps
        $r.Result[0].Ok | Should -BeTrue
        @($r.Warns | Where-Object { $_ -notlike 'Test-TaxonomyDir: could not parse*' }).Count | Should -Be $Warns
        if ($Match) { @($r.Warns | Where-Object { $_ -like $Match }).Count | Should -Be 1 }
    }

    It 'a warning the platform command raised BEFORE it threw is not lost, and keeps the wrapper name' {
        $d = script:New-TaxDir
        $empty = script:New-Dir
        $rs = Get-Module RosettaStone
        $r = InModuleScope AITriad -Parameters @{ D = $d; E = $empty; RS = $rs } {
            param($D, $E, $RS)
            $saved = & $RS { $script:ModuleParent }
            & $RS { param($v) $script:ModuleParent = $v } $E
            Mock Get-ChildItem -ModuleName RosettaStone { throw 'listing failed' }
            $err = $null; $wv = $null
            try { Test-TaxonomyDir -Path $D -WarningVariable wv 3>$null 6>$null } catch { $err = $_ } finally { & $RS { param($v) $script:ModuleParent = $v } $saved }
            @{ Err = $err; Out = @($wv) }
        }
        $r.Err | Should -Not -BeNullOrEmpty
        $r.Err.Exception.Message | Should -Match 'listing failed'
        $renamed = @($r.Out | ForEach-Object { "$_" } | Where-Object { $_ -like 'Test-TaxonomyDir: could not parse SKIP_FILES from *' })
        $renamed.Count | Should -Be 1 -Because 'the warning raised before the throw must still arrive, under the wrapper''s name'
    }
}
