# t/2872#19: the PRODUCTION path from a locked worktree to the log. The shipped Invoke-WorktreeCheckout runs with its DEFAULT runner (the shipped Invoke-GitBounded and Invoke-BoundedProcess, a real git
# process), its exception goes through the shipped outer catch block (cut out of the script by the parser, with only its `exit 1` removed so the test host survives), and the shipped Log writes the file.
# Nothing here runs the scheduled task, sends a report or repairs a lock. Run (Pester 5.7.1 only, t/859): Import-Module Pester -RequiredVersion 5.7.1; Invoke-Pester -Path tests/PrBudgetReportLockPath.Tests.ps1

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    . (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled' 'ContainedProcess.ps1')   # t/3124: the shipped Invoke-BoundedProcess calls it
    Enter-IsolatedLocalAppData   # t/2956: wrapper start markers must not reach the real logs
    $script:SavedGit = @{ Global = $env:GIT_CONFIG_GLOBAL; NoSystem = $env:GIT_CONFIG_NOSYSTEM }
    $script:EmptyGitConfig = Join-Path ([IO.Path]::GetTempPath()) ('t2872p-gitconfig-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType File -Path $script:EmptyGitConfig | Out-Null
    $env:GIT_CONFIG_GLOBAL = $script:EmptyGitConfig; $env:GIT_CONFIG_NOSYSTEM = '1'
    $script:Script = (Resolve-Path (Join-Path $PSScriptRoot '../operations/devops/scheduled/pr-budget-report.ps1')).Path
    $t = $null; $e = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($script:Script, [ref]$t, [ref]$e)
    $names = 'Log', 'Get-IndexLockDiagnostic', 'Get-CheckoutLockText', 'Get-GitCommandLines', 'Invoke-WorktreeCheckout', 'Assert-NotTimedOut', 'Invoke-BoundedProcess', 'Invoke-GitBounded', 'Get-ValidSeconds', 'Get-StallSnapshot', 'Resolve-ProgramPath', 'Repair-KilledWorktree', 'Invoke-StaleLockSweep', 'Get-WorktreeGitDir'
    $shared = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path (Split-Path -Parent $script:Script) 'WrapperStages.ps1'), [ref]$null, [ref]$null)
    $src = foreach ($n in $names) { $f = $shared.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true); if (-not $f) { $f = $ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true) }; if (-not $f) { throw "pr-budget-report.ps1 has no $n" }; $f.Extent.Text }
    . ([scriptblock]::Create($src -join "`n"))
    # the shipped outer catch: the last top-level try statement of the script
    $tries = @($ast.EndBlock.Statements | Where-Object { $_ -is [System.Management.Automation.Language.TryStatementAst] })
    $catch = $tries[-1].CatchClauses[0].Body.Extent.Text
    if ($catch -notmatch 'Get-IndexLockDiagnostic') { throw 'the last top-level try statement is not the shipped outer catch' }
    $script:CatchText = [regex]::Replace($catch, '(?m)^\s*exit 1\s*$', '')
    $script:LogFile = Join-Path ([IO.Path]::GetTempPath()) ('t2872p-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.log')
    $script:log = $script:LogFile
    $script:GitStageTimeoutSeconds = 120; $script:PreNodeBudgetSeconds = 600
    function script:Reset-Run { $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); $script:StageTimes = [System.Collections.Generic.List[string]]::new(); $script:CheckoutLines = [System.Collections.Generic.List[string]]::new(); $script:CheckoutLinesWarned = $false; $script:CheckoutRetried = $false; Remove-Item -LiteralPath $script:LogFile -Force -ErrorAction SilentlyContinue }
    # what the shipped try block does when Invoke-WorktreeCheckout throws: the catch runs on that exception
    function script:Invoke-ShippedCatch { param([string]$Dir, [hashtable]$CheckoutArgs, [string]$ThenThrow)
        $wt = $Dir
        $script:CheckoutArgs = $CheckoutArgs; $script:ThenThrow = $ThenThrow
        $sb = [scriptblock]::Create('try { $ca = $script:CheckoutArgs; Invoke-WorktreeCheckout @ca; if ($script:ThenThrow) { throw $script:ThenThrow } } catch ' + $script:CatchText)
        & $sb
        if (Test-Path -LiteralPath $script:LogFile) { Get-Content -LiteralPath $script:LogFile } else { @() }
    }
    function script:Invoke-TestGit { param([string]$Dir, [string[]]$GitArgs) & git -C $Dir -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false -c core.autocrlf=false @GitArgs 2>&1 | Out-Null; if ($LASTEXITCODE -ne 0) { throw "git $($GitArgs -join ' ') failed" } }
    function script:New-Repo {
        $b = Join-Path ([IO.Path]::GetTempPath()) ('t2872p-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        $origin = Join-Path $b 'origin.git'; $seed = Join-Path $b 'seed'; $wt = Join-Path $b 'wt'
        New-Item -ItemType Directory -Path $b | Out-Null
        & git init -q --bare -b main $origin 2>&1 | Out-Null
        & git init -q -b main $seed 2>&1 | Out-Null
        [IO.File]::WriteAllText((Join-Path $seed 'f.txt'), "a`n")
        Invoke-TestGit $seed @('add', '-A'); Invoke-TestGit $seed @('commit', '-q', '-m', 'one'); Invoke-TestGit $seed @('remote', 'add', 'origin', $origin); Invoke-TestGit $seed @('push', '-q', 'origin', 'main')
        $first = (& git -C $seed rev-parse HEAD).Trim()
        [IO.File]::WriteAllText((Join-Path $seed 'f.txt'), "a`nb`n"); Invoke-TestGit $seed @('add', '-A'); Invoke-TestGit $seed @('commit', '-q', '-m', 'two'); Invoke-TestGit $seed @('push', '-q', 'origin', 'main')
        $main = Join-Path $b 'main-clone'
        & git clone -q -c core.autocrlf=false $origin $main 2>&1 | Out-Null
        Invoke-TestGit $main @('worktree', 'add', '-q', '--detach', $wt, $first)
        $gitDir = ((Get-Content -LiteralPath (Join-Path $wt '.git') -TotalCount 1) -replace '^gitdir:\s*', '').Trim()
        [pscustomobject]@{ Base = $b; Wt = $wt; Lock = (Join-Path $gitDir 'index.lock') }
    }
}
AfterAll {
    $env:GIT_CONFIG_GLOBAL = $script:SavedGit.Global; $env:GIT_CONFIG_NOSYSTEM = $script:SavedGit.NoSystem
    Remove-Item -LiteralPath $script:EmptyGitConfig, $script:LogFile -Force -ErrorAction SilentlyContinue
    Exit-IsolatedLocalAppData
}

