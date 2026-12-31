# t/3313: the CI alert summary, run WHOLE as a scheduled task would run it (a child pwsh), with a stand-in `gh` and a real HTTP listener in
# place of the chat daemon. Nothing here reaches GitHub or a collaborator.
# Invoke-Pester ./tests/CiAlertNotify.Tests.ps1

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    Enter-IsolatedLocalAppData
    $script:Scheduled = Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled'
    $script:Notify = Join-Path $script:Scheduled 'ci-alert-notify.ps1'
    . (Join-Path $script:Scheduled 'AlertSummary.ps1')
    $script:Pwsh = (Get-Process -Id $PID).Path
    $script:Route = '2122a993-a582-4233-bd3b-b0ad4eae5384'
    $script:Azure = '1423f0fa-651e-4aab-b2bd-63f45591f67c'

    # The stand-in gh answers by path: the repository, the heartbeat issues, the escalated issues. A file <name>.exit makes that call fail.
    $script:FakeGh = Join-Path $TestDrive 'fake-gh.ps1'
    Set-Content -LiteralPath $script:FakeGh -Value @'
Add-Content -LiteralPath (Join-Path $env:T3313_DIR 'gh.args') -Value ($args -join ' ')
$path = $args[-1]
$name = if ($path -match 'labels=alert-escalated') { 'escalated' } elseif ($path -match 'labels=main-ci-monitor-heartbeat') { 'heartbeat' } else { 'repo' }
Get-Content -Raw -LiteralPath (Join-Path $env:T3313_DIR "$name.json")
$code = Join-Path $env:T3313_DIR "$name.exit"
exit $(if (Test-Path -LiteralPath $code) { [int](Get-Content -Raw -LiteralPath $code) } else { 0 })
'@

    # The stand-in daemon, answering in chat's real shapes. $Mode[<recipient> | 'all'] = 'failed' makes a delivery fail.
    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0); $probe.Start(); $port = $probe.LocalEndpoint.Port; $probe.Stop()
    $script:ChatUri = "http://127.0.0.1:$port/api/mcp/"
    $script:Listener = [Net.HttpListener]::new()
    $script:Listener.Prefixes.Add($script:ChatUri); $script:Listener.Start()
    $script:Calls = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()
    $script:Mode = [System.Collections.Concurrent.ConcurrentDictionary[string, string]]::new()
    $script:Server = Start-ThreadJob -ArgumentList $script:Listener, $script:Calls, $script:Mode -ScriptBlock {
        param($listener, $calls, $mode)
        $pings = @{}
        while ($listener.IsListening) {
            try { $c = $listener.GetContext() } catch { break }
            $call = ([IO.StreamReader]::new($c.Request.InputStream).ReadToEnd() | ConvertFrom-Json).params.arguments
            $in = $call.args[0] | ConvertFrom-Json
            if ($call.command -eq 'redeliver') { $ref = $in.ping; $to = $pings[$ref]; $body = '' }
            else { $ref = "p/1#$($pings.Count + 1)"; $to = $in.to; $body = $in.body; $pings[$ref] = $to }
            $calls.Enqueue((@{ command = $call.command; to = $to; body = $body; ping = $ref } | ConvertTo-Json -Compress))
            $how = if ($mode[$to]) { $mode[$to] } else { $mode['all'] }
            $delivery = if ($how -eq 'failed') { @{ failed = @{ code = 'DaemonUnreachable' } } } else { @{ accepted = $true } }
            $answer = @{ ping = $ref; delivery = $delivery } | ConvertTo-Json -Depth 5 -Compress
            $bytes = [Text.Encoding]::UTF8.GetBytes((@{ result = @{ structuredContent = @{ result = @{ stdout = $answer } } } } | ConvertTo-Json -Depth 6 -Compress))
            $c.Response.ContentType = 'application/json'
            $c.Response.OutputStream.Write($bytes, 0, $bytes.Length); $c.Response.Close()
        }
    }

    function New-Issue([int]$Number, [string[]]$Label = @('alert-escalated'), [string[]]$Assignee = @(), [string]$Author = 'github-actions[bot]') {
        @{ number = $Number; state = 'open'; title = "alert $Number"; user = @{ login = $Author }; labels = @($Label | ForEach-Object { @{ name = $_ } }); assignees = @($Assignee | ForEach-Object { @{ login = $_ } }) }
    }
    # Pages exactly as `gh api --paginate --slurp` prints them: an array of arrays.
    function Set-Gh([string]$Name, [object[]]$Issues) { Set-Content -LiteralPath (Join-Path $script:Dir "$Name.json") -Value ('[' + (ConvertTo-Json -InputObject @($Issues) -Depth 5 -Compress) + ']') }
    function Set-Heartbeat([double]$HoursAgo) {
        $stamp = (Get-Date).ToUniversalTime().AddHours(-$HoursAgo).ToString('yyyy-MM-ddTHH:mm:ssZ')
        Set-Gh 'heartbeat' @(@{ number = 1; state = 'open'; body = "heartbeat: $stamp" })
    }
    function Invoke-Notify([string[]]$Extra = @('-Live')) {
        $env:T3313_DIR = $script:Dir
        $script:Output = @(& $script:Pwsh -NoProfile -File $script:Notify -Dir $script:Dir -ChatUri $script:ChatUri -GhPath $script:FakeGh @Extra 2>&1) -join "`n"
        $LASTEXITCODE
    }
    function Get-Call { @($script:Calls.ToArray() | ForEach-Object { $_ | ConvertFrom-Json }) }
    function Get-State { Get-Content -Raw (Join-Path $script:Dir 'ci-alert-notify-state.json') | ConvertFrom-Json -AsHashtable -DateKind String }
    function Set-SendTime([string]$Owner, [double]$HoursAgo) {
        $s = Get-State
        $s.owners[$Owner].sentAt = (Get-Date).ToUniversalTime().AddHours(-$HoursAgo).ToString('o')
        Set-Content (Join-Path $script:Dir 'ci-alert-notify-state.json') ($s | ConvertTo-Json -Depth 6 -Compress)
    }
}

