# t/2986: the daily worktree sweep is bounded below its task's time limit, and a kill says so.
# Drives the REAL functions of operations/devops/scheduled/worktree-sweep.ps1 with a real node process; nothing is installed, registered or pinged.

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    . (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled' 'ContainedProcess.ps1')   # t/3124: the shipped Invoke-BoundedProcess calls it
    Enter-IsolatedLocalAppData   # t/2956: wrapper start markers must not reach the real logs
    $script:File = Join-Path (Split-Path $PSScriptRoot -Parent) 'operations/devops/scheduled/worktree-sweep.ps1'
    $script:Ast = [System.Management.Automation.Language.Parser]::ParseFile($script:File, [ref]$null, [ref]$null)
    $stages = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path (Split-Path $script:File -Parent) 'WrapperStages.ps1'), [ref]$null, [ref]$null)
    foreach ($fn in 'Resolve-ProgramPath', 'Invoke-BoundedProcess', 'Add-SweepJobType', 'New-SweepJob', 'Get-SweepJobCount', 'Stop-SweepJob', 'Invoke-SweepRun', 'Invoke-SweepAndReport', 'Get-SweepBound', 'Get-SweepTimeoutText') {
        $isFn = { param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $fn }
        $f = $script:Ast.Find($isFn, $true)
        if (-not $f) { $f = $stages.Find($isFn, $true) }   # t/2076: the helpers the wrappers share
        if (-not $f) { throw "function $fn not found in $script:File or WrapperStages.ps1" }
        . ([scriptblock]::Create($f.Extent.Text))
    }
    function Log([string]$m) { $script:Logged.Add($m) }
    function Get-ScriptNumber([string]$Name) {
        $m = [regex]::Match($script:Ast.Extent.Text, '(?m)^\$script:' + $Name + ' = (\d+)\s*$')
        if (-not $m.Success) { throw "$Name not found" }
        [int]$m.Groups[1].Value
    }
    function New-FakeRunner([string]$Js) {
        $dir = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path (Join-Path $dir 'operations/devops') -Force | Out-Null
        Set-Content -Path (Join-Path $dir 'operations/devops/run-worktree-sweep.mjs') -Value $Js
        $dir
    }
}

AfterAll { Exit-IsolatedLocalAppData }

