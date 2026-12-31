# t/1670: the scheduled wrappers' own worktree must reach origin/main or the run stops; a content-clean phantom (line endings or whitespace only) in the task's OWN worktree is healed.
# The function is cut out of each script by the PowerShell parser (the scripts run their whole task when dot-sourced), so what is tested is the text that ships.
# Run (Pester 5.7.1 only: Pester 6.x fails every test, t/859; CI pins it): Import-Module Pester -RequiredVersion 5.7.1; Invoke-Pester -Path tests/WorktreeCheckout.Tests.ps1

BeforeDiscovery {
    $script:Names = 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor'
}

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    . (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled' 'ContainedProcess.ps1')   # t/3124: the shipped Invoke-BoundedProcess calls it
    Enter-IsolatedLocalAppData   # t/2956: wrapper start markers must not reach the real logs
    # Quality p/262#59: the REAL-git cases must not depend on the host's git config. Git for Windows defaults to core.autocrlf=true, which turns the clone's own checkout into a
    # CRLF phantom before the function under test runs. The whole file runs with an empty global config and no system config (restored in AfterAll).
    $script:SavedGit = @{ Global = $env:GIT_CONFIG_GLOBAL; NoSystem = $env:GIT_CONFIG_NOSYSTEM }
    $script:EmptyGitConfig = Join-Path ([IO.Path]::GetTempPath()) ('t1670-gitconfig-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType File -Path $script:EmptyGitConfig | Out-Null
    $env:GIT_CONFIG_GLOBAL = $script:EmptyGitConfig; $env:GIT_CONFIG_NOSYSTEM = '1'
    $script:Names = 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor'   # BeforeDiscovery's copy is not visible at run time
    $script:Dir = (Resolve-Path (Join-Path $PSScriptRoot '../operations/devops/scheduled')).Path
    function script:Get-CheckoutFunction {
        param([string]$Name)
        $t = $null; $e = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $script:Dir "$Name.ps1"), [ref]$t, [ref]$e)
        $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-WorktreeCheckout' }, $true)
        if (-not $f) { throw "$Name.ps1 has no Invoke-WorktreeCheckout" }
        $f.Extent.Text + "`n" + ((@('Assert-NotTimedOut', 'Invoke-BoundedProcess', 'Invoke-GitBounded', 'Get-ValidSeconds', 'Get-StallSnapshot', 'Resolve-ProgramPath', 'Repair-KilledWorktree', 'Invoke-StaleLockSweep', 'Get-WorktreeGitDir', 'Get-GitCommandLines') | ForEach-Object { $nm = $_; $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $nm }, $true).Extent.Text }) -join "`n") + "`n`$script:GitStageTimeoutSeconds = 120; `$script:PreNodeBudgetSeconds = 180; `$script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); `$script:StageTimes = [System.Collections.Generic.List[string]]::new()"
    }
    function script:Log([string]$m) { $script:Logged.Add($m) }
    # A scripted runner: each call is matched on its first git argument and returns the next canned { Out, Code } for it; every call is recorded.
    function script:New-Plan { param([hashtable]$Answers) if (-not $Answers.ContainsKey('gitdir')) { $Answers['gitdir'] = (A '/repo/.git/worktrees/w' 0) }; if (-not $Answers.ContainsKey('commondir')) { $Answers['commondir'] = (A '/repo/.git' 0) }; if (-not $Answers.ContainsKey('added')) { $Answers['added'] = (A '' 0) }; $script:Answers = $Answers; $script:Calls = [System.Collections.Generic.List[string]]::new(); $script:Logged = [System.Collections.Generic.List[string]]::new() }
    $script:Runner = {
        param($d, $a)
        $line = $a -join ' '
        $script:Calls.Add($line)
        if ($script:Calls.Count -gt 16) { throw 'runaway' }
        $key = if ($line -match '^checkout -f') { 'checkout-f' } elseif ($line -match '^rev-parse --git-dir$') { 'gitdir' } elseif ($line -match '^rev-parse --git-common-dir$') { 'commondir' } elseif ($line -match 'diff --name-only') { 'added' } else { $a[0] }
        $r = $script:Answers[$key]
        if ($null -eq $r) { throw "unplanned git call: $line" }
        $r
    }
    function script:A([string]$text, [int]$code) { [pscustomobject]@{ Out = @(([string]$text) -split "`n" | Where-Object { $_ }); Code = $code } }
    $script:Overwritten = "error: Your local changes to the following files would be overwritten by checkout:`ttests/x.ps1`nPlease commit your changes or stash them before you switch branches.`nAborting"
    function script:Invoke-TestGit { param([string]$Dir, [string[]]$GitArgs) & git -C $Dir -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false -c core.autocrlf=false @GitArgs 2>&1 | Out-Null; if ($LASTEXITCODE -ne 0) { throw "git $($GitArgs -join ' ') failed in $Dir" } }
    # origin with two commits on main; a worktree detached at the FIRST one, so checking out origin/main must rewrite f.txt.
    function script:New-Repo {
        $b = Join-Path ([IO.Path]::GetTempPath()) ('t1670-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        $origin = Join-Path $b 'origin.git'; $seed = Join-Path $b 'seed'; $wt = Join-Path $b 'wt'
        New-Item -ItemType Directory -Path $b | Out-Null
        & git init -q --bare -b main $origin 2>&1 | Out-Null
        & git init -q -b main $seed 2>&1 | Out-Null
        [IO.File]::WriteAllText((Join-Path $seed 'f.txt'), "a`nb`n")
        Invoke-TestGit $seed @('add', '-A'); Invoke-TestGit $seed @('commit', '-q', '-m', 'one'); Invoke-TestGit $seed @('remote', 'add', 'origin', $origin); Invoke-TestGit $seed @('push', '-q', 'origin', 'main')
        $first = (& git -C $seed rev-parse HEAD).Trim()
        [IO.File]::WriteAllText((Join-Path $seed 'f.txt'), "a`nb`nc`n"); New-Item -ItemType Directory -Path (Join-Path $seed 'docs') | Out-Null; [IO.File]::WriteAllText((Join-Path $seed 'docs/new.md'), "new`n"); Invoke-TestGit $seed @('add', '-A'); Invoke-TestGit $seed @('commit', '-q', '-am', 'two'); Invoke-TestGit $seed @('push', '-q', 'origin', 'main')
        $main = Join-Path $b 'main-clone'
        & git clone -q -c core.autocrlf=false $origin $main 2>&1 | Out-Null
        Invoke-TestGit $main @('worktree', 'add', '-q', '--detach', $wt, $first)   # a LINKED worktree: this is what a task owns
        [pscustomobject]@{ Base = $b; Wt = $wt; Main = $main; First = $first; Origin = $origin }
    }
}

