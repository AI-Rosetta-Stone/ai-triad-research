# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Import-AITriadPlatformModule {
    <#
    .SYNOPSIS
        Loads the RosettaStone platform module by PATH, like the other companions, and THROWS when it cannot (t/2075, DevOps & Release t/1948#6).
    .DESCRIPTION
        The wrappers call RosettaStone, so a missing or broken RosettaStone must fail the AITriad import instead of leaving a module whose
        wrappers fail at call time (AIEnrich and DocConverters only warn). No RequiredModules or NestedModules entry: about 45 call sites
        and 220 tests import AITriad by path. Search order: the given directories, each holding RosettaStone/RosettaStone.psd1
        (dev: scripts/; package: the module root).
    .PARAMETER SearchDir
        Directories to look in, in order.
    #>
    [CmdletBinding()]
    [OutputType([void])]
    param([Parameter(Mandatory)][string[]]$SearchDir)
    $candidates = @($SearchDir | ForEach-Object { Join-Path $_ 'RosettaStone' 'RosettaStone.psd1' })
    $path = $candidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (-not $path) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Load the RosettaStone platform module' `
            -Problem "RosettaStone/RosettaStone.psd1 was not found in any of: $($candidates -join '; ')" `
            -Location 'Import-AITriadPlatformModule' `
            -NextSteps @('In a repo checkout it is scripts/RosettaStone/', 'In a package it is the RosettaStone folder next to AITriad.psm1 (rebuild with Build-Module.ps1)'))
    }
    # -Global and NO -Force: the commands become visible in the caller's session (no re-export from AITriad), and an instance the caller already
    # loaded (with the session default it holds) is kept, in either import order, instead of being unloaded by AITriad's own -Force re-import
    # (PA t/1948#14). A dev edit to RosettaStone is therefore picked up by an explicit Import-Module RosettaStone -Force.
    try { Import-Module $path -Global -ErrorAction Stop }
    catch {
        throw (New-ActionableError -AsErrorRecord -Goal 'Load the RosettaStone platform module' `
            -Problem "Importing $path failed: $($_.Exception.Message)" `
            -Location 'Import-AITriadPlatformModule' `
            -NextSteps @('Import it alone to see the error: Import-Module ' + $path + ' -Force', 'Fix the module, then import AITriad again'))
    }
}