Describe 'worktree-sweep.ps1 bounds the sweep (t/2986)' {
    BeforeEach {
        $script:Logged = [System.Collections.Generic.List[string]]::new()
        $script:StageTimes = [System.Collections.Generic.List[string]]::new()
    }

    It 'the sweep bound is what is left of the task limit after the time actually spent, less 60 s, and never more than the node budget' {
        $script:NodeBudgetSeconds = Get-ScriptNumber 'NodeBudgetSeconds'; $script:TaskLimitSeconds = Get-ScriptNumber 'TaskLimitSeconds'
        $script:TaskLimitSeconds | Should -Be 1800
        Get-SweepBound 6 | Should -Be 1500
        Get-SweepBound 600 | Should -Be 1140
        { Invoke-SweepAndReport -Dir $TestDrive -TimeoutSeconds (Get-SweepBound 1500) } | Should -Throw '*not starting it*'
    }

    It 't/3544: the ping carries each warning once; the JSON result lines that repeat them are neither sent nor counted' {
        $script:Pings = [System.Collections.Generic.List[string]]::new()
        function Ping([string]$body) { $script:Pings.Add($body) }
        $warn = 'sweep-landed-worktrees: WARN C:/r/.worktrees/a (b) has merged but is not clean'
        $json = '{"ok":true,"mode":"live","warnings":["sweep-landed-worktrees: WARN C:/r/.worktrees/a (b) has merged but is not clean"],"phase":"walk"}'
        Mock Invoke-SweepRun { @{ Out = @($warn, 'run-worktree-sweep: live: 0 removed, 1 WARN, 0 skipped', $json, $json); Code = 0; TimedOut = $false } }
        $budget = $env:SWEEP_BUDGET_SECONDS   # the report function sets it, and the chain tests below inherit the environment
        try { Invoke-SweepAndReport -Dir $TestDrive -TimeoutSeconds 600 | Should -Be 0 } finally { $env:SWEEP_BUDGET_SECONDS = $budget }
        $script:Pings.Count | Should -Be 1
        $script:Pings[0] | Should -Match 'ran with 1 WARN line\(s\)'
        [regex]::Matches($script:Pings[0], 'is not clean').Count | Should -Be 1
    }

    It 'the sweep script stops starting removals before the wrapper bound' {
        $sh = Get-Content -Raw (Join-Path (Split-Path $script:File -Parent | Split-Path -Parent) 'sweep-landed-worktrees.sh')
        [int][regex]::Match($sh, 'SWEEP_BUDGET_SECONDS:-(\d+)').Groups[1].Value | Should -BeLessThan (Get-ScriptNumber 'NodeBudgetSeconds')
    }

    It 'a sweep that overruns is killed, keeps the lines printed so far, and is marked timed out' {
        $dir = New-FakeRunner "console.log('sweep-landed-worktrees: removing /x (x)'); setTimeout(() => {}, 60000);"
        $r = Invoke-SweepRun -Dir $dir -TimeoutSeconds 3
        $r.TimedOut | Should -BeTrue
        $r.Code | Should -Be 124
        @($r.Out) -join "`n" | Should -Match 'removing /x'
        (Get-SweepTimeoutText 3 $r.Out) | Should -Match 'TIMED OUT after 3 s'
        (Get-SweepTimeoutText 3 $r.Out) | Should -Match 'removing /x'
    }

    It 'a sweep that finishes returns its exit code and runs in the worktree it was given' {
        $dir = New-FakeRunner "console.log(process.cwd()); process.exit(1);"
        $r = Invoke-SweepRun -Dir $dir -TimeoutSeconds 60
        $r.TimedOut | Should -BeFalse
        $r.Code | Should -Be 1
        @($r.Out)[0] | Should -BeLike "*$(Split-Path $dir -Leaf)"
    }

    It 'the run body goes through the bounded call' {
        $script:Ast.Extent.Text | Should -Match '\$code = Invoke-SweepAndReport -Dir \$wt -TimeoutSeconds \(Get-SweepBound \$script:PreNodeClock'
        $script:Ast.Extent.Text | Should -Not -Match '& node operations/devops/run-worktree-sweep\.mjs'
    }
}

