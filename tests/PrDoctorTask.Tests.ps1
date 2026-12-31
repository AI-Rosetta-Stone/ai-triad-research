# t/1499: the PR doctor's scheduled wrapper (operations/devops/scheduled/pr-doctor.ps1) and its watchdog (pr-doctor-watchdog.ps1).
# Everything is a stub: a temp repo whose origin/main holds a stub pr-doctor-sweep.mjs (exit code and output from env, and it echoes its argv), temp files,
# and a local HttpListener standing in for the chat daemon. No live gh, no real ledger or log, no real checkout, no task is registered.
# Run: Invoke-Pester -Path tests/PrDoctorTask.Tests.ps1   (needs git, node and pwsh on PATH)

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    Enter-IsolatedLocalAppData   # t/2956: wrapper start markers must not reach the real logs
    $script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $script:Wrapper = Join-Path $script:Root 'operations/devops/scheduled/pr-doctor.ps1'
    $script:Stages = Join-Path $script:Root 'operations/devops/scheduled/WrapperStages.ps1'
    $script:Watchdog = Join-Path $script:Root 'operations/devops/scheduled/pr-doctor-watchdog.ps1'
    $script:Lead = 'cad2074a-520d-414b-a665-d505a9d24de5'
    function script:Invoke-Git { param([string]$C, [string[]]$A) $o = & git -C $C -c user.email=t@e.invalid -c user.name=t -c core.autocrlf=false @A 2>&1; if ($LASTEXITCODE -ne 0) { throw "git $($A -join ' ') failed: $o" }; $o }
    function script:New-Fixture {
        $base = Join-Path ([IO.Path]::GetTempPath()) ('t1499-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        $origin = Join-Path $base 'origin.git'; $repo = Join-Path $base 'repo'
        New-Item -ItemType Directory -Path $base | Out-Null
        & git init -q --bare -b main $origin
        & git init -q -b main $repo
        $dir = Join-Path $repo 'operations/devops'
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        # The stub of pr-doctor-sweep.mjs: echoes its arguments, prints STUB_OUT, exits with STUB_EXIT.
        Set-Content -LiteralPath (Join-Path $dir 'pr-doctor-sweep.mjs') -Value "console.log('ARGS ' + process.argv.slice(2).join(' ')); if (process.env.STUB_OUT) console.log(process.env.STUB_OUT); process.exit(Number(process.env.STUB_EXIT || 0));"
        Invoke-Git $repo @('add', '-A'); Invoke-Git $repo @('commit', '-q', '-m', 'base')
        Invoke-Git $repo @('remote', 'add', 'origin', $origin); Invoke-Git $repo @('push', '-q', 'origin', 'main'); Invoke-Git $repo @('fetch', '-q', 'origin')
        [pscustomobject]@{ Base = $base; Repo = $repo; State = (Join-Path $base 'alert-state.json'); Wlog = (Join-Path $base 'wrapper.log'); Log = (Join-Path $base 'pr-doctor.log'); Last = (Join-Path $base 'last-run.json'); Ledger = (Join-Path $base 'ledger.json') }
    }
    function script:Start-ChatStub($Reply = $true) {
        $bag = [System.Collections.Concurrent.ConcurrentBag[string]]::new()
        for ($try = 0; $try -lt 20; $try++) {
            $port = Get-Random -Minimum 20000 -Maximum 40000
            $l = [System.Net.HttpListener]::new(); $l.Prefixes.Add("http://127.0.0.1:$port/api/mcp/")
            try { $l.Start(); break } catch { $l.Close(); $l = $null }
        }
        if (-not $l) { throw 'could not open a local listener' }
        $job = Start-ThreadJob -ScriptBlock {
            param($l, $bag, $reply)
            while ($l.IsListening) {
                try { $ctx = $l.GetContext() } catch { break }
                $body = (New-Object IO.StreamReader($ctx.Request.InputStream)).ReadToEnd()
                $bag.Add($body)
                $stdout = if ($reply -is [bool]) { if ($reply) { '{"ping":"p/1#1","conversation":"p/1","created":true}' } else { 'refused' } } else { [string]$reply }
                $resp = @{ result = @{ structuredContent = @{ result = @{ stdout = $stdout } } } } | ConvertTo-Json -Depth 6 -Compress
                $bytes = [Text.Encoding]::UTF8.GetBytes($resp)
                $ctx.Response.ContentType = 'application/json'; $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length); $ctx.Response.Close()
            }
        } -ArgumentList $l, $bag, $Reply
        [pscustomobject]@{ Listener = $l; Job = $job; Bag = $bag; Uri = "http://127.0.0.1:$port/api/mcp/" }
    }
    function script:Stop-ChatStub($S) { try { $S.Listener.Stop(); $S.Listener.Close() } catch { }; Wait-Job $S.Job -Timeout 5 | Out-Null; Remove-Job $S.Job -Force -ErrorAction SilentlyContinue }
    function script:Get-Pings($S) {
        @($S.Bag.ToArray() | ForEach-Object {
            $rpc = $_ | ConvertFrom-Json
            $a = $rpc.params.arguments.args[0] | ConvertFrom-Json
            [pscustomobject]@{ To = $a.to; Body = $a.body; Sender = $a.sender }
        })
    }
    function script:Invoke-Doctor($F, $S, [int]$NodeExit = 0, [string]$NodeOut = '', [string[]]$Extra = @()) {
        $env:STUB_EXIT = "$NodeExit"; $env:STUB_OUT = $NodeOut
        try {
            $out = & pwsh -NoProfile -NonInteractive -File $script:Wrapper -Repo $F.Repo -WorktreeName 'pr-doctor' -LedgerPath $F.Ledger -LogPath $F.Log -WrapperLogPath $F.Wlog -StatePath $F.State -LastRunPath $F.Last -ChatUri $S.Uri @Extra 2>&1 | Out-String
        } finally { Remove-Item Env:STUB_EXIT, Env:STUB_OUT -ErrorAction SilentlyContinue }
        [pscustomobject]@{ Exit = $LASTEXITCODE; Out = $out; Log = $(if (Test-Path $F.Wlog) { Get-Content -Raw $F.Wlog } else { '' }) }
    }
    function script:Invoke-Watchdog($F, $S, [string]$StatePath, [string]$WLog) {
        $out = & pwsh -NoProfile -NonInteractive -File $script:Watchdog -LogPath $F.Log -LastRunPath $F.Last -StatePath $StatePath -WatchdogLogPath $WLog -ChatUri $S.Uri 2>&1 | Out-String
        [pscustomobject]@{ Exit = $LASTEXITCODE; Out = $out }
    }
    # A doctor log whose last line is `Minutes` old, in the sweep's own summary format, and a last-run record.
    function script:Set-DoctorState($F, [double]$Minutes, [int]$Exit = 0) {
        $t = (Get-Date).ToUniversalTime().AddMinutes(-$Minutes).ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
        Set-Content -LiteralPath $F.Log -Value "$t mode=dry-run scanned=3 classes=none wanted=0 taken=0 errors=0 calls=20"
        @{ at = (Get-Date).ToUniversalTime().ToString('o'); exit = $Exit } | ConvertTo-Json -Compress | Set-Content -LiteralPath $F.Last
    }
}

AfterAll { Exit-IsolatedLocalAppData }

Describe 'pr-doctor.ps1 on the lean tools clone (t/2386)' {
    BeforeEach { $script:F = New-Fixture; $script:S = Start-ChatStub; $script:LocalApp = Join-Path $script:F.Base 'localappdata'; New-Item -ItemType Directory -Path (Join-Path $script:LocalApp 'aitriad') -Force | Out-Null }
    AfterEach { Stop-ChatStub $script:S; Remove-Item -LiteralPath $script:F.Base -Recurse -Force -ErrorAction SilentlyContinue }

    It 'a whole tick from the clone path runs: the missing clone is re-cloned ONCE with a WARN (the log sink must not collide with the wrapper $log), the worktree comes from the CLONE under tools\<name>, the sweep runs, exit 0' {
        $old = $env:LOCALAPPDATA; $env:LOCALAPPDATA = $script:LocalApp
        try { $r = Invoke-Doctor $script:F $script:S 0 'summary line' @('-ForceToolsClone') } finally { $env:LOCALAPPDATA = $old }
        $r.Exit | Should -Be 0 -Because ($r.Out + $r.Log)
        $r.Log | Should -Not -Match 'Cannot evaluate parameter'
        $r.Log | Should -Match 'WARN: the tools clone is not usable \(missing: .*re-cloning it ONCE'
        $r.Log | Should -Match 'tools clone: made '
        Test-Path (Join-Path $script:LocalApp 'aitriad/tools-clone/.git') | Should -BeTrue
        Test-Path (Join-Path $script:LocalApp 'aitriad/tools/pr-doctor/.git') | Should -BeTrue
        Test-Path (Join-Path $script:F.Repo '.worktrees/pr-doctor') | Should -BeFalse -Because 'the shared checkout hosts nothing any more'
        $r.Log | Should -Match 'node exit 0'
    }
    It 'the second tick finds a usable clone: no heal WARN, no second clone' {
        $old = $env:LOCALAPPDATA; $env:LOCALAPPDATA = $script:LocalApp
        try { $null = Invoke-Doctor $script:F $script:S 0 'one' @('-ForceToolsClone'); Remove-Item -LiteralPath $script:F.Wlog -Force; $r = Invoke-Doctor $script:F $script:S 0 'two' @('-ForceToolsClone') } finally { $env:LOCALAPPDATA = $old }
        $r.Exit | Should -Be 0 -Because ($r.Out + $r.Log)
        $r.Log | Should -Not -Match 'tools clone is not usable'; $r.Log | Should -Not -Match 'tools clone: made '
    }
}

