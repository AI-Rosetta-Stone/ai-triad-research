# t/2951: the data-compliance notifier and its watchdog, run WHOLE as the scheduled task would run them (a child pwsh), with a stand-in `gh`
# and a real HTTP listener in place of the chat daemon. Nothing here reaches GitHub or a collaborator.
# Invoke-Pester ./tests/DataComplianceNotify.Tests.ps1

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    Enter-IsolatedLocalAppData   # t/2956: wrapper start markers must not reach the real logs
    # t/2802: this file names ai-triad-data issues; keep every child process off the real data checkout anyway.
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $null = Enter-IsolatedDataRoot
    $script:Notify = Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled' 'data-compliance-notify.ps1'
    $script:Watchdog = Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled' 'data-compliance-notify-watchdog.ps1'
    $script:Pwsh = (Get-Process -Id $PID).Path
    $script:Linguist = '498c2ebf-98d4-4c1e-b4dd-25416cc415d5'
    $script:PowerShellRole = '73fad27e-2c27-4559-be5e-8f2757bd4c58'
    $script:Lead = 'cad2074a-520d-414b-a665-d505a9d24de5'

    # The stand-in gh: records its arguments and answers by path (label, an issue's events, the open-issue list), exiting with that file's code.
    $script:FakeGh = Join-Path $TestDrive 'fake-gh.ps1'
    Set-Content -LiteralPath $script:FakeGh -Value @'
