# Tag: unit (t/2238 prevention)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/2238: a test that mocks the data-path functions and writes fixtures must isolate the data root, and fail closed when a mock does not take.
.DESCRIPTION
    While Pester was broken (2026-12-15 06:12-07:15 EST) the mocks of a taxonomy test did not apply, and the code under test wrote into and deleted from the REAL data
    checkout. DataRootIsolation.Helpers.ps1 is the prevention; this file tests the helper (both arms: it passes inside the isolation, it refuses outside) and ratchets
    the adoption: a test file that mocks Get-TaxonomyDir, Get-DataRoot, Get-SummariesDir, Get-SourcesDir or Get-ConflictsDir without the helper must be on
    tests/baselines/data-root-isolation-pending.txt, and the list may only shrink (a file that adopts the helper must come OFF it; a new file may not go ON it).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:Pattern = 'Mock\s+(Get-TaxonomyDir|Get-DataRoot|Get-SummariesDir|Get-SourcesDir|Get-ConflictsDir)\b'
    $script:Baseline = @(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'baselines' 'data-root-isolation-pending.txt') | Where-Object { $_.Trim() })
    $script:Unisolated = @(foreach ($f in Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.Tests.ps1') {
        $c = Get-Content -Raw -LiteralPath $f.FullName
        if ($c -match $script:Pattern -and $c -notmatch 'DataRootIsolation\.Helpers\.ps1') { $f.Name }
    })
}