Describe 'no ToolsClone function takes a parameter that a wrapper variable can collide with (t/2386, dynamic scoping)' {
    It 'ToolsClone.ps1 has no $Log parameter or use, and no wrapper passes -Log to a ToolsClone function (the 04:10Z doctor tick of 12-17: a callee $Log hid the wrapper $log file path)' {
        $dir = Join-Path $PSScriptRoot '../operations/devops/scheduled'
        $code = (Get-Content -LiteralPath (Join-Path $dir 'ToolsClone.ps1')) | Where-Object { $_ -notmatch '^\s*#' }   # comments may name the pitfall
        ($code -join "`n") -replace '\$LogSink', '' | Should -Not -Match '\$Log\b'
        foreach ($w in 'pr-doctor', 'stuck-pr-ping', 'pr-budget-report') {
            $t = Get-Content -LiteralPath (Join-Path $dir "$w.ps1") -Raw
            foreach ($line in ($t -split "`r?`n" | Where-Object { $_ -match 'Initialize-ToolsClone|Get-ToolsCloneUrl' })) { $line | Should -Not -Match '\s-Log\s' -Because "$w.ps1 : $line" }
        }
    }
    It 'durable (Lead p/233#1704): each wrapper Log function reads $script:log (lexical), and NO parameter of any function in ToolsClone.ps1 shares a name (case-insensitive) with a script-level variable or parameter of any wrapper, whatever the names are today' {
        $dir = Join-Path $PSScriptRoot '../operations/devops/scheduled'
        function Get-Ast([string]$file) { $t = $null; $e = $null; [System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$t, [ref]$e) }
        $toolsAst = Get-Ast (Join-Path $dir 'ToolsClone.ps1')
        $toolsParams = @($toolsAst.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true) | ForEach-Object { if ($_.Parameters) { $_.Parameters } elseif ($_.Body.ParamBlock) { $_.Body.ParamBlock.Parameters } } | ForEach-Object { $_.Name.VariablePath.UserPath })
        $toolsParams.Count | Should -BeGreaterThan 8 -Because 'the scan must see the parameters'
        foreach ($w in 'pr-doctor', 'stuck-pr-ping', 'pr-budget-report') {
            $ast = Get-Ast (Join-Path $dir "$w.ps1")
            $scriptLevel = @(); if ($ast.ParamBlock) { $scriptLevel += $ast.ParamBlock.Parameters | ForEach-Object { $_.Name.VariablePath.UserPath } }
            $scriptLevel += $ast.EndBlock.Statements | Where-Object { $_ -is [System.Management.Automation.Language.AssignmentStatementAst] -and $_.Left -is [System.Management.Automation.Language.VariableExpressionAst] } | ForEach-Object { $_.Left.VariablePath.UserPath }
            $scriptLevel | Should -Contain 'log' -Because "$w.ps1 must still have a script-level log variable (the scan sees the assignments)"
            $clash = @($toolsParams | Where-Object { $n = $_; $scriptLevel | Where-Object { $_ -ieq $n } })
            $clash | Should -BeNullOrEmpty -Because "$w.ps1 and ToolsClone.ps1 share the name(s): $($clash -join ', ')"
            $logFn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Log' }, $true)
            $logFn.Body.Extent.Text | Should -Match '\$script:log\b' -Because "$w.ps1 Log must read the file path lexically"
        }
    }
    It 'the same shape as the wrappers, with a fake git: a function whose log sink is passed in works when the caller has its own $log file path' {
        . (Join-Path $PSScriptRoot '../operations/devops/scheduled/ToolsClone.ps1')
        $l = Join-Path ([IO.Path]::GetTempPath()) ('t2386-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.log')
        $log = $l
        function Log([string]$m) { Add-Content -Path $log -Value $m }
        $p = [pscustomobject]@{ Root = (Split-Path $l); Clone = (Join-Path (Split-Path $l) 'nonexistent-clone'); ToolsDir = (Join-Path (Split-Path $l) 'tools'); Worktree = 'w'; LockFile = (Join-Path (Split-Path $l) 'x.lock') }
        try {
            Initialize-ToolsClone -Paths $p -Url 'u' -Git { param($d, $a) [pscustomobject]@{ Out = @(); Code = 0 } } -LogSink { param($m) Log $m } -WhatIf | Should -Be 'would-clone'
            (Get-Content -LiteralPath $l -Raw) | Should -Match 'would clone'
        } finally { Remove-Item $l -ErrorAction SilentlyContinue }
    }
}

