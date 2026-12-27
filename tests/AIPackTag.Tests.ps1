# Tag: unit (t/2802)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/2802 (phase 4 B, rules 1 to 3): the 'ai-pack' tag, AI_TRIAD_REQUIRE_DATA, and the ratchet on test files that reach the real data root untagged.
.DESCRIPTION
    AIPack.Helpers.ps1 is the mechanism; this file tests it (strict fails, lenient skips, a bad value is an error, "has the data" follows the data root) and ratchets
    the adoption: a test file that reaches the real data root without the tag or the t/2238 isolation must be on tests/baselines/ai-pack-untagged.txt, and the list may
    only shrink (a file that is tagged or isolated must come OFF it; a new file may not go ON it). B3 (t/2805) takes the baseline to zero.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'AIPack.Helpers.ps1')
    $script:Baseline = @(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'baselines' 'ai-pack-untagged.txt') | Where-Object { $_.Trim() })
    $script:Untagged = @(Get-AIPackUntaggedFile -TestsDir $PSScriptRoot)
    $script:SavedEnv = @{ Req = $env:AI_TRIAD_REQUIRE_DATA; Root = $env:AI_TRIAD_DATA_ROOT }
    function script:New-FakeRoot([bool]$WithData) {
        $r = Join-Path ([System.IO.Path]::GetTempPath()) "aipack-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        [void][System.IO.Directory]::CreateDirectory((Join-Path $r 'taxonomy' 'Origin'))
        if ($WithData) { [System.IO.File]::WriteAllText((Join-Path $r 'taxonomy' 'Origin' 'accelerationist.json'), '{}') }
        $r
    }
}
AfterAll { $env:AI_TRIAD_REQUIRE_DATA = $script:SavedEnv.Req; $env:AI_TRIAD_DATA_ROOT = $script:SavedEnv.Root }