Describe 'DataRootIsolation helper (t/2238)' -Tag 'unit' {
    It 'Assert-PathUnderRoot accepts the root, a child and a deep child' {
        $root = Join-Path ([System.IO.Path]::GetTempPath()) 'isotest-root'
        { Assert-PathUnderRoot -Path $root -Root $root } | Should -Not -Throw
        { Assert-PathUnderRoot -Path (Join-Path $root 'taxonomy/Origin/a.json') -Root $root } | Should -Not -Throw
    }
    It 'Assert-PathUnderRoot refuses a sibling that shares the root name as a prefix, a parent and an unrelated path' {
        $root = Join-Path ([System.IO.Path]::GetTempPath()) 'isotest-root'
        { Assert-PathUnderRoot -Path ($root + '-evil/a.json') -Root $root } | Should -Throw '*REFUSED (t/2238)*'
        { Assert-PathUnderRoot -Path (Split-Path $root) -Root $root } | Should -Throw '*REFUSED (t/2238)*'
        { Assert-PathUnderRoot -Path (Join-Path $root '../elsewhere/a.json') -Root $root } | Should -Throw '*REFUSED (t/2238)*'
    }
    It 'Enter-IsolatedDataRoot points the variables at a new temp directory, and Exit restores them and removes it' {
        $before = $env:AI_TRIAD_DATA_ROOT
        $beforeSources = $env:AI_TRIAD_SOURCES_ROOT
        $iso = Enter-IsolatedDataRoot
        try {
            $env:AI_TRIAD_DATA_ROOT | Should -Be $iso
            $env:AI_TRIAD_SOURCES_ROOT | Should -Be (Join-Path $iso 'sources')
            Test-Path (Join-Path $iso 'taxonomy/Origin') | Should -BeTrue
            { Assert-PathUnderRoot -Path $iso -Root ([System.IO.Path]::GetTempPath()) } | Should -Not -Throw
        } finally { Exit-IsolatedDataRoot }
        $env:AI_TRIAD_DATA_ROOT | Should -Be $before
        $env:AI_TRIAD_SOURCES_ROOT | Should -Be $beforeSources -Because 'the sources root is restored too, not left pointing at a deleted directory'
        Test-Path $iso | Should -BeFalse
    }
    It 'Assert-DataRootIsolated passes inside the isolation and FAILS CLOSED when the data root is not the isolation root' {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        $iso = Enter-IsolatedDataRoot
        try {
            { Assert-DataRootIsolated -Root $iso } | Should -Not -Throw
            $other = Join-Path ([System.IO.Path]::GetTempPath()) "isotest-other-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
            { Assert-DataRootIsolated -Root $other } | Should -Throw '*REFUSED (t/2238)*'
            $saved = $env:AI_TRIAD_DATA_ROOT
            $env:AI_TRIAD_DATA_ROOT = $other
            try { { Assert-DataRootIsolated -Root $iso } | Should -Throw '*REFUSED (t/2238)*' } finally { $env:AI_TRIAD_DATA_ROOT = $saved }
        } finally { Exit-IsolatedDataRoot }
    }

    # The incident's mode: ONE of the two functions resolves outside because its mock did not take while the other is fine. Each half must fail closed on its own.
    It 'Assert-DataRootIsolated FAILS CLOSED when only Get-TaxonomyDir resolves outside the isolation root' {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        $iso = Enter-IsolatedDataRoot
        try {
            $outside = Join-Path ([System.IO.Path]::GetTempPath()) "isotest-outside-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
            Mock Get-TaxonomyDir { $outside } -ModuleName AITriad
            { Assert-DataRootIsolated -Root $iso } | Should -Throw "*REFUSED (t/2238)*Get-TaxonomyDir*"
        } finally { Exit-IsolatedDataRoot }
    }
    It 'Assert-DataRootIsolated FAILS CLOSED when only Get-DataRoot resolves outside the isolation root' {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        $iso = Enter-IsolatedDataRoot
        try {
            $outside = Join-Path ([System.IO.Path]::GetTempPath()) "isotest-outside-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
            $inside = Join-Path $iso 'taxonomy/Origin'
            Mock Get-DataRoot { $outside } -ModuleName AITriad
            Mock Get-TaxonomyDir { $inside } -ModuleName AITriad
            { Assert-DataRootIsolated -Root $iso } | Should -Throw "*REFUSED (t/2238)*Get-DataRoot*"
        } finally { Exit-IsolatedDataRoot }
    }
    It 'Assert-PathUnderRoot resolves a relative root and a path with .. segments before it compares' {
        $saved = [System.Environment]::CurrentDirectory
        [System.Environment]::CurrentDirectory = [System.IO.Path]::GetTempPath()
        try {
            { Assert-PathUnderRoot -Path (Join-Path ([System.IO.Path]::GetTempPath()) 'rel-root/a/../b.json') -Root 'rel-root' } | Should -Not -Throw
            { Assert-PathUnderRoot -Path (Join-Path ([System.IO.Path]::GetTempPath()) 'rel-root/../other.json') -Root 'rel-root' } | Should -Throw '*REFUSED (t/2238)*'
        } finally { [System.Environment]::CurrentDirectory = $saved }
    }
    It 'Assert-PathUnderRoot compares without case on Windows and macOS' {
        if (-not ($IsWindows -or $IsMacOS)) { Set-ItResult -Skipped -Because 'case-sensitive file system'; return }
        $root = Join-Path ([System.IO.Path]::GetTempPath()) 'IsoCase'
        { Assert-PathUnderRoot -Path ($root.ToLowerInvariant() + '/a.json') -Root $root } | Should -Not -Throw
    }
}

Describe 'DataRootIsolation adoption ratchet (t/2238)' -Tag 'unit' {
    It 'every test file that mocks the data-path functions without the helper is on the pending list (a new test must adopt the helper)' {
        $new = @($script:Unisolated | Where-Object { $_ -notin $script:Baseline })
        $new | Should -BeNullOrEmpty -Because "a test that mocks the data-path functions must dot-source DataRootIsolation.Helpers.ps1 and isolate the data root (t/2238): $($new -join ', ')"
    }
    It 'a file that has adopted the helper, or no longer mocks, is taken OFF the pending list (the list only shrinks)' {
        $stale = @($script:Baseline | Where-Object { $_ -notin $script:Unisolated })
        $stale | Should -BeNullOrEmpty -Because "remove these from tests/baselines/data-root-isolation-pending.txt: $($stale -join ', ')"
    }
    It 'the files named in the incident have adopted the helper' {
        foreach ($f in 'Get-UnregisteredPolicyActionNodeIds', 'PolicyReferenceScan.FailClosed', 'Find-PolicyAction', 'Update-PolicyRegistry', 'WhatIf.NoModelCall', 'Test-TaxonomyIntegrity.Characterisation') {
            $script:Baseline | Should -Not -Contain "$f.Tests.ps1"
            (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot "$f.Tests.ps1")) | Should -Match 'DataRootIsolation\.Helpers\.ps1'
        }
    }
}