Describe 'pr-doctor.ps1 (t/1499)' {
    BeforeEach { $script:F = New-Fixture; $script:S = Start-ChatStub }
    AfterEach { Stop-ChatStub $script:S; Remove-Item -LiteralPath $script:F.Base -Recurse -Force -ErrorAction SilentlyContinue }

    It 'runs in a real worktree it creates, defaults to a DRY RUN (no --send-pings, no --act-classes, no --init-ledger), records the last run and pings no one' {
        $r = Invoke-Doctor $script:F $script:S 0 'summary line'
        $r.Exit | Should -Be 0 -Because $r.Out
        Test-Path (Join-Path $script:F.Repo '.worktrees/pr-doctor/.git') | Should -BeTrue
        $r.Log | Should -Match 'sweep: ARGS --ledger=.* --log='
        $r.Log | Should -Not -Match '--send-pings|--act-classes|--init-ledger|--chase-stalled'
        $r.Log | Should -Match 'node exit 0'
        (Get-Content -Raw $script:F.Last | ConvertFrom-Json).exit | Should -Be 0
        (Get-Pings $script:S).Count | Should -Be 0
        (Invoke-Git $script:F.Repo @('rev-parse', '--abbrev-ref', 'HEAD')) | Should -Be 'main' -Because 'the shared checkout was not touched'
    }

    It 'going live is a change of the command line: -SendPings, -ActClasses and -InitLedger reach the sweep as its own flags, and nothing else does' {
        $r = Invoke-Doctor $script:F $script:S 0 '' @('-SendPings', '-ActClasses', 'enqueue,rerun', '-InitLedger')
        $r.Exit | Should -Be 0 -Because $r.Out
        $r.Log | Should -Match '--send-pings'
        $r.Log | Should -Match '--act-classes=enqueue,rerun'
        $r.Log | Should -Match '--init-ledger'
    }

    It 't/2999: the stalled-review chase is off unless asked: -SendPings alone does not pass --chase-stalled, -ChaseStalled does' {
        $off = Invoke-Doctor $script:F $script:S 0 '' @('-SendPings')
        $off.Log | Should -Match '--send-pings'
        $off.Log | Should -Not -Match '--chase-stalled'
        $on = Invoke-Doctor $script:F $script:S 0 '' @('-SendPings', '-ChaseStalled')
        (($on.Log -split "`n" | Select-String -SimpleMatch '--send-pings' | Select-Object -Last 1).ToString()) | Should -Match '--chase-stalled'
    }

    It 't/1927: -DailyCap N reaches the sweep as --max-actions-per-day=N; without it the flag is NOT passed (the sweep default applies)' {
        $r = Invoke-Doctor $script:F $script:S 0 '' @('-DailyCap', '60')
        $r.Exit | Should -Be 0 -Because $r.Out
        $r.Log | Should -Match '--max-actions-per-day=60\s'
        $r2 = Invoke-Doctor $script:F $script:S 0 ''
        $r2.Exit | Should -Be 0 -Because $r2.Out
        $lastArgs = @($r2.Log -split "`n" | Where-Object { $_ -match 'sweep: ARGS' })[-1]   # the wrapper log is appended across runs
        $lastArgs | Should -Not -BeNullOrEmpty
        $lastArgs | Should -Not -Match 'max-actions-per-day'
    }

    It 't/1927: the range is pinned at BOTH ends: -DailyCap 1 and -DailyCap 100 are accepted and reach the sweep unchanged' {
        foreach ($ok in @('1', '100')) {
            $r = Invoke-Doctor $script:F $script:S 0 '' @('-DailyCap', $ok)
            $r.Exit | Should -Be 0 -Because "cap '$ok' is inside 1 to 100: $($r.Out)"
            $lastArgs = @($r.Log -split "`n" | Where-Object { $_ -match 'sweep: ARGS' })[-1]
            $lastArgs | Should -Match "--max-actions-per-day=$ok(\s|$)"
        }
    }

    It 't/1927: an invalid -DailyCap (0, 101, -5, 1e3, 0x10, a word, a fraction) is refused BEFORE anything runs: non-zero exit, the reason named, the sweep never started, no default substituted' {
        foreach ($bad in @('0', '101', '-5', '1e3', '0x10', 'unlimited', '2.5', '1000000')) {
            $r = Invoke-Doctor $script:F $script:S 0 '' @('-DailyCap', $bad)
            $r.Exit | Should -Not -Be 0 -Because "cap '$bad' must be refused"
            # pwsh wraps the error text at the console width and prefixes continuation lines with '|'; fold that before matching
            (($r.Out | Out-String) -replace '\s*\r?\n\s*\|?\s*', ' ') | Should -Match 'DailyCap must be a whole number from 1 to 100' -Because "cap '$bad'"
            $r.Log | Should -Not -Match 'sweep: ARGS' -Because "cap '$bad' must not reach the sweep"
        }
    }

    It 'a non-zero node exit pings the DevOps Lead ONCE per state; a repeat is silent; a clean run clears it so the same fault can alert again' {
        $r = Invoke-Doctor $script:F $script:S 1 'WARN: #6300 facts-failed (runs: boom)'
        $r.Exit | Should -Be 1
        $p = Get-Pings $script:S
        $p.Count | Should -Be 1
        $p[0].To | Should -Be $script:Lead
        $p[0].Body | Should -Match 'exited 1'
        $p[0].Body | Should -Match 'facts-failed'
        (Get-Content -Raw $script:F.Last | ConvertFrom-Json).exit | Should -Be 1
        Invoke-Doctor $script:F $script:S 1 'WARN: #6300 facts-failed (runs: boom)' | Out-Null
        (Get-Pings $script:S).Count | Should -Be 1 -Because 'the same state'
        Invoke-Doctor $script:F $script:S 3 'WARN: another problem' | Out-Null
        (Get-Pings $script:S).Count | Should -Be 2 -Because 'a different state'
        (Invoke-Doctor $script:F $script:S 0 'ok').Exit | Should -Be 0
        Test-Path $script:F.State | Should -BeFalse
        Invoke-Doctor $script:F $script:S 3 'WARN: another problem' | Out-Null
        (Get-Pings $script:S).Count | Should -Be 3
    }

    It 'a clean exit 0 pings no one' {
        (Invoke-Doctor $script:F $script:S 0 'WARN: skip #1 is a hold').Exit | Should -Be 0
        (Get-Pings $script:S).Count | Should -Be 0
    }

    It 'the worktree guard refuses a plain dir with an EMPTY .git under .worktrees/ (exit 1, not a worktree), the shared repo is untouched, and the failure reaches the Lead' {
        $plain = Join-Path $script:F.Repo '.worktrees/pr-doctor'
        New-Item -ItemType Directory -Path (Join-Path $plain '.git') -Force | Out-Null
        $reflog = Join-Path $script:F.Repo '.git/logs/HEAD'
        $before = @(Get-Content -LiteralPath $reflog -ErrorAction SilentlyContinue).Count
        $r = Invoke-Doctor $script:F $script:S 0 'ok'
        $r.Exit | Should -Be 1
        $r.Log | Should -Match 'not a worktree'
        @(Get-Content -LiteralPath $reflog -ErrorAction SilentlyContinue).Count | Should -Be $before
        (Invoke-Git $script:F.Repo @('rev-parse', '--abbrev-ref', 'HEAD')) | Should -Be 'main'
        $p = Get-Pings $script:S
        $p.Count | Should -Be 1
        $p[0].Body | Should -Match 'wrapper ERROR'
        $r.Log | Should -Not -Match 'sweep: ARGS' -Because 'the sweep never ran'
    }

    It 'with no reviewer-App token available it still runs (WARN naming the fallback), and the ping is not recorded when the chat does not confirm it (retried next run)' {
        $r = Invoke-Doctor $script:F $script:S 0 'ok'
        $r.Log | Should -Match 'WARN: the reviewer-App token could not be used'
        $r.Exit | Should -Be 0
        Stop-ChatStub $script:S
        $script:S = Start-ChatStub $false
        Invoke-Doctor $script:F $script:S 1 'WARN: x' | Out-Null
        Test-Path $script:F.State | Should -BeFalse -Because 'an unconfirmed ping is not recorded'
        Stop-ChatStub $script:S
        $script:S = Start-ChatStub $true
        Invoke-Doctor $script:F $script:S 1 'WARN: x' | Out-Null
        (Get-Pings $script:S).Count | Should -Be 1
        Test-Path $script:F.State | Should -BeTrue
    }
}

Describe 'pr-doctor-watchdog.ps1 (t/1499)' {
    BeforeEach { $script:F = New-Fixture; $script:S = Start-ChatStub; $script:WState = Join-Path $script:F.Base 'wd-state.json'; $script:WLog = Join-Path $script:F.Base 'wd.log' }
    AfterEach { Stop-ChatStub $script:S; Remove-Item -LiteralPath $script:F.Base -Recurse -Force -ErrorAction SilentlyContinue }

    It 'fires at 2 h 10 min and not at 1 h 50 min' {
        Set-DoctorState $script:F 110
        (Invoke-Watchdog $script:F $script:S $script:WState $script:WLog).Exit | Should -Be 0
        (Get-Pings $script:S).Count | Should -Be 0 -Because '1 h 50 min is inside the 2 h limit'
        Set-DoctorState $script:F 130
        $r = Invoke-Watchdog $script:F $script:S $script:WState $script:WLog
        $r.Exit | Should -Be 0 -Because $r.Out
        $p = Get-Pings $script:S
        $p.Count | Should -Be 1
        $p[0].To | Should -Be $script:Lead
        $p[0].Body | Should -Match 'log-stale'
    }

    It 'a repeat of the same state is silent, a healthy check clears it, and the same fault alerts again later' {
        Set-DoctorState $script:F 130
        Invoke-Watchdog $script:F $script:S $script:WState $script:WLog | Out-Null
        Invoke-Watchdog $script:F $script:S $script:WState $script:WLog | Out-Null
        (Get-Pings $script:S).Count | Should -Be 1
        Set-DoctorState $script:F 5
        Invoke-Watchdog $script:F $script:S $script:WState $script:WLog | Out-Null
        Test-Path $script:WState | Should -BeFalse
        Set-DoctorState $script:F 200
        Invoke-Watchdog $script:F $script:S $script:WState $script:WLog | Out-Null
        (Get-Pings $script:S).Count | Should -Be 2
    }

    It 'a last run that exited non-zero alerts even when the log is fresh' {
        Set-DoctorState $script:F 5 1
        Invoke-Watchdog $script:F $script:S $script:WState $script:WLog | Out-Null
        $p = Get-Pings $script:S
        $p.Count | Should -Be 1
        $p[0].Body | Should -Match 'last-run-exit-1'
    }

    It 'no log and no last-run record (it never ran) alerts, and an unparsable last log line falls back to the file time' {
        Invoke-Watchdog $script:F $script:S $script:WState $script:WLog | Out-Null
        $p = Get-Pings $script:S
        $p.Count | Should -Be 1
        $p[0].Body | Should -Match 'no-log'
        $p[0].Body | Should -Match 'no-last-run-record'
        Remove-Item $script:WState -Force
        Set-Content -LiteralPath $script:F.Log -Value 'not a timestamped line'
        @{ at = (Get-Date).ToUniversalTime().ToString('o'); exit = 0 } | ConvertTo-Json -Compress | Set-Content -LiteralPath $script:F.Last
        (Invoke-Watchdog $script:F $script:S $script:WState $script:WLog).Exit | Should -Be 0
        (Get-Pings $script:S).Count | Should -Be 1 -Because 'a fresh file with an odd last line is healthy, no new ping'
    }

    It 'a ping the chat does not confirm exits 1 and is retried on the next check' {
        Stop-ChatStub $script:S
        $script:S = Start-ChatStub $false
        Set-DoctorState $script:F 200
        (Invoke-Watchdog $script:F $script:S $script:WState $script:WLog).Exit | Should -Be 1
        Test-Path $script:WState | Should -BeFalse
        Stop-ChatStub $script:S
        $script:S = Start-ChatStub $true
        (Invoke-Watchdog $script:F $script:S $script:WState $script:WLog).Exit | Should -Be 0
        (Get-Pings $script:S).Count | Should -Be 1
    }
}

