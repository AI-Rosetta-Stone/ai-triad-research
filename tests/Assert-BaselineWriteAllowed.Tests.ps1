# Tag: complexity (t/1669)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Update-ComplexityBaseline refuses to write from the shared checkout on main (t/1669, mirror of t/1668).
.DESCRIPTION
    A stray ratchet run wrote the baseline in the SHARED checkout on a stale main on 2026-12-08. The PowerShell entry point
    now refuses, with the same text, rule and override (AITRIAD_BASELINE_ALLOW_SHARED=1) as lib/eslint-rules'
    shared-checkout-guard.mjs. Temp git repos: the primary tree on main refuses; a linked worktree writes (on a branch,
    and with main checked out there while the primary is elsewhere); another branch, a plain directory and -WhatIf are
    not refused; the override is logged and only '1' counts.
#>

BeforeAll {
    $script:RepoRoot = Split-Path -Parent $PSScriptRoot
    Import-Module (Join-Path $script:RepoRoot 'scripts/AITriad/AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:OrigEnv = $env:AITRIAD_BASELINE_ALLOW_SHARED

    function script:New-Repo {
        # A repo on branch main with one commit and a tiny scripts/ tree whose one function is over the threshold.
        param([string]$Path)
        New-Item -ItemType Directory -Path (Join-Path $Path 'scripts') -Force | Out-Null
        $body = (1..20 | ForEach-Object { "    if (`$x -eq $_) { `$y = $_ }" }) -join "`n"
        Set-Content -LiteralPath (Join-Path $Path 'scripts' 'Busy.ps1') -Value "function Get-Busy {`n    param(`$x)`n$body`n}"
        & git -C $Path init --quiet -b main
        & git -C $Path config user.email 'fixture@example.com'
        & git -C $Path config user.name 'Fixture'
        & git -C $Path config commit.gpgsign false
        & git -C $Path add -A
        & git -C $Path commit --quiet -m seed
    }
    function script:Invoke-Write([string]$Repo) {
        Update-ComplexityBaseline -Path (Join-Path $Repo 'scripts') -BaselinePath (Join-Path $Repo 'scripts' 'baseline.json') -Confirm:$false
    }
}

AfterAll { $env:AITRIAD_BASELINE_ALLOW_SHARED = $script:OrigEnv }

Describe 'Update-ComplexityBaseline shared-checkout guard (t/1669)' -Tag 'complexity' {
    BeforeEach {
        $env:AITRIAD_BASELINE_ALLOW_SHARED = $null
        $script:Primary = Join-Path ([System.IO.Path]::GetTempPath()) ('cb-shared-' + [guid]::NewGuid().ToString('N'))
        script:New-Repo -Path $script:Primary
        $script:Baseline = Join-Path $script:Primary 'scripts' 'baseline.json'
        $script:Work = $null
    }
    AfterEach {
        if ($script:Work) { & git -C $script:Primary worktree remove --force $script:Work 2>$null; Remove-Item -LiteralPath $script:Work -Recurse -Force -ErrorAction SilentlyContinue }
        Remove-Item -LiteralPath $script:Primary -Recurse -Force -ErrorAction SilentlyContinue
    }

    It 'the primary working tree on main refuses with an ActionableError and writes nothing' {
        $thrown = $null
        try { script:Invoke-Write $script:Primary } catch { $thrown = $_ }
        $thrown | Should -Not -BeNullOrEmpty
        $msg = $thrown.Exception.Message
        $msg | Should -Match 'Goal:\s+Regenerate the complexity baseline\.'
        $msg | Should -Match 'is the shared checkout \(not a linked worktree\) on main'
        $msg | Should -Match 'Location:\s+.*Assert-BaselineWriteAllowed'
        $msg | Should -Match 'Run it from a worktree \(\.worktrees/<slug>\) on a branch and land the change through a PR\.'
        $msg | Should -Match 'AITRIAD_BASELINE_ALLOW_SHARED=1'
        Test-Path -LiteralPath $script:Baseline | Should -BeFalse
    }

    It 'a linked worktree on a branch writes' {
        $script:Work = Join-Path ([System.IO.Path]::GetTempPath()) ('cb-wt-' + [guid]::NewGuid().ToString('N'))
        & git -C $script:Primary worktree add -q -b feat/x $script:Work
        $r = script:Invoke-Write $script:Work
        $r.OffenderCount | Should -BeGreaterThan 0
        Test-Path -LiteralPath (Join-Path $script:Work 'scripts' 'baseline.json') | Should -BeTrue
    }

    It 'a linked worktree with main checked out writes (the primary tree is on another branch)' {
        & git -C $script:Primary checkout -q -b dev
        $script:Work = Join-Path ([System.IO.Path]::GetTempPath()) ('cb-wtmain-' + [guid]::NewGuid().ToString('N'))
        & git -C $script:Primary worktree add -q $script:Work main
        (& git -C $script:Work symbolic-ref --short HEAD) | Should -Be 'main'
        { script:Invoke-Write $script:Work } | Should -Not -Throw
        Test-Path -LiteralPath (Join-Path $script:Work 'scripts' 'baseline.json') | Should -BeTrue
    }

    It 'the primary working tree on another branch writes' {
        & git -C $script:Primary checkout -q -b feat/y
        { script:Invoke-Write $script:Primary } | Should -Not -Throw
        Test-Path -LiteralPath $script:Baseline | Should -BeTrue
    }

    It 'a plain directory that is not a git repository writes (fail open)' {
        $plain = Join-Path ([System.IO.Path]::GetTempPath()) ('cb-plain-' + [guid]::NewGuid().ToString('N'))
        try {
            New-Item -ItemType Directory -Path (Join-Path $plain 'scripts') -Force | Out-Null
            Copy-Item -LiteralPath (Join-Path $script:Primary 'scripts' 'Busy.ps1') -Destination (Join-Path $plain 'scripts')
            { script:Invoke-Write $plain } | Should -Not -Throw
            Test-Path -LiteralPath (Join-Path $plain 'scripts' 'baseline.json') | Should -BeTrue
        }
        finally { Remove-Item -LiteralPath $plain -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It '-WhatIf is not refused in the shared checkout and writes nothing' {
        $r = Update-ComplexityBaseline -Path (Join-Path $script:Primary 'scripts') -BaselinePath $script:Baseline -WhatIf
        $r.OffenderCount | Should -BeGreaterThan 0
        Test-Path -LiteralPath $script:Baseline | Should -BeFalse
    }

    It 'AITRIAD_BASELINE_ALLOW_SHARED=1 overrides, with a logged WARN' {
        $env:AITRIAD_BASELINE_ALLOW_SHARED = '1'
        $w = @()
        $null = Update-ComplexityBaseline -Path (Join-Path $script:Primary 'scripts') -BaselinePath $script:Baseline -Confirm:$false -WarningVariable w -WarningAction SilentlyContinue
        Test-Path -LiteralPath $script:Baseline | Should -BeTrue
        @($w | Where-Object { $_ -match 'WARN: AITRIAD_BASELINE_ALLOW_SHARED=1: writing the complexity baseline in the shared checkout' }).Count | Should -Be 1
    }

    It 'only exactly 1 overrides (true, yes, 0, empty and 11 do not)' {
        foreach ($v in 'true', 'yes', '0', '', '11', ' 1') {
            $env:AITRIAD_BASELINE_ALLOW_SHARED = $v
            { script:Invoke-Write $script:Primary } | Should -Throw -Because "'$v' is not the override"
            Test-Path -LiteralPath $script:Baseline | Should -BeFalse
        }
    }

    It 'the check runs on the baseline file''s repository, not the current directory' {
        $plain = Join-Path ([System.IO.Path]::GetTempPath()) ('cb-cwd-' + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $plain | Out-Null
        Push-Location $plain   # cwd is not a repo, the baseline is in the shared checkout
        try { { script:Invoke-Write $script:Primary } | Should -Throw }
        finally { Pop-Location; Remove-Item -LiteralPath $plain -Recurse -Force -ErrorAction SilentlyContinue }
    }
}
