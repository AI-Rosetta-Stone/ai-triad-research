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
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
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
}
