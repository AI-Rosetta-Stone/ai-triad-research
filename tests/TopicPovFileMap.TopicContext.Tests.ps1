# Tag: unit (t/1973 slice 3, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The POV bucket -> taxonomy file map of the WRITE paths (Invoke-ProposalApply, the policy reference scan) reads the topic manifest STRICTLY
    (TL t/1973#3): context swap, an invalid topic.json refuses, and no write path uses the ForRead function (gate t/1944#7).
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "povmap-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    function script:Get-RenamedPack {
        $m = script:Get-Pack
        $names = @(@('red', 'rd', 'red-nodes.json'), @('blue', 'bl', 'blue-nodes.json'), @('green', 'gr', 'green-nodes.json'))
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i][0]; $m['camps'][$i]['prefix'] = $names[$i][1]; $m['camps'][$i]['label'] = $names[$i][0].ToUpper(); $m['camps'][$i]['taxonomyFile'] = $names[$i][2] }
        $m['situations']['file'] = 'sits.json'
        $m
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'Get-TopicPovFileMap, the strict read for write paths (t/1973 slice 3)' -Tag 'unit' {
    It 'CONTEXT SWAP: the camps and their files come from the manifest, in order, then situations' {
        $root = script:New-Dir
        script:Write-Topic $root (script:Get-RenamedPack)
        $m = InModuleScope AITriad -Parameters @{ R = $root } { param($R) $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new(); Mock Get-DataRoot { $R }; Get-TopicPovFileMap }
        @($m.Keys) | Should -Be @('red', 'blue', 'green', 'situations')
        @($m.Values) | Should -Be @('red-nodes.json', 'blue-nodes.json', 'green-nodes.json', 'sits.json')
    }

    It 'absent topic.json: the built-in AI map, with ONE WARN per process and data root' {
        $root = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-DataRoot { $R }
            $out = @(1..3 | ForEach-Object { Get-TopicPovFileMap 3>&1 })
            @{ Warns = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }).Count; Map = @($out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[0] }
        }
        $r.Warns | Should -Be 1
        @($r.Map.Keys) | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'situations')
        @($r.Map.Values) | Should -Be @('accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json')
    }

    It 'an INVALID topic.json REFUSES (ActionableError naming the file); the ForRead function would have served the built-in manifest' {
        $root = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $root 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-DataRoot { $R }
            $err = try { $null = Get-TopicPovFileMap; $null } catch { $_ }
            @{ Err = $err; ReadOk = (@((Get-AITriadTopicManifestForRead 3>$null)['camps']).Count -gt 0) }
        }
        $r.Err | Should -Not -BeNullOrEmpty
        $r.Err.Exception.Message | Should -BeLike '*topic.json*'
        $r.ReadOk | Should -BeTrue
    }
}

Describe 'the write paths use the strict read (t/1973#3 pin)' -Tag 'unit' {
    It 'no write path calls the ForRead functions' {
        $banned = 'Get-AITriadTopicManifestForRead', 'Get-TopicNodePrefixMap', 'Get-TopicTaxonomyFileList'
        foreach ($f in 'Invoke-ProposalApply.ps1', 'PolicyRegistryCore.ps1', 'Invoke-PolicyRegistryUpdate.ps1') {
            $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' $f), [ref]$null, [ref]$null)
            $cmds = @($ast.FindAll({ $args[0] -is [System.Management.Automation.Language.CommandAst] }, $true) | ForEach-Object { $_.GetCommandName() } | Where-Object { $_ })
            @($cmds | Where-Object { $_ -in $banned }) | Should -BeNullOrEmpty -Because "$f writes taxonomy data"
        }
    }

    It 'Invoke-ProposalApply: a renamed camp resolves to ITS file and an unknown POV is still refused' {
        $root = script:New-Dir
        $tax = Join-Path $root 'taxonomy' 'Origin'
        New-Item -ItemType Directory -Path $tax -Force | Out-Null
        script:Write-Topic $root (script:Get-RenamedPack)
        [System.IO.File]::WriteAllText((Join-Path $tax 'red-nodes.json'), '{}')
        $r = InModuleScope AITriad -Parameters @{ R = $root; T = $tax } {
            param($R, $T)
            $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-DataRoot { $R }
            Mock Get-TaxonomyDir { $T }
            Mock Read-PovTaxonomyFile { throw 'stop here: the file was found' }
            @{ Red = (Invoke-ProposalApply -Proposal ([pscustomobject]@{ pov = 'red'; action = 'NEW' })); Old = (Invoke-ProposalApply -Proposal ([pscustomobject]@{ pov = 'accelerationist'; action = 'NEW' })) }
        }
        $r.Red.Error | Should -BeLike 'Failed to parse red-nodes.json*' -Because 'red resolves to red-nodes.json and the read is attempted'
        $r.Old.Error | Should -Be 'Unknown POV: accelerationist' -Because 'the old camp name is gone'
    }

    It 'the policy reference scan walks the manifest''s files; a missing one fails closed with its real file name' {
        $root = script:New-Dir
        $tax = Join-Path $root 'taxonomy' 'Origin'
        New-Item -ItemType Directory -Path $tax -Force | Out-Null
        script:Write-Topic $root (script:Get-RenamedPack)
        $err = InModuleScope AITriad -Parameters @{ R = $root; T = $tax } {
            param($R, $T)
            $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-DataRoot { $R }
            try { $null = Get-PolicyReferenceScan -TaxDir $T; $null } catch { $_ }
        }
        $err | Should -Not -BeNullOrEmpty
        $err.Exception.Message | Should -BeLike '*red-nodes.json does not exist*'
    }
}

