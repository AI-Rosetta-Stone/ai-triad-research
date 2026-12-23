# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2956: a test file that names a scheduled wrapper carrying the start-of-run marker must redirect LOCALAPPDATA (LocalAppDataIsolation.Helpers.ps1), or its
# loads and runs land in the real production logs. By NAME: a test that builds a wrapper's file name from parts is not seen. Invoke-Pester ./tests/ScheduledTestIsolation.Tests.ps1

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    $script:Wrappers = @(Get-ChildItem (Join-Path $PSScriptRoot '../operations/devops/scheduled') -Filter *.ps1 |
            Where-Object { (Get-Content -Raw $_.FullName) -match 'run start \(t/2385\)' } | ForEach-Object BaseName)
    function Get-Unisolated([string]$Text) {
        $named = @($script:Wrappers | Where-Object { $Text -match "(?<![\w-])$([regex]::Escape($_))(\.ps1|')" })
        if ($named -and -not ($Text -match '(?m)^\s*(\$null = )?Enter-IsolatedLocalAppData\b' -and $Text -match 'Exit-IsolatedLocalAppData')) { $named }
    }
}

Describe 'scheduled-wrapper tests keep off the real LOCALAPPDATA' {
    It 'finds the wrappers that carry the marker' {
        $script:Wrappers.Count | Should -BeGreaterThan 5
        $script:Wrappers | Should -Contain 'shared-checkout-drift'
    }

    It 'flags a file that names a wrapper without the isolation, and only that' {
        Get-Unisolated ". (Join-Path `$d 'pr-doctor.ps1')" | Should -Be 'pr-doctor'
        Get-Unisolated "Enter-IsolatedLocalAppData`n. 'pr-doctor.ps1'`nExit-IsolatedLocalAppData" | Should -BeNullOrEmpty
        Get-Unisolated "# talks about LOCALAPPDATA only" | Should -BeNullOrEmpty
    }

    It 'every test file that names one isolates LOCALAPPDATA' {
        $bad = @(Get-ChildItem $PSScriptRoot -Filter *.Tests.ps1 | Where-Object Name -NE 'ScheduledTestIsolation.Tests.ps1' |
                Where-Object { Get-Unisolated (Get-Content -Raw $_.FullName) } | ForEach-Object Name)
        $bad | Should -BeNullOrEmpty -Because "add Enter-/Exit-IsolatedLocalAppData (LocalAppDataIsolation.Helpers.ps1) to: $($bad -join ', ')"
    }

    It 'redirects the variable for this process and its children, then puts it back' {
        $before = $env:LOCALAPPDATA
        Enter-IsolatedLocalAppData
        try {
            $env:LOCALAPPDATA | Should -Not -Be $before
            (& pwsh -NoProfile -Command '$env:LOCALAPPDATA') | Should -Be $env:LOCALAPPDATA
        } finally { Exit-IsolatedLocalAppData }
        $env:LOCALAPPDATA | Should -Be $before
    }
}
