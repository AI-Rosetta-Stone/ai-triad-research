# Tag: unit (t/1973 slice 8, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Slice 8: New-OpEd -Pov takes the active topic's camp keys followed by their id prefixes (the literal list was accelerationist, safetyist, skeptic, acc, saf, skp),
    and Resolve-OpEdPovKey maps either form to the camp key from the manifest (it was a literal hashtable in New-OpEd).
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Dirs = [System.Collections.Generic.List[string]]::new()
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "campvs8-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $script:Dirs.Add($d); $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    function script:Get-Set([string]$Cmd, [string]$Param) {
        $p = (Get-Command $Cmd).Parameters
        $a = @($p[$Param].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateSetAttribute] })[0]
        @($a.ValidValues)
    }
}

AfterAll {
    Exit-IsolatedDataRoot
    foreach ($d in $script:Dirs) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
}

Describe 'camps + prefixes parameter (t/1973 slice 8)' -Tag 'unit' {
    It 'characterisation: New-OpEd -Pov accepts the AI pack camps then their prefixes, in order' {
        (script:Get-Set 'New-OpEd' 'Pov') | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'acc', 'saf', 'skp')
    }
    It 'characterisation: the refusal text lists the values' {
        $e = try { New-OpEd -Pov nonsense -Topic x -ErrorAction Stop; $null } catch { $_.Exception.Message }
        $e | Should -BeLike '*does not belong to the set "accelerationist,safetyist,skeptic,acc,saf,skp" specified by the ValidateSet attribute*'
    }
    It 'characterisation: Resolve-OpEdPovKey maps every accepted value to its camp key, in any case' {
        $r = InModuleScope AITriad {
            $out = [ordered]@{}
            foreach ($v in 'accelerationist', 'safetyist', 'skeptic', 'acc', 'saf', 'skp', 'ACC', 'Skeptic') { $out[$v] = Resolve-OpEdPovKey -Pov $v }
            $out
        }
        $r['accelerationist'] | Should -Be 'accelerationist'
        $r['acc'] | Should -Be 'accelerationist'
        $r['saf'] | Should -Be 'safetyist'
        $r['skp'] | Should -Be 'skeptic'
        $r['ACC'] | Should -Be 'accelerationist'
        $r['Skeptic'] | Should -Be 'skeptic'
    }

    It 'CONTEXT SWAP: renamed camps and prefixes are accepted and mapped; the old names are refused' {
        $root = script:New-Dir
        $m = script:Get-Pack
        $names = @(@('red', 'rd'), @('blue', 'bl'), @('green', 'gr'))
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i][0]; $m['camps'][$i]['prefix'] = $names[$i][1]; $m['camps'][$i]['label'] = $names[$i][0].ToUpper() }
        script:Write-Topic $root $m
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            Mock Get-DataRoot { $R }
            $probe = { param([ValidateSet([AITriadCampOrPrefixValues])][string]$X) $X }
            @{
                Values = @((New-Object AITriadCampOrPrefixValues).GetValidValues())
                Old = $(try { & $probe 'acc'; $null } catch { $_.Exception.Message })
                Prefix = (& $probe 'BL'); Key = (& $probe 'green')
                MapPrefix = Resolve-OpEdPovKey -Pov 'rd'; MapKey = Resolve-OpEdPovKey -Pov 'Blue'
                MapOld = $(try { Resolve-OpEdPovKey -Pov 'acc'; 'allowed' } catch { $_.Exception.Message })
            }
        }
        $r.Values | Should -Be @('red', 'blue', 'green', 'rd', 'bl', 'gr')
        $r.Old | Should -BeLike '*does not belong to the set "red,blue,green,rd,bl,gr"*'
        $r.Prefix | Should -Be 'BL'
        $r.Key | Should -Be 'green'
        $r.MapPrefix | Should -Be 'red'
        $r.MapKey | Should -Be 'blue'
        $r.MapOld | Should -BeLike "*'acc' is not a camp key or an id prefix of the active topic (camps: red, blue, green)*"
    }

    It 'THROUGH New-OpEd: a prefix reaches the camp it names on a renamed-camp pack (a fresh process, because PowerShell caches a ValidateSet generator''s values)' {
        $root = script:New-Dir
        $m = script:Get-Pack
        $names = @(@('red', 'rd'), @('blue', 'bl'), @('green', 'gr'))
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i][0]; $m['camps'][$i]['prefix'] = $names[$i][1]; $m['camps'][$i]['label'] = $names[$i][0].ToUpper() }
        script:Write-Topic $root $m
        $module = (Resolve-Path (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1')).Path
        $script = @'
param($Module)
Import-Module $Module -Force -WarningAction SilentlyContinue
# The step New-OpEd calls first with the camp key: record it and stop (no soul document exists for a renamed camp).
& (Get-Module AITriad) { function script:Read-OpEdSoul { param($PovKey) throw "SOUL:$PovKey" } }
foreach ($v in 'bl', 'BL', 'blue', 'BLUE', 'rd') {
    $msg = try { New-OpEd -Topic 'x' -Pov $v -VoiceOnly -ErrorAction Stop; 'no error' } catch { $_.Exception.Message }
    "$v=>$(($msg -split "`n")[0])"
}
'@
        $scriptFile = Join-Path $root 'probe.ps1'
        [System.IO.File]::WriteAllText($scriptFile, $script, [System.Text.UTF8Encoding]::new($false))
        $old = $env:AI_TRIAD_DATA_ROOT
        $env:AI_TRIAD_DATA_ROOT = $root
        try { $out = @(& pwsh -NoProfile -File $scriptFile $module 2>&1 | ForEach-Object { "$_" }) } finally { $env:AI_TRIAD_DATA_ROOT = $old }
        ($out -join "`n") | Should -BeLike '*bl=>*SOUL:blue*'
        ($out -join "`n") | Should -BeLike '*BL=>*SOUL:blue*'
        ($out -join "`n") | Should -BeLike '*blue=>*SOUL:blue*'
        ($out -join "`n") | Should -BeLike '*BLUE=>*SOUL:blue*' -Because 'a key in any case reaches the manifest key (keys are lower case by the schema)'
        ($out -join "`n") | Should -BeLike '*rd=>*SOUL:red*'
    }

    It 'a camp key wins over another camp''s prefix' {
        $root = script:New-Dir
        $m = script:Get-Pack
        $m['camps'][0]['key'] = 'bl'; $m['camps'][0]['prefix'] = 'xx'; $m['camps'][0]['label'] = 'BL'
        $m['camps'][1]['key'] = 'other'; $m['camps'][1]['prefix'] = 'bl'; $m['camps'][1]['label'] = 'Other'
        script:Write-Topic $root $m
        $r = InModuleScope AITriad -Parameters @{ R = $root } { param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            Mock Get-DataRoot { $R }
            Resolve-OpEdPovKey -Pov 'bl'
        }
        $r | Should -Be 'bl'
    }

    It 'FALLBACK: no topic.json and an invalid topic.json both serve the built-in camps plus prefixes' {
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
                $out[$d[0]] = @((New-Object AITriadCampOrPrefixValues).GetValidValues() 3>$null)
            }
            $out
        }
        $r.None | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'acc', 'saf', 'skp')
        $r.Bad | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'acc', 'saf', 'skp')
    }

    It 'the prefix read is quiet too: under a fallback manifest the generator writes no warning and the next ordinary read writes it once' {
        $none = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ N = $none } {
            param($N)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            $script:TopicReadPending.Clear()
            Mock Get-DataRoot { $N }
            $viaGenerator = @((New-Object AITriadCampOrPrefixValues).GetValidValues() 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
            $first = @(Get-TopicNodePrefixMap 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
            $second = @(Get-TopicNodePrefixMap 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
            @{ Generator = $viaGenerator.Count; First = $first.Count; Second = $second.Count; Quiet = $script:TopicReadQuiet }
        }
        $r.Generator | Should -Be 0
        $r.First | Should -Be 1
        $r.Second | Should -Be 0
        $r.Quiet | Should -BeFalse -Because 'the quiet flag is reset after the read'
    }

    It 'a failing manifest read names the cause and never gives an empty set' {
        $r = InModuleScope AITriad {
            Mock Get-TopicNodePrefixMap { throw 'cannot read the topic' }
            try { $null = (New-Object AITriadCampOrPrefixValues).GetValidValues(); 'no error' } catch { $_.Exception.Message }
        }
        $r | Should -BeLike '*AITriad could not read the active topic*'
    }
}
