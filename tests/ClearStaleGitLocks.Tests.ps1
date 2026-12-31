# t/2118 (Lead p/233#1257, #1259): Clear-StaleGitLocks removes the zero-byte *.lock files a killed git leaves in a linked worktree's git directories, and only those.
# Run (Pester 5.7.1 only, t/859): Import-Module Pester -RequiredVersion 5.7.1; Invoke-Pester -Path tests/ClearStaleGitLocks.Tests.ps1

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    Enter-IsolatedLocalAppData   # t/2956: wrapper start markers must not reach the real logs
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

AfterAll { Exit-IsolatedLocalAppData }

Describe 'Clear-StaleGitLocks (t/2118)' {
    AfterEach { if ($script:F) { Remove-Item -LiteralPath $script:F.Base -Recurse -Force -ErrorAction SilentlyContinue; $script:F = $null } }

    It 'the 12-12 case, REAL linked worktree: a stale AUTO_MERGE.lock in the worktree git dir and a stale packed-refs.lock in the common dir are removed, each logged with its path and size' -Skip:(-not $IsWindows) {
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

    It 'every place a killed git leaves one: the worktree git dir, the common dir top level, refs\**, and another worktree''s git dir' -Skip:(-not $IsWindows) {
        $script:F = New-Fixture; $f = $script:F
        $paths = @((Join-Path $f.GitDir 'HEAD.lock'), (Join-Path $f.Common 'index.lock'), (Join-Path $f.Common 'refs/heads/feature/x.lock'), (Join-Path $f.Common 'refs/remotes/origin/main.lock'), (Join-Path $f.OtherGitDir 'index.lock'))
        foreach ($p in $paths) { New-Lock $p 30 }
        @(Sweep $f).Count | Should -Be 5
        foreach ($p in $paths) { Test-Path -LiteralPath $p | Should -BeFalse -Because $p }
    }

    It 'a lock that is NOT empty is left alone and logged' -Skip:(-not $IsWindows) {
        $script:F = New-Fixture; $f = $script:F
        $p = Join-Path $f.Common 'packed-refs.lock'; New-Lock $p 60 'half written'
        @(Sweep $f).Count | Should -Be 0
        Test-Path -LiteralPath $p | Should -BeTrue
        @($f.Logged | Where-Object { $_ -match 'left .*packed-refs\.lock alone: it is 12 bytes, not empty' }).Count | Should -Be 1
    }

    It 'age: 9 minutes is kept, 10 and 11 are removed (the line is 10 min)' -Skip:(-not $IsWindows) {
        $script:F = New-Fixture; $f = $script:F
        $young = Join-Path $f.GitDir 'MERGE_HEAD.lock'; $edge = Join-Path $f.GitDir 'ORIG_HEAD.lock'; $old = Join-Path $f.GitDir 'index.lock'
        New-Lock $young 9; New-Lock $edge 10; New-Lock $old 11
        @(Sweep $f).Count | Should -Be 2
        Test-Path -LiteralPath $young | Should -BeTrue
        @($f.Logged | Where-Object { $_ -match 'left .*MERGE_HEAD\.lock alone: written 9 min ago \(under 10 min\)' }).Count | Should -Be 1
    }

    It 'a git process that STARTED BEFORE the lock was last written may own it: kept; one that started AFTER cannot have created it: removed' -Skip:(-not $IsWindows) {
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

    It 'a lock that cannot be removed is logged and the sweep goes on with the next one' -Skip:(-not $IsWindows) {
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

# t/2971#17, #19: the delete goes through one exclusively opened handle that judges size, age and live git again. Each replacement below is made AFTER the listing, from the injected process list.
Describe 'Clear-StaleGitLocks deletes through the file it checked (t/2971)' -Skip:(-not $IsWindows) {
    BeforeEach {
        $script:F = New-Fixture
        $script:P = Join-Path $script:F.Common 'packed-refs.lock'
        New-Lock $script:P 30
    }
    AfterEach { if ($script:Held) { $script:Held.Dispose(); $script:Held = $null }; Remove-Item -LiteralPath $script:F.Base -Recurse -Force -ErrorAction SilentlyContinue; $script:F = $null }

    It 'a lock replaced after the listing is judged again and left: <Name>' -ForEach @(
        @{ Name = 'a fresh one'; Age = 1; Content = ''; Git = $null; Want = 'written 1 min ago' }
        @{ Name = 'one written in the future'; Age = -5; Content = ''; Git = $null; Want = 'or in the future' }
        @{ Name = 'one that is not empty'; Age = 30; Content = 'x'; Git = $null; Want = 'it is 1 bytes, not empty' }
        @{ Name = 'one a live git started before, its handle closed'; Age = 15; Content = ''; Git = 20; Want = '1 git process\(es\) started before it' }
    ) {
        $case = @{ Path = $script:P; Age = $Age; Content = $Content; Git = $Git; NewLock = ${function:New-Lock}; Proc = ${function:Proc} }
        $procs = {
            Remove-Item -LiteralPath $case.Path -Force
            & $case.NewLock $case.Path $case.Age $case.Content
            if ($case.Git) { ,@(& $case.Proc $case.Git) } else { ,@() }
        }.GetNewClosure()
        @(Sweep $script:F $procs).Count | Should -Be 0
        Test-Path -LiteralPath $script:P | Should -BeTrue
        @($script:F.Logged | Where-Object { $_ -match ('left .*packed-refs\.lock alone: .*' + $Want) }).Count | Should -Be 1 -Because ($script:F.Logged -join ' | ')
    }
    It 'a replacement that is itself stale is removed, and the log gives ITS time and age, not the listed one''s' {
        $case = @{ Path = $script:P; NewLock = ${function:New-Lock} }
        $procs = { Remove-Item -LiteralPath $case.Path -Force; & $case.NewLock $case.Path 20; ,@() }.GetNewClosure()
        @(Sweep $script:F $procs).Count | Should -Be 1
        $want = 'last written {0:o}, 20 min old' -f $script:Now.AddMinutes(-20)
        @($script:F.Logged | Where-Object { $_.Contains($want) }).Count | Should -Be 1 -Because ($script:F.Logged -join ' | ')
    }
    It 'a REAL live git that started before the lock was written, with the lock''s handle closed, keeps it (real process listing); once it has exited the lock goes' {
        Remove-Item -LiteralPath $script:P -Force
        $script:Marker = 't2971.live=' + [guid]::NewGuid().ToString('N')
        $psi = [Diagnostics.ProcessStartInfo]::new('git')
        foreach ($a in '-C', $script:F.Wt, '-c', $script:Marker, 'cat-file', '--batch') { $psi.ArgumentList.Add($a) }
        $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.UseShellExecute = $false
        $git = [Diagnostics.Process]::Start($psi)
        $mine = { ,@(@(Get-GitProcessStarts) | Where-Object { ([string]$_.Line).Contains($script:Marker) }) }
        $log = { param($m) $script:F.Logged.Add($m) }
        try {
            $deadline = [datetime]::UtcNow.AddSeconds(20)
            while ((& $mine).Count -eq 0 -and [datetime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 200 }
            (& $mine).Count | Should -BeGreaterThan 0 -Because 'the real listing must see the live git'
            Start-Sleep -Milliseconds 100
            [IO.File]::WriteAllText($script:P, '')
            $later = [datetime]::UtcNow.AddMinutes(15)
            @(Clear-StaleGitLocks -Dir $script:F.Wt -Now $later -GitProcesses $mine -Log $log).Count | Should -Be 0
            Test-Path -LiteralPath $script:P | Should -BeTrue
            @($script:F.Logged | Where-Object { $_ -match 'git process\(es\) started before it' }).Count | Should -Be 1
        } finally {
            $git.StandardInput.Close()
            if (-not $git.WaitForExit(10000)) { $git.Kill($true); $null = $git.WaitForExit(10000) }
            $git.Dispose()
        }
        @(Clear-StaleGitLocks -Dir $script:F.Wt -Now $later -GitProcesses $mine -Log $log).Count | Should -Be 1
    }
    It 'a lock another handle holds open after the listing is left' {
        $path = $script:P
        $procs = { $script:Held = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite, Delete'); ,@() }.GetNewClosure()
        $log = { param($m) $script:F.Logged.Add($m) }
        @(Clear-StaleGitLocks -Dir $script:F.Wt -Now $script:Now -GitProcesses $procs -Log $log).Count | Should -Be 0
        Test-Path -LiteralPath $path | Should -BeTrue
        @($script:F.Logged | Where-Object { $_ -match 'could not remove .*packed-refs\.lock' }).Count | Should -Be 1
    }
    It 'while the sweep holds the lock, nobody can delete or replace it; then it is removed' {
        $seen = @{}
        $while = { param($p)
            $seen.Delete = try { [IO.File]::Delete($p); 'deleted' } catch { 'refused' }
            $seen.Write = try { [IO.File]::WriteAllText($p, 'new'); 'written' } catch { 'refused' }
        }.GetNewClosure()
        $log = { param($m) $script:F.Logged.Add($m) }
        @(Clear-StaleGitLocks -Dir $script:F.Wt -Now $script:Now -GitProcesses $script:NoGit -Log $log -WhileHeld $while).Count | Should -Be 1
        $seen.Delete | Should -Be 'refused'; $seen.Write | Should -Be 'refused'
        Test-Path -LiteralPath $script:P | Should -BeFalse
    }
    It 'when the delete helper cannot be compiled, nothing is removed and it says so' {
        Mock Initialize-StaleLockDelete { throw 'injected: cannot compile' }
        @(Sweep $script:F).Count | Should -Be 0
        Test-Path -LiteralPath $script:P | Should -BeTrue
        @($script:F.Logged | Where-Object { $_ -match 'delete helper is not available \(injected: cannot compile\)' }).Count | Should -Be 1
    }
    It 'the sweep has no delete by path' {
        Get-Content -Raw (Join-Path $PSScriptRoot '../operations/devops/scheduled/Clear-StaleGitLocks.ps1') | Should -Not -Match 'Remove-Item|\[IO\.File\]::Delete'
    }
}

Describe 'the six wrappers and the installer (t/2118)' {
    BeforeAll {
        $script:Dir = (Resolve-Path (Join-Path $PSScriptRoot '../operations/devops/scheduled')).Path
        $script:Six = 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor'
    }
    It 'every wrapper sweeps after a killed git (Repair-KilledWorktree) and when a fetch or a checkout fails on a named lock, through ONE helper' -ForEach @(@{ N = 'shared-checkout-drift' }, @{ N = 'stuck-pr-ping' }, @{ N = 'worktree-sweep' }, @{ N = 'pr-budget-report' }, @{ N = 'installation-snapshot' }, @{ N = 'pr-doctor' }) {
        $t = (Get-Content -Raw -LiteralPath (Join-Path $script:Dir "$N.ps1")) -replace "`r`n", "`n"
        ([regex]::Matches($t, 'function Invoke-StaleLockSweep')).Count | Should -Be 1
        ([regex]::Matches($t, 'Invoke-StaleLockSweep -Dir \$Dir')).Count | Should -Be 3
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

# ---- Quality's must-pins on #6903 (p/119#341, via the Lead p/233#1271): test file only ----
Describe 'Clear-StaleGitLocks: the real process listing and the edges (t/2118, Quality p/119#341)' {
    AfterEach { if ($script:F) { Remove-Item -LiteralPath $script:F.Base -Recurse -Force -ErrorAction SilentlyContinue; $script:F = $null } }

    It 'THE REAL LISTING (Windows): Get-GitProcessStarts sees a live git child: a non-null list, an entry whose command line names it, Start is UTC and within a minute of now (a wrong filter would list no git and a live git''s lock would be removed)' -Skip:(-not $IsWindows) {
        $script:F = New-Fixture; $f = $script:F
        $gitExe = (Get-Command git -CommandType Application | Select-Object -First 1).Source
        $psi = [System.Diagnostics.ProcessStartInfo]::new($gitExe)
        $psi.WorkingDirectory = $f.Main
        foreach ($a in @('cat-file', '--batch')) { $psi.ArgumentList.Add($a) }
        $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
        $child = [System.Diagnostics.Process]::Start($psi)
        try {
            Start-Sleep -Milliseconds 600
            $list = Get-GitProcessStarts
            $list | Should -Not -BeNullOrEmpty
            $mine = @($list | Where-Object { $_.Line -match 'cat-file' -and $_.Line -match '--batch' })
            $mine.Count | Should -BeGreaterOrEqual 1 -Because 'the listing must include the git we started'
            $mine[0].Start.Kind | Should -Be ([DateTimeKind]::Utc)
            [Math]::Abs(([datetime]::UtcNow - $mine[0].Start).TotalSeconds) | Should -BeLessThan 60
            # and it works end to end through the REAL listing (no -GitProcesses): a lock written AFTER this live git started may be its own: KEPT; one written well BEFORE it started cannot be: removed
            $log = { param($m) $f.Logged.Add($m) }.GetNewClosure()
            $later = [datetime]::UtcNow.AddMinutes(30)   # -Now pushed forward so that both locks are older than the 10-minute line
            $kept = Join-Path $f.Common 'packed-refs.lock'; New-Lock $kept 0
            (Get-Item -LiteralPath $kept -Force).LastWriteTimeUtc = $mine[0].Start.AddMinutes(1)
            @(Clear-StaleGitLocks -Dir $f.Wt -Now $later -Log $log).Count | Should -Be 0
            Test-Path -LiteralPath $kept | Should -BeTrue
            @($f.Logged | Where-Object { $_ -match 'left .*packed-refs\.lock alone: [1-9]\d* git process\(es\) started before it was last written' }).Count | Should -Be 1
            $gone = Join-Path $f.GitDir 'AUTO_MERGE.lock'; New-Lock $gone 0
            (Get-Item -LiteralPath $gone -Force).LastWriteTimeUtc = $mine[0].Start.AddMinutes(-30)
            (Get-Item -LiteralPath $kept -Force).LastWriteTimeUtc = $mine[0].Start.AddMinutes(1)
            $removed = @(Clear-StaleGitLocks -Dir $f.Wt -Now $later -Log $log)
            $removed.Count | Should -Be 1
            Test-Path -LiteralPath $gone | Should -BeFalse
            Test-Path -LiteralPath $kept | Should -BeTrue
        } finally {
            try { $child.Kill() } catch { }
            $child.Dispose()
        }
    }

    It 'an EMPTY commondir file: a WARN and nothing swept, no throw' {
        $script:F = New-Fixture; $f = $script:F
        $fake = Join-Path $f.Base 'fake-wt'; $fakeGit = Join-Path $f.Base 'fake-gitdir'
        New-Item -ItemType Directory -Path $fake, $fakeGit | Out-Null
        [IO.File]::WriteAllText((Join-Path $fake '.git'), "gitdir: $fakeGit`n")
        [IO.File]::WriteAllText((Join-Path $fakeGit 'commondir'), '')
        New-Lock (Join-Path $fakeGit 'index.lock') 60
        $log = { param($m) $f.Logged.Add($m) }.GetNewClosure()
        { Clear-StaleGitLocks -Dir $fake -Now $script:Now -GitProcesses $script:NoGit -Log $log } | Should -Not -Throw
        @(Clear-StaleGitLocks -Dir $fake -Now $script:Now -GitProcesses $script:NoGit -Log $log).Count | Should -Be 0
        Test-Path -LiteralPath (Join-Path $fakeGit 'index.lock') | Should -BeTrue
        @($f.Logged | Where-Object { $_ -match '^WARN: not sweeping stale git locks: .* is not a linked worktree' }).Count | Should -BeGreaterOrEqual 1
        Get-StaleLockGitDirs $fake | Should -BeNullOrEmpty
    }

    It 'a git started at EXACTLY the second the lock was last written is treated as a possible owner (the comparison is -le): the lock is KEPT; one tick later it is removed' -Skip:(-not $IsWindows) {
        $script:F = New-Fixture; $f = $script:F
        $p = Join-Path $f.Common 'packed-refs.lock'; New-Lock $p 20
        $mt = (Get-Item -LiteralPath $p -Force).LastWriteTimeUtc
        $exact = { ,@([pscustomobject]@{ Start = $mt; Line = 'git fetch' }) }.GetNewClosure()
        @(Sweep $f $exact).Count | Should -Be 0
        Test-Path -LiteralPath $p | Should -BeTrue
        $later = { ,@([pscustomobject]@{ Start = $mt.AddTicks(1); Line = 'git fetch' }) }.GetNewClosure()
        @(Sweep $f $later).Count | Should -Be 1
        Test-Path -LiteralPath $p | Should -BeFalse
    }

    It '-Now given as a LOCAL datetime is handled as the same instant: a 9-minute-old lock is kept and an 11-minute-old one is removed whatever the time zone of the caller' -Skip:(-not $IsWindows) {
        $script:F = New-Fixture; $f = $script:F
        $young = Join-Path $f.GitDir 'MERGE_HEAD.lock'; $old = Join-Path $f.GitDir 'index.lock'
        New-Lock $young 9; New-Lock $old 11
        $localNow = $script:Now.ToLocalTime()
        $localNow.Kind | Should -Be ([DateTimeKind]::Local)
        $log = { param($m) $f.Logged.Add($m) }.GetNewClosure()
        $removed = @(Clear-StaleGitLocks -Dir $f.Wt -Now $localNow -GitProcesses $script:NoGit -Log $log)
        $removed.Count | Should -Be 1
        Test-Path -LiteralPath $young | Should -BeTrue
        Test-Path -LiteralPath $old | Should -BeFalse
    }
}

Describe 'Remove-KilledGitLock (t/3066: the heal''s delete after a killed git)' {
    BeforeEach {
        $script:Dir = Join-Path ([IO.Path]::GetTempPath()) ('t3066-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $script:Dir | Out-Null
        $script:Lock = Join-Path $script:Dir 'index.lock'
        [IO.File]::WriteAllText($script:Lock, 'half an index')
        $script:After = [datetime]::UtcNow.AddMinutes(1)
    }
    AfterEach { Remove-Item -LiteralPath $script:Dir -Recurse -Force -ErrorAction SilentlyContinue }
    It 'removes a fresh, NON-empty lock written before the kill' -Skip:(-not $IsWindows) {
        $did = Remove-KilledGitLock -Path $script:Lock -KillTime $script:After
        $did.Why | Should -BeNullOrEmpty
        Test-Path -LiteralPath $script:Lock | Should -BeFalse
    }
    It 'removes nothing off Windows, where the file cannot be held' -Skip:$IsWindows {
        (Remove-KilledGitLock -Path $script:Lock -KillTime $script:After).Why | Should -Match 'not Windows'
        Test-Path -LiteralPath $script:Lock | Should -BeTrue
    }
    It 'keeps a lock written after the kill' -Skip:(-not $IsWindows) {
        (Remove-KilledGitLock -Path $script:Lock -KillTime ([datetime]::UtcNow.AddMinutes(-10))).Newer | Should -BeTrue
        Test-Path -LiteralPath $script:Lock | Should -BeTrue
    }
    It 'throws and keeps a lock another handle holds, even one that would allow deleting it' -Skip:(-not $IsWindows) {
        $other = [IO.File]::Open($script:Lock, 'Open', 'Read', [IO.FileShare]'ReadWrite, Delete')
        try { { Remove-KilledGitLock -Path $script:Lock -KillTime $script:After -Tries 2 -WaitMilliseconds 1 } | Should -Throw } finally { $other.Dispose() }
        Test-Path -LiteralPath $script:Lock | Should -BeTrue
    }
    It 'holds the file from the check to the delete: nobody can delete or replace it in between' -Skip:(-not $IsWindows) {
        $seen = @{}
        $did = Remove-KilledGitLock -Path $script:Lock -KillTime $script:After -WhileHeld {
            param($held)
            try { [IO.File]::Delete($held); $seen.Delete = 'deleted' } catch { $seen.Delete = 'refused' }
            try { [IO.File]::WriteAllText($held, 'new owner'); $seen.Write = 'written' } catch { $seen.Write = 'refused' }
        }
        $seen.Delete | Should -Be 'refused'
        $seen.Write | Should -Be 'refused'
        $did.Why | Should -BeNullOrEmpty
        Test-Path -LiteralPath $script:Lock | Should -BeFalse
    }
}
