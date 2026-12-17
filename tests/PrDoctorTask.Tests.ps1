# t/1499: the PR doctor's scheduled wrapper (operations/devops/scheduled/pr-doctor.ps1) and its watchdog (pr-doctor-watchdog.ps1).
# Everything is a stub: a temp repo whose origin/main holds a stub pr-doctor-sweep.mjs (exit code and output from env, and it echoes its argv), temp files,
# and a local HttpListener standing in for the chat daemon. No live gh, no real ledger or log, no real checkout, no task is registered.
# Run: Invoke-Pester -Path tests/PrDoctorTask.Tests.ps1   (needs git, node and pwsh on PATH)

BeforeAll {
    $script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $script:Wrapper = Join-Path $script:Root 'operations/devops/scheduled/pr-doctor.ps1'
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
        $r.Log | Should -Not -Match '--send-pings|--act-classes|--init-ledger'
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
