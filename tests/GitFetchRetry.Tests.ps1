# t/1657: the scheduled wrappers retry a git fetch that fails on a benign wake-up race ('cannot lock ref') or a DNS blip ('Could not resolve host'), with a WARN per retry.
# The function is cut out of each script by the PowerShell parser (the scripts run their whole task when dot-sourced), so what is tested is the text that ships.
# Run (Pester 5.7.1 only: Pester 6.x fails every test, t/859; CI pins it): Import-Module Pester -RequiredVersion 5.7.1; Invoke-Pester -Path tests/GitFetchRetry.Tests.ps1

BeforeDiscovery {
    $script:Names = 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor'
}

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    . (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled' 'ContainedProcess.ps1')   # t/3124: the shipped Invoke-BoundedProcess calls it
    Enter-IsolatedLocalAppData   # t/2956: wrapper start markers must not reach the real logs
    $script:Names = 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor'   # BeforeDiscovery's copy is not visible at run time
    $script:Dir = (Resolve-Path (Join-Path $PSScriptRoot '../operations/devops/scheduled')).Path
    function script:Get-FetchFunction {
        param([string]$Name)
        $t = $null; $e = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $script:Dir "$Name.ps1"), [ref]$t, [ref]$e)
        $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-GitFetchRetry' }, $true)
        if (-not $f) { throw "$Name.ps1 has no Invoke-GitFetchRetry" }
        $f.Extent.Text + "`n" + ((@('Assert-NotTimedOut', 'Invoke-BoundedProcess', 'Invoke-GitBounded', 'Get-ValidSeconds', 'Get-StallSnapshot', 'Resolve-ProgramPath', 'Invoke-StaleLockSweep', 'Invoke-GitFetchTraced') | ForEach-Object { $nm = $_; $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $nm }, $true).Extent.Text }) -join "`n") + "`n`$script:GitStageTimeoutSeconds = 120; `$script:PreNodeBudgetSeconds = 180; `$script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); `$script:StageTimes = [System.Collections.Generic.List[string]]::new()"
    }
    # A scripted runner: each call returns the next { Out, Code } of the plan; the last one repeats.
    function script:New-Plan { param([object[]]$Steps) $script:GitTraceFile = $null; $script:Plan = $Steps; $script:Calls = 0; $script:Slept = [System.Collections.Generic.List[int]]::new(); $script:Logged = [System.Collections.Generic.List[string]]::new() }
    function script:Log([string]$m) { $script:Logged.Add($m) }
    $script:Runner = { param($d) if ($script:Calls -ge 10) { throw 'the retry loop did not stop after 10 fetches' }; $i = [Math]::Min($script:Calls, $script:Plan.Count - 1); $script:Calls++; $script:Plan[$i] }
    $script:Sleeper = { param($s) $script:Slept.Add([int]$s) }
    function script:Out([string]$text, [int]$code) { [pscustomobject]@{ Out = @($text); Code = $code } }
}

AfterAll { Exit-IsolatedLocalAppData }