Describe 'pr-doctor.ps1 token stage (t/1831)' {
    BeforeEach {
        $script:F = New-Fixture; $script:S = Start-ChatStub
        # a stub AgentAppToken.psm1 in the fixture repo: Invoke-AsAgentApp sets GH_TOKEN from STUB_TOKEN_VALUE (it may be empty: a mint that returns nothing without throwing)
        $stub = Join-Path $script:F.Repo 'operations/devops/AgentAppToken.psm1'
        Set-Content -LiteralPath $stub -Value @'
function Invoke-AsAgentApp {
    param([string]$Role, [scriptblock]$ScriptBlock, [string]$Repository)
    $previous = $env:GH_TOKEN
    try { $env:GH_TOKEN = $env:STUB_TOKEN_VALUE; & $ScriptBlock } finally { $env:GH_TOKEN = $previous }
}
Export-ModuleMember -Function Invoke-AsAgentApp
'@
        Invoke-Git $script:F.Repo @('add', '-A'); Invoke-Git $script:F.Repo @('commit', '-q', '-m', 'stub token module'); Invoke-Git $script:F.Repo @('push', '-q', 'origin', 'main'); Invoke-Git $script:F.Repo @('fetch', '-q', 'origin')
    }
    AfterEach { Stop-ChatStub $script:S; Remove-Item Env:STUB_TOKEN_VALUE -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $script:F.Base -Recurse -Force -ErrorAction SilentlyContinue }

    It 'a minted token logs "stage app token: minted in N s (the value is never logged)", the value appears nowhere in the log, and node runs' {
        $secret = 'ghs_FAKE-STUB-not-a-token'
        $env:STUB_TOKEN_VALUE = $secret
        $r = Invoke-Doctor $script:F $script:S 0 'ok'
        $r.Exit | Should -Be 0 -Because $r.Out
        $r.Log | Should -Match '(?m)^\S+ stage app token: minted in \d+\.\d s \(the value is never logged\)\r?$'
        $r.Log | Should -Not -Match 'EMPTY after Invoke-AsAgentApp'
        $r.Log | Should -Not -Match ([regex]::Escape($secret))
        $r.Log | Should -Not -Match 'reviewer-App token could not be used'
        $r.Log | Should -Match 'node exit 0'
    }

    It 'a mint that returns an EMPTY token without throwing logs a WARN saying node reads as the user, and the run still completes' {
        $env:STUB_TOKEN_VALUE = ''
        $r = Invoke-Doctor $script:F $script:S 0 'ok'
        $r.Exit | Should -Be 0 -Because $r.Out
        $r.Log | Should -Match 'WARN: the reviewer-App token is EMPTY after Invoke-AsAgentApp \(no error was raised, \d+\.\d s\); node is started without it and reads as the user \(reads=user\), not as the App'
        $r.Log | Should -Not -Match 'stage app token: minted'
        $r.Log | Should -Match 'node exit 0'
    }
}