Add-Content -LiteralPath (Join-Path $env:T2951_DIR 'gh.args') -Value ($args -join ' ')
$path = $args[-1]
$name = if ($path -match '/labels/') { 'label' } elseif ($path -match '/issues/(\d+)/events') { "events-$($Matches[1])" } else { 'gh' }
$file = Join-Path $env:T2951_DIR "$name.json"
if (Test-Path -LiteralPath $file) { Get-Content -Raw -LiteralPath $file } elseif ($name -like 'events-*') { '[[]]' }
$fails = Join-Path $env:T2951_DIR "$name.fails"   # fail this many calls first, as gh does with no network
if (Test-Path -LiteralPath $fails) {
    $left = [int](Get-Content -Raw -LiteralPath $fails)
    if ($left -gt 0) { Set-Content -LiteralPath $fails -Value ($left - 1); Write-Error 'error connecting to api.github.com' -ErrorAction Continue; exit 1 }
}
$stderr = Join-Path $env:T2951_DIR "$name.stderr"
if (Test-Path -LiteralPath $stderr) { Write-Error (Get-Content -Raw -LiteralPath $stderr).Trim() -ErrorAction Continue }
$code = Join-Path $env:T2951_DIR "$name.exit"
exit $(if (Test-Path -LiteralPath $code) { [int](Get-Content -Raw -LiteralPath $code) } else { 0 })
'@

    # The stand-in daemon, answering in chat's real shapes: send and redeliver return a ping ref AND a delivery outcome. $Sent keeps the messages of
    # `send`, $Redelivered the refs of `redeliver`. $Mode[<issue number> | 'all' | 'redeliver'] = 'failed' | 'unknown' | 'refused' | 'conflict'.
    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0); $probe.Start(); $port = $probe.LocalEndpoint.Port; $probe.Stop()
    $script:ChatUri = "http://127.0.0.1:$port/api/mcp/"
    $script:Listener = [Net.HttpListener]::new()
    $script:Listener.Prefixes.Add($script:ChatUri); $script:Listener.Start()
    $script:Sent = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()
    $script:Redelivered = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()
    $script:Mode = [System.Collections.Concurrent.ConcurrentDictionary[string, string]]::new()
    $script:Server = Start-ThreadJob -ArgumentList $script:Listener, $script:Sent, $script:Redelivered, $script:Mode -ScriptBlock {
        param($listener, $sent, $redelivered, $mode)
        while ($listener.IsListening) {
            try { $c = $listener.GetContext() } catch { break }
            $call = ([IO.StreamReader]::new($c.Request.InputStream).ReadToEnd() | ConvertFrom-Json).params.arguments
            $msg = $call.args[0]; $in = $msg | ConvertFrom-Json
            $how = $mode['all']
            if ($call.command -eq 'redeliver') { $redelivered.Enqueue($in.ping); if ($mode['redeliver']) { $how = $mode['redeliver'] }; $ref = $in.ping }
            else { $sent.Enqueue($msg); $ref = "p/1#$($sent.Count)"; foreach ($k in @($mode.Keys)) { if ($in.body -match [regex]::Escape("#$k is open")) { $how = $mode[$k] } } }
            $answer = switch ($how) {
                'failed' { @{ ping = $ref; delivery = @{ failed = @{ code = 'DaemonUnreachable' } } } }
                'unknown' { @{ ping = $ref; delivery = $null } }
                'refused' { @{ error = @{ code = 'Busy'; message = 'ping store locked' } } }
                'conflict' { @{ error = @{ code = 'Conflict'; message = 'no retryable failure' } } }
                default { @{ ping = $ref; delivery = @{ accepted = $true } } }
            }
            $bytes = [Text.Encoding]::UTF8.GetBytes((@{ result = @{ structuredContent = @{ result = @{ stdout = ($answer | ConvertTo-Json -Depth 5 -Compress) } } } } | ConvertTo-Json -Depth 6 -Compress))
            $c.Response.ContentType = 'application/json'
            $c.Response.OutputStream.Write($bytes, 0, $bytes.Length); $c.Response.Close()
        }
    }

    function New-Issue([int]$Number, [string]$State = 'open', [string]$Title = 'Data: citation-link integrity offender(s) on push') { @{ number = $Number; state = $State; title = $Title } }
    # Pages exactly as `gh api --paginate --slurp` prints them: an array of arrays.
    function Set-Gh([object[]]$Pages, [int]$Exit = 0, [string]$Raw) {
        $json = if ($PSBoundParameters.ContainsKey('Raw')) { $Raw } else { '[' + (($Pages | ForEach-Object { ConvertTo-Json -InputObject @($_) -Depth 4 -Compress }) -join ',') + ']' }
        Set-Content -LiteralPath (Join-Path $script:Dir 'gh.json') -Value $json
        Set-Content -LiteralPath (Join-Path $script:Dir 'gh.exit') -Value $Exit
    }
    function Set-Event([int]$Number, [string]$Type, [double]$HoursAgo) {
        Set-Content -LiteralPath (Join-Path $script:Dir "events-$Number.json") -Value ('[[{{"event":"{0}","created_at":"{1}"}}]]' -f $Type, (Get-Date).ToUniversalTime().AddHours(-$HoursAgo).ToString('yyyy-MM-ddTHH:mm:ssZ'))
    }
    function Invoke-Notify([string]$Uri = $script:ChatUri) {
        $env:T2951_DIR = $script:Dir
        $null = & $script:Pwsh -NoProfile -File $script:Notify -Dir $script:Dir -ChatUri $Uri -GhPath $script:FakeGh -LookupRetrySeconds 0 2>&1
        $LASTEXITCODE
    }
    function Invoke-Watchdog([string]$Uri = $script:ChatUri) {
        $null = & $script:Pwsh -NoProfile -File $script:Watchdog -Dir $script:Dir -ChatUri $Uri -TaskName '' -CiAlertTaskName '' -DriftTaskName '' 2>&1
        $LASTEXITCODE
    }
    function Get-Sent { @($script:Sent.ToArray() | ForEach-Object { $_ | ConvertFrom-Json }) }
    function Get-StateKey { $p = Join-Path $script:Dir 'data-compliance-notify-state.json'; @((Get-Content -Raw $p | ConvertFrom-Json -AsHashtable).Keys | Sort-Object) }
    function Get-Stamp { Join-Path $script:Dir 'data-compliance-notify-last-success.json' }
    function Set-SendTime([string]$Key, [double]$HoursAgo) {
        $p = Join-Path $script:Dir 'data-compliance-notify-state.json'
        $s = Get-Content -Raw $p | ConvertFrom-Json -AsHashtable -DateKind String
        $s[$Key] = @{ sentAt = (Get-Date).ToUniversalTime().AddHours(-$HoursAgo).ToString('o') }
        Set-Content $p ($s | ConvertTo-Json -Compress)
    }
}

AfterAll {
    $script:Listener.Stop()
    $script:Server | Remove-Job -Force
    Remove-Item Env:T2951_DIR -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
    Exit-IsolatedLocalAppData
}

