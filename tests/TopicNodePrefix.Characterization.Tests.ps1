# Tag: unit (t/1973 slice 2, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterisation of the three id-prefix maps (gate t/1944#7): what Get-ClaimNodePov, Get-POVSummaryNodePov and Get-BdiScopedNodeIds
    PRODUCE for the built-in AI pack. Passes on the old code (literal maps) and must pass unchanged on the manifest-driven code.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

Describe 'node-id prefix to POV bucket, built-in AI pack (t/1973 slice 2)' -Tag 'unit' {
    It 'Get-ClaimNodePov: <Id> -> <Expected>' -ForEach @(
        @{ Id = 'acc-beliefs-043'; Expected = 'accelerationist' }
        @{ Id = 'saf-desires-009'; Expected = 'safetyist' }
        @{ Id = 'skp-intentions-001'; Expected = 'skeptic' }
        @{ Id = 'sit-098'; Expected = 'situations' }
        @{ Id = 'ACC-beliefs-001'; Expected = 'accelerationist' }
        @{ Id = 'pol-001'; Expected = $null }
        @{ Id = 'cc-beliefs-001'; Expected = $null }
        @{ Id = 'accelerationist-1'; Expected = $null }
        @{ Id = ''; Expected = $null }
        @{ Id = $null; Expected = $null }
    ) {
        $r = InModuleScope AITriad -Parameters @{ Id = $Id } { param($Id) Get-ClaimNodePov $Id }
        $r | Should -Be $Expected
    }

    It 'Get-POVSummaryNodePov: <Id> -> <Expected>' -ForEach @(
        @{ Id = 'acc-beliefs-043'; Expected = 'accelerationist' }
        @{ Id = 'saf-desires-009'; Expected = 'safetyist' }
        @{ Id = 'skp-intentions-001'; Expected = 'skeptic' }
        @{ Id = 'sit-098'; Expected = 'situations' }
        @{ Id = 'pol-001'; Expected = $null }
        @{ Id = 'xyz'; Expected = $null }
    ) {
        $r = InModuleScope AITriad -Parameters @{ Id = $Id } { param($Id) Get-POVSummaryNodePov -NodeId $Id }
        $r | Should -Be $Expected
    }

    It 'Get-BdiScopedNodeIds scopes the pool to the POV prefix: <Pov>' -ForEach @(
        @{ Pov = 'accelerationist'; Expected = @('acc-beliefs-001', 'acc-desires-001') }
        @{ Pov = 'safetyist'; Expected = @('saf-beliefs-001') }
        @{ Pov = 'skeptic'; Expected = @('skp-beliefs-001') }
        @{ Pov = 'Skeptic'; Expected = @('skp-beliefs-001') }
        @{ Pov = 'situations'; Expected = @('acc-beliefs-001', 'acc-desires-001', 'saf-beliefs-001', 'skp-beliefs-001', 'sit-001') }
        @{ Pov = $null; Expected = @('acc-beliefs-001', 'acc-desires-001', 'saf-beliefs-001', 'skp-beliefs-001', 'sit-001') }
        @{ Pov = 'nonsense'; Expected = @('acc-beliefs-001', 'acc-desires-001', 'saf-beliefs-001', 'skp-beliefs-001', 'sit-001') }
    ) {
        $all = @('acc-beliefs-001', 'acc-desires-001', 'saf-beliefs-001', 'skp-beliefs-001', 'sit-001')
        $r = InModuleScope AITriad -Parameters @{ All = $all; Pov = $Pov } { param($All, $Pov) @(Get-BdiScopedNodeIds -AllNodeIds $All -Pov $Pov -Category $null -CategoryMap @{} -Context 'ctx' 3>$null) }
        @($r) | Should -Be $Expected
    }

    It 'Get-BdiScopedNodeIds narrows by a valid category inside the POV' {
        $all = @('acc-beliefs-001', 'acc-desires-001', 'saf-beliefs-001')
        $map = @{ 'acc-beliefs-001' = 'Beliefs'; 'acc-desires-001' = 'Desires'; 'saf-beliefs-001' = 'Beliefs' }
        $r = InModuleScope AITriad -Parameters @{ All = $all; Map = $map } { param($All, $Map) @(Get-BdiScopedNodeIds -AllNodeIds $All -Pov 'accelerationist' -Category 'Desires' -CategoryMap $Map -Context 'ctx') }
        @($r) | Should -Be @('acc-desires-001')
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