# t/2932 (TL t/2871#38): a transient fetch failure no longer cancels the sweep; it runs the last successfully updated checkout, or refuses. Through the REAL wrapper against a temp repo.
Describe 'pr-doctor.ps1 falls back to the last good checkout when the fetch fails (t/2932)' {
    BeforeAll {
        $script:OldLocal = $env:LOCALAPPDATA
        function script:Set-Remote($F, [string]$Url) { Invoke-Git $F.Repo @('remote', 'set-url', 'origin', $Url) | Out-Null }
        function script:Get-Worktree($F) { Join-Path $F.Repo '.worktrees/pr-doctor' }
        function script:Get-Record($F) { Get-Content -Raw -LiteralPath (Join-Path $F.Base 'pr-doctor-last-good.json') | ConvertFrom-Json }
        function script:Set-RecordAge($F, [double]$Hours) { $r = Get-Record $F; @{ head = $r.head; at = (Get-Date).ToUniversalTime().AddHours(-$Hours).ToString('o') } | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $F.Base 'pr-doctor-last-good.json') }
        # one run with a fresh wrapper log, so each assertion reads only its own run
        function script:Invoke-Tick($F, $S, [int]$NodeExit = 0, [string[]]$Extra = @()) { Remove-Item -LiteralPath $F.Wlog -ErrorAction SilentlyContinue; Invoke-Doctor $F $S $NodeExit 'summary line' $Extra }
        # git-remote-fake: attempt N prints attempt-N.txt (the last one repeats) and fails; set as origin `fake::x`, real git runs it
        function script:Invoke-FakeFetch($F, $S, [string[]]$Attempts) {
            $dir = Join-Path $F.Base ('fake-' + [guid]::NewGuid().ToString('N').Substring(0, 6)); New-Item -ItemType Directory -Path $dir | Out-Null
            for ($i = 0; $i -lt $Attempts.Count; $i++) { [IO.File]::WriteAllText((Join-Path $dir ('attempt-{0}.txt' -f ($i + 1))), ($Attempts[$i] -replace "`r`n", "`n") + "`n") }
            $helper = "#!/bin/sh`nd=`"`$FAKE_FETCH_DIR`"`nn=`$(cat `"`$d/n`" 2>/dev/null || echo 0); n=`$((n+1)); echo `$n > `"`$d/n`"`nf=`"`$d/attempt-`$n.txt`"; [ -f `"`$f`" ] || f=`"`$d/attempt-$($Attempts.Count).txt`"`ncat `"`$f`" >&2`nexit 128`n"
            [IO.File]::WriteAllText((Join-Path $dir 'git-remote-fake'), $helper)
            if (-not $IsWindows) { chmod +x (Join-Path $dir 'git-remote-fake') }
            Set-Remote $F 'fake::x'
            $path = $env:PATH
            try { $env:PATH = $dir + [IO.Path]::PathSeparator + $path; $env:FAKE_FETCH_DIR = $dir -replace '\\', '/'; Invoke-Tick $F $S }
            finally { $env:PATH = $path; Remove-Item Env:FAKE_FETCH_DIR -ErrorAction SilentlyContinue }
        }
    }
    BeforeEach {
        $script:F = New-Fixture; $script:S = Start-ChatStub
        New-Item -ItemType Directory -Path (Join-Path $script:F.Base 'localappdata/aitriad') -Force | Out-Null
        $env:LOCALAPPDATA = Join-Path $script:F.Base 'localappdata'
        $script:Good = Invoke-Tick $script:F $script:S
        $script:Refused = 'http://127.0.0.1:1/x.git'   # nothing listens on port 1: a connection failure
    }
    AfterEach { $env:LOCALAPPDATA = $script:OldLocal; Stop-ChatStub $script:S; Remove-Item -LiteralPath $script:F.Base -Recurse -Force -ErrorAction SilentlyContinue }

    It 'a successful update records the commit and the time' {
        $script:Good.Exit | Should -Be 0 -Because $script:Good.Out
        $rec = Get-Record $script:F
        $rec.head | Should -Be (Invoke-Git $script:F.Repo @('rev-parse', 'origin/main'))
        ((Get-Date).ToUniversalTime() - ([datetime]$rec.at).ToUniversalTime()).TotalMinutes | Should -BeLessThan 5
    }
    It 'a record that cannot be written is a WARN and never cancels a sweep that fetched fine' {
        $rec = Join-Path $script:F.Base 'pr-doctor-last-good.json'
        Remove-Item -LiteralPath $rec; New-Item -ItemType Directory -Path $rec | Out-Null
        $r = Invoke-Tick $script:F $script:S
        $r.Exit | Should -Be 0 -Because ($r.Out + $r.Log)
        $r.Log | Should -Match 'WARN: the last-good record was NOT written'
        $r.Log | Should -Match 'sweep: ARGS'
    }
    It 'a connection failure with a fresh copy runs the sweep, WARNs the commit and age, and records it as old code, not clean' {
        Set-Remote $script:F $script:Refused
        $r = Invoke-Tick $script:F $script:S
        $r.Exit | Should -Be 0 -Because ($r.Out + $r.Log)
        $r.Log | Should -Match 'sweep: ARGS'
        $r.Log | Should -Match ('WARN: running the sweep on OLD CODE: commit ' + (Get-Record $script:F).head + ', last updated \d+ min ago')
        $r.Log | Should -Match 'completed on OLD CODE'
        $r.Log | Should -Not -Match 'clean: no alert'
        $last = Get-Content -Raw $script:F.Last | ConvertFrom-Json
        $last.staleStreak | Should -Be 1
        $last.oldCode.head | Should -Be (Get-Record $script:F).head
        (Get-Pings $script:S).Count | Should -Be 0
    }
    It 'with a copy to fall back to, the fetch gets <Fetch> s of a <Budget> s budget (t/2871)' -ForEach @(
        @{ Budget = 210; Fetch = 135; Extra = @() }
        @{ Budget = 150; Fetch = 96; Extra = @('-PreNodeArg', '150') }
        @{ Budget = 59; Fetch = 38; Extra = @('-PreNodeArg', '59') }
    ) {
        $r = Invoke-Tick $script:F $script:S 0 $Extra
        $r.Log | Should -Match "fetch budget: $Fetch s of the $Budget s pre-node budget"
    }
    It 'a stalled fetch is killed at the budget less the holdback, and the fallback runs in the time held back (t/2871)' {
        $l = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0); $l.Start()
        try {
            Set-Remote $script:F ('http://127.0.0.1:{0}/x.git' -f $l.LocalEndpoint.Port)
            # 30 s of budget, 10 held back: the fetch is cut near 20 s, under git's own 20 s stall abort. With the old 45 s holdback the fetch got 1 s and was never run.
            $r = Invoke-Tick $script:F $script:S 0 @('-PreNodeArg', '30')
        } finally { $l.Stop() }
        $r.Log | Should -Match 'stage git fetch: TIMED OUT after \d+ s'
        [int][regex]::Match($r.Log, 'stage git fetch: TIMED OUT after (\d+) s').Groups[1].Value | Should -BeIn (10..20)
        $r.Log | Should -Match 'stage fallback status: exit 0'
        $r.Exit | Should -Be 0 -Because ($r.Out + $r.Log)
        $r.Log | Should -Match 'sweep: ARGS'; $r.Log | Should -Match 'completed on OLD CODE'
    }
    It 'a fetch that TIMES OUT (a server that never answers) with a fresh copy runs the sweep' {
        $l = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0); $l.Start()
        try {
            Set-Remote $script:F ('http://127.0.0.1:{0}/x.git' -f $l.LocalEndpoint.Port)
            $r = Invoke-Tick $script:F $script:S 0 @('-StageTimeoutArg', '5')
        } finally { $l.Stop() }
        $r.Log | Should -Match 'stage git fetch: TIMED OUT after 5 s'
        $r.Exit | Should -Be 0 -Because ($r.Out + $r.Log)
        $r.Log | Should -Match 'sweep: ARGS'; $r.Log | Should -Match 'completed on OLD CODE'
    }
    It 'a STALLED fetch (git ends every try with Operation too slow) still leaves time to run the old copy: the retry waits do not spend the budget' {
        $l = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0); $l.Start()
        try {
            Set-Remote $script:F ('http://127.0.0.1:{0}/x.git' -f $l.LocalEndpoint.Port)
            # the production shape, scaled: 150 s of pre-node budget, 54 held back while a copy exists. Three tries of about 20 s each end on their own, and the third wait (120 s) would pass the whole budget
            $r = Invoke-Tick $script:F $script:S 0 @('-PreNodeArg', '150')
        } finally { $l.Stop() }
        $r.Log | Should -Match 'retryable error .*Operation too slow' -Because 'the real git stall path, not the stage cut'
        $r.Log | Should -Not -Match 'damaged'
        $r.Exit | Should -Be 0 -Because ($r.Out + $r.Log)
        $r.Log | Should -Match 'sweep: ARGS'; $r.Log | Should -Match 'completed on OLD CODE'
    }
    # t/2932#10: the real wrapper and real git; only the transport is a stand-in (a remote helper that prints a chosen error and fails, one message per attempt)
    It 'network failure falls back to the old copy: <_>' -ForEach @(
        'fatal: unable to access: Failed to connect to github.com port 443'
        'fatal: unable to access: Connection timed out'
        'fatal: unable to access: Recv failure: Connection was reset'
        'fatal: unable to access: The requested URL returned error: 503'
        'fatal: unable to access: The requested URL returned error: 429'
        'fatal: unable to access: OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to github.com:443'
        'error: RPC failed; curl 92 HTTP/2 stream 5 was not closed cleanly'
        'fatal: the remote end hung up unexpectedly'
        'fatal: unable to access: schannel: failed to receive handshake, SSL/TLS connection failed'
        'fatal: unable to access: Empty reply from server'
        'fatal: early EOF'
    ) {
        $r = Invoke-FakeFetch $script:F $script:S @($_)
        $r.Log | Should -Match ([regex]::Escape($_.Substring(0, [Math]::Min(30, $_.Length)))) -Because 'the helper was the transport'
        $r.Exit | Should -Be 0 -Because ($r.Out + $r.Log)
        $r.Log | Should -Match 'sweep: ARGS'; $r.Log | Should -Match 'completed on OLD CODE'
    }
    It 'stops the run, alone or beside a hang-up: <_>' -ForEach @(
        'fatal: Authentication failed for ''https://github.com/x/y.git/'''
        'fatal: could not read Username for ''https://github.com'': terminal prompts disabled'
        'fatal: unable to access: The requested URL returned error: 403'
        'fatal: unable to access: SSL certificate problem: unable to get local issuer certificate'
        'remote: Repository not found.'
        'fatal: not a git repository (or any of the parent directories): .git'
    ) {
        foreach ($lines in @(, @($_)) + @(, @("$_`nfatal: the remote end hung up unexpectedly"))) {
            $r = Invoke-FakeFetch $script:F $script:S $lines
            $r.Exit | Should -Be 1 -Because $r.Log
            $r.Log | Should -Match 'not transient'
            $r.Log | Should -Not -Match 'sweep: ARGS|OLD CODE'
        }
    }
    It 'a stopping message on an EARLIER attempt is not lost to a retry that then fails for a temporary reason' {
        $r = Invoke-FakeFetch $script:F $script:S @(
            "fatal: Authentication failed for 'https://github.com/x/y.git/'`nerror: Operation too slow. Less than 1000 bytes/sec"
            'fatal: unable to access: Connection timed out')
        $r.Exit | Should -Be 1 -Because $r.Log
        $r.Log | Should -Not -Match 'sweep: ARGS|OLD CODE|retryable error'
    }
    It 'a copy last updated over 6 h ago refuses (exit 1, no sweep, the Lead is pinged)' {
        Set-RecordAge $script:F 6.1; Set-Remote $script:F $script:Refused
        $r = Invoke-Tick $script:F $script:S
        $r.Exit | Should -Be 1
        $r.Log | Should -Match 'last good checkout is not used: its last successful update was 6\.1 h ago'
        $r.Log | Should -Not -Match 'sweep: ARGS'
        (Get-Pings $script:S).Count | Should -Be 1
    }
    It 'a copy updated 5.9 h ago still runs' {
        Set-RecordAge $script:F 5.9; Set-Remote $script:F $script:Refused
        (Invoke-Tick $script:F $script:S).Log | Should -Match 'sweep: ARGS'
    }
    It 'a damaged or unproven copy refuses: <Name>' -ForEach @(
        @{ Name = 'a tracked file changed'; Want = 'damaged: 1 file'; Break = { param($F) Add-Content -LiteralPath (Join-Path (Get-Worktree $F) 'operations/devops/pr-doctor-sweep.mjs') -Value '// half applied' } }
        @{ Name = 'a tracked file is missing'; Want = 'damaged: 1 file'; Break = { param($F) Remove-Item -LiteralPath (Join-Path (Get-Worktree $F) 'operations/devops/pr-doctor-sweep.mjs') } }
        @{ Name = 'an index.lock'; Want = 'damaged: a lock file is present.*index\.lock'; Break = { param($F) Set-Content -LiteralPath (Join-Path (Invoke-Git (Get-Worktree $F) @('rev-parse', '--absolute-git-dir')) 'index.lock') -Value '' } }
        @{ Name = 'HEAD is not the recorded commit'; Want = 'HEAD is not the recorded commit'; Break = { param($F) Invoke-Git (Get-Worktree $F) @('commit', '-q', '--allow-empty', '-m', 'x') | Out-Null } }
        @{ Name = 'no record'; Want = 'no record of a successful update'; Break = { param($F) Remove-Item -LiteralPath (Join-Path $F.Base 'pr-doctor-last-good.json') } }
        @{ Name = 'an unreadable record'; Want = 'record cannot be read'; Break = { param($F) Set-Content -LiteralPath (Join-Path $F.Base 'pr-doctor-last-good.json') -Value '{ half' } }
        @{ Name = 'a record dated in the future'; Want = 'dated in the future'; Break = { param($F) Set-RecordAge $F -1 } }
    ) {
        & $Break $script:F; Set-Remote $script:F $script:Refused
        $r = Invoke-Tick $script:F $script:S
        $r.Exit | Should -Be 1 -Because $r.Log
        $r.Log | Should -Match $Want
        $r.Log | Should -Not -Match 'sweep: ARGS'
    }
    It 'a failure that is not transient stops the run even with a fresh copy, and is not masked' {
        Set-Remote $script:F (Join-Path $script:F.Base 'no-such-repo.git')
        $r = Invoke-Tick $script:F $script:S
        $r.Exit | Should -Be 1
        $r.Log | Should -Match 'the failure is not transient'
        $r.Log | Should -Not -Match 'sweep: ARGS|OLD CODE'
    }
    It 'the FIRST fetch (no checkout yet) failing stops the run: nothing to fall back to, no worktree made from an older origin/main' {
        Invoke-Git $script:F.Repo @('worktree', 'remove', '--force', (Get-Worktree $script:F)) | Out-Null
        Set-Remote $script:F $script:Refused
        $r = Invoke-Tick $script:F $script:S
        $r.Exit | Should -Be 1
        $r.Log | Should -Match 'the first fetch failed and there is no checkout to run'
        Test-Path (Get-Worktree $script:F) | Should -BeFalse
    }
    It 'a failed run keeps the old-code count (on old code AND on current code): it neither advances nor resets, and the alert fires on the third COMPLETION' {
        $streak = { (Get-Content -Raw $script:F.Last | ConvertFrom-Json).staleStreak }
        $origin = Join-Path $script:F.Base 'origin.git'
        Set-Remote $script:F $script:Refused
        Invoke-Tick $script:F $script:S | Out-Null; Invoke-Tick $script:F $script:S | Out-Null
        & $streak | Should -Be 2
        (Invoke-Tick $script:F $script:S 1).Exit | Should -Be 1
        & $streak | Should -Be 2 -Because 'a failed sweep on old code is not a completion'
        Set-Remote $script:F $origin
        (Invoke-Tick $script:F $script:S 1).Exit | Should -Be 1
        & $streak | Should -Be 2 -Because 'a failed run on current code does not hide an ongoing streak'
        @((Get-Pings $script:S) | Where-Object { $_.Body -match 'completed on OLD CODE' }).Count | Should -Be 0
        Set-Remote $script:F $script:Refused
        Invoke-Tick $script:F $script:S | Out-Null
        & $streak | Should -Be 3
        @((Get-Pings $script:S) | Where-Object { $_.Body -match 'completed on OLD CODE' }).Count | Should -Be 1
    }
    # 2: the time check sits at the node start, after the token mint
    It 'the sweep must still fit at the moment node STARTS: a slow token mint on old code refuses instead of starting node' {
        $mod = Join-Path $script:F.Repo 'operations/devops/AgentAppToken.psm1'
        Set-Content -LiteralPath $mod -Value 'function Invoke-AsAgentApp { param([string]$Role, [scriptblock]$ScriptBlock) Start-Sleep -Seconds ([int]$env:STUB_TOKEN_SLEEP); $env:GH_TOKEN = ''stub''; & $ScriptBlock }'
        Invoke-Git $script:F.Repo @('add', '-A'); Invoke-Git $script:F.Repo @('commit', '-q', '-m', 'stub token'); Invoke-Git $script:F.Repo @('push', '-q', 'origin', 'main')
        (Invoke-Tick $script:F $script:S).Exit | Should -Be 0
        Set-Remote $script:F $script:Refused
        try {
            # node limit 1050 s leaves 1200 - 1050 - 60 = 90 s before node must start
            $env:STUB_TOKEN_SLEEP = '0'
            $ok = Invoke-Tick $script:F $script:S 0 @('-NodeLimitArg', '1050')
            $ok.Log | Should -Match 'sweep: ARGS' -Because ('control: ' + $ok.Log)
            $env:STUB_TOKEN_SLEEP = '95'
            $r = Invoke-Tick $script:F $script:S 0 @('-NodeLimitArg', '1050')
        } finally { Remove-Item Env:STUB_TOKEN_SLEEP -ErrorAction SilentlyContinue }
        $r.Exit | Should -Be 1 -Because $r.Log
        $r.Log | Should -Match 'the sweep needs its 1050 s limit'
        $r.Log | Should -Not -Match 'sweep: ARGS|stage node'
    }
    # 3: the real sweep, GitHub unreachable
    It 'on old code the REAL sweep still reads PRs live: with GitHub unreachable it fails and pings, never completes' {
        $dir = Join-Path $script:F.Repo 'operations/devops'
        Copy-Item (Join-Path $script:Root 'operations/devops/*.mjs') $dir -Force
        Copy-Item (Join-Path $script:Root 'operations/devops/*.json') $dir -Force
        Invoke-Git $script:F.Repo @('add', '-A'); Invoke-Git $script:F.Repo @('commit', '-q', '-m', 'real sweep'); Invoke-Git $script:F.Repo @('push', '-q', 'origin', 'main')
        $proxy = $env:HTTPS_PROXY, $env:HTTP_PROXY
        try {
            $env:HTTPS_PROXY = 'http://127.0.0.1:1'; $env:HTTP_PROXY = 'http://127.0.0.1:1'
            Invoke-Tick $script:F $script:S 0 @('-InitLedger') | Out-Null
            Set-Remote $script:F $script:Refused
            $r = Invoke-Tick $script:F $script:S 0 @('-InitLedger')
        } finally { $env:HTTPS_PROXY = $proxy[0]; $env:HTTP_PROXY = $proxy[1] }
        $r.Log | Should -Match 'running the sweep on OLD CODE'
        $r.Log | Should -Match 'sweep: .*REFUSED: list open PRs'
        $r.Exit | Should -Be 1
        $r.Log | Should -Not -Match 'completed on OLD CODE|clean: no alert'
    }
    # 4: inherited tracing
    It 'tracing that is already ON in the environment does not reach the doctor fetch, and stays on for everything else' {
        $trace = Join-Path $script:F.Base 'inherited-trace.log'
        $env:GIT_TRACE = $trace -replace '\\', '/'
        try { $r = Invoke-Tick $script:F $script:S } finally { Remove-Item Env:GIT_TRACE -ErrorAction SilentlyContinue }
        $r.Exit | Should -Be 0 -Because $r.Log
        $text = Get-Content -Raw -LiteralPath $trace
        $text | Should -Match 'rev-parse' -Because 'the inherited tracing was really on for the other git calls'
        $text | Should -Not -Match 'fetch -q origin|upload-pack'
    }
    It 'three old-code completions in a row ping the Lead once; the watchdog reports it; a run with current code resets' {
        Set-Remote $script:F $script:Refused
        Invoke-Tick $script:F $script:S | Out-Null; Invoke-Tick $script:F $script:S | Out-Null
        (Get-Pings $script:S).Count | Should -Be 0 -Because 'two is under the threshold'
        Invoke-Tick $script:F $script:S | Out-Null
        $p = Get-Pings $script:S; $p.Count | Should -Be 1; $p[0].Body | Should -Match 'completed on OLD CODE'
        Invoke-Tick $script:F $script:S | Out-Null
        (Get-Pings $script:S).Count | Should -Be 1 -Because 'the same state'
        Set-Content -LiteralPath $script:F.Log -Value ("{0} mode=pings scanned=1" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))
        Invoke-Watchdog $script:F $script:S (Join-Path $script:F.Base 'wd.json') (Join-Path $script:F.Base 'wd.log') | Out-Null
        (Get-Pings $script:S)[-1].Body + (Get-Pings $script:S)[0].Body | Should -Match 'old-code-streak'
        Set-Remote $script:F (Join-Path $script:F.Base 'origin.git')
        $r = Invoke-Tick $script:F $script:S
        $r.Log | Should -Match 'clean: no alert'
        (Get-Content -Raw $script:F.Last | ConvertFrom-Json).staleStreak | Should -Be 0
    }
    It 'the doctor fetches with NO git trace (TL t/2871#38): no trace variable reaches git and no trace file is written' {
        $env:GIT_TRACE | Should -BeNullOrEmpty
        @(Get-ChildItem -LiteralPath (Join-Path $env:LOCALAPPDATA 'aitriad') -Filter 'git-trace-*' -ErrorAction SilentlyContinue).Count | Should -Be 0
        $script:Good.Log | Should -Match 'stage git fetch: exit 0'
    }
}

