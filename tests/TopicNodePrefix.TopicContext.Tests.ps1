# Tag: unit (t/1973 slice 2, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The id-prefix maps follow the topic manifest (context-swap test, fallbacks, cache; gate t/1944#7).
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "topicpfx-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    # A manifest whose camps are renamed and re-prefixed (still schema-valid: only key/prefix/label change; the schema fixes the situations prefix to 'sit').
    function script:Get-RenamedPack {
        $m = script:Get-Pack
        $names = @(@('red', 'rd'), @('blue', 'bl'), @('green', 'gr'))
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i][0]; $m['camps'][$i]['prefix'] = $names[$i][1]; $m['camps'][$i]['label'] = $names[$i][0].ToUpper() }
        $m
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'id-prefix maps from the topic manifest (t/1973 slice 2)' -Tag 'unit' {
    It 'CONTEXT SWAP: a manifest with renamed camps and prefixes decides every map, and the old prefixes are gone' {
        $root = script:New-Dir
        script:Write-Topic $root (script:Get-RenamedPack)
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            Mock Get-DataRoot { $R }
            @{
                Claim = @('rd-beliefs-001', 'bl-desires-002', 'gr-intentions-003', 'sit-004', 'acc-beliefs-001') | ForEach-Object { "$_=$(Get-ClaimNodePov $_)" }
                Pov   = @('rd-beliefs-001', 'sit-001', 'acc-001') | ForEach-Object { "$_=$(Get-POVSummaryNodePov -NodeId $_)" }
                Bdi   = @(Get-BdiScopedNodeIds -AllNodeIds @('rd-beliefs-001', 'bl-beliefs-001', 'acc-beliefs-001') -Pov 'red' -Category $null -CategoryMap @{} -Context 'ctx')
                OldPov = @(Get-BdiScopedNodeIds -AllNodeIds @('rd-beliefs-001', 'acc-beliefs-001') -Pov 'accelerationist' -Category $null -CategoryMap @{} -Context 'ctx')
            }
        }
        $r.Claim | Should -Be @('rd-beliefs-001=red', 'bl-desires-002=blue', 'gr-intentions-003=green', 'sit-004=situations', 'acc-beliefs-001=')
        $r.Pov | Should -Be @('rd-beliefs-001=red', 'sit-001=situations', 'acc-001=')
        @($r.Bdi) | Should -Be @('rd-beliefs-001')
        @($r.OldPov) | Should -Be @('rd-beliefs-001', 'acc-beliefs-001') -Because 'an unknown POV is not scoped'
    }

    It 'FALLBACK, no topic.json: the built-in AI maps' {
        $root = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-DataRoot { $R }
            (Get-TopicNodePrefixMap 3>$null)
        }
        @($r.PovByGlob.Keys) | Should -Be @('acc-*', 'saf-*', 'skp-*', 'sit-*')
        @($r.PovByGlob.Values) | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'situations')
        $r.PrefixByPov['skeptic'] | Should -Be 'skp-'
        $r.PrefixByPov.ContainsKey('Skeptic') | Should -BeTrue -Because 'the lookup is case-insensitive like the hashtable it replaced'
        $r.PrefixByPov.ContainsKey('situations') | Should -BeFalse
    }

    It 'FALLBACK, invalid topic.json: the built-in AI maps (the read never throws)' {
        $root = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $root 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
        $keys = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-DataRoot { $R }
            @((Get-TopicNodePrefixMap 3>$null).PovByGlob.Keys)
        }
        $keys | Should -Be @('acc-*', 'saf-*', 'skp-*', 'sit-*')
    }

    It 'a rewritten topic.json is re-read, and the cache holds one entry per path' {
        $root = script:New-Dir
        $m = script:Get-RenamedPack
        script:Write-Topic $root $m
        $r = InModuleScope AITriad -Parameters @{ R = $root; M = $m } {
            param($R, $M)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            Mock Get-DataRoot { $R }
            $first = @((Get-TopicNodePrefixMap).PovByGlob.Keys)
            $M['camps'][0]['prefix'] = 'zzzz'
            [System.IO.File]::WriteAllText((Join-Path $R 'topic.json'), ($M | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))
            $second = @((Get-TopicNodePrefixMap).PovByGlob.Keys)
            @{ First = $first; Second = $second; Entries = $script:TopicNodePrefixCache.Count }
        }
        $r.First[0] | Should -Be 'rd-*'
        $r.Second[0] | Should -Be 'zzzz-*'
        $r.Entries | Should -Be 1
    }

    It 'a second call with the file unchanged returns the cached maps (no manifest re-read)' {
        $root = script:New-Dir
        script:Write-Topic $root (script:Get-RenamedPack)
        $same = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            Mock Get-DataRoot { $R }
            $a = Get-TopicNodePrefixMap
            $b = Get-TopicNodePrefixMap
            [object]::ReferenceEquals($a, $b)
        }
        $same | Should -BeTrue
    }

    It 'PINS (Quality p/43#667): a camp with no key or no prefix is skipped, a FOURTH camp maps, an explicit -DataRoot reaches the manifest read' {
        $root = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            $script:Seen = $null
            Mock Get-DataRoot { 'Z:\not-this-root' }
            Mock Get-AITriadTopicManifestForRead {
                $script:Seen = $DataRoot
                @{ camps = @(
                    @{ key = 'one'; prefix = 'o1' }, @{ key = 'nokey' }, @{ prefix = 'np' }, @{ key = 'noprefix' },
                    @{ key = 'two'; prefix = 't2' }, @{ key = 'three'; prefix = 't3' }, @{ key = 'four'; prefix = 'f4' }
                ); situations = @{ prefix = 'sit' } }
            }
            $m = Get-TopicNodePrefixMap -DataRoot $R
            @{ Globs = @($m.PovByGlob.Keys); Vals = @($m.PovByGlob.Values); Pfx = @($m.PrefixByPov.Keys | Sort-Object); Seen = $script:Seen
               F4 = $m.PrefixByPov['four'] }
        }
        $r.Globs | Should -Be @('o1-*', 't2-*', 't3-*', 'f4-*', 'sit-*')
        $r.Vals | Should -Be @('one', 'two', 'three', 'four', 'situations')
        $r.Pfx | Should -Be @('four', 'one', 'three', 'two')
        $r.F4 | Should -Be 'f4-'
        $r.Seen | Should -Be $root -Because 'the explicit data root, not Get-DataRoot, is what the manifest read gets'
    }

    It 'PINS (Quality p/43#667): a node id is scoped to a POV by its PREFIX, not by containing it' {
        $root = script:New-Dir
        script:Write-Topic $root (script:Get-RenamedPack)
        $ids = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            Mock Get-DataRoot { $R }
            @(Get-BdiScopedNodeIds -AllNodeIds @('rd-beliefs-001', 'x-rd-001', 'sit-rd-001') -Pov 'red' -Category $null -CategoryMap @{} -Context 'ctx')
        }
        $ids | Should -Be @('rd-beliefs-001')
    }
}
