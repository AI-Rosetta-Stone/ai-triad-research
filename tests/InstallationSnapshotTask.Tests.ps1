# t/1441: the scheduled installation-snapshot wrapper (operations/devops/scheduled/installation-snapshot.ps1).
# Everything is a stub: a temp repo whose origin/main holds a stub installation-snapshot.mjs (exit code and output from env), a temp snapshot
# folder, and a local HttpListener standing in for the chat daemon. No live gh, no real snapshot folder, no real checkout.
# Run: Invoke-Pester -Path tests/InstallationSnapshotTask.Tests.ps1   (needs git, node and pwsh on PATH)

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    Enter-IsolatedLocalAppData   # t/2956: wrapper start markers must not reach the real logs
    $script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $script:Script = Join-Path $script:Root 'operations/devops/scheduled/installation-snapshot.ps1'
    $script:Security = 'f76282c8-cab4-442b-8e99-cc75b188af2e'
    $script:TL = 'ad4e628f-977f-474e-ae78-f0600f1b1066'
    function script:Invoke-Git { param([string]$C, [string[]]$A) $o = & git -C $C -c user.email=t@e.invalid -c user.name=t -c core.autocrlf=false @A 2>&1; if ($LASTEXITCODE -ne 0) { throw "git $($A -join ' ') failed: $o" }; $o }
    function script:New-Fixture {
        $base = Join-Path ([IO.Path]::GetTempPath()) ('t1441-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        $origin = Join-Path $base 'origin.git'; $repo = Join-Path $base 'repo'; $snaps = Join-Path $base 'snapshots'
        New-Item -ItemType Directory -Path $base, $snaps | Out-Null
        & git init -q --bare -b main $origin
        & git init -q -b main $repo
        $dir = Join-Path $repo 'operations/devops'
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        # The stub of installation-snapshot.mjs: prints STUB_OUT and exits with STUB_EXIT.
        Set-Content -LiteralPath (Join-Path $dir 'installation-snapshot.mjs') -Value "if (process.env.STUB_OUT) console.log(process.env.STUB_OUT); process.exit(Number(process.env.STUB_EXIT || 0));"
        Invoke-Git $repo @('add', '-A'); Invoke-Git $repo @('commit', '-q', '-m', 'base')
        Invoke-Git $repo @('remote', 'add', 'origin', $origin); Invoke-Git $repo @('push', '-q', 'origin', 'main'); Invoke-Git $repo @('fetch', '-q', 'origin')
        [pscustomobject]@{ Base = $base; Repo = $repo; Snaps = $snaps; State = (Join-Path $base 'state.json'); Log = (Join-Path $base 'snap.log') }
    }
    function script:Start-ChatStub($Reply = $true) {   # $true = a confirmed ping; $false = 'refused'; or any string = that exact stdout (a non-ping reply)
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
    # The pings the stub saw, as { To; Body }.
    function script:Get-Pings($S) {
        @($S.Bag.ToArray() | ForEach-Object {
            $rpc = $_ | ConvertFrom-Json
            $a = $rpc.params.arguments.args[0] | ConvertFrom-Json
            [pscustomobject]@{ To = $a.to; Body = $a.body; Sender = $a.sender }
        })
    }
    function script:Set-SnapshotAge($F, [double]$Hours, [string]$Name = 'snapshot-2026-12-06.json') {
        $p = Join-Path $F.Snaps $Name
        Set-Content -LiteralPath $p -Value '{}'
        (Get-Item -LiteralPath $p).LastWriteTimeUtc = (Get-Date).ToUniversalTime().AddHours(-$Hours)
    }
    function script:Invoke-Snap($F, $S, [int]$NodeExit = 0, [string]$NodeOut = '') {
        $env:STUB_EXIT = "$NodeExit"; $env:STUB_OUT = $NodeOut
        try {
            $out = & pwsh -NoProfile -NonInteractive -File $script:Script -Repo $F.Repo -SnapshotDir $F.Snaps -StatePath $F.State -LogPath $F.Log -ChatUri $S.Uri 2>&1 | Out-String
        } finally { Remove-Item Env:STUB_EXIT, Env:STUB_OUT -ErrorAction SilentlyContinue }
        [pscustomobject]@{ Exit = $LASTEXITCODE; Out = $out; Log = $(if (Test-Path $F.Log) { Get-Content -Raw $F.Log } else { '' }) }
    }
}

AfterAll { Exit-IsolatedLocalAppData }

Describe 'installation-snapshot.ps1 (t/1441)' {
    BeforeEach { $script:F = New-Fixture; $script:S = Start-ChatStub }
    AfterEach { Stop-ChatStub $script:S; Remove-Item -LiteralPath $script:F.Base -Recurse -Force -ErrorAction SilentlyContinue }

    It 'exit 2 (a change was found) pings Security AND the Tech Lead with the alert text; the same state is not pinged again' {
        Set-SnapshotAge $script:F 1
        $r = Invoke-Snap $script:F $script:S 2 'ALERT: new installation 99 (evil-app)'
        $r.Exit | Should -Be 0 -Because $r.Out
        $p = Get-Pings $script:S
        $p.Count | Should -Be 2
        ($p.To | Sort-Object) | Should -Be (@($script:Security, $script:TL) | Sort-Object)
        $p | ForEach-Object { $_.Body | Should -Match 'node-exit-2'; $_.Body | Should -Match 'new installation 99 \(evil-app\)'; $_.Sender | Should -Be 'd6bbb177-724b-466d-8382-67dd16bb3bb9' }
        $r2 = Invoke-Snap $script:F $script:S 2 'ALERT: new installation 99 (evil-app)'
        $r2.Exit | Should -Be 0
        (Get-Pings $script:S).Count | Should -Be 2 -Because 'a repeat of the same state sends nothing'
        $r2.Log | Should -Match 'already pinged'
        $r3 = Invoke-Snap $script:F $script:S 2 'ALERT: new installation 100 (other-app)'
        (Get-Pings $script:S).Count | Should -Be 4 -Because 'a different state is a new alert'
    }

    It 'a clean exit 0 with a fresh snapshot pings no one, and clears a recorded state so the same alert can fire again later' {
        Set-SnapshotAge $script:F 1
        (Invoke-Snap $script:F $script:S 0 'no change').Exit | Should -Be 0
        (Get-Pings $script:S).Count | Should -Be 0
        $r = Invoke-Snap $script:F $script:S 2 'ALERT: x'
        (Get-Pings $script:S).Count | Should -Be 2
        Invoke-Snap $script:F $script:S 0 'no change' | Out-Null
        Test-Path $script:F.State | Should -BeFalse
        Invoke-Snap $script:F $script:S 2 'ALERT: x' | Out-Null
        (Get-Pings $script:S).Count | Should -Be 4
    }

    It 'exit 3 (fail-closed) and exit 4 (missed run) alert both, and so does any other exit (ERROR)' {
        Set-SnapshotAge $script:F 1
        $i = 0
        foreach ($c in 3, 4, 1) {
            Invoke-Snap $script:F $script:S $c "line for $c" | Out-Null
            $i += 2
            (Get-Pings $script:S).Count | Should -Be $i -Because "exit $c"
        }
        $bodies = (Get-Pings $script:S).Body -join "`n"
        $bodies | Should -Match 'node-exit-3'
        $bodies | Should -Match 'node-exit-4'
        $bodies | Should -Match 'error-exit-1'
    }

    It 'the age check fires at 37 h and not at 35 h (node exit 0 both times)' {
        Set-SnapshotAge $script:F 35
        (Invoke-Snap $script:F $script:S 0 'ok').Exit | Should -Be 0
        (Get-Pings $script:S).Count | Should -Be 0 -Because '35 h is inside the 36 h limit'
        Set-SnapshotAge $script:F 37
        $r = Invoke-Snap $script:F $script:S 0 'ok'
        $r.Exit | Should -Be 0 -Because $r.Out
        $p = Get-Pings $script:S
        $p.Count | Should -Be 2
        $p[0].Body | Should -Match 'snapshot-stale'
        ($p.To | Sort-Object) | Should -Be (@($script:Security, $script:TL) | Sort-Object)
    }

    It 'an empty snapshot folder is an alert (no snapshot found), even when node exits 0' {
        (Invoke-Snap $script:F $script:S 0 'ok').Exit | Should -Be 0
        $p = Get-Pings $script:S
        $p.Count | Should -Be 2
        $p[0].Body | Should -Match 'no-snapshot-found'
    }

    It 'a ping the chat does not confirm exits 1 and is retried on the next run (only the missing recipient is pinged again)' {
        Stop-ChatStub $script:S
        $script:S = Start-ChatStub $false
        Set-SnapshotAge $script:F 1
        (Invoke-Snap $script:F $script:S 2 'ALERT: x').Exit | Should -Be 1
        (Get-Pings $script:S).Count | Should -Be 2
        Stop-ChatStub $script:S
        $script:S = Start-ChatStub $true
        (Invoke-Snap $script:F $script:S 2 'ALERT: x').Exit | Should -Be 0
        (Get-Pings $script:S).Count | Should -Be 2 -Because 'neither was recorded as pinged, so both are tried again'
    }

    It 'an ERROR reply from the chat (a non-empty body with no "ping" in it) is not a confirmed ping: exit 1, nobody recorded as pinged, and the next run retries both' {
        $errorBody = '{"error":{"code":"InvalidInput","message":"the argument is not valid JSON"}}'
        foreach ($reply in $errorBody, '{"pong":"p/9#9"}') {
            Stop-ChatStub $script:S
            $script:S = Start-ChatStub $reply
            Remove-Item -LiteralPath $script:F.State -ErrorAction SilentlyContinue
            Set-SnapshotAge $script:F 1
            $r = Invoke-Snap $script:F $script:S 2 'ALERT: x'
            $r.Exit | Should -Be 1 -Because "a reply of $reply must not count as a confirmed ping"
            (Get-Pings $script:S).Count | Should -Be 2 -Because 'both were tried'
            $st = Get-Content -Raw -LiteralPath $script:F.State | ConvertFrom-Json
            @($st.pinged).Count | Should -Be 0 -Because 'no recipient is recorded without a confirmed ping'
            $r.Log | Should -Match 'not confirmed'
            Stop-ChatStub $script:S
            $script:S = Start-ChatStub $true
            (Invoke-Snap $script:F $script:S 2 'ALERT: x').Exit | Should -Be 0
            (Get-Pings $script:S).Count | Should -Be 2 -Because 'the retry pinged both'
            @((Get-Content -Raw -LiteralPath $script:F.State | ConvertFrom-Json).pinged).Count | Should -Be 2
        }
    }

    It 'the worktree guard refuses a plain dir under .worktrees/ (exit 1, not a worktree), the shared repo is untouched, and the failure itself reaches both people' {
        $plain = Join-Path $script:F.Repo '.worktrees/installation-snapshot'
        New-Item -ItemType Directory -Path (Join-Path $plain '.git') -Force | Out-Null
        $reflog = Join-Path $script:F.Repo '.git/logs/HEAD'
        $before = @(Get-Content -LiteralPath $reflog -ErrorAction SilentlyContinue).Count
        $r = Invoke-Snap $script:F $script:S 0 'ok'
        $r.Exit | Should -Be 1
        $r.Log | Should -Match 'not a worktree'
        @(Get-Content -LiteralPath $reflog -ErrorAction SilentlyContinue).Count | Should -Be $before
        (Invoke-Git $script:F.Repo @('rev-parse', '--abbrev-ref', 'HEAD')) | Should -Be 'main'
        $p = Get-Pings $script:S
        $p.Count | Should -Be 2
        $p[0].Body | Should -Match 'WRAPPER ERROR'
    }
}