Describe 'pr-doctor.ps1 falls back to the last good checkout when the CHECKOUT fails (t/2971, t/2939)' {
    BeforeAll {
        $script:OldLocal = $env:LOCALAPPDATA
        function script:Get-Wt($F) { Join-Path $F.Repo '.worktrees/pr-doctor' }
        function script:Get-GitDir($F) { Invoke-Git (Get-Wt $F) @('rev-parse', '--absolute-git-dir') }
        function script:New-Lock($F, [string]$Name, [double]$AgeMinutes = 0) { $p = Join-Path (Get-GitDir $F) $Name; [IO.File]::WriteAllText($p, ''); if ($AgeMinutes) { (Get-Item -LiteralPath $p -Force).LastWriteTimeUtc = [datetime]::UtcNow.AddMinutes(-$AgeMinutes) }; $p }
        function script:Invoke-Tick($F, $S, [string[]]$Extra = @()) { Remove-Item -LiteralPath $F.Wlog -ErrorAction SilentlyContinue; Invoke-Doctor $F $S 0 'summary line' $Extra }
        # a checkout failure that is not a lock: git has done the checkout, then the post-checkout hook fails it
        function script:Set-FailingCheckout($F) {
            $hooks = Join-Path $F.Repo '.git/hooks'
            Invoke-Git $F.Repo @('config', 'core.hooksPath', ($hooks -replace '\\', '/')) | Out-Null
            [IO.File]::WriteAllText((Join-Path $hooks 'post-checkout'), "#!/bin/sh`necho 'injected checkout failure' >&2`nexit 1`n")
            if (-not $IsWindows) { chmod +x (Join-Path $hooks 'post-checkout') }
        }
    }
    BeforeEach {
        $script:F = New-Fixture; $script:S = Start-ChatStub
        New-Item -ItemType Directory -Path (Join-Path $script:F.Base 'localappdata/aitriad') -Force | Out-Null
        $env:LOCALAPPDATA = Join-Path $script:F.Base 'localappdata'
        (Invoke-Tick $script:F $script:S).Exit | Should -Be 0
    }
    AfterEach { $env:LOCALAPPDATA = $script:OldLocal; Stop-ChatStub $script:S; Remove-Item -LiteralPath $script:F.Base -Recurse -Force -ErrorAction SilentlyContinue }

    It 'a lock a writer may hold refuses the copy and is left alone: <_>' -ForEach @('HEAD.lock', 'config.lock') {
        $lock = New-Lock $script:F $_
        Set-FailingCheckout $script:F
        $r = Invoke-Tick $script:F $script:S
        $r.Exit | Should -Be 1 -Because $r.Log
        $r.Log | Should -Match ('damaged: a lock file is present.*' + [regex]::Escape($_))
        $r.Log | Should -Not -Match 'sweep: ARGS'
        Test-Path -LiteralPath $lock | Should -BeTrue
    }
    It 'a lock listing that cannot be completed (a directory under refs that may not be listed) refuses the copy: nothing is proved (t/2971)' {
        $denied = Join-Path $script:F.Repo '.git/refs/t2971-denied'
        New-Item -ItemType Directory -Path $denied | Out-Null
        Set-FailingCheckout $script:F
        if ($IsWindows) { $null = icacls $denied /deny '*S-1-1-0:(RD)' } else { chmod 000 $denied }
        try {
            { Get-ChildItem -LiteralPath $denied -ErrorAction Stop } | Should -Throw -Because 'the injection must work, or this proves nothing'
            $r = Invoke-Tick $script:F $script:S
        } finally { if ($IsWindows) { $null = icacls $denied /remove:d '*S-1-1-0' } else { chmod 755 $denied } }
        $r.Exit | Should -Be 1 -Because $r.Log
        $r.Log | Should -Match 'its lock files cannot be checked'
        $r.Log | Should -Not -Match 'sweep: ARGS'
    }
    It 'a checkout that fails and leaves the recorded commit clean runs the sweep on it, as old code' {
        Set-FailingCheckout $script:F
        $r = Invoke-Tick $script:F $script:S
        $r.Exit | Should -Be 0 -Because ($r.Out + $r.Log)
        $r.Log | Should -Match 'WARN: the checkout failed'
        $r.Log | Should -Match 'sweep: ARGS'; $r.Log | Should -Match 'completed on OLD CODE'
        (Get-Content -Raw $script:F.Last | ConvertFrom-Json).staleStreak | Should -Be 1
    }
    It 'a checkout that is NOT STARTED for lack of budget runs the sweep on the recorded commit (t/2939)' {
        $r = Invoke-Tick $script:F $script:S @('-PreNodeArg', '59')
        $r.Log | Should -Match 'NOT STARTED, a writing git stage needs'
        $r.Exit | Should -Be 0 -Because ($r.Out + $r.Log)
        $r.Log | Should -Match 'sweep: ARGS'; $r.Log | Should -Match 'completed on OLD CODE'
    }
    It 'a checkout that is not started and leaves no room for the sweep refuses instead of starting node' {
        $mod = Join-Path $script:F.Repo 'operations/devops/AgentAppToken.psm1'
        Set-Content -LiteralPath $mod -Value 'function Invoke-AsAgentApp { param([string]$Role, [scriptblock]$ScriptBlock) Start-Sleep -Seconds 45; $env:GH_TOKEN = ''stub''; & $ScriptBlock }'
        Invoke-Git $script:F.Repo @('add', '-A'); Invoke-Git $script:F.Repo @('commit', '-q', '-m', 'stub token'); Invoke-Git $script:F.Repo @('push', '-q', 'origin', 'main')
        (Invoke-Tick $script:F $script:S).Log | Should -Match 'sweep: ARGS'
        $r = Invoke-Tick $script:F $script:S @('-PreNodeArg', '59', '-NodeLimitArg', '1100')
        $r.Exit | Should -Be 1 -Because $r.Log
        $r.Log | Should -Match 'the sweep needs its 1100 s limit'
        $r.Log | Should -Not -Match 'sweep: ARGS|stage node'
    }
    # Windows only: the sweep removes nothing where git process start times cannot be read (Get-GitProcessStarts), and these wrappers are Windows scheduled tasks
    It 'a STALE index.lock is swept and the retried checkout succeeds: current code, not old' -Skip:(-not $IsWindows) {
        $lock = New-Lock $script:F 'index.lock' 1500
        $r = Invoke-Tick $script:F $script:S
        $r.Exit | Should -Be 0 -Because ($r.Out + $r.Log)
        $r.Log | Should -Match 'removed the stale git lock'
        $r.Log | Should -Match 'sweep: ARGS'; $r.Log | Should -Not -Match 'OLD CODE'
        Test-Path -LiteralPath $lock | Should -BeFalse
    }
    It 'a FRESH index.lock (it may be in use) is left alone and nothing is swept' {
        $lock = New-Lock $script:F 'index.lock'
        $r = Invoke-Tick $script:F $script:S
        $r.Exit | Should -Be 1 -Because $r.Log
        $r.Log | Should -Match $(if ($IsWindows) { 'left .*index\.lock alone' } else { 'not sweeping 1 lock file' })
        $r.Log | Should -Match 'damaged: a lock file is present.*index\.lock'
        $r.Log | Should -Not -Match 'sweep: ARGS'
        Test-Path -LiteralPath $lock | Should -BeTrue
        (Get-Pings $script:S).Count | Should -Be 1
    }
    It 'a failed checkout with a damaged or unproven copy refuses: <Name>' -ForEach @(
        @{ Name = 'a tracked file changed'; Want = 'damaged: 1 file'; Break = { param($F) Add-Content -LiteralPath (Join-Path (Get-Wt $F) 'operations/devops/pr-doctor-sweep.mjs') -Value '// half applied' } }
        @{ Name = 'an untracked file'; Want = 'damaged: 1 file'; Break = { param($F) Set-Content -LiteralPath (Join-Path (Get-Wt $F) 'stray.txt') -Value 'x' } }
        @{ Name = 'HEAD is not the recorded commit'; Want = 'HEAD is not the recorded commit'; Break = { param($F) Invoke-Git $F.Repo @('commit', '-q', '--allow-empty', '-m', 'x') | Out-Null; Invoke-Git $F.Repo @('push', '-q', 'origin', 'main') | Out-Null } }
        @{ Name = 'a stale record'; Want = 'over 6 h'; Break = { param($F) $p = Join-Path $F.Base 'pr-doctor-last-good.json'; $r = Get-Content -Raw $p | ConvertFrom-Json; @{ head = $r.head; at = (Get-Date).ToUniversalTime().AddHours(-7).ToString('o') } | ConvertTo-Json -Compress | Set-Content -LiteralPath $p } }
        @{ Name = 'an unreadable record'; Want = 'record cannot be read'; Break = { param($F) Set-Content -LiteralPath (Join-Path $F.Base 'pr-doctor-last-good.json') -Value '{ half' } }
    ) {
        & $Break $script:F; Set-FailingCheckout $script:F
        $r = Invoke-Tick $script:F $script:S
        $r.Exit | Should -Be 1 -Because $r.Log
        $r.Log | Should -Match $Want
        $r.Log | Should -Match 'after: the checkout failed'
        $r.Log | Should -Not -Match 'sweep: ARGS'
    }
}