Describe 'Invoke-WorktreeCheckout (the function as shipped in <_>.ps1)' -ForEach 'WrapperStages' {
    BeforeAll {
        . ([scriptblock]::Create((Get-CheckoutFunction $_)))
    }
    It 'a checkout that works runs once, logs its output, and returns' {
        New-Plan @{ checkout = (A '' 0) }
        Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner
        $script:Calls.Count | Should -Be 1
    }
    It "'would be overwritten' with a content-clean phantom: healed with a forced checkout and a WARN naming the file" {
        New-Plan @{ checkout = (A $script:Overwritten 1); status = (A ' M tests/x.ps1' 0); diff = (A '' 0); 'checkout-f' = (A '' 0) }
        Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner
        ($script:Calls -join ' | ') | Should -Be 'checkout -q --detach origin/main | status --porcelain --untracked-files=no | diff HEAD --ignore-cr-at-eol --ignore-all-space --quiet | rev-parse --git-dir | rev-parse --git-common-dir | -c core.quotepath=false diff --name-only --no-renames --diff-filter=A HEAD origin/main | checkout -f --detach origin/main'
        @($script:Logged | Where-Object { $_ -match '^WARN: healing 1 modified file\(s\) in x that differ from HEAD only in line endings or whitespace \( M tests/x\.ps1\); forcing the checkout$' }).Count | Should -Be 1
    }
    It "'would be overwritten' with a REAL content change: throws, never forces, names the file" {
        New-Plan @{ checkout = (A $script:Overwritten 1); status = (A ' M tests/x.ps1' 0); diff = (A '' 1) }
        { Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner } | Should -Throw '*has local changes that are more than line endings*tests/x.ps1*not forcing*'
        @($script:Calls | Where-Object { $_ -match '^checkout -f' }).Count | Should -Be 0
    }
    It 'a phantom that cannot be told apart (status unreadable, or no modified file listed) is not forced' {
        New-Plan @{ checkout = (A $script:Overwritten 1); status = (A '' 0); diff = (A '' 0) }
        { Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner } | Should -Throw '*not forcing*'
        New-Plan @{ checkout = (A $script:Overwritten 1); status = (A 'fatal: boom' 128); diff = (A '' 0) }
        { Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner } | Should -Throw '*not forcing*'
        @($script:Calls | Where-Object { $_ -match '^checkout -f' }).Count | Should -Be 0
    }
    It 'the forced checkout failing is a throw too' {
        New-Plan @{ checkout = (A $script:Overwritten 1); status = (A ' M tests/x.ps1' 0); diff = (A '' 0); 'checkout-f' = (A 'fatal: cannot lock ref' 128) }
        { Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner } | Should -Throw '*failed after healing a phantom (exit 128)*cannot lock ref*'
    }
    It 'any other checkout failure throws with git''s own last lines and runs nothing else' {
        New-Plan @{ checkout = (A 'fatal: invalid reference: origin/main' 128) }
        { Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner } | Should -Throw '*failed (exit 128)*invalid reference: origin/main*'
        $script:Calls.Count | Should -Be 1
    }
    It 'the guard (Security p/275#32 a): in the MAIN working tree (git-dir == git-common-dir) a content-clean phantom is NEVER forced; it throws and runs no checkout -f' {
        foreach ($pair in @(@('.git', '.git'), @('/repo/.git', '/repo/.git/'), @('/repo/.git/', '/repo/.git'))) {
            New-Plan @{ checkout = (A $script:Overwritten 1); status = (A ' M tests/x.ps1' 0); diff = (A '' 0); gitdir = (A $pair[0] 0); commondir = (A $pair[1] 0) }
            { Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner } | Should -Throw '*is not a linked worktree*never in the main working tree*'
            @($script:Calls | Where-Object { $_ -match '^checkout -f' }).Count | Should -Be 0
        }
        if ($IsWindows) {
            New-Plan @{ checkout = (A $script:Overwritten 1); status = (A ' M tests/x.ps1' 0); diff = (A '' 0); gitdir = (A '/Repo/.git' 0); commondir = (A '/repo/.git' 0) }
            { Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner } | Should -Throw '*is not a linked worktree*' -Because 'Windows paths compare case-insensitively'
        }
    }
    It 'the guard fails closed: an unreadable git-dir or common dir is a refusal, not a pass' {
        New-Plan @{ checkout = (A $script:Overwritten 1); status = (A ' M tests/x.ps1' 0); diff = (A '' 0); gitdir = (A 'fatal: not a repo' 128) }
        { Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner } | Should -Throw '*is not a linked worktree*'
        New-Plan @{ checkout = (A $script:Overwritten 1); status = (A ' M tests/x.ps1' 0); diff = (A '' 0); commondir = (A '' 0) }
        { Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner } | Should -Throw '*is not a linked worktree*'
        @($script:Calls | Where-Object { $_ -match '^checkout -f' }).Count | Should -Be 0
    }
    It 'a RELATIVE git-dir and common dir are resolved against the worktree: a linked one passes, a main one is refused' {
        New-Plan @{ checkout = (A $script:Overwritten 1); status = (A ' M tests/x.ps1' 0); diff = (A '' 0); gitdir = (A '../main/.git/worktrees/w' 0); commondir = (A '../main/.git' 0); 'checkout-f' = (A '' 0) }
        { Invoke-WorktreeCheckout -Dir 'C:/work/w' -Runner $script:Runner -Exists { $false } } | Should -Not -Throw
        @($script:Calls | Where-Object { $_ -match '^checkout -f' }).Count | Should -Be 1
    }
    It 'untracked or ignored files where origin/main ADDS a path (Security p/275#32 c): refused and listed; with none present the heal goes ahead; an unreadable list refuses' {
        New-Plan @{ checkout = (A $script:Overwritten 1); status = (A ' M tests/x.ps1' 0); diff = (A '' 0); added = (A "docs/new.md`nlib/a.ts" 0) }
        { Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner -Exists { param($p) $p -match 'new\.md$' } } | Should -Throw '*holds 1 untracked or ignored file(s) a forced checkout would overwrite (docs/new.md); not forcing*'
        @($script:Calls | Where-Object { $_ -match '^checkout -f' }).Count | Should -Be 0
        New-Plan @{ checkout = (A $script:Overwritten 1); status = (A ' M tests/x.ps1' 0); diff = (A '' 0); added = (A "docs/new.md`nlib/a.ts" 0); 'checkout-f' = (A '' 0) }
        { Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner -Exists { $false } } | Should -Not -Throw
        @($script:Calls | Where-Object { $_ -match '^checkout -f' }).Count | Should -Be 1
        New-Plan @{ checkout = (A $script:Overwritten 1); status = (A ' M tests/x.ps1' 0); diff = (A '' 0); added = (A 'fatal: bad revision' 128) }
        { Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Runner -Exists { $false } } | Should -Throw '*could not read the files origin/main adds*not forcing*'
        @($script:Calls | Where-Object { $_ -match '^checkout -f' }).Count | Should -Be 0
    }
    It 'REAL git: a CRLF-only phantom on the very file origin/main changes is healed: HEAD == origin/main, status clean, the new content is there' {
        $r = New-Repo
        try {
            [IO.File]::WriteAllText((Join-Path $r.Wt 'f.txt'), "a`r`nb`r`n")
            (& git -C $r.Wt -c core.autocrlf=false status --porcelain --untracked-files=no) | Should -Match 'f\.txt'
            New-Plan @{}
            Invoke-WorktreeCheckout -Dir $r.Wt
            (& git -C $r.Wt rev-parse HEAD).Trim() | Should -Be (& git -C $r.Wt rev-parse origin/main).Trim()
            @(& git -C $r.Wt -c core.autocrlf=false status --porcelain --untracked-files=no).Count | Should -Be 0
            ([IO.File]::ReadAllText((Join-Path $r.Wt 'f.txt')) -replace "`r`n", "`n") | Should -Be "a`nb`nc`n"
            @($script:Logged | Where-Object { $_ -match '^WARN: healing' }).Count | Should -Be 1
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'REAL git: a real edit to that file throws, the file keeps the edit, and HEAD does not move' {
        $r = New-Repo
        try {
            [IO.File]::WriteAllText((Join-Path $r.Wt 'f.txt'), "a`nCHANGED`n")
            $before = (& git -C $r.Wt rev-parse HEAD).Trim()
            New-Plan @{}
            { Invoke-WorktreeCheckout -Dir $r.Wt } | Should -Throw '*more than line endings*f.txt*'
            ([IO.File]::ReadAllText((Join-Path $r.Wt 'f.txt')) -replace "`r`n", "`n") | Should -Be "a`nCHANGED`n"
            (& git -C $r.Wt rev-parse HEAD).Trim() | Should -Be $before
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'REAL git: the same phantom in the MAIN working tree of a clone is refused: the file is untouched and HEAD does not move' {
        $r = New-Repo
        try {
            Invoke-TestGit $r.Main @('checkout', '-q', '--detach', $r.First)
            [IO.File]::WriteAllText((Join-Path $r.Main 'f.txt'), "a`r`nb`r`n")
            $before = (& git -C $r.Main rev-parse HEAD).Trim()
            New-Plan @{}
            { Invoke-WorktreeCheckout -Dir $r.Main } | Should -Throw '*is not a linked worktree*'
            ([IO.File]::ReadAllText((Join-Path $r.Main 'f.txt'))) | Should -Be "a`r`nb`r`n"
            (& git -C $r.Main rev-parse HEAD).Trim() | Should -Be $before
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'REAL git: a phantom plus an UNTRACKED file where origin/main adds one is refused: both files are kept, HEAD does not move' {
        $r = New-Repo
        try {
            [IO.File]::WriteAllText((Join-Path $r.Wt 'f.txt'), "a`r`nb`r`n")
            New-Item -ItemType Directory -Path (Join-Path $r.Wt 'docs') | Out-Null
            [IO.File]::WriteAllText((Join-Path $r.Wt 'docs/new.md'), 'my own notes')
            $before = (& git -C $r.Wt rev-parse HEAD).Trim()
            New-Plan @{}
            { Invoke-WorktreeCheckout -Dir $r.Wt } | Should -Throw '*holds 1 untracked or ignored file(s) a forced checkout would overwrite (docs/new.md)*'
            [IO.File]::ReadAllText((Join-Path $r.Wt 'docs/new.md')) | Should -Be 'my own notes'
            [IO.File]::ReadAllText((Join-Path $r.Wt 'f.txt')) | Should -Be "a`r`nb`r`n"
            (& git -C $r.Wt rev-parse HEAD).Trim() | Should -Be $before
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'REAL git (Security t/1688#3): a file origin/main ADDS by RENAMING a tracked one counts as added: an untracked file at the renamed-to path is refused and kept (git diff alone shows it as R and lists only the old name)' {
        $r = New-Repo
        try {
            $c = Join-Path $r.Base 'renamer'
            & git clone -q -c core.autocrlf=false $r.Origin $c 2>&1 | Out-Null
            Invoke-TestGit $c @('mv', 'f.txt', 'h.txt'); Invoke-TestGit $c @('commit', '-q', '-m', 'rename f to h'); Invoke-TestGit $c @('push', '-q', 'origin', 'main')
            Invoke-TestGit $r.Wt @('fetch', '-q', 'origin')
            # what a default diff says: the destination is hidden inside an R entry, so it is NOT in the A list
            ((& git -C $r.Wt diff --name-only --diff-filter=A HEAD origin/main) -join ',') | Should -Not -Match 'h\.txt'
            [IO.File]::WriteAllText((Join-Path $r.Wt 'f.txt'), "a`r`nb`r`n")
            [IO.File]::WriteAllText((Join-Path $r.Wt 'h.txt'), 'my own notes')
            $before = (& git -C $r.Wt rev-parse HEAD).Trim()
            New-Plan @{}
            { Invoke-WorktreeCheckout -Dir $r.Wt } | Should -Throw '*untracked or ignored file(s) a forced checkout would overwrite (*h.txt*'
            [IO.File]::ReadAllText((Join-Path $r.Wt 'h.txt')) | Should -Be 'my own notes'
            (& git -C $r.Wt rev-parse HEAD).Trim() | Should -Be $before
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'REAL git: a clean worktree just checks out' {
        $r = New-Repo
        try {
            New-Plan @{}
            Invoke-WorktreeCheckout -Dir $r.Wt
            (& git -C $r.Wt rev-parse HEAD).Trim() | Should -Be (& git -C $r.Wt rev-parse origin/main).Trim()
            @($script:Logged | Where-Object { $_ -match '^WARN' }).Count | Should -Be 0
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

Describe 'the REAL-git cases are isolated from the host git config (Quality p/262#59)' {
    It 'git sees no global or system config here: core.autocrlf is unset, so a host default of true cannot make the clone a phantom' {
        $env:GIT_CONFIG_GLOBAL | Should -Be $script:EmptyGitConfig
        $env:GIT_CONFIG_NOSYSTEM | Should -Be '1'
        @(& git config --get core.autocrlf 2>$null).Count | Should -Be 0
    }
    It 'a clone made by the test setup has the autocrlf=false it asked for, whatever the host says' {
        $r = New-Repo
        try { (& git -C $r.Wt config --get core.autocrlf) | Should -Be 'false' } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

# t/2043 (Lead p/233#1106): after a git call in the task's OWN worktree is killed at its time bound, the stale index.lock is removed (no live git names the worktree) and the checkout is forced there, so the NEXT tick passes; the killed tick still ends as ERROR.
Describe 'Repair-KilledWorktree and the heal hook in Invoke-WorktreeCheckout (as shipped in <_>.ps1)' -ForEach 'WrapperStages' {
    BeforeAll {
        . ([scriptblock]::Create((Get-CheckoutFunction $_)))
        . (Join-Path $PSScriptRoot '../operations/devops/scheduled/Clear-StaleGitLocks.ps1')
        # t/3066: the real remover works on Windows only. On Linux CI these tests get a stand-in of the same name, so the rest of the heal
        # is still run there. ($PSDefaultParameterValues does not apply to the wrapper's function: it is not an advanced function.)
        if (-not $IsWindows) {
            function Remove-KilledGitLock {
                param([string]$Path, [datetime]$KillTime)
                $written = (Get-Item -LiteralPath $Path -Force).LastWriteTimeUtc
                if ($written -gt $KillTime.ToUniversalTime()) { return @{ Why = 'newer than the kill'; Newer = $true; Written = $written } }
                Remove-Item -LiteralPath $Path -Force
                @{ Written = $written }
            }
        }
        $script:RealGit = { param($d, $a) $o = & git -C $d -c core.autocrlf=false @a 2>&1; [pscustomobject]@{ Out = @($o | ForEach-Object { "$_" }); Code = $LASTEXITCODE } }
        $script:NoGit = { ,@() }
        function script:Get-LockPath([string]$Wt) { $g = (Get-Content -LiteralPath (Join-Path $Wt '.git') -TotalCount 1) -replace '^gitdir:\s*', ''; Join-Path $g 'index.lock' }
        # what a killed `git checkout --detach origin/main` leaves: a zero-byte index.lock, tracked files already rewritten to origin/main's content, and an untracked file origin/main adds
        function script:New-Killed { $r = New-Repo; $lock = Get-LockPath $r.Wt; New-Item -ItemType File -Path $lock | Out-Null; [IO.File]::WriteAllText((Join-Path $r.Wt 'f.txt'), "a`nb`nc`n"); New-Item -ItemType Directory -Path (Join-Path $r.Wt 'docs') -Force | Out-Null; [IO.File]::WriteAllText((Join-Path $r.Wt 'docs/new.md'), "new`n"); $r | Add-Member -NotePropertyName Lock -NotePropertyValue $lock -PassThru }
    }
    It 'REAL git, the 12-11 case: a zero-byte index.lock and a half-applied tree are healed: the lock is gone, HEAD is origin/main, tracked files are clean, and the log names the lock and the reset count' {
        $r = New-Killed
        try {
            (& git -C $r.Wt -c core.autocrlf=false checkout -q --detach origin/main 2>&1) | Out-String | Should -Match 'index\.lock'   # the damage is real: git refuses while the lock is there
            New-Plan @{}
            (Repair-KilledWorktree -Dir $r.Wt -GitProcesses $script:NoGit -HealRunner $script:RealGit) | Should -Be 'healed'
            Test-Path -LiteralPath $r.Lock | Should -BeFalse
            (& git -C $r.Wt rev-parse HEAD).Trim() | Should -Be (& git -C $r.Wt rev-parse origin/main).Trim()
            @(& git -C $r.Wt -c core.autocrlf=false status --porcelain --untracked-files=no).Count | Should -Be 0
            @($script:Logged | Where-Object { $_ -match '^WARN: removed the stale .*index\.lock left by the killed git' }).Count | Should -Be 1
            @($script:Logged | Where-Object { $_ -match '^WARN: forced the checkout of origin/main in .* after the killed git; 1 tracked file\(s\) were reset' }).Count | Should -Be 1
            # and the NEXT tick's ordinary checkout now passes
            { Invoke-WorktreeCheckout -Dir $r.Wt } | Should -Not -Throw
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 't/2118: after the killed git Repair-KilledWorktree sweeps the OTHER lock files too (once, for this worktree), after index.lock and before the forced checkout' {
        $r = New-Killed
        try {
            New-Plan @{}
            $order = [System.Collections.Generic.List[string]]::new()
            Mock Invoke-StaleLockSweep { $order.Add('sweep') }
            $realGit = $script:RealGit
            $heal = { param($d, $a) $order.Add('git ' + $a[0]); & $realGit $d $a }.GetNewClosure()
            (Repair-KilledWorktree -Dir $r.Wt -GitProcesses $script:NoGit -HealRunner $heal) | Should -Be 'healed'
            Should -Invoke Invoke-StaleLockSweep -Times 1 -Exactly -ParameterFilter { $Dir -eq $r.Wt }
            ($order -join ',') | Should -Be 'sweep,git status,git checkout'
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 't/2118: a live git that names the worktree sweeps NOTHING (the same rule as the index.lock removal)' {
        $r2 = New-Killed
        try {
            Mock Invoke-StaleLockSweep {}
            New-Plan @{}
            (Repair-KilledWorktree -Dir $r2.Wt -GitProcesses ({ @("git -C $($r2.Wt) status") }.GetNewClosure()) -HealRunner $script:RealGit) | Should -Be 'live-git'
            Should -Invoke Invoke-StaleLockSweep -Times 0 -Exactly
        } finally { Remove-Item $r2.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'a live git that names the worktree keeps the lock and the tree as they are (no force), whichever slashes or case its command line uses' {
        $r = New-Killed
        try {
            foreach ($line in @("git -C $($r.Wt) checkout -q --detach origin/main", ("git -C " + $r.Wt.Replace('\', '/').ToUpperInvariant() + " status"))) {
                New-Plan @{}
                $script:Healer = [System.Collections.Generic.List[string]]::new()
                $spy = { param($d, $a) $script:Healer.Add($a -join ' '); [pscustomobject]@{ Out = @(); Code = 0 } }
                (Repair-KilledWorktree -Dir $r.Wt -GitProcesses ({ $line }.GetNewClosure()) -HealRunner $spy) | Should -Be 'live-git'
                Test-Path -LiteralPath $r.Lock | Should -BeTrue
                $script:Healer.Count | Should -Be 0
                @($script:Logged | Where-Object { $_ -match '^WARN: not healing after the killed git.*still name this worktree' }).Count | Should -Be 1
            }
            # a git on ANOTHER worktree does not block the heal
            New-Plan @{}
            (Repair-KilledWorktree -Dir $r.Wt -GitProcesses { @('git -C C:/somewhere/else status') } -HealRunner $script:RealGit) | Should -Be 'healed'
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'fails closed: when the git processes cannot be listed, nothing is removed or forced' {
        $r = New-Killed
        try {
            New-Plan @{}
            (Repair-KilledWorktree -Dir $r.Wt -GitProcesses { $null } -HealRunner { throw 'must not run' }) | Should -Be 'unknown'
            Test-Path -LiteralPath $r.Lock | Should -BeTrue
            @($script:Logged | Where-Object { $_ -match 'could not be listed' }).Count | Should -Be 1
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'a lock NEWER than the kill is not the killed git''s: kept, nothing forced' {
        $r = New-Killed
        try {
            New-Plan @{}
            (Repair-KilledWorktree -Dir $r.Wt -KillTime ([datetime]::UtcNow.AddMinutes(-10)) -GitProcesses $script:NoGit -HealRunner { throw 'must not run' }) | Should -Be 'lock-newer'
            Test-Path -LiteralPath $r.Lock | Should -BeTrue
            (Repair-KilledWorktree -Dir $r.Wt -KillTime ([datetime]::UtcNow.AddMinutes(10)) -GitProcesses $script:NoGit -HealRunner $script:RealGit) | Should -Be 'healed'
            Test-Path -LiteralPath $r.Lock | Should -BeFalse
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 't/3066: a lock that cannot be removed (the remover refuses, or throws) stops the heal: nothing forced, and the log says why' {
        $r = New-Killed
        try {
            foreach ($remover in @({ param($file, $killed) @{ Why = 'it is a directory or a reparse point' } }, { param($file, $killed) throw 'held by another process' })) {
                New-Plan @{}
                (Repair-KilledWorktree -Dir $r.Wt -GitProcesses $script:NoGit -LockRemover $remover -HealRunner { throw 'must not run' }) | Should -Be 'lock-kept'
                Test-Path -LiteralPath $r.Lock | Should -BeTrue
                @($script:Logged | Where-Object { $_ -match '^WARN: not healing after the killed git.*(left alone|could not be removed)' }).Count | Should -Be 1
            }
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'the SHARED checkout (a .git DIRECTORY) is refused: no lock removed, no force, and the same for a path that is not a worktree at all' {
        $r = New-Repo
        try {
            $mainLock = Join-Path $r.Main '.git/index.lock'; New-Item -ItemType File -Path $mainLock | Out-Null
            [IO.File]::WriteAllText((Join-Path $r.Main 'f.txt'), "edited`n")
            New-Plan @{}
            (Repair-KilledWorktree -Dir $r.Main -GitProcesses $script:NoGit -HealRunner { throw 'must not run' }) | Should -Be 'refused'
            Test-Path -LiteralPath $mainLock | Should -BeTrue
            [IO.File]::ReadAllText((Join-Path $r.Main 'f.txt')) | Should -Be "edited`n"
            (Repair-KilledWorktree -Dir (Join-Path $r.Base 'nowhere') -GitProcesses $script:NoGit -HealRunner { throw 'must not run' }) | Should -Be 'refused'
            @($script:Logged | Where-Object { $_ -match 'not a linked worktree.*never forced' }).Count | Should -Be 2
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'a .git FILE that names a git directory that does NOT exist is refused with the shared-checkout wording: no lock removed, no git called (Quality t/2043 survivor gitdir-must-exist-dropped)' {
        $base = Join-Path ([IO.Path]::GetTempPath()) ('t2043-gd-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $base | Out-Null
        try {
            [IO.File]::WriteAllText((Join-Path $base '.git'), "gitdir: $(Join-Path $base 'no-such-git-dir')`n")
            New-Plan @{}
            (Repair-KilledWorktree -Dir $base -GitProcesses $script:NoGit -HealRunner { throw 'must not run' }) | Should -Be 'refused'
            @($script:Logged | Where-Object { $_ -match 'not a linked worktree.*never forced' }).Count | Should -Be 1
            # a relative gitdir that does not exist is refused the same way
            [IO.File]::WriteAllText((Join-Path $base '.git'), "gitdir: ../nowhere/worktrees/x`n")
            (Repair-KilledWorktree -Dir $base -GitProcesses $script:NoGit -HealRunner { throw 'must not run' }) | Should -Be 'refused'
            # a .git file that is not a gitdir line is refused too
            [IO.File]::WriteAllText((Join-Path $base '.git'), "junk`n")
            (Repair-KilledWorktree -Dir $base -GitProcesses $script:NoGit -HealRunner { throw 'must not run' }) | Should -Be 'refused'
        } finally { Remove-Item $base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'a FAILED status read before the forced checkout is not counted as a clean tree: the log says the count is unknown, and the force still runs once (Quality t/2043 survivor status-code-unchecked)' {
        $r = New-Killed
        try {
            New-Plan @{}
            $script:Seen = [System.Collections.Generic.List[string]]::new()
            $runner = { param($d, $a) $script:Seen.Add($a -join ' '); if ($a[0] -eq 'status') { [pscustomobject]@{ Out = @(' M a.txt', ' M b.txt'); Code = 128 } } else { [pscustomobject]@{ Out = @(); Code = 0 } } }
            (Repair-KilledWorktree -Dir $r.Wt -GitProcesses $script:NoGit -HealRunner $runner) | Should -Be 'healed'
            @($script:Logged | Where-Object { $_ -match 'count unknown' }).Count | Should -Be 1
            @($script:Logged | Where-Object { $_ -match 'were reset' -and $_ -match '\b2 tracked' }).Count | Should -Be 0
            ($script:Seen | Where-Object { $_ -match '^checkout -f --detach origin/main$' }).Count | Should -Be 1
            # and a status read that SUCCEEDS with two lines counts them
            New-Plan @{}
            $ok = { param($d, $a) if ($a[0] -eq 'status') { [pscustomobject]@{ Out = @(' M a.txt', ' M b.txt'); Code = 0 } } else { [pscustomobject]@{ Out = @(); Code = 0 } } }
            (Repair-KilledWorktree -Dir $r.Wt -GitProcesses $script:NoGit -HealRunner $ok) | Should -Be 'healed'
            @($script:Logged | Where-Object { $_ -match '2 tracked file\(s\) were reset' }).Count | Should -Be 1
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'a forced checkout that fails is logged as a WARN and returns heal-failed (the lock is still gone), and it never throws' {
        $r = New-Killed
        try {
            New-Plan @{}
            $failing = { param($d, $a) if ($a[0] -eq 'checkout') { [pscustomobject]@{ Out = @('fatal: bad'); Code = 128 } } else { [pscustomobject]@{ Out = @(' M f.txt'); Code = 0 } } }
            (Repair-KilledWorktree -Dir $r.Wt -GitProcesses $script:NoGit -HealRunner $failing) | Should -Be 'heal-failed'
            Test-Path -LiteralPath $r.Lock | Should -BeFalse
            @($script:Logged | Where-Object { $_ -match '^WARN: the forced checkout of origin/main .* failed \(exit 128\)' }).Count | Should -Be 1
        } finally { Remove-Item $r.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'the hook: a TIMED-OUT git in Invoke-WorktreeCheckout runs the heal on that worktree and the run STILL ends as an ERROR (the failure is not hidden)' {
        New-Plan @{}
        $script:Healed = [System.Collections.Generic.List[string]]::new()
        $timed = { param($d, $a) [pscustomobject]@{ Out = @(); Code = 124; TimedOut = $true } }
        { Invoke-WorktreeCheckout -Dir 'wt1' -Runner $timed -Heal { param($d) $script:Healed.Add($d) } } | Should -Throw '*timed out*'
        $script:Healed.ToArray() | Should -Be @('wt1')
    }
    It 'the hook: a step that was NOT STARTED (budget spent) or that did not time out heals nothing; a heal that throws is a WARN and does not replace the ERROR' {
        New-Plan @{}
        $script:Healed = [System.Collections.Generic.List[string]]::new()
        $notStarted = { param($d, $a) [pscustomobject]@{ Out = @('x'); Code = 124; TimedOut = $true; NotStarted = $true } }
        { Invoke-WorktreeCheckout -Dir 'wt1' -Runner $notStarted -Heal { param($d) $script:Healed.Add($d) } } | Should -Throw '*not started*'
        $ok = { param($d, $a) [pscustomobject]@{ Out = @(); Code = 0; TimedOut = $false } }
        Invoke-WorktreeCheckout -Dir 'wt1' -Runner $ok -Heal { param($d) $script:Healed.Add($d) }
        $script:Healed.Count | Should -Be 0
        $timed = { param($d, $a) [pscustomobject]@{ Out = @(); Code = 124; TimedOut = $true } }
        { Invoke-WorktreeCheckout -Dir 'wt1' -Runner $timed -Heal { param($d) throw 'heal broke' } } | Should -Throw '*timed out*'
        @($script:Logged | Where-Object { $_ -match '^WARN: healing the worktree after the killed git failed: heal broke' }).Count | Should -Be 1
    }
}

Describe 'the six copies' {
    It 'are identical, so a fix to one is a fix to all' {
        $hashes = @($script:Names) + 'WrapperStages' | ForEach-Object { $t = Get-CheckoutFunction $_; [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes(($t -replace "`r`n", "`n")))) }
        @($hashes | Select-Object -Unique).Count | Should -Be 1
    }
    It 'are the only checkout path: no script still runs git checkout --detach origin/main directly outside the function' {
        foreach ($n in $script:Names) {
            $text = (Get-Content -Raw -LiteralPath (Join-Path $script:Dir "$n.ps1")) -replace "`r`n", "`n"
            $fn = (Get-CheckoutFunction $n) -replace "`r`n", "`n"
            $outside = $text.Replace($fn, '')
            ([regex]::Matches($outside, 'checkout -q --detach origin/main')).Count | Should -Be 0 -Because "$n.ps1 must reach origin/main through Invoke-WorktreeCheckout"
            ([regex]::Matches($outside, 'Invoke-WorktreeCheckout \$wt')).Count | Should -Be 1 -Because "$n.ps1 calls it once on its own worktree"
        }
    }
}

AfterAll {
    $env:GIT_CONFIG_GLOBAL = $script:SavedGit.Global; $env:GIT_CONFIG_NOSYSTEM = $script:SavedGit.NoSystem
    if ($null -eq $script:SavedGit.Global) { Remove-Item Env:GIT_CONFIG_GLOBAL -ErrorAction SilentlyContinue }
    if ($null -eq $script:SavedGit.NoSystem) { Remove-Item Env:GIT_CONFIG_NOSYSTEM -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $script:EmptyGitConfig -Force -ErrorAction SilentlyContinue
    Exit-IsolatedLocalAppData
}