Describe 'the production path: shipped bounded git -> Invoke-WorktreeCheckout -> shipped outer catch -> log (t/2872#19)' {
    BeforeEach { Reset-Run }

    It 'REAL locked linked worktree, real git stderr through the shipped bounded runner: the log carries the full diagnostic and the lock is untouched' {
        $r = New-Repo
        try {
            New-Item -ItemType File -Path $r.Lock | Out-Null
            $before = Get-Item -LiteralPath $r.Lock -Force
            $thrown = $null
            $lines = Invoke-ShippedCatch -Dir $r.Wt -CheckoutArgs @{ Dir = $r.Wt }
            $raw = @($script:CheckoutLines)
            $lockAt = @(0..($raw.Count - 1) | Where-Object { $raw[$_] -match "Unable to create '.*index\.lock': File exists" })
            $lockAt.Count | Should -Be 1 -Because 'git printed its lock line through the shipped bounded runner'
            # how many nonempty lines follow the lock line depends on the git version (git 2.54: one; older gits: five). The more-than-three case is pinned by the fixed-output test below.
            $errLine = @($lines | Where-Object { $_ -match ' ERROR: git checkout --detach origin/main failed \(exit 128\)' })
            $errLine.Count | Should -Be 1
            $text = $lines -join "`n"
            $text | Should -Match 'ERROR: the task''s own worktree is blocked by a git lock this task did not clear'
            $text | Should -Match 'it exists, 0 byte\(s\), last written \d{4}-\d{2}-\d{2}T'
            $text | Should -Match 'retried once after the stale-lock sweep step'
            $text | Should -Not -Match 'Nothing was removed or moved'
            $text | Should -Not -Match 'Move-Item|quarantine|mean a git is being killed'
            Test-Path -LiteralPath $r.Lock | Should -BeTrue
            (Get-Item -LiteralPath $r.Lock -Force).LastWriteTimeUtc | Should -Be $before.LastWriteTimeUtc
            (Get-ChildItem -LiteralPath (Split-Path $r.Lock) -Force | Where-Object { $_.Name -like 'index.lock*' }).Count | Should -Be 1
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'REGRESSION: a lock line followed by MORE than three nonempty lines (the older-git shape; the exception keeps only the last 3, so the lock line is not in it): the diagnostic is still built' {
        $r = New-Repo
        try {
            New-Item -ItemType File -Path $r.Lock | Out-Null
            $msg = "fatal: Unable to create '$($r.Lock -replace '\\', '/')': File exists."
            $runner = { param($d, $a) [pscustomobject]@{ Out = @($msg, 'Another git process seems to be running in this repository, e.g.', 'an editor opened by ''git commit''. Please make sure all processes', 'are terminated then try again. If it still fails, a git process', 'may have crashed in this repository earlier:', 'remove the file manually to continue.'); Code = 128; TimedOut = $false } }.GetNewClosure()
            $lines = Invoke-ShippedCatch -Dir $r.Wt -CheckoutArgs @{ Dir = $r.Wt; Runner = $runner }
            $err = @($lines | Where-Object { $_ -match ' ERROR: git checkout --detach origin/main failed' })
            $err.Count | Should -Be 1
            $err[0] | Should -Not -Match 'Unable to create' -Because 'the exception text really did lose the lock line'
            ($lines -join "`n") | Should -Match 'blocked by a git lock this task did not clear'
            ($lines -join "`n") | Should -Not -Match 'Move-Item'
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'a lock elsewhere in the same multi-line output is refused (fail closed) through the same path, and a failure with no lock logs no lock diagnostic' {
        $r = New-Repo
        try {
            $other = (Join-Path (Split-Path $r.Lock) 'HEAD.lock') -replace '\\', '/'
            $runner = { param($d, $a) [pscustomobject]@{ Out = @("fatal: Unable to create '$other': File exists.", 'x1', 'x2', 'x3', 'x4'); Code = 128; TimedOut = $false } }.GetNewClosure()
            $lines = Invoke-ShippedCatch -Dir $r.Wt -CheckoutArgs @{ Dir = $r.Wt; Runner = $runner }
            ($lines -join "`n") | Should -Match 'cannot prove is its own worktree'
            ($lines -join "`n") | Should -Not -Match 'it exists, \d+ byte|Move-Item'
            Reset-Run
            $runner2 = { param($d, $a) [pscustomobject]@{ Out = @('fatal: something else', 'a', 'b', 'c', 'd'); Code = 128; TimedOut = $false } }
            $lines2 = Invoke-ShippedCatch -Dir $r.Wt -CheckoutArgs @{ Dir = $r.Wt; Runner = $runner2 }
            ($lines2 -join "`n") | Should -Match 'ERROR: git checkout --detach origin/main failed'
            ($lines2 -join "`n") | Should -Not -Match 'git lock'
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'BOUNDARY 1 (t/2872#21): more than 50 nonempty lines BEFORE the lock line (stdout is read before stderr): the lock line is still kept and diagnosed, with no fixed prefix lost' {
        $r = New-Repo
        try {
            New-Item -ItemType File -Path $r.Lock | Out-Null
            $msg = "fatal: Unable to create '$($r.Lock -replace '\\', '/')': File exists."
            $pre = 1..120 | ForEach-Object { "progress line $_" }
            $runner = { param($d, $a) [pscustomobject]@{ Out = @($pre + $msg + 'h1', 'h2', 'h3', 'h4', 'h5'); Code = 128; TimedOut = $false } }.GetNewClosure()
            $lines = Invoke-ShippedCatch -Dir $r.Wt -CheckoutArgs @{ Dir = $r.Wt; Runner = $runner }
            $err = @($lines | Where-Object { $_ -match ' ERROR: git checkout --detach origin/main failed' })
            $err[0] | Should -Not -Match 'Unable to create'
            ($lines -join "`n") | Should -Match 'blocked by a git lock this task did not clear'
            @($script:CheckoutLines).Count | Should -Be 1 -Because 'only the lock-shaped line is kept, so 120 preceding lines cannot crowd it out'
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'BOUNDARY 1b: more than 20 lock-shaped lines are capped with one WARN in the log, never silently, and the diagnostic is still built' {
        $r = New-Repo
        try {
            New-Item -ItemType File -Path $r.Lock | Out-Null
            $msg = "fatal: Unable to create '$($r.Lock -replace '\\', '/')': File exists."
            $runner = { param($d, $a) [pscustomobject]@{ Out = @((1..30 | ForEach-Object { $msg }) + 'h1', 'h2', 'h3', 'h4'); Code = 128; TimedOut = $false } }.GetNewClosure()
            $lines = Invoke-ShippedCatch -Dir $r.Wt -CheckoutArgs @{ Dir = $r.Wt; Runner = $runner }
            @($script:CheckoutLines).Count | Should -Be 20
            @($lines | Where-Object { $_ -match 'WARN: more than 20 lock-shaped checkout lines' }).Count | Should -Be 1
            ($lines -join "`n") | Should -Match 'blocked by a git lock this task did not clear'
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'BOUNDARY 2 (t/2872#21): a checkout that SUCCEEDED (its output holds a lock-shaped line) followed by an unrelated failure is NOT diagnosed as a lock: the kept lines are bound to the failed checkout only' {
        $r = New-Repo
        try {
            New-Item -ItemType File -Path $r.Lock | Out-Null
            $msg = "fatal: Unable to create '$($r.Lock -replace '\\', '/')': File exists."
            $ok = { param($d, $a) [pscustomobject]@{ Out = @($msg, 'warning only'); Code = 0; TimedOut = $false } }.GetNewClosure()
            $lines = Invoke-ShippedCatch -Dir $r.Wt -CheckoutArgs @{ Dir = $r.Wt; Runner = $ok } -ThenThrow 'node report step failed: something unrelated'
            @($script:CheckoutLines).Count | Should -Be 1 -Because 'the line was kept when logged, which is why the catch must not read it for another exception'
            $text = $lines -join "`n"
            $text | Should -Match 'ERROR: node report step failed: something unrelated'
            $text | Should -Not -Match 'git lock|Move-Item|it exists, \d+ byte'
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 't/2971: a retry that fails and prints NOTHING is not diagnosed from the first attempt''s lock, and nothing is claimed about removal' {
        $r = New-Repo
        try {
            $msg = "fatal: Unable to create '$($r.Lock -replace '\\', '/')': File exists."
            $script:Calls = 0
            $runner = { param($d, $a) $script:Calls++; [pscustomobject]@{ Out = @(if ($script:Calls -eq 1) { $msg }); Code = 128; TimedOut = $false } }.GetNewClosure()
            $lines = Invoke-ShippedCatch -Dir $r.Wt -CheckoutArgs @{ Dir = $r.Wt; Runner = $runner }
            $text = $lines -join "`n"
            $text | Should -Match 'checkout retry: starting'
            $text | Should -Match 'ERROR: git checkout --detach origin/main failed'
            $text | Should -Not -Match 'blocked by a git lock|cannot prove is its own|Nothing was removed|nothing was removed'
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'with no lock the real checkout succeeds and nothing about locks is logged' {
        $r = New-Repo
        try {
            { Invoke-WorktreeCheckout -Dir $r.Wt } | Should -Not -Throw
            $log = if (Test-Path -LiteralPath $script:LogFile) { Get-Content -LiteralPath $script:LogFile -Raw } else { '' }
            $log | Should -Not -Match 'git lock'
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
}
