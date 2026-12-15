# Tag: unit (t/1973 slice 4, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The camp ValidateSet generators follow the topic manifest (context swap, fallbacks, parallel runspace, re-import; gate t/1944#7, PA t/1973#22).
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "campvs-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    function script:Get-RenamedPack {
        $m = script:Get-Pack
        $names = @(@('red', 'rd'), @('blue', 'bl'), @('green', 'gr'))
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i][0]; $m['camps'][$i]['prefix'] = $names[$i][1]; $m['camps'][$i]['label'] = $names[$i][0].ToUpper() }
        $m
    }
    # The values and the refusal text of a real command's camp parameter, through the attribute the command carries.
    function script:Get-CampParam([string]$Cmd, [string]$Param) {
        $a = @((Get-Command $Cmd).Parameters[$Param].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateSetAttribute] })[0]
        $a
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'camp ValidateSet generators (t/1973 slice 4)' -Tag 'unit' {
    It 'CONTEXT SWAP: renamed camps are the accepted values of every edited command, and the old names are refused' {
        $root = script:New-Dir
        script:Write-Topic $root (script:Get-RenamedPack)
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
            Mock Get-DataRoot { $R }
            $vals = @{}
            foreach ($c in @(@('Find-OrganizationByPOV', 'Pov'), @('Get-AITClaim', 'Pov'), @('Invoke-BDIWeightAssignment', 'POV'), @('Repair-PovAttributes', 'POV'), @('Repair-PovDescriptions', 'POV'), @('Get-Summary', 'Pov'), @('Get-Situation', 'Camp'))) {
                $a = @((Get-Command $c[0]).Parameters[$c[1]].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateSetAttribute] })[0]
                $vals[$c[0]] = @($a.ValidValues)
            }
            $probe = { param([ValidateSet([AITriadCampValues])][string]$X) $X }
            $old = try { & $probe 'accelerationist'; $null } catch { $_.Exception.Message }
            $new = & $probe 'BLUE'
            @{ Vals = $vals; Old = $old; New = $new }
        }
        foreach ($c in 'Find-OrganizationByPOV', 'Get-AITClaim', 'Invoke-BDIWeightAssignment', 'Repair-PovAttributes', 'Repair-PovDescriptions', 'Get-Summary') {
            $r.Vals[$c] | Should -Be @('red', 'blue', 'green') -Because "$c's camp parameter follows the manifest"
        }
        $r.Vals['Get-Situation'] | Should -Be @('red', 'blue', 'green', '')
        $r.Old | Should -BeLike "*does not belong to the set*red,blue,green*"
        $r.New | Should -Be 'BLUE' -Because 'the set is case-insensitive like the literal one'
    }

    It 'FALLBACK: no topic.json and an invalid topic.json both serve the built-in AI camps, and nothing throws' {
        $none = script:New-Dir
        $bad = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $bad 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
        $r = InModuleScope AITriad -Parameters @{ N = $none; B = $bad } {
            param($N, $B)
            $out = @{}
            foreach ($k in 'N', 'B') {
                $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
                $root = if ($k -eq 'N') { $N } else { $B }
                Mock Get-DataRoot { $root }.GetNewClosure()
                $a = @((Get-Command Get-Summary).Parameters['Pov'].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateSetAttribute] })[0]
                $out[$k] = @($a.ValidValues 3>$null 2>$null)
            }
            $out
        }
        $r['N'] | Should -Be @('accelerationist', 'safetyist', 'skeptic')
        $r['B'] | Should -Be @('accelerationist', 'safetyist', 'skeptic')
    }

    It 'a refusal reads exactly as the literal set refused (the generator changes nothing the user sees)' {
        $msg = try { Get-Summary -Pov 'bogus' } catch { $_.Exception.Message }
        $msg | Should -BeLike "*Cannot validate argument on parameter 'Pov'*bogus*does not belong to the set*accelerationist,safetyist,skeptic*"
    }

    It 'still validates in the main runspace AFTER a parallel runspace has run and ended (no static state)' {
        $vals = 1..3 | ForEach-Object -Parallel {
            $a = @((Get-Command Get-Date).Parameters.Keys) ; 1
        } -ThrottleLimit 3
        $vals.Count | Should -Be 3
        $after = @((script:Get-CampParam 'Get-Summary' 'Pov').ValidValues)
        $after | Should -Be @('accelerationist', 'safetyist', 'skeptic')
        $pass = & { param([ValidateSet([AITriadCampValues])][string]$X) $X } 'skeptic'
        $pass | Should -Be 'skeptic'
        $job = Start-ThreadJob -ScriptBlock { 1 } -ErrorAction SilentlyContinue
        if ($job) { $null = $job | Wait-Job | Receive-Job; $job | Remove-Job }
        @((script:Get-CampParam 'Get-Situation' 'Camp').ValidValues) | Should -Be @('accelerationist', 'safetyist', 'skeptic', '')
    }

    It 'importing the module again does not fail on the already-compiled generator type' {
        { Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue } | Should -Not -Throw
        { Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue } | Should -Not -Throw
        @((script:Get-CampParam 'Get-Summary' 'Pov').ValidValues) | Should -Be @('accelerationist', 'safetyist', 'skeptic')
    }

    It 'a camp with no prefix is not offered as a value (the same camps the id-prefix maps know)' {
        $r = InModuleScope AITriad -Parameters @{ R = (script:New-Dir) } {
            param($R)
            $script:TopicNodePrefixCache = @{}
            Mock Get-AITriadTopicManifestForRead { @{ camps = @(@{ key = 'one'; prefix = 'o1' }, @{ key = 'noprefix' }, @{ prefix = 'np' }, @{ key = 'two'; prefix = 't2' }); situations = @{ prefix = 'sit' } } }
            try { @((Get-TopicNodePrefixMap -DataRoot $R).CampKeys) } finally { $script:TopicNodePrefixCache = @{} }
        }
        $r | Should -Be @('one', 'two')
    }

    It 'a manifest read that errors, or a manifest with no camps, THROWS a clear error (never an empty set that refuses everything)' {
        $root = script:New-Dir
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $savedRoot = $env:AI_TRIAD_DATA_ROOT
            $probe = { param([ValidateSet([AITriadCampValues])][string]$X) $X }
            $out = @{}
            try {
                # A real fault: the data root names a drive that does not exist, so the manifest read errors.
                $env:AI_TRIAD_DATA_ROOT = 'NoSuchDrive:/x'
                $out.ErrStop = try { $ErrorActionPreference = 'Stop'; $null = (& $probe 'skeptic' 3>$null); '' } catch { $_.Exception.ToString() } finally { $ErrorActionPreference = 'Continue' }
                $e = $null
                try { $ErrorActionPreference = 'Stop'; $null = (& $probe 'skeptic' 3>$null) } catch { $e = $_.Exception } finally { $ErrorActionPreference = 'Continue' }
                while ($e -and $e -isnot [System.InvalidOperationException]) { $e = $e.InnerException }
                $out.StopChainFound = [bool]$e
                $out.StopMessage = if ($e) { $e.Message } else { '' }
                $out.StopHasInner = [bool]($e -and $e.InnerException)
                $out.Err = try { $null = (& $probe 'skeptic' 3>$null 2>$null); '' } catch { $_.Exception.ToString() }
                # A manifest read that returns no camps.
                $env:AI_TRIAD_DATA_ROOT = $R
                $path = Join-Path $R 'topic.json'
                $script:TopicNodePrefixCache[$path] = @{ Stamp = (Get-TopicManifestFileStamp -Path $path); Maps = @{ CampKeys = @() } }
                $out.Zero = try { $null = (& $probe 'skeptic'); '' } catch { $_.Exception.ToString() }
            } finally { $script:TopicNodePrefixCache = @{}; $env:AI_TRIAD_DATA_ROOT = $savedRoot }
            $out
        }
        $r.Err | Should -BeLike "*could not read the active topic's camps*NoSuchDrive*"
        $r.ErrStop | Should -BeLike "*could not read the active topic's camps*NoSuchDrive*" -Because 'a caller with ErrorActionPreference Stop gets the same clear error'
        $r.StopChainFound | Should -BeTrue -Because 'the generator rethrows its own InvalidOperationException in Stop mode'
        $r.StopMessage | Should -BeLike "*could not read the active topic's camps*Cannot find drive*" -Because 'the rethrown message carries the cause'
        $r.StopHasInner | Should -BeTrue -Because 'the original exception stays as InnerException'
        $r.Zero | Should -BeLike "*found no camps in the active topic's manifest*"
    }
}
