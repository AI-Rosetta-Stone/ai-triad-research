# t/1657: the scheduled wrappers retry a git fetch that fails on a benign wake-up race ('cannot lock ref') or a DNS blip ('Could not resolve host'), with a WARN per retry.
# The function is cut out of each script by the PowerShell parser (the scripts run their whole task when dot-sourced), so what is tested is the text that ships.
# Run (Pester 5.7.1 only: Pester 6.x fails every test, t/859; CI pins it): Import-Module Pester -RequiredVersion 5.7.1; Invoke-Pester -Path tests/GitFetchRetry.Tests.ps1

BeforeDiscovery {
    $script:Names = 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor'
}

BeforeAll {
    $script:Names = 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor'   # BeforeDiscovery's copy is not visible at run time
    $script:Dir = (Resolve-Path (Join-Path $PSScriptRoot '../operations/devops/scheduled')).Path
    function script:Get-FetchFunction {
        param([string]$Name)
        $t = $null; $e = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $script:Dir "$Name.ps1"), [ref]$t, [ref]$e)
        $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-GitFetchRetry' }, $true)
        if (-not $f) { throw "$Name.ps1 has no Invoke-GitFetchRetry" }
        $f.Extent.Text + "`n" + ((@('Assert-NotTimedOut', 'Invoke-BoundedProcess', 'Invoke-GitBounded', 'Get-ValidSeconds', 'Get-StallSnapshot', 'Resolve-ProgramPath', 'Invoke-StaleLockSweep') | ForEach-Object { $nm = $_; $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $nm }, $true).Extent.Text }) -join "`n") + "`n`$script:GitStageTimeoutSeconds = 120; `$script:PreNodeBudgetSeconds = 180; `$script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); `$script:StageTimes = [System.Collections.Generic.List[string]]::new()"
    }
    # A scripted runner: each call returns the next { Out, Code } of the plan; the last one repeats.
    function script:New-Plan { param([object[]]$Steps) $script:Plan = $Steps; $script:Calls = 0; $script:Slept = [System.Collections.Generic.List[int]]::new(); $script:Logged = [System.Collections.Generic.List[string]]::new() }
    function script:Log([string]$m) { $script:Logged.Add($m) }
    $script:Runner = { param($d) if ($script:Calls -ge 10) { throw 'the retry loop did not stop after 10 fetches' }; $i = [Math]::Min($script:Calls, $script:Plan.Count - 1); $script:Calls++; $script:Plan[$i] }
    $script:Sleeper = { param($s) $script:Slept.Add([int]$s) }
    function script:Out([string]$text, [int]$code) { [pscustomobject]@{ Out = @($text); Code = $code } }
}

