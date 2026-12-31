# t/2872 (Lead decision t/2872#7): the PR budget report wrapper fails CLOSED on a stale or unowned index.lock and says what a person must do. It never removes or moves the lock.
# The function is cut out of the script by the PowerShell parser (dot-sourcing would run the whole task), so what is tested is the text that ships.
# Run (Pester 5.7.1 only, t/859): Import-Module Pester -RequiredVersion 5.7.1; Invoke-Pester -Path tests/PrBudgetReportLockDiagnostic.Tests.ps1

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    Enter-IsolatedLocalAppData   # t/2956: wrapper start markers must not reach the real logs
    $script:SavedGit = @{ Global = $env:GIT_CONFIG_GLOBAL; NoSystem = $env:GIT_CONFIG_NOSYSTEM }
    $script:EmptyGitConfig = Join-Path ([IO.Path]::GetTempPath()) ('t2872-gitconfig-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType File -Path $script:EmptyGitConfig | Out-Null
    $env:GIT_CONFIG_GLOBAL = $script:EmptyGitConfig; $env:GIT_CONFIG_NOSYSTEM = '1'
    $script:Script = (Resolve-Path (Join-Path $PSScriptRoot '../operations/devops/scheduled/pr-budget-report.ps1')).Path
    $t = $null; $e = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($script:Script, [ref]$t, [ref]$e)
    $names = 'Get-IndexLockDiagnostic', 'Get-GitCommandLines', 'Invoke-WorktreeCheckout', 'Assert-NotTimedOut', 'Invoke-BoundedProcess', 'Invoke-GitBounded', 'Get-ValidSeconds', 'Get-StallSnapshot', 'Resolve-ProgramPath', 'Repair-KilledWorktree', 'Invoke-StaleLockSweep', 'Get-WorktreeGitDir'
    $shared = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path (Split-Path -Parent $script:Script) 'WrapperStages.ps1'), [ref]$null, [ref]$null)
    $src = foreach ($n in $names) { $f = $shared.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true); if (-not $f) { $f = $ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true) }; if (-not $f) { throw "pr-budget-report.ps1 has no $n" }; $f.Extent.Text }
    . ([scriptblock]::Create($src -join "`n"))
    function script:Log([string]$m) { $script:Logged.Add($m) }
    $script:RealGit = { param($d, $a) $o = & git -C $d -c core.autocrlf=false @a 2>&1; [pscustomobject]@{ Out = @($o | ForEach-Object { "$_" }); Code = $LASTEXITCODE } }
    function script:Invoke-TestGit { param([string]$Dir, [string[]]$GitArgs) & git -C $Dir -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false -c core.autocrlf=false @GitArgs 2>&1 | Out-Null; if ($LASTEXITCODE -ne 0) { throw "git $($GitArgs -join ' ') failed" } }
    # origin with two commits; a LINKED worktree detached at the first, so checking out origin/main has work to do (the shape the task owns).
    function script:New-Repo {
        $b = Join-Path ([IO.Path]::GetTempPath()) ('t2872-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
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
    Remove-Item -LiteralPath $script:EmptyGitConfig -Force -ErrorAction SilentlyContinue
    Exit-IsolatedLocalAppData
}

Describe 'Get-IndexLockDiagnostic and the checkout stage (as shipped in pr-budget-report.ps1)' {
    BeforeEach { $script:Logged = [System.Collections.Generic.List[string]]::new() }

    It 'REAL git, the 12-18 case: a zero-byte index.lock blocks the checkout; the run still stops with the old message, the diagnostic built from that message is complete, and the lock is NOT removed or moved' {
        $r = New-Repo
        try {
            New-Item -ItemType File -Path $r.Lock | Out-Null
            $before = Get-Item -LiteralPath $r.Lock -Force
            $thrown = try { Invoke-WorktreeCheckout -Dir $r.Wt -Runner $script:RealGit; $null } catch { $_.Exception.Message }
            $thrown | Should -BeLike '*git checkout --detach origin/main failed (exit 128)*'
            foreach ($l in (Get-IndexLockDiagnostic -Text $thrown -Dir $r.Wt)) { Log $l }   # what the wrapper's catch block does with the message
            Test-Path -LiteralPath $r.Lock | Should -BeTrue -Because 'nothing is removed'
            (Get-Item -LiteralPath $r.Lock -Force).LastWriteTimeUtc | Should -Be $before.LastWriteTimeUtc
            (Get-ChildItem -LiteralPath (Split-Path $r.Lock) -Force | Where-Object { $_.Name -like 'index.lock*' }).Count | Should -Be 1 -Because 'nothing is moved either'
            $text = $script:Logged -join "`n"
            $text | Should -Match 'ERROR: the task''s own worktree is blocked by a git lock this task did not clear'
            $text | Should -Match ([regex]::Escape((Split-Path $r.Lock -Leaf)))
            $text | Should -Match 'it exists, 0 byte\(s\), last written \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z'
            $text | Should -Match 'Nothing was removed or moved'
            $text | Should -Match 'Next steps: do not delete or move the file'
            $text | Should -Not -Match 'Move-Item|quarantine' -Because 'the log never tells a person to move the lock aside'
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'REAL git: with no lock the same checkout succeeds and logs nothing about locks; a failure that is not a lock yields no diagnostic' {
        $r = New-Repo
        try {
            { Invoke-WorktreeCheckout -Dir $r.Wt -Runner $script:RealGit } | Should -Not -Throw
            ($script:Logged -join "`n") | Should -Not -Match 'blocked by a git lock'
            $script:Logged.Clear()
            $thrown = try { Invoke-WorktreeCheckout -Dir (Join-Path $r.Base 'no-such-dir') -Runner $script:RealGit; $null } catch { $_.Exception.Message }
            $thrown | Should -BeLike '*git checkout --detach origin/main failed*'
            Get-IndexLockDiagnostic -Text $thrown -Dir $r.Wt | Should -BeNullOrEmpty
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'the diagnostic is null for text that is not a "File exists" .lock failure' {
        Get-IndexLockDiagnostic -Text 'fatal: not a git repository' -Dir 'C:/w' | Should -BeNullOrEmpty
        Get-IndexLockDiagnostic -Text "fatal: Unable to create 'C:/x/index.lock': Permission denied" -Dir 'C:/w' | Should -BeNullOrEmpty
    }

    It 'FAILS CLOSED (t/2872#17): any lock that is not this worktree''s own index.lock in its git dir gets a refusal naming it, with no repair advice and nothing touched' {
        $r = New-Repo
        try {
            $gitDir = Split-Path $r.Lock
            $other = @(
                (Join-Path $gitDir 'HEAD.lock'),                                 # another lock name in the right place
                (Join-Path $gitDir 'refs\heads\main.lock'),                      # a ref lock
                (Join-Path $gitDir 'index.lock.quarantined'),                    # not ending in the exact leaf name
                (Join-Path $r.Base 'main-clone\.git\index.lock'),               # the right name in another repo's git dir
                (Join-Path $r.Wt 'index.lock'),                                  # the right name in the working tree
                (Join-Path $r.Base 'elsewhere\index.lock')
            )
            foreach ($o in $other) {
                if (Test-Path -LiteralPath (Split-Path $o)) { New-Item -ItemType File -Path $o -Force | Out-Null }
                $d = Get-IndexLockDiagnostic -Text "fatal: Unable to create '$($o -replace '\\', '/')': File exists." -Dir $r.Wt -GitProcesses { ,@() }
                $t = $d -join "`n"
                if ($o -like '*.quarantined') { $d | Should -BeNullOrEmpty -Because 'the message pattern needs a path ending in .lock'; continue }
                $t | Should -Match 'cannot prove is its own worktree' -Because $o
                $t | Should -Match 'No repair is advised and nothing was removed or moved'
                $t | Should -Not -Match 'Move-Item|quarantine|0 git process|exists, \d+ byte'
                $t | Should -Match 'do not delete or move that file'
            }
            Test-Path -LiteralPath (Join-Path $r.Base 'main-clone\.git\index.lock') | Should -BeTrue -Because 'nothing is removed'
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'FAILS CLOSED: a worktree whose .git file cannot be read (none, a directory, or garbage) is refused, never diagnosed' {
        $b = Join-Path ([IO.Path]::GetTempPath()) ('t2872-nogit-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        try {
            foreach ($shape in 'missing', 'directory', 'garbage') {
                $w = Join-Path $b $shape; New-Item -ItemType Directory -Path $w -Force | Out-Null
                if ($shape -eq 'directory') { New-Item -ItemType Directory -Path (Join-Path $w '.git') | Out-Null }
                if ($shape -eq 'garbage') { [IO.File]::WriteAllText((Join-Path $w '.git'), 'not a gitdir line') }
                $lock = Join-Path $w '.git/index.lock'
                $d = Get-IndexLockDiagnostic -Text "fatal: Unable to create '$($lock -replace '\\', '/')': File exists." -Dir $w -GitProcesses { ,@() }
                ($d -join "`n") | Should -Match 'unknown \(the worktree git dir could not be read\)' -Because $shape
                ($d -join "`n") | Should -Not -Match 'Move-Item|exists, \d+ byte'
            }
        } finally { Remove-Item -LiteralPath $b -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'the lock path is taken from git''s message and compared, not trusted: the exact own lock (forward slashes, any case on Windows) is diagnosed; a missing own lock says it could not be read' {
        $r = New-Repo
        try {
            $msg = "fatal: Unable to create '$($r.Lock -replace '\\', '/')': File exists. Another git process seems to be running"
            $d = Get-IndexLockDiagnostic -Text $msg -Dir $r.Wt -GitProcesses { ,@() }
            ($d -join "`n") | Should -Match 'it could not be read now'
            ($d -join "`n") | Should -Match 'blocked by a git lock this task did not clear'
            if ($IsWindows -or $env:OS -eq 'Windows_NT') {
                $up = Get-IndexLockDiagnostic -Text $msg.ToUpperInvariant().Replace('FATAL: UNABLE TO CREATE', 'fatal: Unable to create').Replace(': FILE EXISTS.', ': File exists.') -Dir $r.Wt -GitProcesses { ,@() }
                ($up -join "`n") | Should -Match 'blocked by a git lock this task did not clear'
            }
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'live git is reported, never acted on: a process naming the worktree is counted; an unlistable process table says so' {
        $r = New-Repo
        try {
            New-Item -ItemType File -Path $r.Lock | Out-Null
            $msg = "fatal: Unable to create '$($r.Lock -replace '\\', '/')': File exists."
            $named = Get-IndexLockDiagnostic -Text $msg -Dir $r.Wt -GitProcesses ({ @("git -C $($r.Wt -replace '\\', '/') checkout -q --detach origin/main", 'git -C C:/elsewhere status') }.GetNewClosure())
            ($named -join "`n") | Should -Match '1 git process\(es\) name this worktree'
            $none = Get-IndexLockDiagnostic -Text $msg -Dir $r.Wt -GitProcesses { ,@() }
            ($none -join "`n") | Should -Match '0 git process\(es\) name this worktree'
            ($none -join "`n") | Should -Match 'proves nothing either way' -Because 'zero named processes is never presented as safety'
            $unknown = Get-IndexLockDiagnostic -Text $msg -Dir $r.Wt -GitProcesses { $null }
            ($unknown -join "`n") | Should -Match 'could not be listed, so a live git cannot be ruled out'
            Test-Path -LiteralPath $r.Lock | Should -BeTrue
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'a lock with content is reported with its real size (a non-empty lock is never described as empty)' {
        $r = New-Repo
        try {
            [IO.File]::WriteAllText($r.Lock, 'abc')
            $d = Get-IndexLockDiagnostic -Text "fatal: Unable to create '$($r.Lock -replace '\\', '/')': File exists." -Dir $r.Wt -GitProcesses { ,@() }
            ($d -join "`n") | Should -Match 'it exists, 3 byte\(s\)'
            Test-Path -LiteralPath $r.Lock | Should -BeTrue
        } finally { Remove-Item -LiteralPath $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'the shipped script calls the diagnostic only in its final catch block, leaves Invoke-WorktreeCheckout untouched, and the diagnostic function removes or moves nothing' {
        $text = Get-Content -LiteralPath $script:Script -Raw
        ([regex]::Matches($text, 'Get-IndexLockDiagnostic')).Count | Should -Be 2 -Because 'the function and the one call, in the catch block'
        $text.Substring($text.LastIndexOf('Log "ERROR: ')) | Should -Match 'Get-IndexLockDiagnostic'
        $ast = [System.Management.Automation.Language.Parser]::ParseInput($text, [ref]$null, [ref]$null)
        $co = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path (Split-Path -Parent $script:Script) 'WrapperStages.ps1'), [ref]$null, [ref]$null).Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq 'Invoke-WorktreeCheckout' }, $true)
        $co.Extent.Text | Should -Not -Match 'Get-IndexLockDiagnostic'
        $fn = [regex]::Match($text, '(?s)function Get-IndexLockDiagnostic.*?\n\}\n').Value
        $fn | Should -Not -Match 'Remove-Item|Move-Item|Rename-Item|Set-Content|Out-File|Clear-StaleGitLocks|\.Delete\(|\.MoveTo\('
    }
}

# t/2971#15: after the one checkout retry the diagnostic describes the retry, not the first attempt, and no longer says nothing was removed (the sweep ran in between).
Describe 'the lock diagnostic after a checkout retry (t/2971)' {
    BeforeAll {
        $ast = [System.Management.Automation.Language.Parser]::ParseFile($script:Script, [ref]$null, [ref]$null)
        foreach ($n in 'Log', 'Get-CheckoutLockText') { . ([scriptblock]::Create($ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true).Extent.Text)) }
        function script:Invoke-Twice($Repo, [string[]]$First, [string[]]$Second) {
            $script:Runs = @($First, $Second); $script:Run = 0
            $runner = { param($d, $a) $out = $script:Runs[$script:Run]; $script:Run++; [pscustomobject]@{ Out = @($out); Code = 128 } }
            $thrown = try { Invoke-WorktreeCheckout -Dir $Repo.Wt -Runner $runner; $null } catch { $_.Exception.Message }
            $thrown | Should -BeLike 'git checkout --detach origin/main failed*'
            Get-IndexLockDiagnostic -Text (Get-CheckoutLockText $thrown) -Dir $Repo.Wt -GitProcesses { ,@() } -Swept:$script:CheckoutRetried
        }
    }
    BeforeEach {
        $script:R = New-Repo
        $script:log = Join-Path $script:R.Base 'wrapper.log'
        $script:CheckoutLines = [System.Collections.Generic.List[string]]::new(); $script:CheckoutLinesWarned = $false; $script:CheckoutRetried = $false
        $script:LockLine = "fatal: Unable to create '$($script:R.Lock -replace '\\', '/')': File exists."
    }
    AfterEach { Remove-Item -LiteralPath $script:R.Base -Recurse -Force -ErrorAction SilentlyContinue }

    It 'the lock was cleared and the retry fails for another reason: no lock diagnosis' {
        Invoke-Twice $script:R @($script:LockLine) @('error: pathspec nonsense') | Should -BeNullOrEmpty
    }
    It 'the lock is still there on the retry: diagnosed from the retry, and it does not claim nothing was removed' {
        New-Item -ItemType File -Path $script:R.Lock | Out-Null
        $text = @(Invoke-Twice $script:R @("fatal: Unable to create 'C:/elsewhere/index.lock': File exists.") @($script:LockLine, 'Another git process seems to be running', 'in this repository', 'or the lock file may be stale')) -join "`n"
        $text | Should -Match 'the task''s own worktree is blocked'
        $text | Should -Match 'retried once after the stale-lock sweep step'
        $text | Should -Not -Match 'Nothing was removed or moved|elsewhere'
    }
}