Describe 'AI_TRIAD_REQUIRE_DATA and the data check (t/2802)' -Tag 'unit' {
    AfterEach { $env:AI_TRIAD_REQUIRE_DATA = $script:SavedEnv.Req; $env:AI_TRIAD_DATA_ROOT = $script:SavedEnv.Root }

    It 'unset and 0 are lenient, 1 is strict' {
        $env:AI_TRIAD_REQUIRE_DATA = $null; Get-AIPackRequireMode | Should -BeFalse
        $env:AI_TRIAD_REQUIRE_DATA = '0'; Get-AIPackRequireMode | Should -BeFalse
        $env:AI_TRIAD_REQUIRE_DATA = '1'; Get-AIPackRequireMode | Should -BeTrue
    }
    It 'any other value is an error that names the allowed values' -ForEach @('true', 'yes', '2', 'on') {
        $env:AI_TRIAD_REQUIRE_DATA = $_
        { Get-AIPackRequireMode } | Should -Throw "*Allowed values: '1'*"
    }
    It 'has the data when the data root holds taxonomy/Origin/accelerationist.json, and not otherwise' {
        $with = New-FakeRoot $true; $without = New-FakeRoot $false
        try {
            $env:AI_TRIAD_DATA_ROOT = $with; Test-AIPackData | Should -BeTrue
            $env:AI_TRIAD_DATA_ROOT = $without; Test-AIPackData | Should -BeFalse
        } finally { Remove-Item -LiteralPath $with, $without -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'strict and no data: throws, naming the tag and the setting' {
        $without = New-FakeRoot $false
        try {
            $env:AI_TRIAD_DATA_ROOT = $without; $env:AI_TRIAD_REQUIRE_DATA = '1'
            { Assert-AIPackData -TestFile 'X.Tests.ps1' } | Should -Throw "*'ai-pack'*X.Tests.ps1*AI_TRIAD_REQUIRE_DATA=1*"
        } finally { Remove-Item -LiteralPath $without -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'lenient and no data: Assert returns false and does not throw; with data and strict it passes' {
        $without = New-FakeRoot $false; $with = New-FakeRoot $true
        try {
            $env:AI_TRIAD_DATA_ROOT = $without; $env:AI_TRIAD_REQUIRE_DATA = $null
            Assert-AIPackData | Should -BeFalse
            $env:AI_TRIAD_DATA_ROOT = $with; $env:AI_TRIAD_REQUIRE_DATA = '1'
            Assert-AIPackData | Should -BeTrue
        } finally { Remove-Item -LiteralPath $without, $with -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'a nested worktree resolves configured and fallback data roots from the main checkout sibling' {
        $testRoot = Join-Path ([System.IO.Path]::GetTempPath()) "aipack-worktree-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $main = Join-Path $testRoot 'ai-triad-research'
        $nested = Join-Path $main '.worktrees' 'nested'
        try {
            New-Item -ItemType Directory -Path $main -Force | Out-Null
            Push-Location $main
            try {
                git init --quiet 2>&1 | Out-Null
                git config user.email 'test@test.local' 2>&1 | Out-Null
                git config user.name 'Test' 2>&1 | Out-Null
                'placeholder' | Set-Content -LiteralPath (Join-Path $main 'README.md')
                git add README.md 2>&1 | Out-Null
                git commit -m 'initial' --quiet 2>&1 | Out-Null
                git worktree add --detach --quiet $nested 2>&1 | Out-Null
            } finally { Pop-Location }

            $env:AI_TRIAD_DATA_ROOT = $null
            $expected = [System.IO.Path]::GetFullPath((Join-Path $main '..' 'ai-triad-data'))
            $cfgPath = Join-Path $nested '.aitriad.json'
            '{"data_root":"../ai-triad-data"}' | Set-Content -LiteralPath $cfgPath
            Resolve-AIPackDataRoot -CheckoutRoot $nested | Should -Be $expected

            Remove-Item -LiteralPath $cfgPath -Force
            Resolve-AIPackDataRoot -CheckoutRoot $nested | Should -Be $expected
        } finally {
            if (Test-Path -LiteralPath $main) {
                Push-Location $main
                try { git worktree remove --force $nested 2>&1 | Out-Null } catch {}
                Pop-Location
            }
            Remove-Item -LiteralPath $testRoot -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Describe 'a sample ai-pack test (t/2802 acceptance)' -Tag 'ai-pack' {
    BeforeAll { $null = Assert-AIPackData -TestFile 'AIPackTag.Tests.ps1' }
    It 'the AI data has the first camp file (skipped without data; fails without data when AI_TRIAD_REQUIRE_DATA=1)' {
        $root = Use-AIPackData
        if (-not $root) { return }
        Test-Path -LiteralPath (Join-Path $root 'taxonomy' 'Origin' 'accelerationist.json') | Should -BeTrue
    }
}

Describe 'ai-pack adoption ratchet (t/2802 rule 3)' -Tag 'unit' {
    It 'reports today''s count' {
        Write-Host "ai-pack: $($script:Untagged.Count) test file(s) reach the real data root without the tag or the isolation (baseline $($script:Baseline.Count))"
        $script:Baseline.Count | Should -Be 0 -Because 'B3 (t/2805) took the baseline to zero'
    }
    It 'a test file that reaches the real data root without the tag or the isolation is on the baseline (a new test must take the tag or isolate)' {
        $new = @($script:Untagged | Where-Object { $_ -notin $script:Baseline })
        $new | Should -BeNullOrEmpty -Because "tag the Describe with 'ai-pack' (use Use-AIPackData from tests/AIPack.Helpers.ps1) or isolate the data root (DataRootIsolation.Helpers.ps1): $($new -join ', ')"
    }
    It 'a file that has taken the tag or isolated is taken OFF the baseline (the list only shrinks)' {
        $stale = @($script:Baseline | Where-Object { $_ -notin $script:Untagged })
        $stale | Should -BeNullOrEmpty -Because "remove these from tests/baselines/ai-pack-untagged.txt: $($stale -join ', ')"
    }
}
