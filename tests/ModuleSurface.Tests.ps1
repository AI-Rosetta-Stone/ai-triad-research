# Tag: baseline (t/2075, platform separation phase 7 step 0)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The public surface of AITriad (exported names, syntax, parameters, output types, help hash) equals tests/baselines/module-surface.json.
.DESCRIPTION
    Moving a command into RosettaStone and leaving a wrapper in AITriad must change none of this. The snapshot is produced by
    scripts/Measure-ModuleSurface.ps1. Refresh after a deliberate change: $env:AITRIAD_UPDATE_SNAPSHOTS = '1', re-run, review the diff.
    Also pins the ValidateSet-generator behaviour t/1973 relies on (a class instead of a literal list: same error, same completion).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    $script:Repo = Join-Path $PSScriptRoot '..'
    $script:Baseline = Join-Path $PSScriptRoot 'baselines' 'module-surface.json'
    $script:Now = & (Join-Path $script:Repo 'scripts' 'Measure-ModuleSurface.ps1') -NoWrite
    if ($env:AITRIAD_UPDATE_SNAPSHOTS -eq '1') {
        [System.IO.File]::WriteAllText($script:Baseline, ((($script:Now | ConvertTo-Json -Depth 8) -replace "`r`n", "`n") + "`n"), [System.Text.UTF8Encoding]::new($false))
    }
    $script:Old = Get-Content -Raw -LiteralPath $script:Baseline | ConvertFrom-Json -AsHashtable
    $script:NowH = ($script:Now | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable)
}

Describe 'AITriad public surface (t/2075 step 0)' -Tag 'baseline' {
    It 'exports exactly the 273 names of the baseline (266 functions, 7 aliases)' {
        $script:NowH.totals.names | Should -Be 273
        @($script:NowH.commands.Keys | Sort-Object) | Should -Be @($script:Old.commands.Keys | Sort-Object)
        @($script:NowH.aliases.Keys | Sort-Object) | Should -Be @($script:Old.aliases.Keys | Sort-Object)
    }
    It 'every alias still points at its command' {
        foreach ($a in $script:Old.aliases.Keys) { $script:NowH.aliases[$a] | Should -BeExactly $script:Old.aliases[$a] -Because "alias $a" }
    }
    It 'the classes AITriad defines keep their identity (name, bases, members)' {
        ($script:NowH.classes | ConvertTo-Json -Depth 6 -Compress) | Should -BeExactly ($script:Old.classes | ConvertTo-Json -Depth 6 -Compress)
    }
    It 'every command keeps its syntax, parameters, output types, ShouldProcess, pipeline blocks, error types and help' {
        $diff = foreach ($n in @($script:Old.commands.Keys | Sort-Object)) {
            $o = ($script:Old.commands[$n] | ConvertTo-Json -Depth 6 -Compress)
            $c = ($script:NowH.commands[$n] | ConvertTo-Json -Depth 6 -Compress)
            if ($o -ne $c) {
                # Say WHICH field moved and from what to what, so a difference seen only on another PowerShell (the 7.4 floor leg, t/2210) can be read from the log.
                $oc = $script:Old.commands[$n]; $nc = $script:NowH.commands[$n]
                $keys = @($oc.Keys) + @($nc.Keys) | Sort-Object -Unique
                $moved = foreach ($k in $keys) {
                    $ov = ($oc[$k] | ConvertTo-Json -Depth 6 -Compress); $cv = ($nc[$k] | ConvertTo-Json -Depth 6 -Compress)
                    if ($ov -ne $cv) { "$k was $(if ($ov.Length -gt 300) { $ov.Substring(0, 300) + '...' } else { $ov }) now $(if ($cv.Length -gt 300) { $cv.Substring(0, 300) + '...' } else { $cv })" }
                }
                "$n [$($PSVersionTable.PSVersion)]: $($moved -join ' | ')"
            }
        }
        @($diff) | Should -BeNullOrEmpty -Because 'the surface changed for these commands; if deliberate, refresh with AITRIAD_UPDATE_SNAPSHOTS=1 and review the diff'
    }
}

Describe 'ValidateSet from a generator class (t/1973#4, t/2075)' -Tag 'baseline' {
    BeforeAll {
        $dir = Join-Path $TestDrive 'vs'
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        $src = @'
class CampGen : System.Management.Automation.IValidateSetValuesGenerator {
    [string[]] GetValidValues() { return @('accelerationist','safetyist','skeptic') }
}
function Get-LiteralSet { param([ValidateSet('accelerationist','safetyist','skeptic')][string]$Pov) $Pov }
function Get-GeneratedSet { param([ValidateSet([CampGen])][string]$Pov) $Pov }
Export-ModuleMember -Function Get-LiteralSet, Get-GeneratedSet
'@
        Set-Content -LiteralPath (Join-Path $dir 'vsprobe.psm1') -Value $src
        $script:Probe = Import-Module (Join-Path $dir 'vsprobe.psm1') -Force -PassThru
    }
    AfterAll { Remove-Module vsprobe -Force -ErrorAction SilentlyContinue }

    It 'gives the same error text as a literal list' {
        $msgs = foreach ($f in 'Get-LiteralSet', 'Get-GeneratedSet') { try { & $f -Pov nope } catch { $_.Exception.Message } }
        $msgs[1] | Should -BeExactly $msgs[0]
    }
    It 'gives the same tab completion' {
        $comp = foreach ($f in 'Get-LiteralSet', 'Get-GeneratedSet') { $s = "$f -Pov s"; (TabExpansion2 $s $s.Length).CompletionMatches.CompletionText -join ',' }
        $comp[1] | Should -BeExactly $comp[0]
        $comp[0] | Should -Be 'safetyist,skeptic'
    }
    It 'exposes the same ValidValues through Get-Command' {
        $vals = foreach ($f in 'Get-LiteralSet', 'Get-GeneratedSet') {
            ((Get-Command $f).Parameters.Pov.Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateSetAttribute] }).ValidValues -join ','
        }
        $vals[1] | Should -BeExactly $vals[0]
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