Describe 'Invoke-GitFetchRetry (the function as shipped in <_>.ps1)' -ForEach $script:Names {
    BeforeAll {
        . ([scriptblock]::Create((Get-FetchFunction $_)))
        $script:Self = $_
    }
    It 'a fetch that works the first time runs once, sleeps never, warns never' {
        New-Plan @((Out '' 0))
        $r = Invoke-GitFetchRetry -Dir 'x' -Runner $script:Runner -Sleep $script:Sleeper
        $r.Code | Should -Be 0; $script:Calls | Should -Be 1; $script:Slept.Count | Should -Be 0; $script:Logged.Count | Should -Be 0
    }
    It "'cannot lock ref' once, then success: one retry after 5 s with a WARN naming the error" {
        New-Plan @((Out "error: cannot lock ref 'refs/remotes/origin/main': is at abc but expected def" 1), (Out '' 0))
        $r = Invoke-GitFetchRetry -Dir 'x' -Runner $script:Runner -Sleep $script:Sleeper
        $r.Code | Should -Be 0; $script:Calls | Should -Be 2
        ($script:Slept -join ',') | Should -Be '5'
        $script:Logged.Count | Should -Be 1
        $script:Logged[0] | Should -Match '^WARN: git fetch failed with a retryable error \(try 1 of 4\): .*cannot lock ref.*; retrying in 5 s$'
    }
    It "'Could not resolve host' twice, then success: retries after 5 s and 30 s, a WARN each" {
        New-Plan @((Out 'fatal: unable to access https://github.com/x/y.git/: Could not resolve host: github.com' 128), (Out 'fatal: Could not resolve host: github.com' 128), (Out '' 0))
        $r = Invoke-GitFetchRetry -Dir 'x' -Runner $script:Runner -Sleep $script:Sleeper
        $r.Code | Should -Be 0; $script:Calls | Should -Be 3
        ($script:Slept -join ',') | Should -Be '5,30'
        $script:Logged.Count | Should -Be 2
    }
    It "'Temporary failure in name resolution' is retryable too" {
        New-Plan @((Out 'fatal: unable to access: Temporary failure in name resolution' 128), (Out '' 0))
        (Invoke-GitFetchRetry -Dir 'x' -Runner $script:Runner -Sleep $script:Sleeper).Code | Should -Be 0
        $script:Calls | Should -Be 2
    }
    It "t/2118: a fetch that fails because a LOCK FILE exists (packed-refs.lock) is retryable and sweeps stale locks ONCE before the retry; a failure that names no lock does not sweep" {
        Mock Invoke-StaleLockSweep {}
        New-Plan @((Out "fatal: Unable to create 'C:/r/.git/packed-refs.lock': File exists. Another git process seems to be running in this repository" 128), (Out '' 0))
        $r = Invoke-GitFetchRetry -Dir 'the-wt' -Runner $script:Runner -Sleep $script:Sleeper
        $r.Code | Should -Be 0; $script:Calls | Should -Be 2
        ($script:Slept -join ',') | Should -Be '5'
        Should -Invoke Invoke-StaleLockSweep -Times 1 -Exactly -ParameterFilter { $Dir -eq 'the-wt' }
        New-Plan @((Out 'fatal: unable to access: Could not resolve host: github.com' 128), (Out '' 0))
        (Invoke-GitFetchRetry -Dir 'the-wt' -Runner $script:Runner -Sleep $script:Sleeper).Code | Should -Be 0
        Should -Invoke Invoke-StaleLockSweep -Times 1 -Exactly
    }
    It "t/2118: a lock error is retried up to the same 4 tries, sweeping after EVERY failed try (also the last, so the next tick starts clean), and still returns the failure (never success)" {
        Mock Invoke-StaleLockSweep {}
        New-Plan @((Out "fatal: Unable to create 'C:/r/.git/packed-refs.lock': File exists." 128))
        $r = Invoke-GitFetchRetry -Dir 'x' -Runner $script:Runner -Sleep $script:Sleeper
        $r.Code | Should -Be 128; $script:Calls | Should -Be 4
        Should -Invoke Invoke-StaleLockSweep -Times 4 -Exactly
    }
    It 'a persistent retryable error gives up after 4 tries (3 retries: 5, 30, 120 s) and returns the failure, never success' {
        New-Plan @((Out "cannot lock ref 'refs/remotes/origin/main'" 1))
        $r = Invoke-GitFetchRetry -Dir 'x' -Runner $script:Runner -Sleep $script:Sleeper
        $r.Code | Should -Be 1; $script:Calls | Should -Be 4
        ($script:Slept -join ',') | Should -Be '5,30,120'
        $script:Logged.Count | Should -Be 3
        ($r.Out -join ' ') | Should -Match 'cannot lock ref'
    }
    It 'any other failure (certificate, auth, not a repo) is returned at once: no retry, no sleep, no WARN' {
        foreach ($msg in 'fatal: unable to access: SSL certificate problem', 'fatal: Authentication failed', 'fatal: not a git repository') {
            New-Plan @((Out $msg 128))
            $r = Invoke-GitFetchRetry -Dir 'x' -Runner $script:Runner -Sleep $script:Sleeper
            $r.Code | Should -Be 128; $script:Calls | Should -Be 1; $script:Slept.Count | Should -Be 0; $script:Logged.Count | Should -Be 0
        }
    }
    It "t/2127: 'Operation too slow' (the abort of a stalled transfer, http.lowSpeedTime) is retryable: one retry after 5 s with a WARN naming it" {
        New-Plan @((Out 'error: RPC failed; curl 28 Operation too slow. Less than 1000 bytes/sec transferred the last 20 seconds' 128), (Out '' 0))
        $r = Invoke-GitFetchRetry -Dir 'x' -Runner $script:Runner -Sleep $script:Sleeper
        $r.Code | Should -Be 0; $script:Calls | Should -Be 2; @($script:Slept) | Should -Be @(5)
        ($script:Logged -join "`n") | Should -Match 'retryable error \(try 1 of 4\).*Operation too slow'
    }

    It 't/2127: the DEFAULT runner puts http.lowSpeedLimit=1000 and http.lowSpeedTime=20 on the git command line BEFORE the verb (a stalled transfer aborts in 20 s, not at the 120 s kill)' {
        $script:PreNodeBudgetSeconds = 180; $script:GitStageTimeoutSeconds = 120; $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); $script:StageTimes = [System.Collections.Generic.List[string]]::new()
        $script:SeenArgs = $null
        Mock Invoke-BoundedProcess { $script:SeenArgs = @($ArgumentList); [pscustomobject]@{ Out = @(); Code = 0; TimedOut = $false } }
        New-Plan @((Out '' 0))
        (Invoke-GitFetchRetry -Dir 'the-wt' -Sleep $script:Sleeper).Code | Should -Be 0
        ($script:SeenArgs -join ' ') | Should -Be '-C the-wt -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=20 fetch -q origin'
    }

    It 'the DEFAULT runner runs real git: a folder that is not a repo fails at once with a non-zero code and git''s own message' {
        $d = Join-Path ([IO.Path]::GetTempPath()) ('t1657-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory $d | Out-Null
        try {
            $env:GIT_CEILING_DIRECTORIES = [IO.Path]::GetTempPath()
            New-Plan @((Out '' 0))
            $r = Invoke-GitFetchRetry -Dir $d -Sleep $script:Sleeper
            $r.Code | Should -Not -Be 0
            ($r.Out -join ' ') | Should -Match 'not a git repository'
            $script:Slept.Count | Should -Be 0
        } finally { Remove-Item Env:GIT_CEILING_DIRECTORIES -ErrorAction SilentlyContinue; Remove-Item $d -Recurse -Force }
    }
}

