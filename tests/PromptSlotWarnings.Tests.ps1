# Tag: template (t/3393)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/3393: a topic without worked examples gets one warning per prompt, not one per empty slot.
#>

BeforeAll {
    $script:Repo = Split-Path $PSScriptRoot -Parent
    $script:OldRoot = $env:AI_TRIAD_DATA_ROOT
    Import-Module (Join-Path $script:Repo 'scripts' 'AITriad' 'AITriad.psd1') -Force -WarningAction SilentlyContinue
    $script:Tidal = Join-Path $TestDrive 'pack-a'
    Copy-Item (Join-Path $script:Repo 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a') $script:Tidal -Recurse
    $env:AI_TRIAD_DATA_ROOT = $script:Tidal
}

AfterAll { $env:AI_TRIAD_DATA_ROOT = $script:OldRoot }

Describe 'Empty prompt slots are reported once per prompt' {
    It 'names every empty slot of <_> in one warning' -ForEach 'pov-summary-system', 'pov-summary-schema' {
        $Warned = @(InModuleScope AITriad -Parameters @{ N = $_ } { param($N) $null = Get-Prompt -Name $N -AllowUnresolved 3>&1 | Tee-Object -Variable All; $All } |
                Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object Message)
        $Slots = @($Warned | Where-Object { $_ -match 'rendered empty' })
        $Slots.Count | Should -Be 1
        $Slots[0] | Should -Match "\($_\): \d+ slot\(s\) have no value for this topic and were rendered empty: SLOT:workedExamples:$_-"
    }
}