Describe 'data-compliance notifier' {
    BeforeEach {
        $script:Dir = Join-Path $TestDrive ([guid]::NewGuid().ToString('n'))
        $null = New-Item -ItemType Directory $script:Dir
        $script:Sent.Clear(); $script:Redelivered.Clear(); $script:Mode.Clear()
        Set-Content (Join-Path $script:Dir 'label.json') '{"name":"data-compliance"}'
    }

    It 'a label lookup that fails twice and then answers is retried, and the run completes (t/3040)' {
        Set-Content (Join-Path $script:Dir 'label.fails') '2'
        Set-Gh @( , @((New-Issue 200)) )
        Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 1
        $log = Get-Content -Raw (Join-Path $script:Dir 'data-compliance-notify.log')
        $log | Should -Match 'WARN: the data-compliance label lookup .* failed \(gh exit 1\): .*error connecting.*attempt 2 of 3'
    }
    It 'a label lookup that keeps failing stops after 3 attempts and reports gh, not a missing label (t/3040)' {
        Set-Content (Join-Path $script:Dir 'label.fails') '9'
        Set-Gh @( , @((New-Issue 200)) )
        Invoke-Notify | Should -Be 1
        $log = Get-Content -Raw (Join-Path $script:Dir 'data-compliance-notify.log')
        $log | Should -Match 'ERROR: .*lookup .* failed \(gh exit 1\): .*error connecting.*3 attempts'
        $log | Should -Not -Match 'label was not found'
        $log | Should -Match 'ERROR: .*Goal: .*Problem: .*Location: .*Next Steps: .*gh auth status'
        @(Get-Content (Join-Path $script:Dir 'gh.args') | Where-Object { $_ -match '/labels/' }).Count | Should -Be 3
        @(Get-Sent).Count | Should -Be 0
        Test-Path (Get-Stamp) | Should -BeFalse
    }
    It 'a 404 for the label says it was not found, without a retry (t/3040)' {
        Set-Content (Join-Path $script:Dir 'label.stderr') 'gh: Not Found (HTTP 404)'
        Set-Content (Join-Path $script:Dir 'label.exit') '1'
        Set-Gh @( , @((New-Issue 200)) )
        Invoke-Notify | Should -Be 1
        (Get-Content -Raw (Join-Path $script:Dir 'data-compliance-notify.log')) | Should -Match 'Goal: .*Problem: the data-compliance label was not found.*Location: .*Next Steps: .*create the label'
        @(Get-Content (Join-Path $script:Dir 'gh.args') | Where-Object { $_ -match '/labels/' }).Count | Should -Be 1
    }

    It 'sends each open issue once, reads every page, and stamps success' {
        Set-Gh @( , @((New-Issue 200)); , @((New-Issue 301), @{ number = 5; state = 'open'; title = 'a PR'; pull_request = @{ url = 'x' } }) )
        Invoke-Notify | Should -Be 0
        @((Get-Sent).to) | Should -Be @($script:Linguist, $script:Linguist)
        (Get-Sent)[0].body | Should -Match 'ai-triad-data#200 is open'
        (Get-Content (Join-Path $script:Dir 'gh.args'))[1] | Should -Match '^api --paginate --slurp .*labels=data-compliance&state=open&per_page=100$'
        (Get-Content -Raw (Get-Stamp) | ConvertFrom-Json).open | Should -Be 2
        Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 2 -Because 'nothing is due again within 24 h'
    }

    # The titles the ai-triad-data workflows create (read 2026-12-23), each as that workflow writes it.
    It 'routes <Title>' -ForEach @(
        @{ Title = 'Data: summaries lost their key points or claims on push'; To = 'PowerShell'; Known = $true }
        @{ Title = 'Data: citation-link integrity offender(s) on push'; To = 'Linguist'; Known = $true }
        @{ Title = 'Data: source_index staleness (citation leg-c, advisory) on push'; To = 'Linguist'; Known = $true }
        @{ Title = 'Data: source_index stale AFTER regen (post-regen leg-c red)'; To = 'Linguist'; Known = $true }
        @{ Title = 'Data: post-regen leg-c could NOT be evaluated'; To = 'Linguist'; Known = $true }
        @{ Title = '[dry-run] Data: source_index.json regeneration failed'; To = 'Linguist'; Known = $true }
        @{ Title = 'Data: embeddings regeneration failed'; To = 'Linguist'; Known = $true }
        @{ Title = 'Data boundary: BDI decomposition violation on push'; To = 'Linguist'; Known = $true }
        @{ Title = 'Data boundary: unacknowledged taxonomy node removal on push'; To = 'Linguist'; Known = $true }
        @{ Title = 'Large-file guard: tracked-file size threshold breach'; To = 'Linguist'; Known = $true }
        @{ Title = 'data main advanced without CI'; To = 'Linguist'; Known = $true }
        @{ Title = 'main-without-ci check could NOT run'; To = 'Linguist'; Known = $true }
        @{ Title = 'something nobody has seen: summary'; To = 'Linguist'; Known = $false }
    ) {
        Set-Gh @( , @((New-Issue 9 'open' $Title)) )
        Invoke-Notify | Should -Be 0
        (Get-Sent)[0].to | Should -Be $(if ($To -eq 'PowerShell') { $script:PowerShellRole } else { $script:Linguist })
        $warned = (Get-Content -Raw (Join-Path $script:Dir 'data-compliance-notify.log')) -match 'title of no known class'
        $warned | Should -Be (-not $Known)
    }

    It 'sends again after 24 h, and not before' {
        Set-Gh @( , @((New-Issue 200)) )
        Invoke-Notify | Should -Be 0
        Set-SendTime '200' 23
        Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 1
        Set-SendTime '200' 25
        Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 2
        (Get-Sent)[1].body | Should -Match '\(still open,'
    }

    It 'forgets a closed issue, so reopening it sends at once' {
        Set-Gh @( , @((New-Issue 200)) ); Invoke-Notify | Should -Be 0
        Set-Gh @( , @() ); Invoke-Notify | Should -Be 0
        @(Get-StateKey).Count | Should -Be 0
        Set-Gh @( , @((New-Issue 200)) ); Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 2
    }

    It 'sends at once an issue closed AND reopened between two runs, and only once' {
        Set-Gh @( , @((New-Issue 200)) ); Invoke-Notify | Should -Be 0
        Set-SendTime '200' 5
        Set-Event 200 'reopened' 2
        Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 2
        (Get-Sent)[1].body | Should -Match '\(reopened,'
        Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 2
    }

    It 'ignores a reopening older than the last message' {
        Set-Gh @( , @((New-Issue 200)) ); Invoke-Notify | Should -Be 0
        Set-Event 200 'reopened' 30
        Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 1
    }

    It 'fails when the events of a sent issue cannot be read' {
        Set-Gh @( , @((New-Issue 200)) ); Invoke-Notify | Should -Be 0
        Set-Content (Join-Path $script:Dir 'events-200.exit') 1
        Invoke-Notify | Should -Be 1
    }

    It 'a ping written but not delivered (<Outcome>) is not success, and the next run redelivers that ping without a second one' -ForEach @(
        @{ Outcome = 'failed' }, @{ Outcome = 'unknown' }
    ) {
        Set-Gh @( , @((New-Issue 200), (New-Issue 201)) )
        $script:Mode['200'] = $Outcome
        Invoke-Notify | Should -Be 1
        Test-Path (Get-Stamp) | Should -BeFalse
        (Get-Content -Raw (Join-Path $script:Dir 'data-compliance-notify.log')) | Should -Match '#200 was not delivered.*written but not delivered'
        $script:Mode.Clear()
        Invoke-Notify | Should -Be 0
        @($script:Redelivered.ToArray()) | Should -Be @('p/1#1')
        @(Get-Sent).Count | Should -Be 2 -Because 'the two first sends; the retry was a redelivery'
        Test-Path (Get-Stamp) | Should -BeTrue
        Invoke-Notify | Should -Be 0
        @($script:Redelivered.ToArray()).Count | Should -Be 1
    }

    It 'a redelivery that fails again stays pending' {
        Set-Gh @( , @((New-Issue 200)) )
        $script:Mode['200'] = 'failed'; Invoke-Notify | Should -Be 1
        $script:Mode['redeliver'] = 'failed'; Invoke-Notify | Should -Be 1
        @(Get-Sent).Count | Should -Be 1
        Test-Path (Get-Stamp) | Should -BeFalse
    }

    It 'sends anew when chat will not redeliver the pending ping' {
        Set-Gh @( , @((New-Issue 200)) )
        $script:Mode['200'] = 'unknown'; Invoke-Notify | Should -Be 1
        $script:Mode.Clear(); $script:Mode['redeliver'] = 'conflict'
        Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 2
    }

    It 'a refused send is not recorded and does not advance the stamp; the others are sent; the next run retries only it' {
        Set-Gh @( , @((New-Issue 200), (New-Issue 201)) )
        $script:Mode['200'] = 'refused'
        Invoke-Notify | Should -Be 1
        @(Get-Sent).Count | Should -Be 2
        Get-StateKey | Should -Be @('201')
        Test-Path (Get-Stamp) | Should -BeFalse
        $script:Mode.Clear(); $script:Sent.Clear()
        Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 1
        (Get-Sent)[0].body | Should -Match '#200 is open'
        Test-Path (Get-Stamp) | Should -BeTrue
    }

    It 'an unreachable daemon records nothing and fails' {
        Set-Gh @( , @((New-Issue 200)) )
        Invoke-Notify -Uri 'http://127.0.0.1:9/api/mcp' | Should -Be 1
        @(Get-StateKey).Count | Should -Be 0
        Test-Path (Get-Stamp) | Should -BeFalse
    }

    It 'a successful scan that finds no issue at all is a success' {
        Set-Gh @( , @() )
        Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 0
        (Get-Content -Raw (Get-Stamp) | ConvertFrom-Json).open | Should -Be 0
    }

    It 'fails, with no stamp, when the label does not exist there (wrong or renamed repo or label)' {
        Set-Gh @( , @() )
        Set-Content (Join-Path $script:Dir 'label.json') '{"message":"Not Found"}'
        Set-Content (Join-Path $script:Dir 'label.exit') 1
        Invoke-Notify | Should -Be 1
        Test-Path (Get-Stamp) | Should -BeFalse
    }

    It 'fails, with no stamp, on <Name>' -ForEach @(
        @{ Name = 'a gh error'; Raw = '[[]]'; Exit = 1 }
        @{ Name = 'an empty answer'; Raw = ''; Exit = 0 }
        @{ Name = 'a truncated answer'; Raw = '[[{"number":6,"state":"op'; Exit = 0 }
        @{ Name = 'an error object instead of pages'; Raw = '{"message":"Bad credentials"}'; Exit = 0 }
        @{ Name = 'an error object as a page'; Raw = '[{"message":"rate limited"}]'; Exit = 0 }
        @{ Name = 'an item with no state'; Raw = '[[{"number":6,"title":"t"}]]'; Exit = 0 }
    ) {
        Set-Gh -Raw $Raw -Exit $Exit
        Invoke-Notify | Should -Be 1
        Test-Path (Get-Stamp) | Should -BeFalse
        @(Get-Sent).Count | Should -Be 0
        (Get-Content -Raw (Join-Path $script:Dir 'data-compliance-notify-last-run.json') | ConvertFrom-Json).exit | Should -Be 1
    }

    It 'a second run while one holds the lock does nothing' {
        Set-Gh @( , @((New-Issue 200)) )
        # Held with a permissive share mode: only a run that asks for the file EXCLUSIVELY is kept out, which is what keeps two runs apart.
        $held = [IO.File]::Open((Join-Path $script:Dir 'data-compliance-notify.lock'), 'OpenOrCreate', 'ReadWrite', 'ReadWrite')
        try {
            Invoke-Notify | Should -Be 0
            @(Get-Sent).Count | Should -Be 0
            Test-Path (Get-Stamp) | Should -BeFalse
        } finally { $held.Dispose() }
    }

    It 'a corrupt state file is a WARN and a resend, never a silent skip' {
        Set-Gh @( , @((New-Issue 200)) )
        Set-Content (Join-Path $script:Dir 'data-compliance-notify-state.json') '{not json'
        Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 1
        (Get-Content -Raw (Join-Path $script:Dir 'data-compliance-notify.log')) | Should -Match 'WARN: state file unreadable'
    }
}

