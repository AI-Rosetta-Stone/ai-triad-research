# t/2971#9: the checkout-failure route of EVERY wrapper that has it, as shipped: each wrapper's own functions (cut out by the parser) with their default git runner, a real git, a real linked worktree
# and the real Clear-StaleGitLocks.ps1 beside them. Nothing runs a scheduled task or touches a live checkout.
# Run (Pester 5.7.1 only, t/859): Import-Module Pester -RequiredVersion 5.7.1; Invoke-Pester -Path tests/WrapperCheckoutLockRetry.Tests.ps1

BeforeDiscovery {
    $script:Wrappers = 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor'
}

Describe '<_>: a checkout that fails on a lock' -ForEach $script:Wrappers {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
        . (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled' 'ContainedProcess.ps1')   # t/3124: the shipped Invoke-BoundedProcess calls it
        Enter-IsolatedLocalAppData
        $script:SavedGit = @{ Global = $env:GIT_CONFIG_GLOBAL; NoSystem = $env:GIT_CONFIG_NOSYSTEM }
        $script:Root = Join-Path ([IO.Path]::GetTempPath()) ('t2971w-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $script:Root | Out-Null
        $env:GIT_CONFIG_GLOBAL = Join-Path $script:Root 'gitconfig'; New-Item -ItemType File -Path $env:GIT_CONFIG_GLOBAL | Out-Null; $env:GIT_CONFIG_NOSYSTEM = '1'
        $scheduled = Join-Path $PSScriptRoot '../operations/devops/scheduled'
        $ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $scheduled "$_.ps1")).Path, [ref]$null, [ref]$null)
        $names = 'Log', 'Get-GitCommandLines', 'Invoke-WorktreeCheckout', 'Assert-NotTimedOut', 'Invoke-BoundedProcess', 'Invoke-GitBounded', 'Get-ValidSeconds', 'Get-StallSnapshot', 'Resolve-ProgramPath', 'Repair-KilledWorktree', 'Invoke-StaleLockSweep', 'Get-WorktreeGitDir'
        $shared = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $scheduled 'WrapperStages.ps1')).Path, [ref]$null, [ref]$null)
        $src = foreach ($n in $names) { $f = $shared.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true); if (-not $f) { $f = $ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true) }; if (-not $f) { throw "$_.ps1 has no $n" }; $f.Extent.Text }
        # a real file beside the real sweep, so that $PSScriptRoot resolves as it does for the installed wrapper
        Copy-Item -LiteralPath (Join-Path $scheduled 'Clear-StaleGitLocks.ps1') -Destination $script:Root
        Set-Content -LiteralPath (Join-Path $script:Root 'wrapper-functions.ps1') -Value ($src -join "`n")
        . (Join-Path $script:Root 'wrapper-functions.ps1')
        $ErrorActionPreference = 'Stop'   # as every wrapper sets it
        $script:log = Join-Path $script:Root 'wrapper.log'
        $script:GitStageTimeoutSeconds = 120; $script:PreNodeBudgetSeconds = 600
        $script:CheckoutLines = [System.Collections.Generic.List[string]]::new(); $script:CheckoutLinesWarned = $false
        function script:Invoke-TestGit { param([string]$Dir, [string[]]$GitArgs) $o = & git -C $Dir -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false -c core.autocrlf=false @GitArgs 2>&1; if ($LASTEXITCODE -ne 0) { throw "git $($GitArgs -join ' ') failed: $o" }; $o }
        function script:New-Repo {
            $b = Join-Path $script:Root ([guid]::NewGuid().ToString('N').Substring(0, 8)); $seed = Join-Path $b 'seed'; $wt = Join-Path $b 'wt'
            New-Item -ItemType Directory -Path $b | Out-Null
            & git init -q -b main $seed
            [IO.File]::WriteAllText((Join-Path $seed 'f.txt'), "a`n")
            Invoke-TestGit $seed @('add', '-A'); Invoke-TestGit $seed @('commit', '-q', '-m', 'one')
            $first = [string](Invoke-TestGit $seed @('rev-parse', 'HEAD'))
            [IO.File]::WriteAllText((Join-Path $seed 'f.txt'), "a`nb`n"); Invoke-TestGit $seed @('commit', '-q', '-am', 'two')
            $second = [string](Invoke-TestGit $seed @('rev-parse', 'HEAD'))
            Invoke-TestGit $seed @('update-ref', 'refs/remotes/origin/main', $second)
            Invoke-TestGit $seed @('worktree', 'add', '-q', '--detach', $wt, $first)
            $gitDir = [string](Invoke-TestGit $wt @('rev-parse', '--absolute-git-dir'))
            [pscustomobject]@{ Wt = $wt; Lock = (Join-Path $gitDir 'index.lock'); First = $first; Second = $second }
        }
        function script:Get-CheckoutRuns { @(Get-Content -LiteralPath $script:log | Where-Object { $_ -match ' stage git checkout: ' }).Count }
    }
    AfterAll {
        $env:GIT_CONFIG_GLOBAL = $script:SavedGit.Global; $env:GIT_CONFIG_NOSYSTEM = $script:SavedGit.NoSystem
        Remove-Item -LiteralPath $script:Root -Recurse -Force -ErrorAction SilentlyContinue
        Exit-IsolatedLocalAppData
    }
    BeforeEach {
        $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); $script:StageTimes = [System.Collections.Generic.List[string]]::new()
        Remove-Item -LiteralPath $script:log -Force -ErrorAction SilentlyContinue
    }

    # Windows only: the sweep removes nothing where git process start times cannot be read (Get-GitProcessStarts), and these wrappers are Windows scheduled tasks
    It 'a STALE index.lock is swept and the checkout retried once, successfully' -Skip:(-not $IsWindows) {
        $r = New-Repo
        [IO.File]::WriteAllText($r.Lock, ''); (Get-Item -LiteralPath $r.Lock -Force).LastWriteTimeUtc = [datetime]::UtcNow.AddDays(-1)
        { $ErrorActionPreference = 'Stop'; Invoke-WorktreeCheckout -Dir $r.Wt } | Should -Not -Throw
        Test-Path -LiteralPath $r.Lock | Should -BeFalse
        Get-Content -LiteralPath $script:log -Raw | Should -Match 'removed the stale git lock'
        Get-Content -LiteralPath $script:log -Raw | Should -Match 'WARN: the first checkout failed on a lock, retrying once: .*index\.lock'
        Get-CheckoutRuns | Should -Be 2
        [string](Invoke-TestGit $r.Wt @('rev-parse', 'HEAD')) | Should -Be $r.Second
    }
    It 'a FRESH index.lock (it may be in use) is left alone: one retry, then the run stops' {
        $r = New-Repo
        [IO.File]::WriteAllText($r.Lock, '')
        { $ErrorActionPreference = 'Stop'; Invoke-WorktreeCheckout -Dir $r.Wt } | Should -Throw '*checkout*failed*'
        Test-Path -LiteralPath $r.Lock | Should -BeTrue
        Get-Content -LiteralPath $script:log -Raw | Should -Match $(if ($IsWindows) { 'left .*index\.lock alone' } else { 'not sweeping 1 lock file' })
        Get-CheckoutRuns | Should -Be 2
        [string](Invoke-TestGit $r.Wt @('rev-parse', 'HEAD')) | Should -Be $r.First
    }
    It 'a failure that is not a lock is not retried' {
        $r = New-Repo
        Invoke-TestGit $r.Wt @('update-ref', '-d', 'refs/remotes/origin/main')
        { Invoke-WorktreeCheckout -Dir $r.Wt } | Should -Throw '*checkout*failed*'
        Get-CheckoutRuns | Should -Be 1
    }
}
