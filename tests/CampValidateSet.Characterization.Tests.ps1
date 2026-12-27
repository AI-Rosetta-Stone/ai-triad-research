# Tag: unit (t/1973 slice 4, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterisation (gate t/1944#7): the camp parameter of the camps-only commands accepts exactly the three AI camps, in this order, and refuses anything else.
    Written against the literal [ValidateSet(...)]; it must pass unchanged once the generator class replaces the literals.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

Describe 'camps-only ValidateSet parameters (t/1973 slice 4)' -Tag 'unit' {
    It '<Cmd> -<Param> accepts exactly the AI camps<Extra>' -ForEach @(
        @{ Cmd = 'Find-OrganizationByPOV'; Param = 'Pov'; Extra = ''; Expected = @('accelerationist', 'safetyist', 'skeptic') }
        @{ Cmd = 'Get-AITClaim'; Param = 'Pov'; Extra = ''; Expected = @('accelerationist', 'safetyist', 'skeptic') }
        @{ Cmd = 'Invoke-BDIWeightAssignment'; Param = 'POV'; Extra = ''; Expected = @('accelerationist', 'safetyist', 'skeptic') }
        @{ Cmd = 'Repair-PovAttributes'; Param = 'POV'; Extra = ''; Expected = @('accelerationist', 'safetyist', 'skeptic') }
        @{ Cmd = 'Repair-PovDescriptions'; Param = 'POV'; Extra = ''; Expected = @('accelerationist', 'safetyist', 'skeptic') }
        @{ Cmd = 'Get-Summary'; Param = 'Pov'; Extra = ''; Expected = @('accelerationist', 'safetyist', 'skeptic') }
        @{ Cmd = 'Get-Situation'; Param = 'Camp'; Extra = ' and the empty string'; Expected = @('accelerationist', 'safetyist', 'skeptic', '') }
    ) {
        $attr = @((Get-Command $Cmd).Parameters[$Param].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateSetAttribute] })
        $attr.Count | Should -Be 1
        @($attr[0].ValidValues) | Should -Be $Expected
        $attr[0].IgnoreCase | Should -BeTrue
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
