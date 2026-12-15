# Tag: unit (t/1973 slice 7, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Slice 7: Repair-PovLineage -POV and Read-PovTaxonomyNodes -Pov take the active topic's camps then 'situations'; Get-RelevantTaxonomyNodes -POV takes
    them then 'situations' and the empty string (the order the literal lists had).
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Dirs = [System.Collections.Generic.List[string]]::new()
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "campvs7-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $script:Dirs.Add($d); $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    # The set a command's parameter accepts, through the ValidateSet attribute it carries (Read-PovTaxonomyNodes is Private, so it is read inside the module).
    function script:Get-Set([string]$Cmd, [string]$Param) {
        $p = InModuleScope AITriad -Parameters @{ C = $Cmd } { param($C) (Get-Command $C).Parameters }
        $name = @($p.Keys | Where-Object { $_ -eq $Param -or $p[$_].Aliases -contains $Param })[0]
        $a = @($p[$name].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateSetAttribute] })[0]
        @($a.ValidValues)
    }
}

AfterAll {
    Exit-IsolatedDataRoot
    foreach ($d in $script:Dirs) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
}

Describe 'camps + situations parameters (t/1973 slice 7)' -Tag 'unit' {
    It 'characterisation: <Cmd> -<Param> accepts the AI pack camps then situations, in order' -ForEach @(
        @{ Cmd = 'Repair-PovLineage'; Param = 'POV' }, @{ Cmd = 'Read-PovTaxonomyNodes'; Param = 'Pov' }
    ) {
        (script:Get-Set $Cmd $Param) | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'situations')
    }
    It 'characterisation: Get-RelevantTaxonomyNodes -POV keeps the empty string (no filter) as its last value' {
        (script:Get-Set 'Get-RelevantTaxonomyNodes' 'POV') | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'situations', '')
    }
    It 'characterisation: the refusal text lists the values' {
        $e = try { Repair-PovLineage -POV nonsense -ErrorAction Stop; $null } catch { $_.Exception.Message }
        $e | Should -BeLike '*does not belong to the set "accelerationist,safetyist,skeptic,situations" specified by the ValidateSet attribute*'
    }

    It 'CONTEXT SWAP: renamed camps are accepted followed by situations (and the empty string for the other shape); the old camp names are refused' {
        $root = script:New-Dir
        $m = script:Get-Pack
        $names = @(@('red', 'rd'), @('blue', 'bl'), @('green', 'gr'))
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i][0]; $m['camps'][$i]['prefix'] = $names[$i][1]; $m['camps'][$i]['label'] = $names[$i][0].ToUpper() }
        script:Write-Topic $root $m
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            Mock Get-DataRoot { $R }
            $probe = { param([ValidateSet([AITriadCampSituationsValues])][string]$X) $X }
            $probe2 = { param([ValidateSet([AITriadCampSituationsOrEmptyValues])][string]$X) $X }
            @{
                Plain = @((New-Object AITriadCampSituationsValues).GetValidValues())
                Empty = @((New-Object AITriadCampSituationsOrEmptyValues).GetValidValues())
                Old = $(try { & $probe 'accelerationist'; $null } catch { $_.Exception.Message })
                Case = (& $probe 'BLUE'); Sit = (& $probe 'SITUATIONS'); EmptyOk = (& $probe2 '')
                PlainEmpty = $(try { & $probe ''; 'accepted' } catch { 'refused' })
            }
        }
        $r.Plain | Should -Be @('red', 'blue', 'green', 'situations')
        $r.Empty | Should -Be @('red', 'blue', 'green', 'situations', '')
        $r.Old | Should -BeLike '*does not belong to the set "red,blue,green,situations"*'
        $r.Case | Should -Be 'BLUE'
        $r.Sit | Should -Be 'SITUATIONS'
        $r.EmptyOk | Should -Be ''
        $r.PlainEmpty | Should -Be 'refused' -Because 'only the Get-RelevantTaxonomyNodes shape takes the empty string'
    }

    It 'FALLBACK: no topic.json and an invalid topic.json both serve the built-in camps plus situations' {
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
                $out[$d[0]] = @((New-Object AITriadCampSituationsValues).GetValidValues() 3>$null)
            }
            $out
        }
        $r.None | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'situations')
        $r.Bad | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'situations')
    }

    It 'a failing manifest read names the cause and never gives an empty set' {
        $r = InModuleScope AITriad {
            Mock Get-TopicNodePrefixMap { throw 'cannot read the topic' }
            try { $null = (New-Object AITriadCampSituationsOrEmptyValues).GetValidValues(); 'no error' } catch { $_.Exception.Message }
        }
        $r | Should -BeLike '*AITriad could not read the active topic*'
    }

    It 'a generator read under a fallback manifest does not spend the once-per-process WARN: the next ordinary read still writes it' {
        $none = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ N = $none } {
            param($N)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            $script:TopicReadPending.Clear()
            Mock Get-DataRoot { $N }
            $viaGenerator = @(New-Object AITriadCampSituationsValues).GetValidValues() 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }
            $first = @(Get-TopicNodePrefixMap 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
            $second = @(Get-TopicNodePrefixMap 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
            @{ Generator = @($viaGenerator).Count; First = $first.Count; FirstText = "$($first[0])"; Second = $second.Count }
        }
        $r.Generator | Should -Be 0 -Because 'a warning at parameter-binding time goes nowhere'
        $r.First | Should -Be 1
        $r.FirstText | Should -BeLike '*topic.json not found*'
        $r.Second | Should -Be 0 -Because 'once per process'
    }
}