# The REAL chain: the wrapper's functions -> the real run-worktree-sweep.mjs -> the real sweep-landed-worktrees.sh, in a throwaway repo whose
# origin/main holds those files (so the running-copy check passes for real). Stand-ins: gh (SWEEP_GH), Ping and Log. The removal step is stalled
# by a reference-transaction hook that sleeps while the sweep deletes the removed worktree's branch.
Describe 'a stalled removal in the real chain is killed, and the alert names the worktree (t/2986)' {
    BeforeAll {
        $script:Logged = [System.Collections.Generic.List[string]]::new()
        $script:Pings = [System.Collections.Generic.List[string]]::new()
        function Ping([string]$body) { $script:Pings.Add($body) }
        function Invoke-TestGit { & git @args 2>&1 | Out-Null; if ($LASTEXITCODE -ne 0) { throw "git $args failed" } }
        $src = Join-Path (Split-Path $PSScriptRoot -Parent) 'operations/devops'
        $script:Saved = @{ SWEEP_GH = $env:SWEEP_GH; SWEEP_MIN_AGE_HOURS = $env:SWEEP_MIN_AGE_HOURS; SWEEP_RECENT_MINUTES = $env:SWEEP_RECENT_MINUTES; SWEEP_BUDGET_SECONDS = $env:SWEEP_BUDGET_SECONDS; PATH = $env:PATH }
        if ($IsWindows) { $env:PATH = 'C:\Program Files\Git\bin;' + $env:PATH }
        function New-SweepRepo {
            $base = Join-Path $TestDrive ([guid]::NewGuid().ToString('N').Substring(0, 8))
            $origin = Join-Path $base 'origin.git'; $repo = Join-Path $base 'repo'
            New-Item -ItemType Directory -Path $base | Out-Null
            Invoke-TestGit init -q --bare -b main $origin
            Invoke-TestGit clone -q $origin $repo
            foreach ($kv in @(@('user.email', 't@t'), @('user.name', 't'), @('core.autocrlf', 'false'))) { Invoke-TestGit -C $repo config $kv[0] $kv[1] }
            New-Item -ItemType Directory -Path (Join-Path $repo 'operations/devops') -Force | Out-Null
            foreach ($f in 'run-worktree-sweep.mjs', 'running-copy-current.mjs', 'remote-branch-report.mjs', 'sweep-landed-worktrees.sh', 'worktree-keep.mjs', 'worktree-keep.json', 'worktree-links.mjs', 'sweep-idle-worktrees.mjs', 'worktree-owner-core.mjs') {
                [IO.File]::WriteAllText((Join-Path $repo "operations/devops/$f"), ((Get-Content -Raw (Join-Path $src $f)) -replace "`r`n", "`n"))
            }
            Invoke-TestGit -C $repo add -A
            Invoke-TestGit -C $repo commit -qm base
            Invoke-TestGit -C $repo push -q origin HEAD:main
            $wt = Join-Path $base 'slow'
            Invoke-TestGit -C $repo worktree add -q -b slow $wt
            $head = (& git -C $wt rev-parse HEAD).Trim()
            $gh = Join-Path $base 'gh'
            [IO.File]::WriteAllText($gh, "#!/bin/sh`necho 'MERGED $head'`n")
            $hooks = Join-Path $base 'hooks'; New-Item -ItemType Directory -Path $hooks | Out-Null
            [IO.File]::WriteAllText((Join-Path $hooks 'reference-transaction'), "#!/bin/sh`n[ `"`$1`" = prepared ] && grep -q ' 0\{40\} refs/heads/slow`$' && sleep 45.17`nexit 0`n")
            if (-not $IsWindows) { & chmod +x $gh (Join-Path $hooks 'reference-transaction') }
            Invoke-TestGit -C $repo config core.hooksPath ($hooks -replace '\\', '/')
            $env:SWEEP_GH = $gh -replace '\\', '/'; $env:SWEEP_MIN_AGE_HOURS = '0'; $env:SWEEP_RECENT_MINUTES = '0'
            [pscustomobject]@{ Repo = $repo; Worktree = $wt }
        }
    }
    AfterAll { foreach ($k in $script:Saved.Keys) { [Environment]::SetEnvironmentVariable($k, $script:Saved[$k]) } }
    BeforeEach {
        $script:Logged.Clear(); $script:Pings.Clear()
        $script:StageTimes = [System.Collections.Generic.List[string]]::new()
    }

    It 'with the per-run log <Case>, the timeout ping still names the worktree being removed' -ForEach @(
        @{ Case = 'written'; Block = '' }
        @{ Case = 'impossible to open'; Block = 'open' }
        @{ Case = 'impossible to append to'; Block = 'append' }
    ) {
        $s = New-SweepRepo
        $logDir = Join-Path $s.Repo '.git/worktree-sweep'
        if ($Block -eq 'open') { Set-Content -Path $logDir -Value 'a file where the log folder should be' }
        if ($Block -eq 'append') { New-Item -ItemType Directory -Path (Join-Path $logDir ((Get-Date).ToUniversalTime().ToString('yyyy-MM-dd') + '.log')) -Force | Out-Null }
        # not through Invoke-SweepAndReport's 360 s floor: the same two calls with a test-sized bound
        $run = Invoke-SweepRun -Dir $s.Repo -TimeoutSeconds 20
        $run.TimedOut | Should -BeTrue -Because (@($run.Out) -join ' | ')
        # nothing of the killed run is left: a surviving sh loop would go on removing worktrees
        Start-Sleep -Seconds 1
        $left = if ($IsWindows) { @(Get-CimInstance Win32_Process -Filter "Name = 'sleep.exe' OR Name = 'bash.exe' OR Name = 'sh.exe' OR Name = 'git.exe'" | Where-Object { $_.CommandLine -match ('45\.17|sweep-landed-worktrees|' + (Split-Path (Split-Path $s.Repo) -Leaf)) }) } else { @() }
        @($left | ForEach-Object { '{0} {1}' -f $_.Name, $_.CommandLine }) | Should -BeNullOrEmpty
        (Get-SweepTimeoutText 20 $run.Out) | Should -Match 'removing \S+slow \(slow\)'
        if ($IsWindows) { $run.Termination | Should -Be 'all its processes are confirmed ended' }
        if ($Block) { @($run.Out) -join "`n" | Should -Match 'WARN run-worktree-sweep: could not write the log file' }
        else { Get-Content -Raw (Get-ChildItem $logDir -Filter *.log).FullName | Should -Match 'removing \S+slow \(slow\)' }
    }

    It 'when the sweep cannot be put in a job object it does not run at all' -Skip:(-not $IsWindows) {
        $s = New-SweepRepo
        Mock New-SweepJob { @{ Handle = [IntPtr]::Zero; Problem = 'injected assignment failure' } }
        { Invoke-SweepRun -Dir $s.Repo -TimeoutSeconds 20 } | Should -Throw '*NOT started*injected assignment failure*'
        Start-Sleep -Seconds 2
        Test-Path (Join-Path $s.Worktree '.git') | Should -BeTrue
        Test-Path (Join-Path $s.Repo '.git/worktree-sweep') | Should -BeFalse
    }

    It 'when termination cannot be confirmed the ping says processes may still be running, and keeps the removing line though the pipes stay open' -Skip:(-not $IsWindows) {
        # the middle node exits at once, so the grandchild's parent chain is broken (as with Git sh forks): Kill($true) cannot reach it and it holds stdout
        $dir = New-FakeRunner @'
const { spawn } = require('node:child_process');
process.stdin.once('data', () => {
  console.log('sweep-landed-worktrees: removing /x/slow (slow)');
  spawn(process.execPath, ['-e', "require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 46170)'], { stdio: 'inherit', detached: true }).unref()"], { stdio: 'inherit' });
  setTimeout(() => {}, 60000);
});
'@.Replace("require('node:child_process')", "process.getBuiltinModule('node:child_process')")
        Mock Stop-SweepJob { @{ Confirmed = $false; Text = 'PROCESSES MAY STILL BE RUNNING AND REMOVING: injected' } }
        $run = Invoke-SweepRun -Dir $dir -TimeoutSeconds 5
        $run.TimedOut | Should -BeTrue
        @($run.Out) -join "`n" | Should -Match 'removing /x/slow'
        $text = Get-SweepTimeoutText 5 $run.Out $run.Termination
        $text | Should -Match 'MAY STILL BE RUNNING'
        $text | Should -Not -Match 'confirmed ended'
        $text | Should -Match 'removing /x/slow'
        # closing the job handle still ends the escaped process (kill on job close)
        Start-Sleep -Seconds 1
        @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -match '46170' }) | Should -BeNullOrEmpty
    }

    It 'with the wrapper log unwritable <Case>, the real run still reaches the timeout ping and it names the worktree' -ForEach @(
        @{ Case = 'after start'; BothLogs = $false }
        @{ Case = 'and the per-run log too'; BothLogs = $true }
    ) {
        $s = New-SweepRepo
        if ($BothLogs) { Set-Content -Path (Join-Path $s.Repo '.git/worktree-sweep') -Value 'a file where the log folder should be' }
        # the wrapper's REAL Log, pointed at a directory: every append fails
        $script:log = $log = $TestDrive   # the wrapper's Log reads its script-scope log path
        $script:LogError = $null
        $f = $script:Ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Log' }, $true)
        . ([scriptblock]::Create($f.Extent.Text))
        $script:realRun = (Get-Command Invoke-SweepRun).ScriptBlock
        Mock Invoke-SweepRun { & $script:realRun -Dir $Dir -TimeoutSeconds 20 }
        # 900: a sweep budget of 600 s, so the removal is not deferred
        Invoke-SweepAndReport -Dir $s.Repo -TimeoutSeconds 900 | Should -Be 1
        $script:LogError | Should -Not -BeNullOrEmpty
        $script:Pings.Count | Should -Be 1
        $script:Pings[0] | Should -Match 'Last removal started: "sweep-landed-worktrees: removing \S+slow \(slow\)"'
    }

    It 'the REAL Log, report and Ping: a wrapper log that fails after a good start still sends an RPC naming the worktree and the log failure <Case>' -ForEach @(
        @{ Case = '(per-run log fine)'; BothLogs = $false; Delivered = $true }
        @{ Case = '(both logs unavailable)'; BothLogs = $true; Delivered = $true }
        @{ Case = '(and delivery fails: it is surfaced)'; BothLogs = $true; Delivered = $false }
    ) {
        $s = New-SweepRepo
        if ($BothLogs) { Set-Content -Path (Join-Path $s.Repo '.git/worktree-sweep') -Value 'a file where the log folder should be' }
        foreach ($n in 'Log', 'Test-PingConfirmed', 'Ping', 'Get-SweepExitCode') {
            $f = $script:Ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true)
            . ([scriptblock]::Create($f.Extent.Text))
        }
        $sender = 'sender-id'; $lead = 'lead-id'
        $script:LogError = $null; $script:PingFailed = $false
        $script:log = $log = Join-Path $TestDrive ([guid]::NewGuid().ToString('N') + '.log')
        Log 'a good start'
        $script:LogError | Should -BeNullOrEmpty
        $script:goodText = $null; $script:wrapperLog = $log
        $script:realRun = (Get-Command Invoke-SweepRun).ScriptBlock
        # the log goes bad only now, after the start: its path becomes a directory
        Mock Invoke-SweepRun {
            $script:goodText = Get-Content -Raw $script:wrapperLog
            Remove-Item $script:wrapperLog; $null = New-Item -ItemType Directory -Path $script:wrapperLog
            & $script:realRun -Dir $Dir -TimeoutSeconds 20
        }
        $script:Sent = [System.Collections.Generic.List[string]]::new()
        $script:Deliver = $Delivered
        Mock Invoke-RestMethod {
            $script:Sent.Add($Body)
            if (-not $script:Deliver) { throw 'injected: the daemon is not listening' }
            [pscustomobject]@{ result = [pscustomobject]@{ structuredContent = [pscustomobject]@{ result = [pscustomobject]@{ stdout = '{"ping":"p/1#1","delivery":{"accepted":true}}'; code = 0 } } } }
        }
        $err = [IO.StringWriter]::new(); $was = [Console]::Error; [Console]::SetError($err)
        try { $code = Invoke-SweepAndReport -Dir $s.Repo -TimeoutSeconds 900 } finally { [Console]::SetError($was) }
        $code | Should -Be 1
        $script:goodText | Should -Match 'a good start'
        $script:LogError | Should -Not -BeNullOrEmpty
        $script:Sent.Count | Should -Be 1
        $call = ($script:Sent[0] | ConvertFrom-Json)
        $call.params.arguments.app | Should -Be 'chat'
        $msg = $call.params.arguments.args[0] | ConvertFrom-Json
        $msg.to | Should -Be 'lead-id'
        $msg.body | Should -Match 'TIMED OUT'
        $msg.body | Should -Match 'Last removal started: "sweep-landed-worktrees: removing \S+slow \(slow\)"'
        $msg.body | Should -Match 'The wrapper log could not be written'
        $script:PingFailed | Should -Be (-not $Delivered)
        if (-not $Delivered) {
            $err.ToString() | Should -Match 'ping failed: injected'
            Get-SweepExitCode 0 | Should -Be 3
        } else { Get-SweepExitCode 0 | Should -Be 0 }
    }

    It 'the wrapper-error route sends the real Ping, with an unwritable log, and surfaces a failed delivery' {
        foreach ($n in 'Log', 'Test-PingConfirmed', 'Ping', 'Send-SweepError', 'Get-SweepExitCode') {
            $f = $script:Ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true)
            . ([scriptblock]::Create($f.Extent.Text))
        }
        $sender = 'sender-id'; $lead = 'lead-id'; $script:log = $log = $TestDrive
        $script:LogError = $null; $script:PingFailed = $false
        $script:Sent = [System.Collections.Generic.List[string]]::new()
        Mock Invoke-RestMethod { $script:Sent.Add($Body); throw 'injected: refused' }
        $err = [IO.StringWriter]::new(); $was = [Console]::Error; [Console]::SetError($err)
        try { Send-SweepError 'injected wrapper failure' } finally { [Console]::SetError($was) }
        $body = (($script:Sent[0] | ConvertFrom-Json).params.arguments.args[0] | ConvertFrom-Json).body
        $body | Should -Match 'wrapper error: injected wrapper failure'
        $body | Should -Match 'The wrapper log could not be written'
        $script:PingFailed | Should -BeTrue
        $err.ToString() | Should -Match 'ping failed: injected: refused'
        # the script's catch is this function, then exit 1
        $script:Ast.Extent.Text | Should -Match '(?s)\} catch \{\s+Send-SweepError \$_\.Exception\.Message\s+exit 1\s+\}'
        $script:Ast.Extent.Text | Should -Match 'exit \(Get-SweepExitCode \$code\)'
    }

    It 'the real Ping treats <Case> as delivered = <Ok>, with the wrapper log <LogState>' -ForEach @(
        @(
            @{ Case = 'a valid reference'; Ok = $true; Json = '{"result":{"structuredContent":{"result":{"stdout":"{\"delivery\":{\"accepted\":true},\"ping\":\"p/233#1\"}","code":0}}}}' }
            @{ Case = 'a null reference'; Ok = $false; Json = '{"result":{"structuredContent":{"result":{"stdout":"{\"delivery\":{\"accepted\":true},\"ping\":null}","code":0}}}}' }
            @{ Case = 'no reference'; Ok = $false; Json = '{"result":{"structuredContent":{"result":{"stdout":"{\"conversation\":\"p/233\"}","code":0}}}}' }
            @{ Case = 'a malformed reference'; Ok = $false; Json = '{"result":{"structuredContent":{"result":{"stdout":"{\"delivery\":{\"accepted\":true},\"ping\":\"yes\"}","code":0}}}}' }
            @{ Case = 'output that is not JSON'; Ok = $false; Json = '{"result":{"structuredContent":{"result":{"stdout":"\"ping\" p/1#1","code":0}}}}' }
            @{ Case = 'an app refusal'; Ok = $false; Json = '{"result":{"structuredContent":{"result":{"stdout":"{\"error\":{\"code\":\"x\"},\"delivery\":{\"accepted\":true},\"ping\":\"p/1#1\"}","code":0}}}}' }
            @{ Case = 'a non-zero app exit'; Ok = $false; Json = '{"result":{"structuredContent":{"result":{"stdout":"{\"delivery\":{\"accepted\":true},\"ping\":\"p/1#1\"}","code":1}}}}' }
            @{ Case = 'an MCP tool error'; Ok = $false; Json = '{"result":{"isError":true,"structuredContent":{"result":{"stdout":"{\"delivery\":{\"accepted\":true},\"ping\":\"p/1#1\"}","code":0}}}}' }
            @{ Case = 'a failed delivery'; Ok = $false; Json = '{"result":{"structuredContent":{"result":{"stdout":"{\"ping\":\"p/1#1\",\"delivery\":{\"failed\":{\"code\":\"x\"}}}","code":0}}}}' }
            @{ Case = 'an unknown delivery'; Ok = $false; Json = '{"result":{"structuredContent":{"result":{"stdout":"{\"ping\":\"p/1#1\",\"delivery\":null}","code":0}}}}' }
            @{ Case = 'no delivery field'; Ok = $false; Json = '{"result":{"structuredContent":{"result":{"stdout":"{\"ping\":\"p/1#1\"}","code":0}}}}' }
            @{ Case = 'delivery not accepted'; Ok = $false; Json = '{"result":{"structuredContent":{"result":{"stdout":"{\"ping\":\"p/1#1\",\"delivery\":{\"accepted\":false}}","code":0}}}}' }
            @{ Case = 'no app exit'; Ok = $false; Json = '{"result":{"structuredContent":{"result":{"stdout":"{\"ping\":\"p/1#1\",\"delivery\":{\"accepted\":true}}"}}}}' }
            @{ Case = 'an RPC error'; Ok = $false; Json = '{"error":{"code":-32000,"message":"no"}}' }
        ) | ForEach-Object { $c = $_; @{ Case = $c.Case; Ok = $c.Ok; Json = $c.Json; LogState = 'writable' }; @{ Case = $c.Case; Ok = $c.Ok; Json = $c.Json; LogState = 'unwritable' } }
    ) {
        foreach ($n in 'Log', 'Test-PingConfirmed', 'Ping', 'Get-SweepExitCode') {
            $f = $script:Ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true)
            . ([scriptblock]::Create($f.Extent.Text))
        }
        $sender = 'sender-id'; $lead = 'lead-id'
        $script:log = $log = if ($LogState -eq 'unwritable') { $TestDrive } else { Join-Path $TestDrive ([guid]::NewGuid().ToString('N') + '.log') }
        $script:LogError = $null; $script:PingFailed = $false
        $script:Json = $Json
        Mock Invoke-RestMethod { $script:Json | ConvertFrom-Json }
        $err = [IO.StringWriter]::new(); $was = [Console]::Error; [Console]::SetError($err)
        try { Ping 'body' } finally { [Console]::SetError($was) }
        $script:PingFailed | Should -Be (-not $Ok)
        Get-SweepExitCode 0 | Should -Be $(if ($Ok) { 0 } else { 3 })
        $said = if ($LogState -eq 'unwritable') { $err.ToString() } else { Get-Content -Raw $log }
        $said | Should -Match $(if ($Ok) { 'pinged: ' } else { 'WARN: ping not confirmed: ' })
    }

    It 'the last removal is named even when many later lines push it out of the tail, and an unknown one is said to be unknown' {
        $out = @('sweep-landed-worktrees: removing /x/first (first)', 'sweep-landed-worktrees: removing /x/last (last)') + @(1..40 | ForEach-Object { "stderr noise $_" })
        (Get-SweepTimeoutText 9 $out 'x') | Should -Match 'Last removal started: "sweep-landed-worktrees: removing /x/last \(last\)"'
        (Get-SweepTimeoutText 9 @('nothing') 'x') | Should -Match 'is UNKNOWN'
    }

    It 'a genuine termination and query failure is reported as not confirmed' -Skip:(-not $IsWindows) {
        Add-SweepJobType
        $r = Stop-SweepJob ([IntPtr]::new(0x7FFFFFF0))
        $r.Confirmed | Should -BeFalse
        $r.Text | Should -Match 'MAY STILL BE RUNNING.*count could not be read.*TerminateJobObject failed, Win32 error \d+'
    }

    It 'Invoke-SweepAndReport sends the timeout ping and returns 1' {
        $s = New-SweepRepo
        Mock Invoke-SweepRun { [pscustomobject]@{ Out = @('sweep-landed-worktrees: removing /x/slow (slow)'); Code = 124; TimedOut = $true } }
        Invoke-SweepAndReport -Dir $s.Repo -TimeoutSeconds 600 | Should -Be 1
        $script:Pings.Count | Should -Be 1
        $script:Pings[0] | Should -Match 'TIMED OUT after 600 s'
        $script:Pings[0] | Should -Match 'removing /x/slow'
        $env:SWEEP_BUDGET_SECONDS | Should -Be '300'
    }
}