Describe 'Invoke-GitFetchRetry (the function as shipped in <_>.ps1)' -ForEach 'WrapperStages' {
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
        ($script:SeenArgs -join ' ') | Should -Be '-C the-wt -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=20 -c gc.auto=0 -c maintenance.auto=false fetch -q origin main'
    }

    # t/2165 (Lead p/233#1537, option C): the fetch must not start git's own auto-gc / auto-maintenance, so the wrapper's tree-kill at its budget can never land on a gc that a fetch spawned (the 12-14 stale gc.pid).
    It 't/2165: the wrapper fetch carries -c gc.auto=0 and -c maintenance.auto=false, each exactly once, BEFORE the verb, with the existing low-speed options kept, and the verb is still the same fetch' {
        $script:PreNodeBudgetSeconds = 180; $script:GitStageTimeoutSeconds = 120; $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); $script:StageTimes = [System.Collections.Generic.List[string]]::new()
        $script:SeenArgs = $null
        Mock Invoke-BoundedProcess { $script:SeenArgs = @($ArgumentList); [pscustomobject]@{ Out = @(); Code = 0; TimedOut = $false } }
        New-Plan @((Out '' 0))
        (Invoke-GitFetchRetry -Dir 'the-wt' -Sleep $script:Sleeper).Code | Should -Be 0
        $a = @($script:SeenArgs)
        $verb = [array]::IndexOf($a, 'fetch')
        $verb | Should -BeGreaterThan 0
        @($a | Where-Object { $_ -eq 'gc.auto=0' }).Count | Should -Be 1
        @($a | Where-Object { $_ -eq 'maintenance.auto=false' }).Count | Should -Be 1
        [array]::IndexOf($a, 'gc.auto=0') | Should -BeLessThan $verb
        [array]::IndexOf($a, 'maintenance.auto=false') | Should -BeLessThan $verb
        $a[[array]::IndexOf($a, 'gc.auto=0') - 1] | Should -Be '-c'
        $a[[array]::IndexOf($a, 'maintenance.auto=false') - 1] | Should -Be '-c'
        $a | Should -Contain 'http.lowSpeedLimit=1000'
        ($a[$verb..($a.Count - 1)] -join ' ') | Should -Be 'fetch -q origin main'
    }

    # ---- t/2128: the fetch writes git's trace to one per-run file, and a KILLED fetch appends the (redacted) last 40 lines to the wrapper log ----
    It 't/2128: the fetch runs with GIT_TRACE / GIT_TRACE_CURL pointing at ONE per-run file (forward slashes, git-trace-NAME-UTCSTART.log), no bodies, redaction forced on, only for the fetch; the caller''s own values are restored' {
        $tmp = Join-Path ([IO.Path]::GetTempPath()) ('t2128-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory $tmp | Out-Null
        try {
            $script:PreNodeBudgetSeconds = 180; $script:GitStageTimeoutSeconds = 120; $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); $script:StageTimes = [System.Collections.Generic.List[string]]::new()
            $script:SeenEnv = @(); $script:SeenArgs = $null
            Mock Invoke-BoundedProcess { $script:SeenArgs = @($ArgumentList); $script:SeenEnv += , @($env:GIT_TRACE, $env:GIT_TRACE_CURL, $env:GIT_TRACE_CURL_NO_DATA, $env:GIT_TRACE_REDACT); [pscustomobject]@{ Out = @(); Code = 0; TimedOut = $false } }
            $env:GIT_TRACE_REDACT = '0'; $env:GIT_TRACE = 'callers-own-value'
            $script:GitTraceFile = $null
            (Invoke-GitFetchTraced -Dir 'the-wt' -Name 'wrap' -TraceDir $tmp).Code | Should -Be 0
            $e = $script:SeenEnv[0]
            $e[0] | Should -Match ('^' + [regex]::Escape(($tmp -replace '\\', '/')) + '/git-trace-wrap-\d{8}T\d{6}Z\.log$')
            $e[1] | Should -Be $e[0]; $e[2] | Should -Be '1'; $e[3] | Should -Be '1'
            ($script:SeenArgs -join ' ') | Should -Be '-C the-wt -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=20 -c gc.auto=0 -c maintenance.auto=false fetch -q origin main'
            $env:GIT_TRACE | Should -Be 'callers-own-value'; $env:GIT_TRACE_REDACT | Should -Be '0'
            $env:GIT_TRACE_CURL | Should -BeNullOrEmpty; $env:GIT_TRACE_CURL_NO_DATA | Should -BeNullOrEmpty
            $first = $e[0]
            Start-Sleep -Milliseconds 1100   # a new file would carry a different UTC second in its name
            (Invoke-GitFetchTraced -Dir 'the-wt' -Name 'wrap' -TraceDir $tmp).Code | Should -Be 0
            $script:SeenEnv[1][0] | Should -Be $first -Because 'a retry in the same run appends to the same file'
        } finally { Remove-Item Env:GIT_TRACE, Env:GIT_TRACE_REDACT -ErrorAction SilentlyContinue; Remove-Item $tmp -Recurse -Force }
    }

    It 't/2128: only the last 5 traces of THIS wrapper are kept (the new one makes the fifth); another wrapper''s files are never touched' {
        $tmp = Join-Path ([IO.Path]::GetTempPath()) ('t2128-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory $tmp | Out-Null
        try {
            $script:PreNodeBudgetSeconds = 180; $script:GitStageTimeoutSeconds = 120; $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); $script:StageTimes = [System.Collections.Generic.List[string]]::new()
            Mock Invoke-BoundedProcess { [pscustomobject]@{ Out = @(); Code = 0; TimedOut = $false } }
            1..7 | ForEach-Object { Set-Content -LiteralPath (Join-Path $tmp ('git-trace-wrap-2026010{0}T000000Z.log' -f $_)) -Value 'old' }
            1..3 | ForEach-Object { Set-Content -LiteralPath (Join-Path $tmp ('git-trace-other-2026010{0}T000000Z.log' -f $_)) -Value 'other' }
            Set-Content -LiteralPath (Join-Path $tmp 'unrelated.log') -Value 'x'
            $script:GitTraceFile = $null
            $null = Invoke-GitFetchTraced -Dir 'x' -Name 'wrap' -TraceDir $tmp
            @(Get-ChildItem $tmp -Filter 'git-trace-wrap-*.log' | Sort-Object Name | ForEach-Object Name) | Should -Be @('git-trace-wrap-20260104T000000Z.log', 'git-trace-wrap-20260105T000000Z.log', 'git-trace-wrap-20260106T000000Z.log', 'git-trace-wrap-20260107T000000Z.log')
            @(Get-ChildItem $tmp -Filter 'git-trace-other-*.log').Count | Should -Be 3
            Test-Path (Join-Path $tmp 'unrelated.log') | Should -BeTrue
        } finally { Remove-Item $tmp -Recurse -Force }
    }

    It 't/2128: a fetch KILLED at its budget appends the last 40 lines of the trace to the wrapper log, redacted (Authorization, cookies, token shapes, x-access-token, userinfo in a URL); a fetch that ends on its own appends nothing' {
        $tmp = Join-Path ([IO.Path]::GetTempPath()) ('t2128-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory $tmp | Out-Null
        try {
            $script:PreNodeBudgetSeconds = 180; $script:GitStageTimeoutSeconds = 120; $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); $script:StageTimes = [System.Collections.Generic.List[string]]::new()
            $secret = 'ghp_' + ('A1b2C3d4' * 5)
            Mock Invoke-BoundedProcess {
                $lines = 1..60 | ForEach-Object { 'line {0:00} connecting' -f $_ }
                $lines += '=> Send header: Authorization: Basic c2VjcmV0LXZhbHVl'
                $lines += '=> Send header: Proxy-Authorization: Bearer s3cr3t-proxy'
                $lines += '<= Recv header: Set-Cookie: _gh_sess=abcdef123456; path=/'
                $lines += ('url https://x-access-token:' + $script:Secret + '@github.com/o/r.git and https://user:pw@host/r')
                $lines += ('bare token ' + $script:Secret)
                Set-Content -LiteralPath ($script:GitTraceFile) -Value $lines
                [pscustomobject]@{ Out = @(); Code = 124; TimedOut = $true }
            }
            $script:Secret = $secret; $script:GitTraceFile = $null
            New-Plan @((Out '' 0)); $script:GitTraceFile = $null
            $r = Invoke-GitFetchTraced -Dir 'x' -Name 'wrap' -TraceDir $tmp
            $r.TimedOut | Should -BeTrue
            $log = $script:Logged -join "`n"
            $log | Should -Match 'fetch trace \(last 40 lines of git-trace-wrap-\d{8}T\d{6}Z\.log\)'
            $log | Should -Match 'line 60 connecting'; $log | Should -Match 'line 26 connecting'; $log | Should -Not -Match 'line 25 connecting' -Because 'only the LAST 40 lines (65 written, 5 of them the credential lines)'
            ($script:Logged | Where-Object { $_ -match '^  ' }).Count | Should -Be 40
            $log | Should -Match 'Authorization: <redacted>'; $log | Should -Match 'Proxy-Authorization: <redacted>'; $log | Should -Match 'Set-Cookie: <redacted>'
            $log | Should -Match 'url https://<redacted>@github\.com/o/r\.git and https://<redacted>@host/r' -Because 'the whole userinfo of a URL goes, the x-access-token one included'
            foreach ($leak in 'c2VjcmV0LXZhbHVl', 's3cr3t-proxy', 'abcdef123456', $secret, 'user:pw') { $log | Should -Not -Match ([regex]::Escape($leak)) -Because "$leak must not reach the wrapper log" }
            $log | Should -Match 'bare token <redacted-token>'
            # a fetch that ends on its own: no tail
            $script:Logged.Clear(); $script:GitTraceFile = $null
            Mock Invoke-BoundedProcess { Set-Content -LiteralPath ($script:GitTraceFile) -Value 'x'; [pscustomobject]@{ Out = @(); Code = 0; TimedOut = $false } }
            $null = Invoke-GitFetchTraced -Dir 'x' -Name 'wrap' -TraceDir $tmp
            ($script:Logged -join "`n") | Should -Not -Match 'fetch trace'
            # killed before git wrote anything: the log says so (the earlier steps ran within the same second, so clear their files first)
            Remove-Item (Join-Path $tmp 'git-trace-*') -Force
            $script:Logged.Clear(); $script:GitTraceFile = $null
            Mock Invoke-BoundedProcess { [pscustomobject]@{ Out = @(); Code = 124; TimedOut = $true } }
            $null = Invoke-GitFetchTraced -Dir 'x' -Name 'wrap' -TraceDir $tmp
            ($script:Logged -join "`n") | Should -Match 'git wrote no trace file'
            # a stage that was never started (budget spent) has no trace to show
            $script:Logged.Clear(); $script:GitTraceFile = $null
            Mock Invoke-BoundedProcess { throw 'must not run' }
            $script:PreNodeBudgetSeconds = 0
            $n = Invoke-GitFetchTraced -Dir 'x' -Name 'wrap' -TraceDir $tmp
            $n.NotStarted | Should -BeTrue
            ($script:Logged -join "`n") | Should -Not -Match 'fetch trace'
        } finally { Remove-Item $tmp -Recurse -Force }
    }

    # Quality p/119#372: the redaction of the appended tail, one pin per rule. All values are made up and obviously fake (FAKE...), none is a credential.
    # Note (checked by hand): dropping '(?:proxy-)?' or '(?:set-)?' from the first two rules gives the SAME output, because \b matches after the hyphen and the rule then redacts from 'Authorization' / 'Cookie'; these two pins assert the behaviour, not a code path.
    It 't/2128 redaction pins: Proxy-Authorization, Set-Cookie, a fine-grained github_pat_, REALISTIC 36-character ghp_/gho_/ghs_ tokens, and a bare x-access-token on a non-URL line are all redacted in the appended tail' {
        $tmp = Join-Path ([IO.Path]::GetTempPath()) ('t2128b-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory $tmp | Out-Null
        try {
            $script:PreNodeBudgetSeconds = 180; $script:GitStageTimeoutSeconds = 120; $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); $script:StageTimes = [System.Collections.Generic.List[string]]::new()
            $fake36 = 'FAKE' * 9
            $script:Pins = @(
                @{ Line = '=> Send header: Proxy-Authorization: Basic RkFLRS1QUk9YWS1WQUxVRQ=='; Keep = 'Proxy-Authorization: <redacted>'; Leak = 'RkFLRS1QUk9YWS1WQUxVRQ' }
                @{ Line = '<= Recv header: Set-Cookie: sid=FAKESESSION123; Path=/'; Keep = 'Set-Cookie: <redacted>'; Leak = 'FAKESESSION123' }
                @{ Line = ('note github_pat_' + ('FAKE' * 6) + '_' + ('FAKE' * 10) + ' end'); Keep = 'note <redacted-token> end'; Leak = 'github_pat_FAKE' }
                @{ Line = ('classic ghp_' + $fake36 + ' end'); Keep = 'classic <redacted-token> end'; Leak = ('ghp_' + $fake36) }
                @{ Line = ('oauth gho_' + $fake36 + ' end'); Keep = 'oauth <redacted-token> end'; Leak = ('gho_' + $fake36) }
                @{ Line = ('server ghs_' + $fake36 + ' end'); Keep = 'server <redacted-token> end'; Leak = ('ghs_' + $fake36) }
                @{ Line = 'config user x-access-token:FAKEABC123 set'; Keep = 'x-access-token:<redacted> set'; Leak = 'FAKEABC123' }
            )
            Mock Invoke-BoundedProcess { Set-Content -LiteralPath ($script:GitTraceFile) -Value @($script:Pins | ForEach-Object { $_.Line }); [pscustomobject]@{ Out = @(); Code = 124; TimedOut = $true } }
            New-Plan @((Out '' 0)); $script:GitTraceFile = $null
            $null = Invoke-GitFetchTraced -Dir 'x' -Name 'wrap' -TraceDir $tmp
            $tail = $script:Logged -join "`n"
            foreach ($p in $script:Pins) {
                $tail | Should -Match ([regex]::Escape($p.Keep)) -Because ('the redacted form of: ' + $p.Keep)
                $tail.Contains($p.Leak) | Should -BeFalse -Because ('the value must not reach the wrapper log: ' + $p.Keep)
            }
        } finally { Remove-Item $tmp -Recurse -Force }
    }

    # t/2129 (Security p/131#396): three residuals of the t/2128 redaction. All values are made up.
    It 't/2129: an Authorization value of many words (Digest) is redacted to the END of the line; a URL password holding an unescaped @ is redacted up to the LAST @ before the host, and a / still ends the userinfo' {
        $tmp = Join-Path ([IO.Path]::GetTempPath()) ('t2129-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory $tmp | Out-Null
        try {
            $script:PreNodeBudgetSeconds = 180; $script:GitStageTimeoutSeconds = 120; $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); $script:StageTimes = [System.Collections.Generic.List[string]]::new()
            $script:Pins = @(
                @{ Line = '=> Send header: Authorization: Digest username="FAKEUSER", realm="FAKEREALM", nonce="FAKENONCE", uri="/x", response="FAKERESPONSE"'; Keep = 'Authorization: <redacted>'; Leak = @('FAKEUSER', 'FAKENONCE', 'FAKERESPONSE', 'uri=') }
                @{ Line = '=> Send header: Proxy-Authorization: NTLM FAKE TOKEN WITH MANY WORDS'; Keep = 'Proxy-Authorization: <redacted>'; Leak = @('NTLM', 'MANY WORDS') }
                @{ Line = 'remote https://fakeuser:fake@pass@word@github.com/o/r.git ok'; Keep = 'remote https://<redacted>@github.com/o/r.git ok'; Leak = @('fakeuser', 'pass', 'word@') }
                @{ Line = 'path https://github.com/o/r@v1 and https://h/x@y stay'; Keep = 'path https://github.com/o/r@v1 and https://h/x@y stay'; Leak = @() }
            )
            Mock Invoke-BoundedProcess { Set-Content -LiteralPath ($script:GitTraceFile) -Value @($script:Pins | ForEach-Object { $_.Line }); [pscustomobject]@{ Out = @(); Code = 124; TimedOut = $true } }
            New-Plan @((Out '' 0)); $script:GitTraceFile = $null
            $null = Invoke-GitFetchTraced -Dir 'x' -Name 'wrap' -TraceDir $tmp
            $tail = $script:Logged -join "`n"
            foreach ($p in $script:Pins) {
                $tail | Should -Match ([regex]::Escape($p.Keep)) -Because ('the redacted form of: ' + $p.Keep)
                foreach ($l in $p.Leak) { $tail.Contains($l) | Should -BeFalse -Because ($l + ' must not reach the wrapper log') }
            }
        } finally { Remove-Item $tmp -Recurse -Force }
    }

    It 't/2129: a wrapper whose name is a PREFIX of another''s prunes only its own files (wrap keeps wrap-extra''s traces); a stray name that is not NAME-UTCSTAMP.log is left alone' {
        $tmp = Join-Path ([IO.Path]::GetTempPath()) ('t2129-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory $tmp | Out-Null
        try {
            $script:PreNodeBudgetSeconds = 180; $script:GitStageTimeoutSeconds = 120; $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); $script:StageTimes = [System.Collections.Generic.List[string]]::new()
            Mock Invoke-BoundedProcess { [pscustomobject]@{ Out = @(); Code = 0; TimedOut = $false } }
            1..6 | ForEach-Object { Set-Content -LiteralPath (Join-Path $tmp ('git-trace-wrap-2026010{0}T000000Z.log' -f $_)) -Value 'own' }
            1..6 | ForEach-Object { Set-Content -LiteralPath (Join-Path $tmp ('git-trace-wrap-extra-2026010{0}T000000Z.log' -f $_)) -Value 'longer name' }
            Set-Content -LiteralPath (Join-Path $tmp 'git-trace-wrap-notes.log') -Value 'stray'
            $script:GitTraceFile = $null
            $null = Invoke-GitFetchTraced -Dir 'x' -Name 'wrap' -TraceDir $tmp
            @(Get-ChildItem $tmp -Filter 'git-trace-wrap-2026*.log').Count | Should -Be 4 -Because 'wrap itself keeps its newest 4 (the new run is the fifth)'
            @(Get-ChildItem $tmp -Filter 'git-trace-wrap-extra-*.log').Count | Should -Be 6 -Because 'a wrapper named wrap-extra loses nothing to wrap'
            Test-Path (Join-Path $tmp 'git-trace-wrap-notes.log') | Should -BeTrue
        } finally { Remove-Item $tmp -Recurse -Force }
    }

    It 't/2129: the name is matched literally, not as a pattern (a name holding regex characters still finds and prunes its own files)' {
        $tmp = Join-Path ([IO.Path]::GetTempPath()) ('t2129-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory $tmp | Out-Null
        try {
            $script:PreNodeBudgetSeconds = 180; $script:GitStageTimeoutSeconds = 120; $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); $script:StageTimes = [System.Collections.Generic.List[string]]::new()
            Mock Invoke-BoundedProcess { [pscustomobject]@{ Out = @(); Code = 0; TimedOut = $false } }
            1..6 | ForEach-Object { Set-Content -LiteralPath (Join-Path $tmp ('git-trace-w+p-2026010{0}T000000Z.log' -f $_)) -Value 'own' }
            $script:GitTraceFile = $null
            $null = Invoke-GitFetchTraced -Dir 'x' -Name 'w+p' -TraceDir $tmp
            @(Get-ChildItem $tmp -Filter 'git-trace-w+p-*.log').Count | Should -Be 4 -Because 'the 2 oldest of its own 6 are pruned: with an unescaped + the pattern matches none of them'
        } finally { Remove-Item $tmp -Recurse -Force }
    }

    It 't/2128: when the trace cannot be set up (no folder) it is a WARN and the SAME fetch runs untraced; nothing in the environment is set' {
        $script:PreNodeBudgetSeconds = 180; $script:GitStageTimeoutSeconds = 120; $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); $script:StageTimes = [System.Collections.Generic.List[string]]::new()
        $script:SeenArgs = $null; $script:SeenTrace = 'unset'
        Mock Invoke-BoundedProcess { $script:SeenArgs = @($ArgumentList); $script:SeenTrace = $env:GIT_TRACE; [pscustomobject]@{ Out = @(); Code = 0; TimedOut = $false } }
        New-Plan @((Out '' 0))
        (Invoke-GitFetchTraced -Dir 'the-wt' -Name 'wrap' -TraceDir (Join-Path ([IO.Path]::GetTempPath()) 'no-such-folder-t2128')).Code | Should -Be 0
        ($script:Logged -join "`n") | Should -Match 'WARN: the git trace is not used this run \(the trace folder .* does not exist\); the fetch runs without it'
        ($script:SeenArgs -join ' ') | Should -Be '-C the-wt -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=20 -c gc.auto=0 -c maintenance.auto=false fetch -q origin main'
        $script:SeenTrace | Should -BeNullOrEmpty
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
        $hashes = @($script:Names) + 'WrapperStages' | ForEach-Object { $t = Get-FetchFunction $_; [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes(($t -replace "`r`n", "`n")))) }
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