Describe 'data-compliance notifier watchdog' {
    BeforeEach {
        $script:Dir = Join-Path $TestDrive ([guid]::NewGuid().ToString('n'))
        $null = New-Item -ItemType Directory $script:Dir
        $script:Sent.Clear(); $script:Redelivered.Clear(); $script:Mode.Clear()
        Set-Content (Join-Path $script:Dir 'label.json') '{"name":"data-compliance"}'
    }

    BeforeAll {
        function Set-Record([double]$StampMinutesAgo, [int]$Exit = 0) {
            Set-Content (Get-Stamp) (@{ at = (Get-Date).ToUniversalTime().AddMinutes(-$StampMinutesAgo).ToString('yyyy-MM-ddTHH:mm:ssZ') } | ConvertTo-Json)
            Set-Content (Join-Path $script:Dir 'data-compliance-notify-last-run.json') (@{ exit = $Exit; error = 'boom' } | ConvertTo-Json)
        }
    }

    It 'is quiet when the last success is recent and the last run exited 0' {
        Set-Record 30
        Invoke-Watchdog | Should -Be 0
        @(Get-Sent).Count | Should -Be 0
    }

    It 'tells the DevOps Lead when the notifier never ran' {
        Invoke-Watchdog | Should -Be 0
        @(Get-Sent).to | Should -Be @($script:Lead)
        (Get-Sent)[0].body | Should -Match 'no-success-ever,no-last-run-record'
    }

    It 'alerts on a stale stamp and on a failed run, after a real failed notifier run too' {
        Set-Record 200
        Invoke-Watchdog | Should -Be 0
        (Get-Sent)[0].body | Should -Match ': stale\.'
        Set-Gh -Raw '' -Exit 1; Invoke-Notify | Should -Be 1
        Invoke-Watchdog | Should -Be 0
        (Get-Sent)[1].body | Should -Match 'stale,last-run-failed'
        @(Get-Sent).to | Should -Be @($script:Lead, $script:Lead)
    }

    It 'pings once per state, again after 24 h, and clears on recovery' {
        Invoke-Watchdog | Should -Be 0
        Invoke-Watchdog | Should -Be 0
        @(Get-Sent).Count | Should -Be 1
        $p = Join-Path $script:Dir 'data-compliance-notify-watchdog-state.json'
        Set-Content $p (@{ key = 'no-success-ever,no-last-run-record'; at = (Get-Date).ToUniversalTime().AddHours(-25).ToString('o') } | ConvertTo-Json)
        Invoke-Watchdog | Should -Be 0
        @(Get-Sent).Count | Should -Be 2
        Set-Record 5
        Invoke-Watchdog | Should -Be 0
        Test-Path $p | Should -BeFalse
    }

    It 'sees a run that was killed half way, though the last success is still fresh' {
        Set-Record 30
        Set-Content (Join-Path $script:Dir 'data-compliance-notify-last-run.json') (@{ startedAt = (Get-Date).ToUniversalTime().AddMinutes(-20).ToString('yyyy-MM-ddTHH:mm:ssZ'); exit = $null } | ConvertTo-Json)
        Invoke-Watchdog | Should -Be 0
        (Get-Sent)[0].body | Should -Match ': run-did-not-finish\.'
    }

    It 'leaves a run that has only just started alone' {
        Set-Record 30
        Set-Content (Join-Path $script:Dir 'data-compliance-notify-last-run.json') (@{ startedAt = (Get-Date).ToUniversalTime().AddMinutes(-2).ToString('yyyy-MM-ddTHH:mm:ssZ'); exit = $null } | ConvertTo-Json)
        Invoke-Watchdog | Should -Be 0
        @(Get-Sent).Count | Should -Be 0
    }

    It 'the notifier marks itself running before it reads anything, so a kill leaves that mark' {
        Set-Gh @( , @((New-Issue 200)) )
        Set-Content -LiteralPath (Join-Path $script:Dir 'label.json') '{"name":"data-compliance"}'
        $slow = Join-Path $script:Dir 'killing-gh.ps1'
        Set-Content $slow "Stop-Process -Id `$PID -Force"
        $env:T2951_DIR = $script:Dir
        $null = & $script:Pwsh -NoProfile -File $script:Notify -Dir $script:Dir -ChatUri $script:ChatUri -GhPath $slow 2>&1
        $run = Get-Content -Raw (Join-Path $script:Dir 'data-compliance-notify-last-run.json') | ConvertFrom-Json
        $run.exit | Should -BeNullOrEmpty
        $run.startedAt | Should -Not -BeNullOrEmpty
    }

    It 'reports the notifier task as <Reason>' -ForEach @(
        @{ Task = "@{ State = 'Missing' }"; Reason = 'task-missing' }
        @{ Task = "@{ State = 'Disabled' }"; Reason = 'task-disabled' }
        @{ Task = "@{ State = 'Ready'; Result = 267014 }"; Reason = 'task-result-267014' }
        @{ Task = "throw 'access denied'"; Reason = 'task-unreadable' }
        @{ Task = '$null'; Reason = 'scheduler-unavailable' }
    ) {
        Set-Record 30
        $null = & $script:Pwsh -NoProfile -Command "& '$($script:Watchdog)' -Dir '$($script:Dir)' -ChatUri '$($script:ChatUri)' -CiAlertTaskName '' -DriftTaskName '' -GetTaskInfo { $Task }" 2>&1
        $LASTEXITCODE | Should -Be 0
        (Get-Sent)[0].body | Should -Match ": $Reason\."
    }

    It 'is quiet for a task that is <Name>' -ForEach @(
        @{ Name = 'healthy'; Task = "@{ State = 'Ready'; Result = 0 }" }
        @{ Name = 'running'; Task = "@{ State = 'Running'; Result = 267009 }" }
    ) {
        Set-Record 30
        $null = & $script:Pwsh -NoProfile -Command "& '$($script:Watchdog)' -Dir '$($script:Dir)' -ChatUri '$($script:ChatUri)' -CiAlertTaskName '' -DriftTaskName '' -GetTaskInfo { $Task }" 2>&1
        @(Get-Sent).Count | Should -Be 0
    }

    It 'reports, with its own task lookup, a host where the Task Scheduler cmdlets are not there' {
        Set-Record 30
        $cmd = "Import-Module Microsoft.PowerShell.Management, Microsoft.PowerShell.Utility; `$PSModuleAutoLoadingPreference = 'None'; & '$($script:Watchdog)' -Dir '$($script:Dir)' -ChatUri '$($script:ChatUri)'"
        $null = & $script:Pwsh -NoProfile -Command $cmd 2>&1
        $LASTEXITCODE | Should -Be 0
        (Get-Sent)[0].body | Should -Match ': scheduler-unavailable\.'
    }

    Context 'the CI alert job (t/3479)' {
        BeforeAll {
            function Set-CiStamp([double]$MinutesAgo) {
                Set-Content (Join-Path $script:Dir 'ci-alert-notify-last-success.json') (@{ at = (Get-Date).ToUniversalTime().AddMinutes(-$MinutesAgo).ToString('yyyy-MM-ddTHH:mm:ssZ') } | ConvertTo-Json)
            }
            function Invoke-CiWatch([string]$CiTask = "@{ State = 'Ready'; Result = 0 }") {
                $task = "param(`$n) if (`$n -eq 'ci') { $CiTask } else { @{ State = 'Ready'; Result = 0 } }"
                $null = & $script:Pwsh -NoProfile -Command "& '$($script:Watchdog)' -Dir '$($script:Dir)' -ChatUri '$($script:ChatUri)' -CiAlertTaskName 'ci' -DriftTaskName '' -GetTaskInfo { $task }" 2>&1
                $LASTEXITCODE
            }
        }

        It 'is quiet when both jobs are healthy' {
            Set-Record 30; Set-CiStamp 30
            Invoke-CiWatch | Should -Be 0
            @(Get-Sent).Count | Should -Be 0
        }

        It 'reports <Reason> and does not blame the data-compliance notifier' -ForEach @(
            @{ Stamp = -1; Task = "@{ State = 'Ready'; Result = 0 }"; Reason = 'ci-alert-no-success-ever' }
            @{ Stamp = 200; Task = "@{ State = 'Ready'; Result = 0 }"; Reason = 'ci-alert-stale' }
            @{ Stamp = 30; Task = "@{ State = 'Missing' }"; Reason = 'ci-alert-task-missing' }
            @{ Stamp = 30; Task = "@{ State = 'Disabled' }"; Reason = 'ci-alert-task-disabled' }
            @{ Stamp = 30; Task = "@{ State = 'Ready'; Result = 1 }"; Reason = 'ci-alert-task-result-1' }
            @{ Stamp = 30; Task = "throw 'access denied'"; Reason = 'ci-alert-task-unreadable' }
        ) {
            Set-Record 30
            if ($Stamp -ge 0) { Set-CiStamp $Stamp }
            Invoke-CiWatch $Task | Should -Be 0
            (Get-Sent)[0].to | Should -Be $script:Lead
            (Get-Sent)[0].body | Should -Match "CI alert job WATCHDOG.*: $Reason\."
            (Get-Sent)[0].body | Should -Not -Match 'Data-compliance notifier WATCHDOG'
        }

        It 'reports both jobs in one message when both are broken' {
            Set-CiStamp 200
            Invoke-CiWatch | Should -Be 0
            @(Get-Sent).Count | Should -Be 1
            (Get-Sent)[0].body | Should -Match 'Data-compliance notifier WATCHDOG'
            (Get-Sent)[0].body | Should -Match 'CI alert job WATCHDOG.*: ci-alert-stale\.'
        }
    }

    Context 'the shared-folder check (t/3537)' {
        BeforeAll {
            function Set-DriftStamp([double]$MinutesAgo) {
                Set-Content (Join-Path $script:Dir 'shared-checkout-drift-last-success.json') (@{ at = (Get-Date).ToUniversalTime().AddMinutes(-$MinutesAgo).ToString('yyyy-MM-ddTHH:mm:ssZ') } | ConvertTo-Json)
            }
            function Invoke-DriftWatch([string]$DriftTask = "@{ State = 'Ready'; Result = 0 }") {
                $task = "param(`$n) if (`$n -eq 'drift') { $DriftTask } else { @{ State = 'Ready'; Result = 0 } }"
                $null = & $script:Pwsh -NoProfile -Command "& '$($script:Watchdog)' -Dir '$($script:Dir)' -ChatUri '$($script:ChatUri)' -CiAlertTaskName '' -DriftTaskName 'drift' -GetTaskInfo { $task }" 2>&1
                $LASTEXITCODE
            }
        }

        It 'is quiet with a recent success, even when the last run failed' {
            Set-Record 30; Set-DriftStamp 150
            Invoke-DriftWatch "@{ State = 'Ready'; Result = 1 }" | Should -Be 0
            @(Get-Sent).Count | Should -Be 0
        }

        It 'reports <Reason>' -ForEach @(
            @{ Stamp = -1; Task = "@{ State = 'Ready'; Result = 0 }"; Reason = 'drift-no-success-ever' }
            @{ Stamp = 200; Task = "@{ State = 'Ready'; Result = 0 }"; Reason = 'drift-stale' }
            @{ Stamp = 30; Task = "@{ State = 'Missing' }"; Reason = 'drift-task-missing' }
            @{ Stamp = 30; Task = "@{ State = 'Disabled' }"; Reason = 'drift-task-disabled' }
            @{ Stamp = 30; Task = "throw 'access denied'"; Reason = 'drift-task-unreadable' }
        ) {
            Set-Record 30
            if ($Stamp -ge 0) { Set-DriftStamp $Stamp }
            Invoke-DriftWatch $Task | Should -Be 0
            (Get-Sent)[0].to | Should -Be $script:Lead
            (Get-Sent)[0].body | Should -Match "Shared-folder check WATCHDOG.*: $Reason\."
            (Get-Sent)[0].body | Should -Not -Match 'Data-compliance notifier WATCHDOG'
        }
    }

    It 'does not record a ping that was written but not delivered, and redelivers it' {
        $script:Mode['all'] = 'failed'
        Invoke-Watchdog | Should -Be 1
        $script:Mode.Clear()
        Invoke-Watchdog | Should -Be 0
        @($script:Redelivered.ToArray()) | Should -Be @('p/1#1')
        @(Get-Sent).Count | Should -Be 1
        Invoke-Watchdog | Should -Be 0
        @($script:Redelivered.ToArray()).Count | Should -Be 1
    }

    It 'does not record a ping to an unreachable daemon' {
        Invoke-Watchdog -Uri 'http://127.0.0.1:9/api/mcp' | Should -Be 1
        Test-Path (Join-Path $script:Dir 'data-compliance-notify-watchdog-state.json') | Should -BeFalse
    }
}
