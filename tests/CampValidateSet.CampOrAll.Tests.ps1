# Tag: unit (t/1973 slice 6, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Slice 6: -POV on Get-IngestionPriority and Get-TopicFrequency accepts the active topic's camps followed by 'all', the order the literal list had.
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Dirs = [System.Collections.Generic.List[string]]::new()
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "campvs6-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $script:Dirs.Add($d); $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    $script:Cmds = @('Get-IngestionPriority', 'Get-TopicFrequency')
    function script:Get-Set([string]$Cmd, [string]$Param) {
        $p = (Get-Command $Cmd).Parameters
        $name = @($p.Keys | Where-Object { $_ -eq $Param -or $p[$_].Aliases -contains $Param })[0]
        $a = @($p[$name].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateSetAttribute] })[0]
        @($a.ValidValues)
    }
}

AfterAll {
    Exit-IsolatedDataRoot
    foreach ($d in $script:Dirs) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
}

Describe 'camps + all parameters (t/1973 slice 6)' -Tag 'unit' {
    It 'characterisation: <Cmd> -POV accepts the AI pack camps then all, in order' -ForEach @(@{ Cmd = 'Get-IngestionPriority' }, @{ Cmd = 'Get-TopicFrequency' }) {
        (script:Get-Set $Cmd 'POV') | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'all')
    }
    It 'characterisation: the refusal text lists the values' {
        $e = try { Get-TopicFrequency -POV nonsense -ErrorAction Stop; $null } catch { $_.Exception.Message }
        $e | Should -BeLike '*does not belong to the set "accelerationist,safetyist,skeptic,all" specified by the ValidateSet attribute*'
    }

    It 'CONTEXT SWAP: renamed camps are accepted followed by all; the old camp names are refused' {
        $root = script:New-Dir
        $m = script:Get-Pack
        $names = @(@('red', 'rd'), @('blue', 'bl'), @('green', 'gr'))
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i][0]; $m['camps'][$i]['prefix'] = $names[$i][1]; $m['camps'][$i]['label'] = $names[$i][0].ToUpper() }
        script:Write-Topic $root $m
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            Mock Get-DataRoot { $R }
            $probe = { param([ValidateSet([AITriadCampOrAllValues])][string]$X) $X }
            @{
                Values = @((New-Object AITriadCampOrAllValues).GetValidValues())
                Old = $(try { & $probe 'accelerationist'; $null } catch { $_.Exception.Message })
                Case = (& $probe 'BLUE'); All = (& $probe 'ALL'); Empty = $(try { & $probe ''; 'accepted' } catch { 'refused' })
            }
        }
        $r.Values | Should -Be @('red', 'blue', 'green', 'all')
        $r.Old | Should -BeLike '*does not belong to the set "red,blue,green,all"*'
        $r.Case | Should -Be 'BLUE'
        $r.All | Should -Be 'ALL'
        $r.Empty | Should -Be 'refused'
    }

    It 'FALLBACK: no topic.json and an invalid topic.json both serve the built-in camps plus all' {
        $none = script:New-Dir
        $bad = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $bad 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
        $r = InModuleScope AITriad -Parameters @{ N = $none; B = $bad } {
            param($N, $B)
            $out = @{}
            foreach ($d in @(@('None', $N), @('Bad', $B))) {
                $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
                $root = $d[1]
                Mock Get-DataRoot { $root }
                $out[$d[0]] = @((New-Object AITriadCampOrAllValues).GetValidValues() 3>$null)
            }
            $out
        }
        $r.None | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'all')
        $r.Bad | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'all')
    }

    It 'a failing manifest read names the cause and never gives an empty set' {
        $r = InModuleScope AITriad {
            Mock Get-TopicNodePrefixMap { throw 'cannot read the topic' }
            try { $null = (New-Object AITriadCampOrAllValues).GetValidValues(); 'no error' } catch { $_.Exception.Message }
        }
        $r | Should -BeLike '*AITriad could not read the active topic*'
    }
}
