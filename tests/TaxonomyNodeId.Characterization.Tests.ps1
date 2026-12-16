# Tag: unit (t/1973, platform separation phase 2 H slice 1)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterisation of Get-TaxonomyNodeIdSet / Test-TaxonomyNodeId (Private/Test-TaxonomyNodeId.ps1), written BEFORE the
    hard-coded taxonomy file list becomes a read of the topic manifest (t/1973; gate t/1944#7 item 1).
.DESCRIPTION
    Pins what the code PRODUCES: which files' node ids end up in the set, that policy ids are added, that the set is
    case-insensitive, how a missing directory / missing file / unreadable file behaves, the empty-set meaning of
    Test-TaxonomyNodeId, and the mtime cache. It does not pin the literal file names. Passes on the code before the
    change and unchanged after it.
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot

    function script:New-TaxFx([string[]]$Files, [hashtable]$Nodes, [string[]]$Policies) {
        $dir = Join-Path ([System.IO.Path]::GetTempPath()) "nodeid-$([guid]::NewGuid().ToString('N').Substring(0,8))"
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        foreach ($f in $Files) {
            $ids = @($Nodes[$f])
            $obj = [ordered]@{ nodes = @($ids | ForEach-Object { [ordered]@{ id = $_; label = "L $_" } }) }
            [System.IO.File]::WriteAllText((Join-Path $dir $f), ($obj | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
        }
        if ($Policies) {
            $pol = [ordered]@{ policies = @($Policies | ForEach-Object { [ordered]@{ id = $_ } }) }
            [System.IO.File]::WriteAllText((Join-Path $dir 'policy_actions.json'), ($pol | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
        }
        $dir
    }
    function script:Get-IdsFrom([string]$Dir) {
        InModuleScope AITriad -Parameters @{ D = $Dir } {
            param($D)
            $script:TaxonomyNodeIdSet = $null; $script:TaxonomyNodeIdSetTimestamp = [datetime]::MinValue
            Mock Get-TaxonomyDir { $D }
            $set = Get-TaxonomyNodeIdSet
            , @($set | Sort-Object)
        }
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'Get-TaxonomyNodeIdSet (t/1973 characterisation)' -Tag 'unit' {

    It 'collects the node ids of the four taxonomy files and the policy ids' {
        $d = script:New-TaxFx -Files 'accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json' `
            -Nodes @{ 'accelerationist.json' = @('acc-beliefs-001'); 'safetyist.json' = @('saf-beliefs-001', 'saf-desires-002'); 'skeptic.json' = @('skp-beliefs-001'); 'situations.json' = @('sit-001') } `
            -Policies @('pol-001', 'pol-002')
        $ids = script:Get-IdsFrom $d
        $ids | Should -Be @('acc-beliefs-001', 'pol-001', 'pol-002', 'saf-beliefs-001', 'saf-desires-002', 'sit-001', 'skp-beliefs-001')
    }

    It 'ignores a taxonomy file that is not one of the topic files (a stray file is not read)' {
        $d = script:New-TaxFx -Files 'accelerationist.json', 'extra.json' -Nodes @{ 'accelerationist.json' = @('acc-beliefs-001'); 'extra.json' = @('zzz-001') }
        (script:Get-IdsFrom $d) | Should -Be @('acc-beliefs-001')
    }

    It 'skips a missing topic file without failing' {
        $d = script:New-TaxFx -Files 'skeptic.json' -Nodes @{ 'skeptic.json' = @('skp-beliefs-001') }
        (script:Get-IdsFrom $d) | Should -Be @('skp-beliefs-001')
    }

    It 'skips an unreadable topic file and keeps the others' {
        $d = script:New-TaxFx -Files 'safetyist.json' -Nodes @{ 'safetyist.json' = @('saf-beliefs-001') }
        [System.IO.File]::WriteAllText((Join-Path $d 'skeptic.json'), '{ not json', [System.Text.UTF8Encoding]::new($false))
        (script:Get-IdsFrom $d) | Should -Be @('saf-beliefs-001')
    }

    It 'is case-insensitive' {
        $d = script:New-TaxFx -Files 'accelerationist.json' -Nodes @{ 'accelerationist.json' = @('acc-beliefs-001') }
        $r = InModuleScope AITriad -Parameters @{ D = $d } {
            param($D)
            $script:TaxonomyNodeIdSet = $null; $script:TaxonomyNodeIdSetTimestamp = [datetime]::MinValue
            Mock Get-TaxonomyDir { $D }
            Test-TaxonomyNodeId -NodeId 'ACC-Beliefs-001'
        }
        $r | Should -BeTrue
    }

    It 'returns $null when the taxonomy directory is missing, and Test-TaxonomyNodeId then accepts any id (validation skipped)' {
        $r = InModuleScope AITriad {
            $script:TaxonomyNodeIdSet = $null; $script:TaxonomyNodeIdSetTimestamp = [datetime]::MinValue
            Mock Get-TaxonomyDir { Join-Path ([System.IO.Path]::GetTempPath()) 'nodeid-no-such-dir' }
            @{ Set = (Get-TaxonomyNodeIdSet); Any = (Test-TaxonomyNodeId -NodeId 'whatever-001') }
        }
        $r.Set | Should -BeNullOrEmpty
        $r.Any | Should -BeTrue
    }

    It 'Test-TaxonomyNodeId: a listed id is true, an unlisted id is false, a blank id is false' {
        $d = script:New-TaxFx -Files 'accelerationist.json' -Nodes @{ 'accelerationist.json' = @('acc-beliefs-001') }
        $r = InModuleScope AITriad -Parameters @{ D = $d } {
            param($D)
            $script:TaxonomyNodeIdSet = $null; $script:TaxonomyNodeIdSetTimestamp = [datetime]::MinValue
            Mock Get-TaxonomyDir { $D }
            @((Test-TaxonomyNodeId -NodeId 'acc-beliefs-001'), (Test-TaxonomyNodeId -NodeId 'acc-beliefs-999'), (Test-TaxonomyNodeId -NodeId ' '))
        }
        $r | Should -Be @($true, $false, $false)
    }

    It 'reuses the cached set until a taxonomy file is newer, then reloads' {
        $d = script:New-TaxFx -Files 'accelerationist.json' -Nodes @{ 'accelerationist.json' = @('acc-beliefs-001') }
        $r = InModuleScope AITriad -Parameters @{ D = $d } {
            param($D)
            $script:TaxonomyNodeIdSet = $null; $script:TaxonomyNodeIdSetTimestamp = [datetime]::MinValue
            Mock Get-TaxonomyDir { $D }
            $first = Get-TaxonomyNodeIdSet
            $again = Get-TaxonomyNodeIdSet
            $same = [object]::ReferenceEquals($first, $again)
            $p = Join-Path $D 'accelerationist.json'
            [System.IO.File]::WriteAllText($p, '{"nodes":[{"id":"acc-beliefs-001"},{"id":"acc-beliefs-002"}]}')
            (Get-Item $p).LastWriteTimeUtc = [datetime]::UtcNow.AddMinutes(5)
            $reloaded = Get-TaxonomyNodeIdSet
            @{ Same = $same; Reloaded = $reloaded.Contains('acc-beliefs-002'); Count = $reloaded.Count }
        }
        $r.Same | Should -BeTrue
        $r.Reloaded | Should -BeTrue
        $r.Count | Should -Be 2
    }
}
