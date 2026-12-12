# t/2118 (Lead p/233#1257, #1259): Clear-StaleGitLocks removes the zero-byte *.lock files a killed git leaves in a linked worktree's git directories, and only those.
# Run (Pester 5.7.1 only, t/859): Import-Module Pester -RequiredVersion 5.7.1; Invoke-Pester -Path tests/ClearStaleGitLocks.Tests.ps1

BeforeAll {
    . (Join-Path $PSScriptRoot '../operations/devops/scheduled/Clear-StaleGitLocks.ps1')
    $script:Now = [datetime]::new(2026, 12, 12, 13, 0, 0, [DateTimeKind]::Utc)
    $script:NoGit = { ,@() }
    function script:New-Fixture {
        $b = Join-Path ([IO.Path]::GetTempPath()) ('t2118-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        $main = Join-Path $b 'main'; $wt = Join-Path $b 'wt'; $other = Join-Path $b 'other'
        New-Item -ItemType Directory -Path $b | Out-Null
        & git init -q -b main $main 2>&1 | Out-Null
        [IO.File]::WriteAllText((Join-Path $main 'f.txt'), "a`n")
        & git -C $main add -A 2>&1 | Out-Null
        & git -C $main -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -q -m one 2>&1 | Out-Null
        & git -C $main worktree add -q --detach $wt 2>&1 | Out-Null
        & git -C $main worktree add -q --detach $other 2>&1 | Out-Null
        $common = Join-Path $main '.git'
        $gd = ((Get-Content -LiteralPath (Join-Path $wt '.git') -TotalCount 1) -replace '^gitdir:\s*', '').Trim()
        $ogd = ((Get-Content -LiteralPath (Join-Path $other '.git') -TotalCount 1) -replace '^gitdir:\s*', '').Trim()
        [pscustomobject]@{ Base = $b; Main = $main; Wt = $wt; Common = $common; GitDir = $gd; OtherGitDir = $ogd; Logged = [System.Collections.Generic.List[string]]::new() }
    }
    function script:New-Lock($Path, [int]$MinutesOld, [string]$Content = '') {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Path) | Out-Null
        [IO.File]::WriteAllText($Path, $Content)
        (Get-Item -LiteralPath $Path -Force).LastWriteTimeUtc = $script:Now.AddMinutes(-$MinutesOld)
    }
    function script:Sweep($f, $procs = $script:NoGit) {
        $log = { param($m) $f.Logged.Add($m) }.GetNewClosure()
        Clear-StaleGitLocks -Dir $f.Wt -Now $script:Now -GitProcesses $procs -Log $log
    }
    function script:Proc([double]$MinutesBeforeNow) { [pscustomobject]@{ Start = $script:Now.AddMinutes(-$MinutesBeforeNow); Line = 'git fetch' } }
}

