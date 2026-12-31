# t/3531: the shared-folder alerts, run WHOLE as the hourly task would run them (a child pwsh), with real git repos, a stand-in sync script
# and a real HTTP listener in place of the chat daemon. Nothing here reaches GitHub or a collaborator.
# Invoke-Pester ./tests/SharedFolderAlerts.Tests.ps1

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    Enter-IsolatedLocalAppData
    $script:Devops = Join-Path $PSScriptRoot '..' 'operations' 'devops'
    $script:Alerts = Join-Path $script:Devops 'shared-folder-alerts.ps1'
    $script:Pwsh = (Get-Process -Id $PID).Path
    $script:Lead = 'cad2074a-520d-414b-a665-d505a9d24de5'

    # The stand-in for shared-checkout-ff.mjs: ff.json is what it prints, ff.exit its exit code; every call is counted.
    $script:FakeSync = Join-Path $TestDrive 'fake-ff.ps1'
    Set-Content -LiteralPath $script:FakeSync -Value @'
Add-Content -LiteralPath (Join-Path $env:T3531_DIR 'ff.calls') -Value ($args -join ' ')
Get-Content -Raw -LiteralPath (Join-Path $env:T3531_DIR 'ff.json')
exit [int](Get-Content -Raw -LiteralPath (Join-Path $env:T3531_DIR 'ff.exit'))
'@

    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0); $probe.Start(); $port = $probe.LocalEndpoint.Port; $probe.Stop()
    $script:ChatUri = "http://127.0.0.1:$port/api/mcp/"
    $script:Listener = [Net.HttpListener]::new()
    $script:Listener.Prefixes.Add($script:ChatUri); $script:Listener.Start()
    $script:Calls = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()
    $script:Mode = [System.Collections.Concurrent.ConcurrentDictionary[string, string]]::new()
    $script:Server = Start-ThreadJob -ArgumentList $script:Listener, $script:Calls, $script:Mode -ScriptBlock {
        param($listener, $calls, $mode)
        $n = 0
        while ($listener.IsListening) {
            try { $c = $listener.GetContext() } catch { break }
            $call = ([IO.StreamReader]::new($c.Request.InputStream).ReadToEnd() | ConvertFrom-Json).params.arguments
            $in = $call.args[0] | ConvertFrom-Json
            $n++
            $calls.Enqueue((@{ command = $call.command; to = $in.to; body = $in.body } | ConvertTo-Json -Compress))
            $delivery = if ($mode['all'] -eq 'failed') { @{ failed = @{ code = 'DaemonUnreachable' } } } else { @{ accepted = $true } }
            $answer = @{ ping = "p/1#$n"; delivery = $delivery } | ConvertTo-Json -Depth 5 -Compress
            $bytes = [Text.Encoding]::UTF8.GetBytes((@{ result = @{ structuredContent = @{ result = @{ stdout = $answer } } } } | ConvertTo-Json -Depth 6 -Compress))
            $c.Response.ContentType = 'application/json'
            $c.Response.OutputStream.Write($bytes, 0, $bytes.Length); $c.Response.Close()
        }
    }

    function New-Repo([string]$Path) {
        $null = New-Item -ItemType Directory -Path $Path
        git -C $Path init -q -b main
        git -C $Path config user.email t@t; git -C $Path config user.name t; git -C $Path config commit.gpgsign false; git -C $Path config core.autocrlf false
        Set-Content (Join-Path $Path 'seed.txt') 'seed'
        git -C $Path add seed.txt; git -C $Path commit -qm seed
    }
    # A data checkout with an origin to fetch from.
    function New-DataRepo([string]$Name) {
        $origin = Join-Path $script:Root "$Name-origin"; New-Repo $origin
        $clone = Join-Path $script:Root $Name
        git clone -q $origin $clone 2>$null
        $clone
    }
    function Set-Drift([string[]]$Reasons = @(), [int]$Behind = 0, [string]$Detail = '') {
        $o = @{ verdict = $(if ($Reasons) { 'ALERT' } else { 'OK' }); reasons = @($Reasons); behind = $Behind; ahead = 0; trackedMods = @() }
        if ($Detail) { $o.detail = $Detail }
        Set-Content -LiteralPath $script:DriftFile -Value ($o | ConvertTo-Json -Compress)
    }
    function Set-Sync([int]$Exit, [hashtable]$Result) {
        Set-Content (Join-Path $script:Dir 'ff.exit') $Exit
        Set-Content (Join-Path $script:Dir 'ff.json') ($Result | ConvertTo-Json -Depth 4 -Compress)
    }
    function Invoke-Alerts([string[]]$With = @('-Live')) {
        $env:T3531_DIR = $script:Dir
        $q = { param($s) "'" + ($s -replace "'", "''") + "'" }
        $checkouts = '@{' + (@($script:Data.Keys | ForEach-Object { "$(& $q $_)=$(& $q $script:Data[$_])" }) -join ';') + '}'
        $cmd = "[Console]::OutputEncoding = [Text.Encoding]::Latin1; & $(& $q $script:Alerts) -Repo $(& $q $script:Repo) -DriftJson $(& $q $script:DriftFile) -Dir $(& $q $script:Dir) -ChatUri $(& $q $script:ChatUri) -DataCheckouts $checkouts -SyncScript $(& $q $script:FakeSync) -NodePath $(& $q $script:Pwsh) $($With -join ' '); exit `$LASTEXITCODE"
        $script:Output = @(& $script:Pwsh -NoProfile -Command $cmd 2>&1) -join "`n"
        $LASTEXITCODE
    }
    function Get-Call { @($script:Calls.ToArray() | ForEach-Object { $_ | ConvertFrom-Json }) }
    function Clear-Call { $x = $null; while ($script:Calls.TryDequeue([ref]$x)) { } }
    function Get-SyncCount { $f = Join-Path $script:Dir 'ff.calls'; if (Test-Path $f) { @(Get-Content $f).Count } else { 0 } }
    function Edit-State([scriptblock]$Change) {
        $path = Join-Path $script:Dir 'shared-folder-alerts-state.json'
        $s = Get-Content -Raw $path | ConvertFrom-Json -AsHashtable -DateKind String
        & $Change $s
        Set-Content $path ($s | ConvertTo-Json -Depth 6 -Compress)
    }
}

