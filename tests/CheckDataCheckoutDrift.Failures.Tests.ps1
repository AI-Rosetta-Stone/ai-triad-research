# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2965: a git call that fails must not read as "nothing to report", and a deleted path must not get a made-up age. The script runs whole against
# real throwaway repositories. Invoke-Pester ./tests/CheckDataCheckoutDrift.Failures.Tests.ps1

BeforeAll {
    $script:Script = Join-Path $PSScriptRoot '..' 'operations' 'devops' 'check-data-checkout-drift.ps1'
    function New-Checkout {
        $base = Join-Path $TestDrive ([guid]::NewGuid().ToString('n'))
        $origin = Join-Path $base 'origin.git'
        $work = Join-Path $base 'work'
        git init --quiet --bare --initial-branch=main $origin
        git clone --quiet $origin $work 2>&1 | Out-Null
        git -C $work config user.email 'test@test.local'
        git -C $work config user.name 'Test'
        Set-Content (Join-Path $work 'kept.txt') 'kept'
        Set-Content (Join-Path $work 'gone.txt') 'gone'
        git -C $work add kept.txt gone.txt
        git -C $work commit --quiet -m initial
        git -C $work push --quiet origin HEAD:main 2>&1 | Out-Null
        git -C $work fetch --quiet origin
        $work
    }
    function Invoke-Check([string]$Work) { (& $script:Script -Checkouts @{ 'data' = $Work }).Checkouts[0] }
}

Describe 'check-data-checkout-drift reports failures and missing paths' -Tag 'devops' {
    It 'is quiet for a clean, current checkout' {
        $r = Invoke-Check (New-Checkout)
        $r.Alarm | Should -BeFalse
        $r.QueryError | Should -BeNullOrEmpty
    }

    It 'alarms when the fetch fails although an old origin/main still resolves' {
        $work = New-Checkout
        git -C $work remote set-url origin (Join-Path $TestDrive 'no-such-remote.git')
        $r = Invoke-Check $work
        $r.Alarm | Should -BeTrue
        $r.QueryError | Should -Match '^git fetch failed \(exit \d+\)'
        $r.Behind | Should -Be 0 -Because 'the counts are still reported, against the last-known origin/main'
    }

    It 'alarms when git status fails, instead of reading its empty output as clean' {
        $work = New-Checkout
        Set-Content (Join-Path $work '.git' 'index') 'not an index'
        $r = Invoke-Check $work
        $r.Alarm | Should -BeTrue
        $r.QueryError | Should -Match 'git status failed \(exit \d+\)'
    }

    It 'reports a deleted tracked file as missing with an unknown age, not an age from 1601' {
        $work = New-Checkout
        Remove-Item (Join-Path $work 'gone.txt')
        $r = Invoke-Check $work
        $r.Alarm | Should -BeTrue
        $r.MissingPaths | Should -Be @('gone.txt')
        [double]::IsPositiveInfinity($r.AgeHours) | Should -BeTrue
        ($r.Reasons -join "`n") | Should -Match 'deleted or missing: gone\.txt'
    }

    It 'takes the age from the files that exist, and still alarms for the deleted one' {
        $work = New-Checkout
        Remove-Item (Join-Path $work 'gone.txt')
        Set-Content (Join-Path $work 'fresh.txt') 'new'
        $r = Invoke-Check $work
        $r.AgeHours | Should -BeLessThan 1
        $r.MissingPaths | Should -Be @('gone.txt')
        $r.Alarm | Should -BeTrue
    }
}