Describe 'Clear-StaleGitLocks (t/2118)' {
    AfterEach { if ($script:F) { Remove-Item -LiteralPath $script:F.Base -Recurse -Force -ErrorAction SilentlyContinue; $script:F = $null } }

    It 'the 12-12 case, REAL linked worktree: a stale AUTO_MERGE.lock in the worktree git dir and a stale packed-refs.lock in the common dir are removed, each logged with its path and size' {
        $script:F = New-Fixture; $f = $script:F
        New-Lock (Join-Path $f.GitDir 'AUTO_MERGE.lock') 15
        New-Lock (Join-Path $f.Common 'packed-refs.lock') 15
        $removed = Sweep $f
        @($removed).Count | Should -Be 2
        Test-Path -LiteralPath (Join-Path $f.GitDir 'AUTO_MERGE.lock') | Should -BeFalse
        Test-Path -LiteralPath (Join-Path $f.Common 'packed-refs.lock') | Should -BeFalse
        @($f.Logged | Where-Object { $_ -match '^WARN: removed the stale git lock .*AUTO_MERGE\.lock \(0 bytes, last written .*, 15 min old; no git process started before it\)' }).Count | Should -Be 1
        @($f.Logged | Where-Object { $_ -match '^WARN: removed the stale git lock .*packed-refs\.lock \(0 bytes' }).Count | Should -Be 1
    }

    It 'every place a killed git leaves one: the worktree git dir, the common dir top level, refs\**, and another worktree''s git dir' {
        $script:F = New-Fixture; $f = $script:F
        $paths = @((Join-Path $f.GitDir 'HEAD.lock'), (Join-Path $f.Common 'index.lock'), (Join-Path $f.Common 'refs/heads/feature/x.lock'), (Join-Path $f.Common 'refs/remotes/origin/main.lock'), (Join-Path $f.OtherGitDir 'index.lock'))
        foreach ($p in $paths) { New-Lock $p 30 }
        @(Sweep $f).Count | Should -Be 5
        foreach ($p in $paths) { Test-Path -LiteralPath $p | Should -BeFalse -Because $p }
    }

    It 'a lock that is NOT empty is left alone and logged' {
        $script:F = New-Fixture; $f = $script:F
        $p = Join-Path $f.Common 'packed-refs.lock'; New-Lock $p 60 'half written'
        @(Sweep $f).Count | Should -Be 0
        Test-Path -LiteralPath $p | Should -BeTrue
        @($f.Logged | Where-Object { $_ -match 'left .*packed-refs\.lock alone: it is 12 bytes, not empty' }).Count | Should -Be 1
    }

    It 'age: 9 minutes is kept, 10 and 11 are removed (the line is 10 min)' {
        $script:F = New-Fixture; $f = $script:F
        $young = Join-Path $f.GitDir 'MERGE_HEAD.lock'; $edge = Join-Path $f.GitDir 'ORIG_HEAD.lock'; $old = Join-Path $f.GitDir 'index.lock'
        New-Lock $young 9; New-Lock $edge 10; New-Lock $old 11
        @(Sweep $f).Count | Should -Be 2
        Test-Path -LiteralPath $young | Should -BeTrue
        @($f.Logged | Where-Object { $_ -match 'left .*MERGE_HEAD\.lock alone: written 9 min ago \(under 10 min\)' }).Count | Should -Be 1
    }

    It 'a git process that STARTED BEFORE the lock was last written may own it: kept; one that started AFTER cannot have created it: removed' {
        $script:F = New-Fixture; $f = $script:F
        $p = Join-Path $f.Common 'packed-refs.lock'; New-Lock $p 20
        @(Sweep $f { ,@((Proc 40)) }).Count | Should -Be 0
        Test-Path -LiteralPath $p | Should -BeTrue
        @($f.Logged | Where-Object { $_ -match 'left .*packed-refs\.lock alone: 1 git process\(es\) started before it was last written' }).Count | Should -Be 1
        @(Sweep $f { ,@((Proc 5)) }).Count | Should -Be 1
        Test-Path -LiteralPath $p | Should -BeFalse
    }

    It 'FAILS CLOSED: git processes that cannot be listed, or one with no start time: nothing is removed' {
        $script:F = New-Fixture; $f = $script:F
        $p = Join-Path $f.Common 'packed-refs.lock'; New-Lock $p 60
        @(Sweep $f { $null }).Count | Should -Be 0
        Test-Path -LiteralPath $p | Should -BeTrue
        @($f.Logged | Where-Object { $_ -match 'not sweeping 1 lock file\(s\) .*could not be listed' }).Count | Should -Be 1
        @(Sweep $f { ,@([pscustomobject]@{ Start = $null; Line = 'git x' }) }).Count | Should -Be 0
        Test-Path -LiteralPath $p | Should -BeTrue
        @($f.Logged | Where-Object { $_ -match 'a git process has no readable start time' }).Count | Should -Be 1
    }

    It 'nothing to sweep: the git processes are not even listed' {
        $script:F = New-Fixture; $f = $script:F
        $script:Listed = 0
        @(Sweep $f { $script:Listed++; ,@() }).Count | Should -Be 0
        $script:Listed | Should -Be 0
    }

    It 'only the anchor rules: a directory .git (the shared checkout), a missing worktree and a plain folder are refused and NOTHING is removed' {
        $script:F = New-Fixture; $f = $script:F
        New-Lock (Join-Path $f.Common 'packed-refs.lock') 60
        foreach ($dir in @($f.Main, (Join-Path $f.Base 'nope'), $f.Base)) {
            $log = { param($m) $f.Logged.Add($m) }.GetNewClosure()
            @(Clear-StaleGitLocks -Dir $dir -Now $script:Now -GitProcesses $script:NoGit -Log $log).Count | Should -Be 0
        }
        Test-Path -LiteralPath (Join-Path $f.Common 'packed-refs.lock') | Should -BeTrue
        @($f.Logged | Where-Object { $_ -match '^WARN: not sweeping stale git locks: .* is not a linked worktree' }).Count | Should -Be 3
    }

    It 'a git directory with NO commondir file is not a linked worktree: refused, nothing removed (the .git file alone is not enough)' {
        $script:F = New-Fixture; $f = $script:F
        $fake = Join-Path $f.Base 'fake-wt'; $fakeGit = Join-Path $f.Base 'fake-gitdir'
        New-Item -ItemType Directory -Path $fake, $fakeGit | Out-Null
        [IO.File]::WriteAllText((Join-Path $fake '.git'), "gitdir: $fakeGit`n")
        New-Lock (Join-Path $fakeGit 'index.lock') 60
        $log = { param($m) $f.Logged.Add($m) }.GetNewClosure()
        @(Clear-StaleGitLocks -Dir $fake -Now $script:Now -GitProcesses $script:NoGit -Log $log).Count | Should -Be 0
        Test-Path -LiteralPath (Join-Path $fakeGit 'index.lock') | Should -BeTrue
        @($f.Logged | Where-Object { $_ -match '^WARN: not sweeping stale git locks: .* is not a linked worktree' }).Count | Should -Be 1
    }

    It 'never enters objects\ or logs\, and never touches a file that is not named *.lock' {
        $script:F = New-Fixture; $f = $script:F
        $inObjects = Join-Path $f.Common 'objects/pack/tmp.lock'; $inLogs = Join-Path $f.Common 'logs/HEAD.lock'; $notLock = Join-Path $f.Common 'refs/heads/branch.lock.bak'; $named = Join-Path $f.Common 'refs/heads/lockfile'
        foreach ($p in @($inObjects, $inLogs, $notLock, $named)) { New-Lock $p 60 }
        @(Sweep $f).Count | Should -Be 0
        foreach ($p in @($inObjects, $inLogs, $notLock, $named)) { Test-Path -LiteralPath $p | Should -BeTrue -Because $p }
    }

    It 'a lock that cannot be removed is logged and the sweep goes on with the next one' {
        $script:F = New-Fixture; $f = $script:F
        $a = Join-Path $f.GitDir 'AUTO_MERGE.lock'; $b = Join-Path $f.Common 'packed-refs.lock'
        New-Lock $a 30; New-Lock $b 30
        $h = [IO.File]::Open($a, 'Open', 'Read', 'None')   # held open: Windows refuses the delete
        try {
            $removed = @(Sweep $f)
            if ($IsWindows) {
                $removed.Count | Should -Be 1
                Test-Path -LiteralPath $a | Should -BeTrue
                @($f.Logged | Where-Object { $_ -match '^WARN: could not remove .*AUTO_MERGE\.lock' }).Count | Should -Be 1
            }
            Test-Path -LiteralPath $b | Should -BeFalse
        } finally { $h.Dispose() }
    }
}

