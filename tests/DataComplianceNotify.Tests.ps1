# t/2951: the data-compliance notifier and its watchdog, run WHOLE as the scheduled task would run them (a child pwsh), with a stand-in `gh`
# and a real HTTP listener in place of the chat daemon. Nothing here reaches GitHub or a collaborator.
# Invoke-Pester ./tests/DataComplianceNotify.Tests.ps1

BeforeAll {
    $script:Notify = Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled' 'data-compliance-notify.ps1'
    $script:Watchdog = Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled' 'data-compliance-notify-watchdog.ps1'
    $script:Pwsh = (Get-Process -Id $PID).Path
    $script:Linguist = '498c2ebf-98d4-4c1e-b4dd-25416cc415d5'
    $script:PowerShellRole = '73fad27e-2c27-4559-be5e-8f2757bd4c58'
    $script:Lead = 'cad2074a-520d-414b-a665-d505a9d24de5'

    # The stand-in gh: records its arguments, prints gh.json and exits with gh.exit.
    $script:FakeGh = Join-Path $TestDrive 'fake-gh.ps1'
    Set-Content -LiteralPath $script:FakeGh -Value @'
Add-Content -LiteralPath (Join-Path $env:T2951_DIR 'gh.args') -Value ($args -join ' ')
Get-Content -Raw -LiteralPath (Join-Path $env:T2951_DIR 'gh.json')
exit [int](Get-Content -Raw -LiteralPath (Join-Path $env:T2951_DIR 'gh.exit'))
'@

    # The stand-in daemon: every request is kept in $Sent; a body naming an issue listed in $Refuse (or 'all') gets an error answer.
    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0); $probe.Start(); $port = $probe.LocalEndpoint.Port; $probe.Stop()
    $script:ChatUri = "http://127.0.0.1:$port/api/mcp/"
    $script:Listener = [Net.HttpListener]::new()
    $script:Listener.Prefixes.Add($script:ChatUri); $script:Listener.Start()
    $script:Sent = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()
    $script:Refuse = [System.Collections.Concurrent.ConcurrentDictionary[string, bool]]::new()
    $script:Server = Start-ThreadJob -ArgumentList $script:Listener, $script:Sent, $script:Refuse -ScriptBlock {
        param($listener, $sent, $refuse)
        while ($listener.IsListening) {
            try { $c = $listener.GetContext() } catch { break }
            $body = [IO.StreamReader]::new($c.Request.InputStream).ReadToEnd()
            $msg = ($body | ConvertFrom-Json).params.arguments.args[0]
            $sent.Enqueue($msg)
            $stdout = '{"ping":"p/1#1"}'
            foreach ($k in @($refuse.Keys)) { if ($k -eq 'all') { $stdout = '{"error":{"code":"Busy"}}' } elseif (($msg | ConvertFrom-Json).body -match [regex]::Escape("#$k is open")) { $stdout = '{"error":{"code":"Busy"}}' } }
            $bytes = [Text.Encoding]::UTF8.GetBytes((@{ result = @{ structuredContent = @{ result = @{ stdout = $stdout } } } } | ConvertTo-Json -Depth 6 -Compress))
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
    function Invoke-Notify([string]$Uri = $script:ChatUri) {
        $env:T2951_DIR = $script:Dir
        $null = & $script:Pwsh -NoProfile -File $script:Notify -Dir $script:Dir -ChatUri $Uri -GhPath $script:FakeGh 2>&1
        $LASTEXITCODE
    }
    function Invoke-Watchdog([string]$Uri = $script:ChatUri) {
        $null = & $script:Pwsh -NoProfile -File $script:Watchdog -Dir $script:Dir -ChatUri $Uri 2>&1
        $LASTEXITCODE
    }
    function Get-Sent { @($script:Sent.ToArray() | ForEach-Object { $_ | ConvertFrom-Json }) }
    function Get-StateKey { $p = Join-Path $script:Dir 'data-compliance-notify-state.json'; @((Get-Content -Raw $p | ConvertFrom-Json -AsHashtable).Keys | Sort-Object) }
    function Get-Stamp { Join-Path $script:Dir 'data-compliance-notify-last-success.json' }
    function Set-SendTime([string]$Key, [double]$HoursAgo) {
        $p = Join-Path $script:Dir 'data-compliance-notify-state.json'
        $s = Get-Content -Raw $p | ConvertFrom-Json -AsHashtable -DateKind String
        $s[$Key] = (Get-Date).ToUniversalTime().AddHours(-$HoursAgo).ToString('o')
        Set-Content $p ($s | ConvertTo-Json -Compress)
    }
}

AfterAll {
    $script:Listener.Stop()
    $script:Server | Remove-Job -Force
    Remove-Item Env:T2951_DIR -ErrorAction SilentlyContinue
}

Describe 'data-compliance notifier' {
    BeforeEach {
        $script:Dir = Join-Path $TestDrive ([guid]::NewGuid().ToString('n'))
        $null = New-Item -ItemType Directory $script:Dir
        $script:Sent.Clear(); $script:Refuse.Clear()
    }

    It 'sends each open issue once, routes summary titles to PowerShell, reads every page and every state, and stamps success' {
        Set-Gh @( , @((New-Issue 200), (New-Issue 6 'closed')); , @((New-Issue 301 'open' 'Data: a summary lost all key points'), @{ number = 5; state = 'open'; title = 'a PR'; pull_request = @{ url = 'x' } }) )
        Invoke-Notify | Should -Be 0
        $sent = Get-Sent
        @($sent.to) | Should -Be @($script:Linguist, $script:PowerShellRole)
        $sent[0].body | Should -Match 'ai-triad-data#200 is open'
        (Get-Content (Join-Path $script:Dir 'gh.args')) | Should -Match '^api --paginate --slurp .*labels=data-compliance&state=all&per_page=100$'
        (Get-Content -Raw (Get-Stamp) | ConvertFrom-Json).open | Should -Be 2
        Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 2 -Because 'nothing is due again within 24 h'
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
        Set-Gh @( , @((New-Issue 200 'closed')) ); Invoke-Notify | Should -Be 0
        @(Get-StateKey).Count | Should -Be 0
        Set-Gh @( , @((New-Issue 200)) ); Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 2
    }

    It 'a refused send is not recorded and does not advance the stamp; the others are sent; the next run retries only it' {
        Set-Gh @( , @((New-Issue 200), (New-Issue 201)) )
        $script:Refuse['200'] = $true
        Invoke-Notify | Should -Be 1
        @(Get-Sent).Count | Should -Be 2
        Get-StateKey | Should -Be @('201')
        Test-Path (Get-Stamp) | Should -BeFalse
        $script:Refuse.Clear(); $script:Sent.Clear()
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

    It 'a successful scan with nothing open is a success' {
        Set-Gh @( , @((New-Issue 6 'closed')) )
        Invoke-Notify | Should -Be 0
        @(Get-Sent).Count | Should -Be 0
        (Get-Content -Raw (Get-Stamp) | ConvertFrom-Json).open | Should -Be 0
    }

    It 'fails, with no stamp, on <Name>' -ForEach @(
        @{ Name = 'a gh error'; Raw = '[[{"number":6,"state":"closed","title":"t"}]]'; Exit = 1 }
        @{ Name = 'no issue of any state (wrong repo or label)'; Raw = '[[]]'; Exit = 0 }
        @{ Name = 'an empty answer'; Raw = ''; Exit = 0 }
        @{ Name = 'a truncated answer'; Raw = '[[{"number":6,"state":"clo'; Exit = 0 }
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
        $script:Sent.Clear(); $script:Refuse.Clear()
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
        Set-Gh -Raw '[[]]'; Invoke-Notify | Should -Be 1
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

    It 'does not record a ping that was not accepted' {
        Invoke-Watchdog -Uri 'http://127.0.0.1:9/api/mcp' | Should -Be 1
        $script:Refuse['all'] = $true
        Invoke-Watchdog | Should -Be 1
        @(Get-Sent).Count | Should -Be 1
        Test-Path (Join-Path $script:Dir 'data-compliance-notify-watchdog-state.json') | Should -BeFalse
    }
}