Describe 'pins (Quality p/43#670)' -Tag 'unit' {
    It 'Read-PolicyPovFile reads the manifest-named file, not <key>.json, and every refusal names that file' {
        $dir = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ D = $dir } {
            param($D)
            $o = @{}
            [System.IO.File]::WriteAllText((Join-Path $D 'red-camp.json'), '{"nodes":[{"id":"rd-1"},{"id":"rd-2"}]}')
            $o.Count = @((Read-PolicyPovFile -TaxDir $D -PovKey 'red' -FileName 'red-camp.json').nodes).Count
            $o.KeyJsonExists = Test-Path (Join-Path $D 'red.json')
            foreach ($case in @(@('parse', '{ "nodes": '), @('null', 'null'), @('nonodes', '{"x":1}'), @('empty', '{"nodes":[]}'))) {
                [System.IO.File]::WriteAllText((Join-Path $D 'blue-camp.json'), $case[1])
                $o[$case[0]] = try { $null = Read-PolicyPovFile -TaxDir $D -PovKey 'blue' -FileName 'blue-camp.json'; '' } catch { $_.Exception.Message }
            }
            $o
        }
        $r.Count | Should -Be 2
        $r.KeyJsonExists | Should -BeFalse
        foreach ($k in 'parse', 'null', 'nonodes', 'empty') {
            $r[$k] | Should -BeLike '*blue-camp.json*' -Because "the $k refusal names the manifest's file"
            $r[$k] | Should -Not -BeLike '*blue.json*'
        }
    }

    It 'Get-TopicPovFileMap skips a camp with no key or no taxonomyFile, and passes an explicit -DataRoot to the strict read' {
        $root = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:Seen = $null
            Mock Get-DataRoot { 'Z:\not-this-root' }
            Mock Get-AITriadTopicManifest {
                $script:Seen = $DataRoot
                @{ camps = @(@{ key = 'one'; taxonomyFile = 'one.json' }, @{ key = 'nofile' }, @{ taxonomyFile = 'nokey.json' }, @{ key = 'two'; taxonomyFile = 'two.json' }); situations = @{ file = 'sit.json' } }
            }
            @{ Map = (Get-TopicPovFileMap -DataRoot $R); Seen = $script:Seen }
        }
        @($r.Map.Keys) | Should -Be @('one', 'two', 'situations')
        @($r.Map.Values) | Should -Be @('one.json', 'two.json', 'sit.json')
        $r.Seen | Should -Be $root
    }

    It 'a write after a READ of the same absent topic.json still warns once (the write path has its own warn key)' {
        $root = script:New-Dir
        $n = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-DataRoot { $R }
            $null = Get-AITriadTopicManifestForRead 3>$null
            @(Get-TopicPovFileMap 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }).Count
        }
        $n | Should -Be 1
    }
}