Describe 'the six wrappers and the installer (t/2118)' {
    BeforeAll {
        $script:Dir = (Resolve-Path (Join-Path $PSScriptRoot '../operations/devops/scheduled')).Path
        $script:Six = 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor'
    }
    It 'every wrapper sweeps after a killed git (Repair-KilledWorktree) and when a fetch fails on a named lock (Invoke-GitFetchRetry), through ONE helper' -ForEach @(@{ N = 'shared-checkout-drift' }, @{ N = 'stuck-pr-ping' }, @{ N = 'worktree-sweep' }, @{ N = 'pr-budget-report' }, @{ N = 'installation-snapshot' }, @{ N = 'pr-doctor' }) {
        $t = (Get-Content -Raw -LiteralPath (Join-Path $script:Dir "$N.ps1")) -replace "`r`n", "`n"
        ([regex]::Matches($t, 'function Invoke-StaleLockSweep')).Count | Should -Be 1
        ([regex]::Matches($t, 'Invoke-StaleLockSweep -Dir \$Dir')).Count | Should -Be 2
        $t | Should -Match "Unable to create ''\[\^''\]\+\\\.lock'': File exists"
    }
    It 'the helper is identical in all six wrappers' {
        $hashes = $script:Six | ForEach-Object {
            $t = (Get-Content -Raw -LiteralPath (Join-Path $script:Dir "$_.ps1")) -replace "`r`n", "`n"
            $m = [regex]::Match($t, '(?s)function Invoke-StaleLockSweep \{.*?\n\}\n')
            $m.Success | Should -BeTrue
            [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($m.Value)))
        }
        @($hashes | Select-Object -Unique).Count | Should -Be 1
    }
    It 'the installer copies Clear-StaleGitLocks.ps1 next to the wrappers' {
        $t = Get-Content -Raw -LiteralPath (Join-Path $script:Dir 'Install-ScheduledTaskScripts.ps1')
        $t | Should -Match "'Clear-StaleGitLocks'"
    }
}
