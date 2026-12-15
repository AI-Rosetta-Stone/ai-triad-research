# Tag: unit (t/1973, platform separation phase 2 H slice 1)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The taxonomy file list of Get-TaxonomyNodeIdSet follows the topic manifest (context-swap test, fallback tests; gate t/1944#7).
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "topicid-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $d }
    function script:Write-Nodes([string]$Dir, [string]$File, [string[]]$Ids) {
        [System.IO.File]::WriteAllText((Join-Path $Dir $File), ([ordered]@{ nodes = @($Ids | ForEach-Object { [ordered]@{ id = $_ } }) } | ConvertTo-Json -Depth 4), [System.Text.UTF8Encoding]::new($false))
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'taxonomy file list from the topic manifest (t/1973 slice 1)' -Tag 'unit' {
    It 'CONTEXT SWAP: a manifest that renames and reorders the camp files decides which files are read' {
        $tax = script:New-Dir
        script:Write-Nodes $tax 'camp-b.json' @('bb-001')
        script:Write-Nodes $tax 'camp-a.json' @('aa-001')
        script:Write-Nodes $tax 'accelerationist.json' @('acc-beliefs-001')   # the OLD name: must NOT be read now
        script:Write-Nodes $tax 'story.json' @('st-001')
        $r = InModuleScope AITriad -Parameters @{ T = $tax } {
            param($T)
            $script:TopicManifestReadCache = @{}
            $script:TaxonomyNodeIdSet = $null; $script:TaxonomyNodeIdSetTimestamp = [datetime]::MinValue
            Mock Get-TaxonomyDir { $T }
            Mock Get-DataRoot { $T }
            Mock Get-AITriadTopicManifest {
                @{ camps = @(@{ key = 'b'; taxonomyFile = 'camp-b.json' }, @{ key = 'a'; taxonomyFile = 'camp-a.json' }); situations = @{ prefix = 'st'; file = 'story.json' } }
            }
            $set = Get-TaxonomyNodeIdSet; @{ Files = @(Get-TopicTaxonomyFileList); Ids = @($set | Sort-Object) }
        }
        $r.Files | Should -Be @('camp-b.json', 'camp-a.json', 'story.json')
        $r.Ids | Should -Be @('aa-001', 'bb-001', 'st-001')
        $r.Ids | Should -Not -Contain 'acc-beliefs-001'
    }

    It 'FALLBACK, no topic.json: the built-in AI file list; the fallback logs ONE WARN naming the data root (t/2100)' {
        $root = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            Mock Get-DataRoot { $R }
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            $out = @(1..2 | ForEach-Object { Get-AITriadTopicManifestForRead 3>&1 4>&1 })
            @{ Warns = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }).Count
               Warn = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message })
               Verbose = @($out | Where-Object { $_ -is [System.Management.Automation.VerboseRecord] }).Count
               Files = @(Get-TopicTaxonomyFileList) }
        }
        $r.Files | Should -Be @('accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json')
        $r.Warns | Should -Be 1
        $r.Verbose | Should -Be 0
        $r.Warn[0] | Should -BeLike "topic.json not found at '$([WildcardPattern]::Escape($root))*'; using the built-in AI Triad topic manifest*"
    }

    It 'FALLBACK, invalid topic.json: a READ serves the built-in list with an ERROR warning that names the file' {
        $root = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $root 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-DataRoot { $R }
            $out = @(Get-AITriadTopicManifestForRead 3>&1)
            @{ Warns = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message }); Files = @(Get-TopicTaxonomyFileList) }
        }
        $r.Files | Should -Be @('accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json')
        @($r.Warns).Count | Should -Be 1
        $r.Warns[0] | Should -BeLike "ERROR: topic.json at '$([WildcardPattern]::Escape($root))*topic.json' is invalid [[]schema_invalid[]]; this read uses the built-in AI topic manifest. *Error: *topic.json is not valid JSON: *"
    }

    It 'a WRITE path is not softened: Get-AITriadTopicManifest still throws on the same invalid file' {
        $root = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $root 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
        { InModuleScope AITriad -Parameters @{ R = $root } { param($R) Get-AITriadTopicManifest -DataRoot $R } } | Should -Throw
    }

    It 'a changed topic.json is re-read (the cache is keyed on its size and write time)' {
        $root = script:New-Dir
        $valid = (Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50)
        $valid['camps'][0]['taxonomyFile'] = 'renamed-first.json'
        [System.IO.File]::WriteAllText((Join-Path $root 'topic.json'), ($valid | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))
        $files = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}
            Mock Get-DataRoot { $R }
            @(Get-TopicTaxonomyFileList)
        }
        $files[0] | Should -Be 'renamed-first.json'
        $files.Count | Should -Be 4
    }

    It 'a rewrite is re-read: read, rewrite with another first file name, read again returns the new name' {
        $root = script:New-Dir
        $valid = (Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50)
        $p = Join-Path $root 'topic.json'
        $valid['camps'][0]['taxonomyFile'] = 'first-a.json'
        [System.IO.File]::WriteAllText($p, ($valid | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))
        $r = InModuleScope AITriad -Parameters @{ R = $root; M = $valid; P = $p } {
            param($R, $M, $P)
            $script:TopicManifestReadCache = @{}
            Mock Get-DataRoot { $R }
            $one = @(Get-TopicTaxonomyFileList)
            $M['camps'][0]['taxonomyFile'] = 'second-bb.json'
            [System.IO.File]::WriteAllText($P, ($M | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))
            $two = @(Get-TopicTaxonomyFileList)
            @{ One = $one[0]; Two = $two[0] }
        }
        $r.One | Should -Be 'first-a.json'
        $r.Two | Should -Be 'second-bb.json'
    }

    It 'FALLBACK, an unexpected failure with no TopicCode is reported as [unreadable] and still serves the built-in list' {
        $root = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $root 'topic.json'), '{}', [System.Text.UTF8Encoding]::new($false))
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            Mock Get-DataRoot { $R }
            Mock Get-AITriadTopicManifest { throw 'disk on fire' }
            $out = @(Get-AITriadTopicManifestForRead 3>&1)
            @{ Warns = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message }); Files = @(Get-TopicTaxonomyFileList) }
        }
        @($r.Warns).Count | Should -Be 1
        $r.Warns[0] | Should -BeLike "ERROR: topic.json at '*topic.json' is invalid [[]unreadable[]]; this read uses the built-in AI topic manifest."
        $r.Files | Should -Be @('accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json')
    }

    It 'returns a copy: a caller that edits the manifest it got does not change the next read' {
        $root = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}
            Mock Get-DataRoot { $R }
            $first = Get-AITriadTopicManifestForRead
            $first['camps'][0]['taxonomyFile'] = 'tampered.json'
            $first['camps'] = @()
            $second = Get-AITriadTopicManifestForRead
            @{ Files = @(Get-TopicTaxonomyFileList -Manifest $second) }
        }
        $r.Files | Should -Be @('accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json')
    }

    It 'returns a copy on a cache HIT too: editing the second read does not change the third' {
        $root = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}
            Mock Get-DataRoot { $R }
            $null = Get-AITriadTopicManifestForRead
            $hit = Get-AITriadTopicManifestForRead
            $hit['camps'][0]['taxonomyFile'] = 'tampered.json'
            $hit['camps'] = @()
            $third = Get-AITriadTopicManifestForRead
            @{ Files = @(Get-TopicTaxonomyFileList -Manifest $third) }
        }
        $r.Files | Should -Be @('accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json')
    }

    It 'keeps one cache entry per topic.json path across rewrites' {
        $root = script:New-Dir
        $valid = (Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50)
        $n = InModuleScope AITriad -Parameters @{ R = $root; M = $valid } {
            param($R, $M)
            $script:TopicManifestReadCache = @{}
            Mock Get-DataRoot { $R }
            foreach ($i in 1..4) {
                $M['camps'][0]['taxonomyFile'] = "first-$i.json"
                $p = Join-Path $R 'topic.json'
                [System.IO.File]::WriteAllText($p, ($M | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))
                (Get-Item $p).LastWriteTimeUtc = [datetime]::UtcNow.AddMinutes($i)
                $null = Get-AITriadTopicManifestForRead
            }
            $script:TopicManifestReadCache.Count
        }
        $n | Should -Be 1
    }
}
