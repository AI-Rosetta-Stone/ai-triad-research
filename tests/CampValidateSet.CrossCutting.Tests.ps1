# Tag: unit (t/1973 slice 5, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Slice 5: the camps + cross-cutting + situations parameters (7 commands, and Get-Edge's two with the empty string) accept the active topic's camps
    followed by the legacy words, in the order the literal lists had (characterised first, on the literals; then on the generator).
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "campvs5-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    $script:Plain = @(
        @('Find-PolicyAction', 'POV'), @('Find-PossibleFallacy', 'POV'), @('Get-Policy', 'POV'), @('Import-AITriadDocument', 'POV'),
        @('Invoke-AttributeExtraction', 'POV'), @('Invoke-EdgeDiscovery', 'POV'), @('Invoke-HierarchyProposal', 'POV')
    )
    $script:WithEmpty = @(@('Get-Edge', 'SourcePov'), @('Get-Edge', 'TargetPov'))
    # The set a real command's parameter accepts, through the ValidateSet attribute it carries (ValidValues is read from the generator).
    function script:Get-Set([string]$Cmd, [string]$Param) {
        $p = (Get-Command $Cmd).Parameters
        $name = @($p.Keys | Where-Object { $_ -eq $Param -or $p[$_].Aliases -contains $Param })[0]
        $a = @($p[$name].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateSetAttribute] })[0]
        @($a.ValidValues)
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'camps + cross-cutting + situations parameters (t/1973 slice 5)' -Tag 'unit' {
    It 'characterisation: the accepted values for the AI pack, in order' {
        foreach ($c in $script:Plain) {
            (script:Get-Set $c[0] $c[1]) | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'cross-cutting', 'situations') -Because "$($c[0]) -$($c[1])"
        }
    }
    It 'characterisation: Get-Edge keeps the empty string (no filter) as its last value' {
        foreach ($c in $script:WithEmpty) {
            (script:Get-Set $c[0] $c[1]) | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'cross-cutting', 'situations', '') -Because "$($c[0]) -$($c[1])"
        }
    }
    It 'characterisation: the refusal text lists the values' {
        $e = try { Get-Policy -POV nonsense -ErrorAction Stop; $null } catch { $_.Exception.Message }
        $e | Should -BeLike '*does not belong to the set "accelerationist,safetyist,skeptic,cross-cutting,situations" specified by the ValidateSet attribute*'
    }

    It 'CONTEXT SWAP: renamed camps are accepted, followed by the legacy words; the old camp names are refused' {
        $root = script:New-Dir
        $m = script:Get-Pack
        $names = @(@('red', 'rd'), @('blue', 'bl'), @('green', 'gr'))
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i][0]; $m['camps'][$i]['prefix'] = $names[$i][1]; $m['camps'][$i]['label'] = $names[$i][0].ToUpper() }
        script:Write-Topic $root $m
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            Mock Get-DataRoot { $R }
            $plain = @((New-Object AITriadCampCrossCuttingSituationsValues).GetValidValues())
            $empty = @((New-Object AITriadCampCrossCuttingSituationsOrEmptyValues).GetValidValues())
            $probe = { param([ValidateSet([AITriadCampCrossCuttingSituationsValues])][string]$X) $X }
            $probe2 = { param([ValidateSet([AITriadCampCrossCuttingSituationsOrEmptyValues])][string]$X) $X }
            @{
                Plain = $plain; Empty = $empty
                Old = $(try { & $probe 'accelerationist'; $null } catch { $_.Exception.Message })
                Case = (& $probe 'BLUE'); Legacy = (& $probe 'Cross-Cutting'); Sit = (& $probe 'SITUATIONS')
                EmptyOk = (& $probe2 ''); PlainEmpty = $(try { & $probe ''; 'accepted' } catch { 'refused' })
            }
        }
        $r.Plain | Should -Be @('red', 'blue', 'green', 'cross-cutting', 'situations')
        $r.Empty | Should -Be @('red', 'blue', 'green', 'cross-cutting', 'situations', '')
        $r.Old | Should -BeLike '*does not belong to the set "red,blue,green,cross-cutting,situations"*'
        $r.Case | Should -Be 'BLUE'
        $r.Legacy | Should -Be 'Cross-Cutting'
        $r.Sit | Should -Be 'SITUATIONS'
        $r.EmptyOk | Should -Be ''
        $r.PlainEmpty | Should -Be 'refused' -Because 'only the Get-Edge shape takes the empty string'
    }

    It 'FALLBACK: no topic.json and an invalid topic.json both serve the built-in camps plus the legacy words' {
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
                $out[$d[0]] = @((New-Object AITriadCampCrossCuttingSituationsValues).GetValidValues() 3>$null)
            }
            $out
        }
        $r.None | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'cross-cutting', 'situations')
        $r.Bad | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'cross-cutting', 'situations')
    }

    It 'a failing manifest read names the cause and never gives an empty set (the base generator is shared)' {
        $r = InModuleScope AITriad {
            Mock Get-TopicNodePrefixMap { throw 'cannot read the topic' }
            try { $null = (New-Object AITriadCampCrossCuttingSituationsValues).GetValidValues(); 'no error' } catch { $_.Exception.Message }
        }
        $r | Should -BeLike '*AITriad could not read the active topic*'
    }
}