Describe 'the six copies' {
    It 'are identical, so a fix to one is a fix to all' {
        $hashes = $script:Names | ForEach-Object { $t = Get-FetchFunction $_; [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes(($t -replace "`r`n", "`n")))) }
        @($hashes | Select-Object -Unique).Count | Should -Be 1
    }
    It 'are the only fetch path: no script still calls git fetch directly outside the function' {
        foreach ($n in $script:Names) {
            $text = (Get-Content -Raw -LiteralPath (Join-Path $script:Dir "$n.ps1")) -replace "`r`n", "`n"
            $fn = Get-FetchFunction $n; $fn = $fn -replace "`r`n", "`n"
            $outside = $text.Replace($fn, '')
            ([regex]::Matches($outside, 'git -C \$\w+ fetch')).Count | Should -Be 0 -Because "$n.ps1 must fetch through Invoke-GitFetchRetry"
        }
    }
    It 'the two scripts that throw on a failed fetch still do, from the returned code' {
        foreach ($n in 'stuck-pr-ping', 'worktree-sweep') {
            (Get-Content -Raw -LiteralPath (Join-Path $script:Dir "$n.ps1")) | Should -Match 'if \(\$fr\.Code -ne 0\) \{ throw \("git fetch failed \(exit \$\(\$fr\.Code\)\): "'
        }
    }
}