Describe 'pr-doctor.ps1 fallback helpers (t/2932)' {
    It 'a verification read that times out refuses the copy: <_> (t/2971)' -ForEach @('rev-parse', 'status') {
        $slow = $_
        . ([scriptblock]::Create((([System.Management.Automation.Language.Parser]::ParseFile($script:Wrapper, [ref]$null, [ref]$null)).Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq 'Get-LastGoodCheckout' }, $true)).Extent.Text))
        $tmp = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('t2971-' + [guid]::NewGuid().ToString('N').Substring(0, 8)))
        try {
            $head = 'a' * 40
            $rec = Join-Path $tmp 'rec.json'; @{ head = $head; at = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress | Set-Content -LiteralPath $rec
            function Get-WorktreeGitDir { $tmp.FullName }
            function Get-WorktreeLocks { }
            function Invoke-GitBounded { param($Dir, $GitArgs, $Stage) if ($GitArgs[0] -eq $slow) { [pscustomobject]@{ Code = 124; Out = @(); TimedOut = $true } } else { [pscustomobject]@{ Code = 0; Out = @(if ($GitArgs[0] -eq 'rev-parse') { $head }) } } }
            { Get-LastGoodCheckout -Dir $tmp -Path $rec } | Should -Throw '*could not be checked*(exit 124)*'
        } finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'the heal reports a lock left by its own killed git (t/2971)' {
        $ast = [System.Management.Automation.Language.Parser]::ParseFile($script:Stages, [ref]$null, [ref]$null)
        foreach ($n in 'Repair-KilledWorktree', 'Get-WorktreeGitDir') { . ([scriptblock]::Create($ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true).Extent.Text)) }
        $tmp = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('t2971-' + [guid]::NewGuid().ToString('N').Substring(0, 8)))
        try {
            $gitDir = New-Item -ItemType Directory -Path (Join-Path $tmp 'gitdir'); $wt = New-Item -ItemType Directory -Path (Join-Path $tmp 'wt')
            Set-Content -LiteralPath (Join-Path $wt '.git') -Value "gitdir: $($gitDir.FullName)"
            $logged = [System.Collections.Generic.List[string]]::new()
            function Log($m) { $logged.Add($m) }
            function Invoke-StaleLockSweep { }
            $heal = { param($d, $a) if ($a[0] -eq 'checkout') { Set-Content -LiteralPath (Join-Path $gitDir 'index.lock') -Value '' -NoNewline; [pscustomobject]@{ Code = 124; Out = @() } } else { [pscustomobject]@{ Code = 0; Out = @() } } }
            Repair-KilledWorktree -Dir $wt.FullName -GitProcesses { ,@() } -HealRunner $heal | Should -Be 'heal-failed'
            @($logged | Where-Object { $_ -match '^WARN: the heal left .*index\.lock behind \(0 bytes' }).Count | Should -Be 1
        } finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
    }

    BeforeAll {
        $t = $null; $e = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseFile($script:Wrapper, [ref]$t, [ref]$e)
        $fn = { param($n) $ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq $n }, $true).Extent.Text }
        . ([scriptblock]::Create((& $fn 'Assert-TimeForNode')))
        $stagesAst = [System.Management.Automation.Language.Parser]::ParseFile($script:Stages, [ref]$t, [ref]$e)
        $script:RetryText = $stagesAst.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq 'Invoke-GitFetchRetry' }, $true).Extent.Text
        $script:Source = Get-Content -Raw -LiteralPath $script:Wrapper
    }
    It 'the record age bound is 0 to 6 h exactly: 6 h runs, a second more refuses, and a timestamp even a second in the future refuses' {
        $t = $null; $e = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseFile($script:Wrapper, [ref]$t, [ref]$e)
        . ([scriptblock]::Create($ast.Find({ param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq 'Get-LastGoodCheckout' }, $true).Extent.Text))
        $tmp = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('t2932-age-' + [guid]::NewGuid().ToString('N').Substring(0, 8)))
        $head = 'a' * 40
        function Get-WorktreeGitDir { $tmp.FullName }
        function Get-WorktreeLocks { }
        function Invoke-GitBounded { param($Dir, $GitArgs, $Stage) [pscustomobject]@{ Code = 0; Out = @(if ($GitArgs[0] -eq 'rev-parse') { $head }) } }
        $now = [datetime]::new(2026, 12, 22, 20, 0, 0, [DateTimeKind]::Utc)
        $try = { param([double]$ageSeconds) $p = Join-Path $tmp 'rec.json'; @{ head = $head; at = $now.AddSeconds(-$ageSeconds).ToString('o') } | ConvertTo-Json -Compress | Set-Content -LiteralPath $p; Get-LastGoodCheckout -Dir 'x' -Path $p -Now $now }
        try {
            (& $try 0).AgeMinutes | Should -Be 0
            (& $try 21600).AgeMinutes | Should -Be 360
            { & $try 21601 } | Should -Throw '*over 6 h*'
            { & $try -1 } | Should -Throw '*dated in the future*'
        } finally { Remove-Item -LiteralPath $tmp -Recurse -Force }
    }
    It 'the sweep must keep its whole limit inside the task limit: 210 s passed is allowed, 211 s is refused' {
        $script:TaskLimitSeconds = 1200; $script:NodeHardLimitSeconds = 930
        { Assert-TimeForNode 210 } | Should -Not -Throw
        { Assert-TimeForNode 211 } | Should -Throw '*at most 210 s may pass first*'
    }
    It 'the retried pattern is the one Invoke-GitFetchRetry retries, so the two cannot drift apart' {
        $inFn = [regex]::Match($script:RetryText, "\`$retryable = \`$text -match ('(?:[^']|'')+')").Groups[1].Value
        $mine = [regex]::Match($script:Source, "\`$script:RetriedFetchPattern = ('(?:[^']|'')+')").Groups[1].Value
        $inFn | Should -Not -BeNullOrEmpty
        $mine | Should -BeExactly $inFn
    }
}