AfterAll {
    $script:Listener.Stop(); $script:Listener.Close()
    $script:Server | Stop-Job -PassThru | Remove-Job -Force
    Remove-Item Env:T3531_DIR -ErrorAction SilentlyContinue
    Exit-IsolatedLocalAppData
}

Describe 'shared-folder-alerts.ps1' -Tag 'devops' {
    BeforeEach {
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $script:Dir = Join-Path $script:Root 'state'
        $null = New-Item -ItemType Directory -Path $script:Dir
        $script:Repo = Join-Path $script:Root 'code'; New-Repo $script:Repo
        $script:Data = @{ 'data-one' = (New-DataRepo 'data') }
        $script:DriftFile = Join-Path $script:Dir 'drift.json'
        $script:Mode.Clear(); Clear-Call
        Set-Drift
        Set-Sync 3 @{ exit = 3; action = 'app-open'; reasons = @('port 5173 is listening') }
    }

    It 'sends nothing when everything is clean' {
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Get-Call | Should -BeNullOrEmpty
        Get-SyncCount | Should -Be 0
    }

    It 'tells the Lead at once, stays quiet the same day, and repeats after a day' {
        Set-Drift -Reasons 'not-on-main'
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        $call = @(Get-Call)
        $call.Count | Should -Be 1
        $call[0].to | Should -Be $script:Lead
        $call[0].body | Should -BeLike '*code checkout: not-on-main*'
        Clear-Call
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Get-Call | Should -BeNullOrEmpty
        Edit-State { param($s) $s.owners[$script:Lead].sentAt = (Get-Date).ToUniversalTime().AddHours(-25).ToString('o') }
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        @(Get-Call).Count | Should -Be 1
    }

    It 'tries the sync on every run while only behind and the app is open, and says why it is still behind' {
        Set-Drift -Reasons 'behind-too-long' -Behind 34
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Get-SyncCount | Should -Be 2
        @(Get-Call).Count | Should -Be 1
        (Get-Call)[0].body | Should -Match ([regex]::Escape('(behind 34, ahead 0); still behind because: `app-open port 5173 is listening`'))
    }

    It 'waits a day before trying again after a try that sent notices' {
        Set-Drift -Reasons 'behind-too-long' -Behind 3
        Set-Sync 3 @{ exit = 3; action = 'held'; notices = @(@{ to = 'x'; ping = 'p/1#1' }) }
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Get-SyncCount | Should -Be 1
        Edit-State { param($s) $s.syncHoldUntil = (Get-Date).ToUniversalTime().AddHours(-1).ToString('o') }
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Get-SyncCount | Should -Be 2
    }

    It 'drops the behind alert when the sync catches up' {
        Set-Drift -Reasons 'behind-too-long' -Behind 3
        Set-Sync 0 @{ exit = 0; action = 'fast-forwarded' }
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Get-SyncCount | Should -Be 1
        Get-Call | Should -BeNullOrEmpty
    }

    It 'never syncs a checkout that is more than behind, or in a dry run' {
        Set-Drift -Reasons 'behind-too-long', 'tracked-modifications' -Behind 3
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Set-Drift -Reasons 'behind-too-long' -Behind 3
        Invoke-Alerts @() | Should -Be 0 -Because $script:Output
        Get-SyncCount | Should -Be 0
    }

    It 'takes the junk present on the first run as the baseline and reports only what is new' {
        New-Item -ItemType File -Path (Join-Path $script:Repo 'old-junk') | Out-Null
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Get-Call | Should -BeNullOrEmpty
        New-Item -ItemType File -Path (Join-Path $script:Repo 'new{junk') | Out-Null
        $null = New-Item -ItemType Directory -Path (Join-Path $script:Repo 'lib')
        Set-Content (Join-Path $script:Repo 'lib' '22') 'debris'
        Set-Content (Join-Path $script:Repo 'notes.md') 'ordinary untracked work'
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        $body = (Get-Call)[0].body
        $body | Should -BeLike '*2 open, 2 new.*'
        $body | Should -Match ([regex]::Escape('empty file named like a shell fragment: `new{junk`'))
        $body | Should -Match 'suspicious file \(no extension, in a source folder\): `lib.22`'
        $body | Should -Not -BeLike '*old-junk*'
        $body | Should -Not -BeLike '*notes.md*'
        Test-Path -LiteralPath (Join-Path $script:Repo 'new{junk') | Should -BeTrue -Because 'the check removes nothing'
    }

    It 'sees junk whose name is not plain ASCII, however the console reads native output' {
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        New-Item -ItemType File -Path (Join-Path $script:Repo 'café-junk') | Out-Null
        $null = New-Item -ItemType Directory -Path (Join-Path $script:Repo 'lib')
        Set-Content (Join-Path $script:Repo 'lib' 'résumé') 'debris'
        New-Item -ItemType File -Path (Join-Path $script:Repo ('a' + [char]0xF07C + 'b')) | Out-Null
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        (Get-Call)[0].body | Should -BeLike '*3 open, 3 new.*'
    }

    It 'holds for a day after a sync that ends in an error, so it is not retried and pinged hourly' {
        Set-Drift -Reasons 'behind-too-long' -Behind 3
        Set-Sync 1 @{ exit = 1; action = 'error'; error = 'boom' }
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Get-SyncCount | Should -Be 1
    }

    It 'keeps trying every run when the sync refuses quietly: <Action>' -ForEach @(@{ Action = 'busy'; Exit = 3 }, @{ Action = 'not-safe'; Exit = 2 }) {
        Set-Drift -Reasons 'behind-too-long' -Behind 3
        Set-Sync $Exit @{ exit = $Exit; action = $Action }
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Get-SyncCount | Should -Be 2
    }

    It 'names the oldest unsaved file, and leaves Python cache files out' {
        $root = $script:Data['data-one']
        $null = New-Item -ItemType Directory -Path (Join-Path $root '__pycache__')
        $cache = Join-Path $root '__pycache__' 'x.cpython-312.pyc'
        Set-Content $cache 'cache'
        (Get-Item -LiteralPath $cache).LastWriteTimeUtc = (Get-Date).ToUniversalTime().AddHours(-400)
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Get-Call | Should -BeNullOrEmpty
        $f = Join-Path $root 'old-notes.md'
        Set-Content $f 'unsaved'
        (Get-Item -LiteralPath $f).LastWriteTimeUtc = (Get-Date).ToUniversalTime().AddHours(-48)
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        (Get-Call)[0].body | Should -Match ([regex]::Escape('1 uncommitted file(s), oldest 48 h: `old-notes.md`'))
    }

    It 'reports unsaved work older than a day in a data folder, and changes nothing there' {
        $f = Join-Path $script:Data['data-one'] 'ingest @here.md'
        Set-Content $f 'unsaved'
        (Get-Item -LiteralPath $f).LastWriteTimeUtc = (Get-Date).ToUniversalTime().AddHours(-48)
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        (Get-Call)[0].body | Should -Match 'data-one: 1 uncommitted file\(s\), oldest 48 h'
        Test-Path -LiteralPath $f | Should -BeTrue
    }

    It 'reports a source it cannot read, never a clean result: <Name>' -ForEach @(
        @{ Name = 'no drift reading'; Break = { Set-Content -LiteralPath $script:DriftFile -Value '' }; Says = 'the drift check gave no reading' }
        @{ Name = 'a data folder that is not there'; Break = { $script:Data = @{ 'data-two' = (Join-Path $script:Root 'gone') } }; Says = 'data-two: could not be checked' }
        @{ Name = 'a code folder that is not a repo'; Break = { $script:Repo = Join-Path $script:Root 'gone' }; Says = 'untracked files could not be listed' }
    ) {
        & $Break
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        (Get-Call)[0].body | Should -BeLike "*$Says*"
    }

    It 'checks a timed-out data folder once more, and reports <Name>' -ForEach @(
        @{ Name = 'nothing for it when the second check reads it'; Second = '$null'; Says = ''; Budget = 780 }
        @{ Name = 'the first timeout when it times out again'; Second = "'git status timed out after 60 s'"; Says = 'data-late: could not be checked: `git fetch'; Budget = 780 }
        @{ Name = 'the first timeout when the second check returns nothing for it'; Second = "'gone'"; Says = 'data-late: could not be checked: `git fetch'; Budget = 780 }
        @{ Name = 'the first timeout when the second check throws'; Second = "'throw'"; Says = 'data-late: could not be checked: `git fetch'; Budget = 780 }
        @{ Name = 'the first timeout, unrepeated, when there is no time left'; Second = '$null'; Says = 'data-late: could not be checked: `git fetch'; Budget = 100 }
    ) {
        $stub = Join-Path $script:Dir 'data-check.ps1'
        Set-Content -LiteralPath $stub -Value @"
param([hashtable]`$Checkouts)
`$log = Join-Path `$env:T3531_DIR 'data.calls'
Add-Content -LiteralPath `$log -Value (@(`$Checkouts.Keys | Sort-Object) -join ',')
`$second = @(Get-Content -LiteralPath `$log).Count -gt 1
function New-Result(`$name, `$err) {
    [PSCustomObject]@{ Name = `$name; Path = `$name; Alarm = [bool]`$err; QueryError = `$err; ProtectedWip = @(); MissingPaths = @(); Diverged = `$false
        Intersects = `$false; TrackedModified = @(); Untracked = @(); AgeHours = 0.0; OldestPath = `$null; Ahead = 0; Behind = 0; Reasons = @() }
}
`$late = if (`$second) { $Second } else { 'git fetch timed out after 60 s' }
if (`$second -and `$late -eq 'throw') { throw 'stub: the second check broke' }
`$all = @(if (-not (`$second -and `$late -eq 'gone')) { New-Result 'data-late' `$late })
if (-not `$second) { `$other = New-Result 'data-fine' `$null; `$other.Alarm = `$true; `$other.MissingPaths = @('lost.json'); `$all += `$other }
[PSCustomObject]@{ Alarm = `$true; Checkouts = `$all }
"@
        $script:Data = @{ 'data-late' = 'data-late'; 'data-fine' = 'data-fine' }
        Invoke-Alerts -With '-Live', '-DataCheckScript', "'$stub'", '-TimeoutRetrySeconds', '0', '-RetryBudgetSeconds', $Budget | Should -Be 0 -Because $script:Output
        $calls = @(Get-Content (Join-Path $script:Dir 'data.calls'))
        $calls | Should -Be @(if ($Budget -eq 100) { 'data-fine,data-late' } else { 'data-fine,data-late', 'data-late' })
        $script:Output | Should -BeLike '*WARN: data check timed out*'
        $body = (Get-Call)[0].body
        $body | Should -BeLike '*data-fine: 1 uncommitted path(s) are gone*'
        if ($Says) { $body.Contains($Says) | Should -BeTrue -Because $body } else { $body | Should -Not -BeLike '*data-late*' }
    }

    It 'asks the sync to refuse package changes, says so at once, and tries again next run' {
        Set-Drift -Reasons 'behind-too-long' -Behind 3
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Clear-Call
        Set-Sync 3 @{ exit = 3; action = 'needs-install'; reasons = @('needs-install: pnpm-lock.yaml'); notices = @(@{ to = 'x'; ping = 'p/1#1' }) }
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        @(Get-Content (Join-Path $script:Dir 'ff.calls'))[-1] | Should -BeLike '*--refuse-install-changes*'
        (Get-Call)[0].body | Should -BeLike '*it needs a package install*pnpm-lock.yaml*'
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Get-SyncCount | Should -Be 3
    }

    It 'does not hold the sync for a day while a package install is unfinished (t/3857)' {
        Set-Drift -Reasons 'behind-too-long' -Behind 3
        Set-Sync 3 @{ exit = 3; action = 'install-unfinished'; reasons = @('install-unfinished: run1') }
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        Get-SyncCount | Should -Be 2
    }

    It 'exits 1 and sends again next run when chat does not deliver' {
        Set-Drift -Reasons 'not-on-main'
        $script:Mode['all'] = 'failed'
        Invoke-Alerts | Should -Be 1 -Because $script:Output
        $script:Mode.Clear(); Clear-Call
        Invoke-Alerts | Should -Be 0 -Because $script:Output
        @(Get-Call).Count | Should -BeGreaterThan 0
    }
}

Describe 'Get-SharedUntrackedJunk' -Tag 'devops' {
    BeforeAll { . (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'SharedUntrackedJunk.ps1') }
    It 'lists a file it cannot read, and not one that has gone' {
        Mock Get-Item { throw [UnauthorizedAccessException]::new('denied') }
        (Get-SharedUntrackedJunk -RepoRoot $TestDrive -Untracked 'locked').UnreadablePaths | Should -Be 'locked'
        Mock Get-Item { throw [System.Management.Automation.ItemNotFoundException]::new('gone') }
        (Get-SharedUntrackedJunk -RepoRoot $TestDrive -Untracked 'gone').UnreadablePaths | Should -BeNullOrEmpty
    }
}