AfterAll {
    $script:Listener.Stop()
    $script:Server | Remove-Job -Force
    Remove-Item Env:T3313_DIR -ErrorAction SilentlyContinue
    Exit-IsolatedLocalAppData
}

Describe 'CI alert summary (t/3313)' {
    BeforeEach {
        $script:Dir = Join-Path $TestDrive ([guid]::NewGuid().ToString('n'))
        $null = New-Item -ItemType Directory $script:Dir
        $script:Calls.Clear(); $script:Mode.Clear()
        Set-Content -LiteralPath (Join-Path $script:Dir 'repo.json') -Value '{"full_name":"AI-Rosetta-Stone/ai-triad-research"}'
        Set-Heartbeat 1
        Set-Gh 'escalated' @((New-Issue 10), (New-Issue 11))
    }

    It 'sends one message per owner that lists all their issues, and no second one the same day' {
        Set-Gh 'escalated' @((New-Issue 10), (New-Issue 11), (New-Issue 12 @('alert-escalated', 'prod-ac2-sev1')))
        Invoke-Notify | Should -Be 0 -Because $script:Output
        Invoke-Notify | Should -Be 0 -Because $script:Output
        $calls = Get-Call
        $calls.Count | Should -Be 2
        $lead = $calls | Where-Object to -eq $script:Route
        $lead.body | Should -Match '2 open, 2 new'
        $lead.body | Should -Match '#10 `alert 10`'
        $lead.body | Should -Match '#11 `alert 11`'
        ($calls | Where-Object to -eq $script:Azure).body | Should -Match '#12 `alert 12`'
    }

    It 'sends a red new-topic rehearsal, and a test of it, to PowerShell (t/3836)' {
        Set-Gh 'escalated' @((New-Issue 20 @('alert-escalated', 'topic-rehearsal-red')), (New-Issue 21 @('alert-escalated', 'topic-rehearsal-test')))
        Invoke-Notify | Should -Be 0 -Because $script:Output
        $calls = @(Get-Call)
        $calls.Count | Should -Be 1
        $calls[0].to | Should -Be '73fad27e-2c27-4559-be5e-8f2757bd4c58'
        $calls[0].body | Should -Match '2 open'
    }

    It 'says nothing is open in a dry run, and ends without error (t/3855)' {
        Set-Gh 'escalated' @()
        Invoke-Notify @() | Should -Be 0 -Because $script:Output
        $script:Output | Should -Match 'nothing open'
        @(Get-Call).Count | Should -Be 0
    }

    It 'sends nothing to the human: what is assigned to them goes to the route owner only' {
        Set-Gh 'escalated' @(
            (New-Issue 10 @('alert-escalated', 'scheduled-workflow-alert') -Assignee 'jpsnover'),
            (New-Issue 11 -Assignee 'jpsnover' -Author 'someone'),
            (New-Issue 12 @('alert-escalated', 'prod-ac2-sev1') -Assignee 'jpsnover'),
            (New-Issue 13 -Assignee 'stranger'))
        Invoke-Notify | Should -Be 0 -Because $script:Output
        $calls = @(Get-Call)
        $calls.Count | Should -Be 1
        $calls[0].to | Should -Be $script:Route
        $calls[0].body | Should -Match '4 open'
        $calls[0].body | Should -Match 'owner-acked'
    }

    It 'exits 0 while another run holds the lock, and 1 when the lock cannot be opened for another reason' {
        $lock = Join-Path $script:Dir 'ci-alert-notify.lock'
        $held = [IO.File]::Open($lock, 'OpenOrCreate', 'ReadWrite', 'None')
        try { Invoke-Notify | Should -Be 0 -Because $script:Output }
        finally { $held.Dispose() }
        Remove-Item -LiteralPath $lock
        $null = New-Item -ItemType Directory -Path $lock
        Invoke-Notify | Should -Be 1
        Get-Content -Raw (Join-Path $script:Dir 'ci-alert-notify.log') | Should -BeLike '*ERROR*nothing was checked*Next steps:*'
        Get-Call | Should -BeNullOrEmpty
    }

    It 'sends a title as plain text: <name>' -ForEach @(
        @{ name = 'a link and formatting'; title = '**bold** [x](http://evil.test/a) <!-- y -->'; shown = "**bold** [x](http:$([char]0x2215)$([char]0x2215)evil.test$([char]0x2215)a) <!-- y -->" }
        @{ name = 'mentions and refs'; title = '@human see t/12 and p/3#4'; shown = "$([char]0xFF20)human see t$([char]0x2215)12 and p$([char]0x2215)3#4" }
        @{ name = 'backticks that would end the span'; title = 'a `` b ` [y](z)'; shown = "a '' b ' [y](z)" }
        @{ name = 'new lines and control characters'; title = "one`r`ntwo`u{202E}three`u{0007}"; shown = 'one twothree' }
        @{ name = 'nothing at all'; title = ' '; shown = '(no title)' }
    ) {
        $issue = New-Issue 10
        $issue.title = $title
        Set-Gh 'escalated' @($issue)
        Invoke-Notify | Should -Be 0 -Because $script:Output
        $line = @((Get-Call).body -split "`n" | Where-Object { $_ -match '#10 ' })
        $line.Count | Should -Be 1
        $line[0] | Should -BeExactly "- **new** #10 ``$shown`` - https://github.com/AI-Rosetta-Stone/ai-triad-research/issues/10"
    }

    It 'redelivers the same ping for a read failure that was not delivered, then stays quiet for the day' {
        Set-Content (Join-Path $script:Dir 'escalated.exit') 1
        $script:Mode['all'] = 'failed'
        Invoke-Notify | Should -Be 1
        Invoke-Notify | Should -Be 1
        $script:Mode.Clear()
        Invoke-Notify | Should -Be 1
        Invoke-Notify | Should -Be 1
        $calls = Get-Call
        @($calls.command) | Should -Be @('send', 'redeliver', 'redeliver')
        @($calls.ping | Select-Object -Unique).Count | Should -Be 1
    }

    It 'sends again at once for a new issue, listing the old ones as not new' {
        Invoke-Notify | Should -Be 0
        Set-Gh 'escalated' @((New-Issue 10), (New-Issue 11), (New-Issue 13))
        Invoke-Notify | Should -Be 0
        $body = (Get-Call)[1].body
        $body | Should -Match '3 open, 1 new'
        $body | Should -Match '- \*\*new\*\* #13'
        $body | Should -Match '- #10'
    }

    It 'reminds after 24 hours, and not before' {
        Invoke-Notify | Should -Be 0
        Set-SendTime $script:Route 23
        Invoke-Notify | Should -Be 0
        (Get-Call).Count | Should -Be 1
        Set-SendTime $script:Route 25
        Invoke-Notify | Should -Be 0
        (Get-Call)[1].body | Should -Match '2 open, 0 new'
    }

    It 'leaves out an acknowledged issue without sending, and counts it as new when the label is removed' {
        Invoke-Notify | Should -Be 0
        Set-Gh 'escalated' @((New-Issue 10), (New-Issue 11 @('alert-escalated', 'owner-acked')))
        Invoke-Notify | Should -Be 0
        (Get-Call).Count | Should -Be 1
        Set-Gh 'escalated' @((New-Issue 10), (New-Issue 11))
        Invoke-Notify | Should -Be 0
        (Get-Call)[1].body | Should -Match '- \*\*new\*\* #11'
    }

    It 'includes a stale monitor heartbeat' {
        Set-Gh 'escalated' @()
        Set-Heartbeat 20
        Invoke-Notify | Should -Be 0
        (Get-Call).body | Should -Match 'main-ci-monitor may be dead'
    }

    It 'sends nothing when nothing is open' {
        Set-Gh 'escalated' @()
        Invoke-Notify | Should -Be 0
        (Get-Call).Count | Should -Be 0
    }

    It 'keeps an undelivered summary due and redelivers the same ping' {
        $script:Mode['all'] = 'failed'
        Invoke-Notify | Should -Be 1
        $script:Mode.Clear()
        Invoke-Notify | Should -Be 0
        $calls = Get-Call
        $calls[1].command | Should -Be 'redeliver'
        $calls[1].ping | Should -Be $calls[0].ping
        (Get-State).owners[$script:Route].keys | Should -Be @('10', '11')
    }

    It 'sends a fresh ping instead of redelivering one whose list has changed' {
        $script:Mode['all'] = 'failed'
        Invoke-Notify | Should -Be 1
        $script:Mode.Clear()
        Set-Gh 'escalated' @((New-Issue 10))
        Invoke-Notify | Should -Be 0
        (Get-Call)[1].command | Should -Be 'send'
    }

    It 'reports a source it cannot read, once a day, and keeps what was already sent: <name>' -ForEach @(
        @{ name = 'the issue list fails'; break = { Set-Content (Join-Path $script:Dir 'escalated.exit') 1 } }
        @{ name = 'the answer is not a list'; break = { Set-Content (Join-Path $script:Dir 'escalated.json') '{"message":"Not Found"}' } }
        @{ name = 'the repository was renamed'; break = { Set-Content (Join-Path $script:Dir 'repo.json') '{"full_name":"other/repo"}' } }
        @{ name = 'no heartbeat was ever filed'; break = { Set-Gh 'heartbeat' @() } }
    ) {
        Invoke-Notify | Should -Be 0
        . $break
        Invoke-Notify | Should -Be 1
        Invoke-Notify | Should -Be 1
        $calls = Get-Call
        $calls.Count | Should -Be 2
        $calls[1].to | Should -Be $script:Route
        $calls[1].body | Should -Match 'could NOT be read'
        (Get-State).owners[$script:Route].keys | Should -Be @('10', '11')
    }

    It 'prints and writes nothing to anyone without -Live' {
        Invoke-Notify @() | Should -Be 0 -Because $script:Output
        $script:Output | Should -Match '#10 `alert 10`'
        (Get-Call).Count | Should -Be 0
        Test-Path (Join-Path $script:Dir 'ci-alert-notify-state.json') | Should -BeFalse
    }

    It 'rehearses to the named collaborator only, and saves no state' {
        Invoke-Notify @('-RehearseTo', 'someone') | Should -Be 0 -Because $script:Output
        $call = Get-Call
        $call.to | Should -Be 'someone'
        $call.body | Should -Match '^REHEARSAL'
        Test-Path (Join-Path $script:Dir 'ci-alert-notify-state.json') | Should -BeFalse
    }

    It 'runs from the installed layout, finding the verdict helper beside it' {
        $installed = Join-Path $script:Dir 'installed'
        $null = New-Item -ItemType Directory $installed
        $null = & $script:Pwsh -NoProfile -File (Join-Path $script:Scheduled 'Install-ScheduledTaskScripts.ps1') -Destination $installed
        $repoCopy = $script:Notify
        try {
            $script:Notify = Join-Path $installed 'ci-alert-notify.ps1'
            Invoke-Notify | Should -Be 0 -Because $script:Output
            $script:Output | Should -Not -Match 'repo layout'
        } finally { $script:Notify = $repoCopy }
        (Get-Call).body | Should -Match '#10 `alert 10`'
    }

    It 'warns when it falls back to the repo copy of the verdict helper' {
        Invoke-Notify | Should -Be 0 -Because $script:Output
        $script:Output | Should -Match 'WARN: ci-alert-notify: CiAlertEscalationVerdict.ps1 is not beside this script'
    }

    It 'writes a warning to the log when the state cannot be used: <name>' -ForEach @(
        @{ name = 'no owners'; state = '{"other":1}'; expect = 'WARN: the state file has no owners' }
        @{ name = 'a bad owner record'; state = '{"owners":{"2122a993-a582-4233-bd3b-b0ad4eae5384":"x"}}'; expect = 'WARN: alert summary: unreadable record' }
    ) {
        Set-Content (Join-Path $script:Dir 'ci-alert-notify-state.json') $state
        Invoke-Notify | Should -Be 0 -Because $script:Output
        Get-Content -Raw (Join-Path $script:Dir 'ci-alert-notify.log') | Should -Match $expect
    }

    It 'never changes anything on GitHub' {
        Invoke-Notify | Should -Be 0
        Get-Content (Join-Path $script:Dir 'gh.args') | ForEach-Object { $_ | Should -Match '^api (--paginate --slurp )?repos/' }
    }
}

Describe 'alert summary planner' {
    It 'forgets an owner who has nothing open' {
        $plan = Get-AlertSummaryPlan -Items @() -State @{ o = @{ keys = @('1'); sentAt = '2026-01-01T00:00:00Z' } } -Now ([datetime]::UtcNow)
        $plan.Send | Should -BeFalse
        $plan.Entry | Should -BeNullOrEmpty
    }
}