Describe 'pr-doctor.ps1 Get-LastGoodCheckout words a check that ran out of time apart from a damaged copy (t/2871)' {
    BeforeAll {
        $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot '..' 'operations/devops/scheduled/pr-doctor.ps1'), [ref]$null, [ref]$null)
        $fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-LastGoodCheckout' }, $true)
        . ([scriptblock]::Create($fn.Extent.Text))
        function Get-WorktreeGitDir($Dir) { $Dir }
        function Get-WorktreeLocks($Dir) { @() }
        function Invoke-GitBounded { param([string]$Dir, [string[]]$GitArgs, [string]$Stage) $script:Answers[$Stage] }
        $script:Head = 'a' * 40
        $script:Record = Join-Path $TestDrive 'last-good.json'
        @{ head = $script:Head; at = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress | Set-Content -LiteralPath $script:Record
        function script:Get-Refusal($RevParse, $Status) {
            $script:Answers = @{ 'fallback rev-parse' = $RevParse; 'fallback status' = $Status }
            try { $null = Get-LastGoodCheckout -Dir $TestDrive -Path $script:Record; 'ran' } catch { $_.Exception.Message }
        }
        $script:Ok = [pscustomobject]@{ Out = @($script:Head); Code = 0; TimedOut = $false }
        $script:Clean = [pscustomobject]@{ Out = @(); Code = 0; TimedOut = $false }
        $script:Late = [pscustomobject]@{ Out = @(); Code = 124; TimedOut = $true }
        $script:Broken = [pscustomobject]@{ Out = @(); Code = 128; TimedOut = $false }
    }
    It 'a clean copy runs' { Get-Refusal $script:Ok $script:Clean | Should -Be 'ran' }
    It 'a <Stage> that ran out of time is "could not be checked", never damaged' -ForEach @(@{ Stage = 'rev-parse' }, @{ Stage = 'status' }) {
        $m = if ($Stage -eq 'rev-parse') { Get-Refusal $script:Late $script:Clean } else { Get-Refusal $script:Ok $script:Late }
        $m | Should -Match 'could not be checked: .* did not finish'
        $m | Should -Not -Match 'damaged'
    }
    It 'a <Stage> that failed on its own is still damaged' -ForEach @(@{ Stage = 'rev-parse' }, @{ Stage = 'status' }) {
        $m = if ($Stage -eq 'rev-parse') { Get-Refusal $script:Broken $script:Clean } else { Get-Refusal $script:Ok $script:Broken }
        $m | Should -Match 'damaged: .* failed \(exit 128\)'
    }
}
